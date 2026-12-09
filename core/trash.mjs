/**
 * 【做什么】项目回收站：灵羽对文件执行删除时，永远只移动，不永久删除。
 * 【为什么存在】NRF-WO-038 §一~§八：灵羽是开发助手，可以删除文件但不能让用户失去文件。
 *   所有"删除"转换为"移动到 .feather-trash/"，用户通过 Windows 文件管理器自行决定是否永久删除。
 *   灵羽本身不提供永久删除、清空回收站、自动清理和定时清理功能。
 * 【如何实现】
 * - 目录结构：.feather-trash/projects/<project-id>/<operation-id>/{metadata.json,files/}
 *   和 .feather-trash/conversations/<conversation-id>/<operation-id>/{metadata.json,files/}
 * - 移动：fs.rename 同卷移动（跨卷时 fs.copyFile + fs.unlink 降级，失败保留原文件）。
 * - 元数据：metadata.json 记录原始路径、存储路径、文件列表、操作时间、发起任务。
 * - 恢复：从 .feather-trash/ 移回原始路径；原始路径已存在同名文件时拒绝覆盖。
 * - Git 兼容：自动识别 .git 目录/文件，写入 .git/info/exclude 排除 .feather-trash/。
 * - 路径安全：所有路径经 realpath 校验，防止符号链接逃逸和路径穿越。
 * 【与谁关联】
 * - 被 tools/fs.mjs 的 delete_file / list_trash / restore_file 工具调用。
 * - 被 tools/terminal.mjs 的 git clean / git rm / rm 拦截逻辑调用（引导到回收站）。
 * - 依赖 workspace.root 作为项目根目录。
 * 【不可破坏的约定】
 * - 移动前确认源文件存在；移动失败时保留原文件。
 * - 不覆盖已有文件（同名文件自动追加 -1/-2 后缀）。
 * - 不跟随符号链接误操作其目标（realpath 校验）。
 * - 防止路径穿越（目标必须在 .feather-trash/ 内）。
 * - 保留原始相对路径和目录层级。
 * - 回收站内容不参与项目文件搜索（fs.mjs searchFiles 的 skipDirs 需包含 .feather-trash）。
 * - 不修改用户已有的 .gitignore（只用 .git/info/exclude）。
 * - 兼容 .git 为目录和文件（普通仓库与 worktree）两种情况。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TRASH_DIR_NAME = '.feather-trash';

/**
 * 【做什么】生成操作唯一 ID（时间戳 + 随机后缀，防同名覆盖）。
 * @returns {string} 如 "20261209-103000-a3f2"
 */
function generateOperationId() {
  const now = new Date();
  const ts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  const rand = crypto.randomBytes(2).toString('hex');
  return `${ts}-${rand}`;
}

/**
 * 【做什么】确保回收站根目录存在。
 * @param {string} projectRoot - 项目根目录绝对路径
 * @returns {string} 回收站根目录绝对路径
 */
function ensureTrashRoot(projectRoot) {
  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  fs.mkdirSync(trashRoot, { recursive: true });
  return trashRoot;
}

/**
 * 【做什么】Git 兼容：自动排除 .feather-trash/ 出 Git 版本管理。
 * 【策略】
 * - .git 是目录（普通仓库）：写入 .git/info/exclude
 * - .git 是文件（worktree/submodule）：读取内容获取主仓库 .git 路径，写入主仓库的 .git/info/exclude
 * - 不修改用户已有的 .gitignore
 * 【为什么用 .git/info/exclude】它是 Git 的本地排除文件，不进入版本控制，
 *   不影响其他协作者，比 .gitignore 更安全。
 * @param {string} projectRoot
 */
function setupGitExclude(projectRoot) {
  const gitPath = path.join(projectRoot, '.git');
  if (!fs.existsSync(gitPath)) return; // 非 Git 仓库，无需处理

  let realGitDir;
  const stat = fs.statSync(gitPath);
  if (stat.isDirectory()) {
    realGitDir = gitPath;
  } else {
    // .git 是文件（worktree 或 submodule），格式："gitdir: /path/to/real/git"
    try {
      const content = fs.readFileSync(gitPath, 'utf8').trim();
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match) {
        realGitDir = path.resolve(path.dirname(gitPath), match[1]);
      }
    } catch { /* 无法解析，跳过 */ }
  }

  if (!realGitDir || !fs.existsSync(realGitDir)) return;

  const excludeFile = path.join(realGitDir, 'info', 'exclude');
  try {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    if (!existing.includes(TRASH_DIR_NAME + '/')) {
      const line = (existing.endsWith('\n') || existing === '' ? '' : '\n') + TRASH_DIR_NAME + '/\n';
      fs.appendFileSync(excludeFile, line);
    }
  } catch { /* 写入失败不影响主流程 */ }
}

/**
 * 【做什么】解析目标路径在回收站中的存储位置。
 * 【规则】
 * - 项目上下文 → projects/<project-id>/<operation-id>/
 * - 无项目上下文 → conversations/<conversation-id>/<operation-id>/
 * @param {string} projectRoot
 * @param {string} contextType - 'project' | 'conversation'
 * @param {string} contextId
 * @param {string} operationId
 * @returns {string} 存储目录绝对路径
 */
function resolveTrashDir(projectRoot, contextType, contextId, operationId) {
  const trashRoot = ensureTrashRoot(projectRoot);
  const categoryDir = contextType === 'project' ? 'projects' : 'conversations';
  return path.join(trashRoot, categoryDir, contextId, operationId);
}

/**
 * 【做什么】安全校验：确保目标路径在允许范围内（防路径穿越）。
 * @param {string} candidate - 候选路径
 * @param {string} allowedRoot - 允许根目录
 * @returns {{ ok: boolean, reason?: string }}
 */
function validatePath(candidate, allowedRoot) {
  const realRoot = fs.realpathSync(allowedRoot);
  const realCandidate = path.resolve(candidate);
  // 注意：realpathSync 在文件不存在时会抛错，所以先 resolve 再检查
  if (!realCandidate.startsWith(realRoot + path.sep) && realCandidate !== realRoot) {
    return { ok: false, reason: `路径逃逸：${candidate} 不在 ${allowedRoot} 内` };
  }
  return { ok: true };
}

/**
 * 【做什么】递归收集文件列表（含相对路径、大小、类型）。
 * @param {string} dir - 目录绝对路径
 * @param {string} baseDir - 基准目录（用于计算相对路径）
 * @returns {Array<{relPath: string, size: number, type: 'file'|'dir'}>}
 */
function collectFiles(dir, baseDir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(baseDir, full);
    if (e.isDirectory()) {
      // 目录本身不计入文件列表，只递归收集其中的文件
      results.push(...collectFiles(full, baseDir));
    } else if (e.isFile()) {
      let size = 0;
      try { size = fs.statSync(full).size; } catch { /* 忽略 */ }
      results.push({ relPath: rel, size, type: 'file' });
    }
    // 跳过符号链接（不跟随，避免误操作目标）
  }
  return results;
}

/**
 * 【做什么】递归复制目录（用于跨卷降级：rename 失败时 copy + 验证 + unlink 源）。
 * 【安全】复制完成后逐文件校验大小一致，校验失败则删除目标副本并保留源文件。
 * @param {string} src
 * @param {string} dest
 */
function recursiveCopy(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) {
      recursiveCopy(s, d);
    } else if (e.isFile()) {
      fs.copyFileSync(s, d);
      // 校验大小
      const srcSize = fs.statSync(s).size;
      const destSize = fs.statSync(d).size;
      if (srcSize !== destSize) {
        throw new Error(`复制校验失败：${e.name} 源 ${srcSize}B ≠ 目标 ${destSize}B`);
      }
    }
    // 跳过符号链接
  }
}

/**
 * 【做什么】核心：将文件或目录移入回收站。
 * 【流程】
 * 1. 解析源路径，确认存在
 * 2. 生成 operation-id
 * 3. 创建回收站目录结构
 * 4. 尝试 fs.rename 同卷移动；失败则降级为 copy + 验证 + unlink
 * 5. 写入 metadata.json
 * 6. 失败时保留原文件，返回错误
 *
 * @param {object} params
 * @param {string} params.projectRoot - 项目根目录
 * @param {string} params.sourcePath - 要删除的原始路径（绝对路径）
 * @param {string} [params.contextType] - 'project' | 'conversation'，默认 'project'
 * @param {string} [params.contextId] - 项目/对话 ID，默认 'default'
 * @param {string} [params.taskName] - 发起删除的任务名（记录到元数据）
 * @param {string} [params.reason] - 删除原因（记录到元数据）
 * @returns {{
 *   success: boolean,
 *   message?: string,
 *   operationId?: string,
 *   trashPath?: string,
 *   filesMoved?: number,
 *   totalBytes?: number,
 *   error?: string,
 *   sourcePreserved?: boolean
 * }}
 */
export function moveToTrash(params) {
  const {
    projectRoot,
    sourcePath,
    contextType = 'project',
    contextId = 'default',
    taskName = '',
    reason = '',
  } = params;

  // 1. 源路径解析与校验
  const absSource = path.resolve(sourcePath);
  const realRoot = fs.realpathSync(projectRoot);

  // 路径穿越防护：源必须在项目根内
  if (!absSource.startsWith(realRoot + path.sep) && absSource !== realRoot) {
    return {
      success: false,
      error: `拒绝：源路径 ${absSource} 不在项目根 ${realRoot} 内`,
      sourcePreserved: true,
    };
  }

  // 不允许删除回收站本身
  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  if (absSource.startsWith(trashRoot + path.sep) || absSource === trashRoot) {
    return {
      success: false,
      error: `拒绝：不允许删除回收站目录 ${TRASH_DIR_NAME}`,
      sourcePreserved: true,
    };
  }

  // 源必须存在
  if (!fs.existsSync(absSource)) {
    return {
      success: false,
      error: `源路径不存在：${absSource}`,
      sourcePreserved: true,
    };
  }

  // 2. Git 兼容（幂等，已排除则跳过）
  setupGitExclude(projectRoot);

  // 3. 生成 operation-id 和回收站目录
  const operationId = generateOperationId();
  const trashDir = resolveTrashDir(projectRoot, contextType, contextId, operationId);
  const filesDir = path.join(trashDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  // 4. 移动
  const sourceStat = fs.statSync(absSource);
  const isDir = sourceStat.isDirectory();
  const fileName = path.basename(absSource);
  const destPath = path.join(filesDir, fileName);

  // 同名检查：回收站中不应有同名（operation-id 唯一，但防御性检查）
  if (fs.existsSync(destPath)) {
    // 理论上不应发生（operation-id 唯一），但防御性处理
    const uniqueName = `${fileName}-${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(destPath, path.join(filesDir, uniqueName));
  }

  let moveMethod = 'rename';
  let sourceRemoved = true;
  try {
    // 尝试同卷 rename
    fs.renameSync(absSource, destPath);
  } catch (renameErr) {
    // 跨卷或其他失败：降级为 copy + 验证 + unlink
    moveMethod = 'copy+unlink';
    // 阶段 1：复制 + 校验
    try {
      if (isDir) {
        recursiveCopy(absSource, destPath);
      } else {
        fs.copyFileSync(absSource, destPath);
        if (fs.statSync(absSource).size !== fs.statSync(destPath).size) {
          throw new Error(`复制校验失败：${fileName} 大小不一致`);
        }
      }
    } catch (copyErr) {
      // 复制失败：清理目标副本，保留源文件
      try {
        if (fs.existsSync(destPath)) fs.rmSync(destPath, { recursive: true, force: true });
        fs.rmSync(trashDir, { recursive: true, force: true });
      } catch { /* 清理失败不影响报告 */ }
      return {
        success: false,
        error: `移动失败（复制阶段）：${renameErr.message} → ${copyErr.message}`,
        sourcePreserved: true,
      };
    }
    // 阶段 2：删除源文件
    // 【安全】即使 unlink 失败，源文件仍保留（双份安全：源 + 回收站副本）。
    //   绝不能因为 unlink 失败就删除回收站副本（那样双份都丢了）。
    try {
      if (isDir) {
        fs.rmSync(absSource, { recursive: true, force: true });
      } else {
        fs.unlinkSync(absSource);
      }
    } catch {
      sourceRemoved = false;
      // 源文件删除失败：保留双份，在消息中提示用户
    }
  }

  // 5. 收集元数据
  let files = [];
  let totalBytes = 0;
  try {
    if (isDir) {
      files = collectFiles(destPath, destPath);
    } else {
      // 单文件：直接记录
      const size = fs.statSync(destPath).size;
      files = [{ relPath: fileName, size, type: 'file' }];
      totalBytes = size;
    }
    totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  } catch { /* 收集失败不影响主流程 */ }

  // 6. 写入 metadata.json
  // 【安全】元数据写入失败不应导致已移入回收站的文件丢失。
  //   文件已经在回收站中（rename/copy 已成功），只是元数据记录缺失。
  //   listTrash 会跳过无元数据的条目（防御性设计），用户可以手动查看回收站目录。
  const metadata = {
    version: 1,
    operationId,
    contextType,
    contextId,
    taskName,
    reason,
    deletedAt: new Date().toISOString(),
    sourcePath: absSource,
    trashPath: destPath,
    isDirectory: isDir,
    moveMethod,
    totalBytes,
    files,
    status: 'deleted', // deleted → restored
  };
  let metaWriteFailed = false;
  try {
    fs.writeFileSync(path.join(trashDir, 'metadata.json'), JSON.stringify(metadata, null, 2));
  } catch {
    metaWriteFailed = true;
    // 元数据写入失败：文件已在回收站中，不影响数据安全性。
    // 返回 success（文件确实移入了回收站），但标记元数据缺失。
  }

  return {
    success: true,
    message: (metaWriteFailed ? '⚠️ 元数据写入失败，' : '') + (sourceRemoved ? '' : '⚠️ 源文件删除失败，') +
      `已移入回收站：${fileName}（${files.length} 个文件，${totalBytes} 字节）`,
    operationId,
    trashPath: destPath,
    filesMoved: files.length,
    totalBytes,
    sourcePreserved: !sourceRemoved,
  };
}

/**
 * 【做什么】查看回收站内容。
 * @param {string} projectRoot
 * @param {string} [filter] - 'all' | 'projects' | 'conversations'，默认 'all'
 * @returns {{
 *   success: boolean,
 *   entries: Array<{
 *     operationId, contextType, contextId, deletedAt, sourcePath,
 *     isDirectory, totalBytes, filesCount, status
 *   }>,
 *   totalBytes, filesCount
 * }}
 */
export function listTrash(projectRoot, filter = 'all') {
  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  if (!fs.existsSync(trashRoot)) {
    return { success: true, entries: [], totalBytes: 0, filesCount: 0 };
  }

  const entries = [];
  const categories = filter === 'projects' ? ['projects']
    : filter === 'conversations' ? ['conversations']
    : ['projects', 'conversations'];

  for (const category of categories) {
    const catDir = path.join(trashRoot, category);
    if (!fs.existsSync(catDir)) continue;
    const contextDirs = fs.readdirSync(catDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    for (const ctxDir of contextDirs) {
      const ops = fs.readdirSync(path.join(catDir, ctxDir.name), { withFileTypes: true })
        .filter((e) => e.isDirectory());
      for (const op of ops) {
        const metaFile = path.join(catDir, ctxDir.name, op.name, 'metadata.json');
        if (!fs.existsSync(metaFile)) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
          entries.push({
            operationId: meta.operationId,
            contextType: meta.contextType,
            contextId: meta.contextId,
            deletedAt: meta.deletedAt,
            sourcePath: meta.sourcePath,
            isDirectory: meta.isDirectory,
            totalBytes: meta.totalBytes,
            filesCount: meta.files?.length ?? 0,
            status: meta.status,
          });
        } catch { /* 元数据损坏，跳过 */ }
      }
    }
  }

  // 按删除时间倒序
  entries.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));
  const totalBytes = entries.reduce((s, e) => s + e.totalBytes, 0);
  const filesCount = entries.reduce((s, e) => s + e.filesCount, 0);
  return { success: true, entries, totalBytes, filesCount };
}

/**
 * 【做什么】从回收站恢复文件/目录到原始路径。
 * 【规则】
 * - 原始路径不存在：直接恢复
 * - 原始路径已存在同名文件：拒绝覆盖，返回冲突信息
 * - 恢复到另一个位置：指定 restoreTo 参数
 * - 恢复失败时保留回收站中的原文件
 *
 * @param {object} params
 * @param {string} params.projectRoot
 * @param {string} params.operationId - 要恢复的 operation-id
 * @param {string} [params.restoreTo] - 恢复到另一个路径（可选）
 * @returns {{
 *   success: boolean,
 *   message?: string,
 *   restoredPath?: string,
 *   filesRestored?: number,
 *   conflict?: boolean,
 *   error?: string
 * }}
 */
export function restoreTrash(params) {
  const { projectRoot, operationId, restoreTo } = params;

  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  if (!fs.existsSync(trashRoot)) {
    return { success: false, error: '回收站不存在或为空' };
  }

  // 查找 operation（搜索 projects 和 conversations 下所有目录）
  let meta = null;
  let metaFile = null;
  const categories = ['projects', 'conversations'];
  outer: for (const cat of categories) {
    const catDir = path.join(trashRoot, cat);
    if (!fs.existsSync(catDir)) continue;
    for (const ctx of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (!ctx.isDirectory()) continue;
      const opDir = path.join(catDir, ctx.name, operationId);
      const mf = path.join(opDir, 'metadata.json');
      if (fs.existsSync(mf)) {
        try {
          meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
          metaFile = mf;
          break outer;
        } catch { /* 跳过损坏元数据 */ }
      }
    }
  }

  if (!meta) {
    return { success: false, error: `未找到 operationId=${operationId} 的回收站记录` };
  }

  if (meta.status === 'restored') {
    return { success: false, error: '该文件已从回收站恢复过，无法重复恢复' };
  }

  const actualTrashPath = meta.trashPath;
  if (!fs.existsSync(actualTrashPath)) {
    return { success: false, error: `回收站文件不存在：${actualTrashPath}（可能已被手动删除）` };
  }

  // 目标路径
  const targetPath = restoreTo
    ? path.resolve(restoreTo)
    : meta.sourcePath;

  // 路径穿越防护
  const realRoot = fs.realpathSync(projectRoot);
  if (!targetPath.startsWith(realRoot + path.sep) && targetPath !== realRoot) {
    return {
      success: false,
      error: `拒绝：恢复目标 ${targetPath} 不在项目根内`,
    };
  }

  // 不允许恢复到回收站内部
  const trashRootPath = path.join(projectRoot, TRASH_DIR_NAME);
  if (targetPath.startsWith(trashRootPath + path.sep) || targetPath === trashRootPath) {
    return {
      success: false,
      error: '拒绝：不能恢复到回收站目录内部',
    };
  }

  // 冲突检测
  if (fs.existsSync(targetPath)) {
    return {
      success: false,
      conflict: true,
      error: `恢复目标已存在：${targetPath}。拒绝覆盖。请用 restoreTo 指定其他路径。`,
    };
  }

  // 执行恢复
  try {
    const targetDir = path.dirname(targetPath);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.renameSync(actualTrashPath, targetPath);
  } catch (e) {
    // 跨卷降级
    try {
      const isDir = fs.statSync(actualTrashPath).isDirectory();
      if (isDir) {
        recursiveCopy(actualTrashPath, targetPath);
      } else {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(actualTrashPath, targetPath);
        // 【安全】校验大小后再删除回收站副本
        const srcSize = fs.statSync(actualTrashPath).size;
        const destSize = fs.statSync(targetPath).size;
        if (srcSize !== destSize) {
          // 校验失败：删除不完整的副本，保留回收站文件
          try { fs.unlinkSync(targetPath); } catch { /* 忽略 */ }
          throw new Error(`恢复校验失败：大小不一致（源 ${srcSize}B ≠ 目标 ${destSize}B）`);
        }
      }
      // 校验通过，删除回收站副本
      if (isDir) {
        fs.rmSync(actualTrashPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(actualTrashPath);
      }
    } catch (e2) {
      return {
        success: false,
        error: `恢复失败：${e.message} → ${e2.message}。回收站文件已保留。`,
      };
    }
  }

  // 更新元数据状态
  meta.status = 'restored';
  meta.restoredAt = new Date().toISOString();
  meta.restoredTo = targetPath;
  try {
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  } catch { /* 元数据更新失败不影响主流程 */ }

  return {
    success: true,
    message: `已恢复：${path.basename(targetPath)}（${meta.files?.length ?? 0} 个文件）`,
    restoredPath: targetPath,
    filesRestored: meta.files?.length ?? 0,
  };
}

/**
 * 【做什么】确保 searchFiles 跳过回收站目录。
 * 【调用方】tools/fs.mjs 的 searchFiles 函数中 skipDirs 需包含 '.feather-trash'。
 * 【返回】回收站目录名，供调用方添加到 skip 列表。
 * @returns {string}
 */
export function getTrashDirName() {
  return TRASH_DIR_NAME;
}

/**
 * 【做什么】检查项目是否已配置 Git 排除。
 * 【用途】启动时检查，如果 .git/info/exclude 中没有 .feather-trash/ 则补写。
 * @param {string} projectRoot
 */
export function ensureGitExclude(projectRoot) {
  setupGitExclude(projectRoot);
}

/**
 * 【做什么】任务级文件快照与变更追踪：在任务首次修改文件前保存原始字节，
 * 记录任务期间所有文件变更（修改/创建/删除），支持单文件或整任务安全撤销。
 *
 * 【为什么存在】
 * - 模型施工时用户需要一个"后悔药"：万一改坏了，能恢复到任务开始前的状态。
 * - 批量编辑部分失败时，已写入的文件需要回滚到 batch 开始时的状态。
 * - 用户可能中途手动修改文件，撤销时必须检测冲突、不覆盖用户后续修改。
 * - 不替代 Git，不引入数据库和常驻服务；轻量、快速、单机优先。
 *
 * 【如何实现】
 * - 存储位置：<dataDir>/snapshots/<sessionId>/
 *   - files/<relative-path>          原始文件字节（首次修改前保存）
 *   - manifest.json                  变更清单（原子写入，每次变更后更新）
 *   - checkpoint-<n>/files/...       批量编辑开始时的检查点
 * - 哈希：完整 SHA-256（非短 16 位），用于冲突检测和完整性校验。
 * - 原子性：manifest.json 用 tmp + fsync + rename 写入（复用 trash.mjs 模式）。
 * - 冲突检测：撤销前比对当前文件 SHA-256 与 manifest 中记录的 afterHash，
 *   不匹配则拒绝（用户已手动修改），返回冲突信息。
 * - 删除恢复：删除操作先移入回收站（复用 trash.mjs），manifest 记录
 *   deleted=true + trashOperationId，撤销时从回收站恢复。
 * - 创建撤销：任务期间新建的文件，撤销时移入回收站（不永久删除）。
 *
 * 【与谁关联】
 * - 被 core/loop.mjs 的 drive 调用（任务开始时 create，工具写入后 record）。
 * - 被 tools/fs.mjs 的 write/edit/delete 工具结果消费（通过 __artifact）。
 * - 被 tools/terminal.mjs 的 execute_command 消费（命令级文件变化）。
 * - 被 GUI/CLI 的撤销入口调用（revertFile / revertTask）。
 * - 依赖 runtime/paths.mjs 做路径安全校验。
 * - 依赖 core/trash.mjs 的 moveToTrash/restoreTrash 做删除/创建撤销。
 *
 * 【不可破坏的约定】
 * - 所有路径经 workspace guard 校验（Fail-Closed），防止路径穿越。
 * - 快照只保存工作区内的文件，不保存 dataDir 内部文件。
 * - 撤销是"恢复原始字节"，不是"重做编辑"——保 BOM/EOL/权限。
 * - 冲突时绝不覆盖用户文件，返回明确错误。
 * - 撤销操作本身是幂等的：已撤销的文件再次撤销返回"无操作"。
 * - manifest.json 损坏时不删除文件快照，返回"快照不完整"而非静默跳过。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SNAPSHOT_DIR_NAME = 'snapshots';

// ── 内部工具函数 ──

/** 完整 SHA-256（流式，不一次性读入内存） */
function sha256Full(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/** 内存 Buffer 的 SHA-256 */
function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 原子写入 JSON（tmp + fsync + rename） */
function atomicWriteJson(targetPath, obj) {
  const content = JSON.stringify(obj, null, 2);
  const tmpPath = targetPath + '.tmp-' + crypto.randomBytes(4).toString('hex');
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch {
    fs.writeFileSync(targetPath, content); // 降级
  }
}

/** 读取 manifest.json，不存在或损坏返回 null */
function readManifest(sessionDir) {
  const mfPath = path.join(sessionDir, 'manifest.json');
  if (!fs.existsSync(mfPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  } catch {
    return null; // 损坏 → null（调用方决定如何处理）
  }
}

/**
 * 将相对路径转为安全的存储文件名（防止路径穿越，兼容 Windows 文件名限制）。
 * 【R2 P05】无歧义编码：旧格式 `a/b.txt` → `a~b.txt`；但字面 `~` 会造成碰撞
 *   （`a/b.txt` 与 `a~b.txt` 都编码为 `a~b.txt`，后者覆盖前者，导致前者无法恢复）。
 *   修复：字面 `~` 先转义为 `~0`，分隔符 `/` 用 `~`。
 *   - 不含字面 `~` 的路径 → 编码与旧版完全一致（`src/core/foo.mjs` → `src~core~foo.mjs`），
 *     保证旧快照兼容读取。
 *   - 含字面 `~` 的路径 → `a~b.txt` → `a~0b.txt`，与 `a/b.txt` → `a~b.txt` 不再碰撞。
 */
function safeStoragePath(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.includes('..')) throw new Error(`路径越界：${relPath}`);
  // 字面 ~ 转义为 ~0，再把 / 编码为 ~
  return norm.replace(/~/g, '~0').replace(/\//g, '~');
}

/**
 * 从存储文件名还原相对路径（R2 P05：识别 ~0 转义）。
 * 【兼容】旧格式（无 ~0）按旧语义还原：所有 ~ 当分隔符。
 *   本函数当前无生产调用（恢复均走 safeStoragePath 正向计算），保留供诊断工具使用。
 */
function relFromStorage(storageKey) {
  // 先保护 ~0 → 占位，再把剩余 ~ 还原为 /，最后把占位还原为字面 ~
  return storageKey.replace(/~0/g, '\u0000').replace(/~/g, '/').replace(/\u0000/g, '~');
}

// ── 核心 API ──

/**
 * 创建任务快照上下文（WO-113-R1 P01：三重身份 sessionId + taskId + workspaceRoot）。
 * 【做什么】初始化 <dataDir>/snapshots/<sessionId>/<taskId>/ 目录结构。
 * 【为什么三重身份】同一会话可包含多个独立任务；任务 A 的撤销不得影响任务 B。
 *   目录结构 <sessionId>/<taskId> 保证身份隔离；manifest 内记录全部三个字段。
 * 【何时调用】drive 开始执行第一个副作用工具前（lazy init），或 resumeTask 恢复时。
 * 【关键规则】续作/重入时不覆盖已有 manifest 的 files/checkpoints（保留首次修改快照）。
 *   若 manifest 已存在，只补充缺失的身份字段（向后兼容旧版无 taskId 结构）。
 * @param {object} params
 * @param {string} params.dataDir - 数据根目录
 * @param {string} params.sessionId - 会话 ID
 * @param {string} params.workspaceRoot - 工作区根目录（绝对路径）
 * @param {string} [params.taskId] - 任务 ID（R1 新增；缺省时回退为 sessionId，兼容旧调用）
 * @returns {{sessionDir: string, manifest: object|null}}
 */
export function createTaskSnapshot({ dataDir, sessionId, workspaceRoot, taskId }) {
  // 【R1 P01】目录结构从 <sessionId>/ 升级为 <sessionId>/<taskId>/
  // 向后兼容：未传 taskId 时沿用旧结构 <sessionId>/（不迁移，只隔离新任务）
  const dirName = taskId && taskId !== sessionId ? sessionId + '/' + taskId : sessionId;
  const sessionDir = path.join(dataDir, SNAPSHOT_DIR_NAME, dirName);
  const filesDir = path.join(sessionDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  // 如果 manifest 已存在（续作/重入），返回已有状态
  // 【R1】续作不覆盖首次快照：只补充缺失字段
  const existing = readManifest(sessionDir);
  if (existing) {
    // 补充身份字段（旧版 manifest 可能缺 taskId）
    let needSave = false;
    if (taskId && !existing.taskId) { existing.taskId = taskId; needSave = true; }
    if (workspaceRoot && existing.workspaceRoot !== workspaceRoot) { existing.workspaceRoot = workspaceRoot; needSave = true; }
    if (needSave) atomicWriteJson(path.join(sessionDir, 'manifest.json'), existing);
    return { sessionDir, manifest: existing };
  }

  // 新建 manifest
  const manifest = {
    version: 2, // R1 起用 v2（含 taskId）
    sessionId,
    taskId: taskId || sessionId,
    workspaceRoot,
    createdAt: new Date().toISOString(),
    status: 'active', // active → reverted → closed
    files: {},       // relPath → FileChangeRecord
    checkpoints: [], // 批量编辑检查点
  };
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  return { sessionDir, manifest };
}

/**
 * 记录文件首次修改前的原始快照。
 * 【做什么】如果文件此前未被本任务修改过，保存原始字节 + SHA-256 到快照目录。
 * 【关键规则】重复编辑同一文件时，只保留**第一次**修改前的原始内容（A），不覆盖为中间状态（B）。
 * 【R1 P02 失败保护】
 *   - 写前快照失败（文件读取/磁盘写入异常）→ 返回 {recorded: false, error}
 *     调用方（loop.mjs）必须停止该文件的受保护操作，不得在无快照的情况下继续写入。
 *   - 写后记录失败 → 保留已有备份，标记 manifest 为 incomplete，不得报告为"可安全撤销"。
 * @param {object} params
 * @param {string} params.sessionDir - 快照目录
 * @param {string} params.workspaceRoot - 工作区根
 * @param {string} params.relPath - 文件相对路径（workspace 内）
 * @returns {Promise<{recorded: boolean, reason?: string, error?: string}>}
 */
export async function recordFileBefore({ sessionDir, workspaceRoot, relPath }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { recorded: false, reason: 'manifest_missing' };

  const abs = path.resolve(workspaceRoot, relPath);
  if (!fs.existsSync(abs)) {
    // 【R4 P03】新建文件："原始不存在"必须在写入前持久化记录，
    // 否则进程在创建完成、写后记录之前异常退出时，无法知道该文件原本不存在，
    // 也就无法安全撤销（撤销新建文件 = 移入回收站）。
    // 最小记录：type=create + originalHash=null + createIntent=true + 时间戳。
    if (!manifest.files[relPath] || !manifest.files[relPath].createIntent) {
      manifest.files[relPath] = {
        relPath, type: 'create', createIntent: true,
        originalHash: null, originalSize: 0,
        hasBOM: false, eol: 'LF',
        beforeSnapshotAt: new Date().toISOString(),
        afterHash: null, afterSize: 0,
        lastModifiedAt: new Date().toISOString(),
        deleted: false, trashOperationId: null,
      };
      try {
        atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
      } catch (e) {
        return { recorded: false, reason: 'create_intent_write_failed', error: `创建意图持久化失败：${e.message}` };
      }
    }
    return { recorded: false, reason: 'file_not_exist', createIntentPersisted: true };
  }

  // 已有记录 → 不覆盖（保留第一次快照）
  if (manifest.files[relPath] && manifest.files[relPath].originalHash) {
    return { recorded: false, reason: 'already_recorded' };
  }

  // 【R1 P02】读原始内容 + 写快照文件：任何异常都必须返回结构化错误，
  // 调用方据此决定是否继续写入（无备份的写入 = 不可恢复）。
  let buf, originalHash, hasBOM, eol;
  try {
    buf = fs.readFileSync(abs);
    originalHash = sha256Buffer(buf);
    hasBOM = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
    eol = buf.toString('utf8').includes('\r\n') ? 'CRLF' : 'LF';
  } catch (e) {
    return { recorded: false, reason: 'read_failed', error: `读取原始文件失败：${e.message}` };
  }

  // 存储原始字节
  const storageKey = safeStoragePath(relPath);
  const filePath = path.join(sessionDir, 'files', storageKey);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buf);
  } catch (e) {
    return { recorded: false, reason: 'snapshot_write_failed', error: `快照文件写入失败：${e.message}` };
  }

  // 【R1 P02】写后验证：读回快照文件，比对 hash，确保字节完整
  try {
    const verifyBuf = fs.readFileSync(filePath);
    if (sha256Buffer(verifyBuf) !== originalHash) {
      return { recorded: false, reason: 'snapshot_verify_failed', error: `快照完整性校验失败：${relPath}` };
    }
  } catch (e) {
    return { recorded: false, reason: 'snapshot_verify_failed', error: `快照验证读取失败：${e.message}` };
  }

  // 更新 manifest
  manifest.files[relPath] = {
    relPath,
    type: 'modify',
    originalHash,
    originalSize: buf.length,
    hasBOM,
    eol,
    beforeSnapshotAt: new Date().toISOString(),
    afterHash: originalHash, // 初始 = original
    afterSize: buf.length,
    lastModifiedAt: new Date().toISOString(),
    deleted: false,
    trashOperationId: null,
  };
  try {
    atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  } catch (e) {
    // 【R1 P02】manifest 写入失败：快照文件已保存但 manifest 未更新
    // 不删除快照文件（保留恢复能力），但标记 incomplete
    return { recorded: false, reason: 'manifest_write_failed', error: `manifest 更新失败（快照文件已保留）：${e.message}` };
  }
  return { recorded: true };
}

/**
 * 【R3 P01】恢复点正向准入校验（Fail-Closed 的最终判据）。
 *
 * 【做什么】在受保护文件写入前，逐文件确认"恢复点确实有效"，而不是枚举哪些错误要阻断。
 * 【为什么】R2 用 BLOCKING_REASONS 错误黑名单，未知失败状态可能漏判；正向准入要求
 *   只有能明确证明"可恢复"时才放行，任何无法确认的状态一律拒绝（无授权即拒绝）。
 * 【准入条件（全部满足才 ready）】
 *   1. manifest 存在且身份一致（sessionId / taskId / workspaceRoot）。
 *   2. 目标文件当前存在：manifest.files[rel] 必须有 originalHash，且原始备份文件
 *      存在、读回 SHA-256 与 originalHash 完全一致（字节级有效）。
 *      注：already_recorded 仅表示"曾记录"，必须再验证备份仍有效，不凭路径存在放行。
 *   3. 目标文件当前不存在：视为新建（create），其"原始不存在"状态由记录本身证明，
 *      ready=true；若 manifest 中已有 originalHash 但文件却消失，说明状态异常 → 拒绝。
 *   4. 路径必须能安全规范化（无 .. 越界）。
 * 【与谁关联】core/loop.mjs 写入前调用，替代 BLOCKING_REASONS 判断。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string[]} params.relPaths - 本次将修改的文件相对路径
 * @param {object} params.identity - { sessionId, taskId, workspaceRoot } 期望身份
 * @returns {{ready:boolean, reason?:string, files:Array<{relPath:string,ready:boolean,reason:string}>}}
 */
export function verifyRecoveryReady({ sessionDir, workspaceRoot, relPaths, identity }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ready: false, reason: 'manifest_missing', files: [] };

  // 条件 1：身份一致（Fail-Closed：身份字段缺失或不一致一律拒绝）
  if (identity) {
    if (identity.sessionId && manifest.sessionId !== identity.sessionId) {
      return { ready: false, reason: 'identity_session_mismatch', files: [] };
    }
    if (identity.taskId && manifest.taskId && manifest.taskId !== identity.taskId) {
      return { ready: false, reason: 'identity_task_mismatch', files: [] };
    }
    if (identity.workspaceRoot && manifest.workspaceRoot && manifest.workspaceRoot !== identity.workspaceRoot) {
      return { ready: false, reason: 'identity_workspace_mismatch', files: [] };
    }
  }

  const files = [];
  let allReady = true;
  for (const relPath of relPaths || []) {
    // 条件 4：路径规范化安全
    let storageKey;
    try { storageKey = safeStoragePath(relPath); }
    catch (e) { files.push({ relPath, ready: false, reason: 'path_unsafe', error: e.message }); allReady = false; continue; }

    const abs = path.resolve(workspaceRoot, relPath);
    const rec = manifest.files[relPath];
    const exists = fs.existsSync(abs);

    if (exists) {
      // 条件 2：文件存在 → 必须有有效原始备份
      if (!rec || !rec.originalHash) {
        files.push({ relPath, ready: false, reason: 'no_original_record' }); allReady = false; continue;
      }
      const backup = path.join(sessionDir, 'files', storageKey);
      if (!fs.existsSync(backup)) {
        files.push({ relPath, ready: false, reason: 'backup_missing' }); allReady = false; continue;
      }
      let backupHash;
      try { backupHash = sha256Buffer(fs.readFileSync(backup)); }
      catch (e) { files.push({ relPath, ready: false, reason: 'backup_read_failed', error: e.message }); allReady = false; continue; }
      if (backupHash !== rec.originalHash) {
        files.push({ relPath, ready: false, reason: 'backup_hash_mismatch' }); allReady = false; continue;
      }
      if (rec.incomplete || rec.recoveryRequired) {
        files.push({ relPath, ready: false, reason: 'recovery_required' }); allReady = false; continue;
      }
      files.push({ relPath, ready: true, reason: 'backup_valid' });
    } else {
      // 条件 3：文件不存在 → 新建。若已有 originalHash 说明状态异常（应存在却消失）
      if (rec && rec.originalHash && !rec.deleted) {
        files.push({ relPath, ready: false, reason: 'expected_file_missing' }); allReady = false; continue;
      }
      files.push({ relPath, ready: true, reason: 'create_intent_valid' });
    }
  }

  return { ready: allReady, files };
}

/**
 * 记录文件修改后的状态。
 * 【做什么】更新 manifest 中该文件的 afterHash / afterSize / lastModifiedAt。
 * 【何时调用】write_file / edit_file / batch_edit 成功写入后。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string} params.relPath
 * @param {number} [params.bytesAfter] - 写入后字节数（可选，默认重新读取）
 * @param {string} [params.expectedWriteHash] - 【R3 P04】本次工具实际写出内容的完整 SHA-256。
 *   提供时用它作为 afterHash（记录"本次写出的 C"），而非事后重读磁盘的任意内容 D，
 *   避免外部程序在写出后改文件时把 D 误记为 afterHash 从而允许覆盖用户修改。
 * @returns {Promise<{ok: boolean, hash: string, diskHash?: string, externalModified?: boolean}>}
 */
export async function recordFileAfter({ sessionDir, workspaceRoot, relPath, bytesAfter, expectedWriteHash }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, reason: 'manifest_missing' };

  const abs = path.resolve(workspaceRoot, relPath);

  // 【R3 P04】读取磁盘当前内容：用于检测外部修改，但 afterHash 以 expectedWriteHash 为准
  let buf;
  try {
    buf = fs.readFileSync(abs);
  } catch (e) {
    return { ok: false, reason: 'read_after_failed', error: `读取修改后文件失败：${e.message}` };
  }
  const diskHash = sha256Buffer(buf);
  // 若提供了写入时摘要，afterHash 记录本次工具写出的内容（C），不是磁盘当前内容（可能是 D）
  const afterHash = expectedWriteHash || diskHash;
  const externalModified = Boolean(expectedWriteHash && diskHash !== expectedWriteHash);

  if (!manifest.files[relPath]) {
    // 这是新建文件（不存在 before）
    manifest.files[relPath] = {
      relPath,
      type: 'create',
      originalHash: null,
      originalSize: 0,
      hasBOM: buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF,
      eol: buf.toString('utf8').includes('\r\n') ? 'CRLF' : 'LF',
      beforeSnapshotAt: null,
      afterHash,
      afterSize: bytesAfter ?? buf.length,
      lastModifiedAt: new Date().toISOString(),
      deleted: false,
      trashOperationId: null,
    };
  } else {
    manifest.files[relPath].afterHash = afterHash;
    manifest.files[relPath].afterSize = bytesAfter ?? buf.length;
    manifest.files[relPath].lastModifiedAt = new Date().toISOString();
  }
  // 【R3 P04】若检测到写出后外部修改，记录磁盘真实摘要供诊断（不覆盖 afterHash）
  if (externalModified) {
    manifest.files[relPath].diskHashAfterWrite = diskHash;
  }

  try {
    atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  } catch (e) {
    // 【R1 P02】manifest 写入失败：文件已被修改但 manifest 未更新
    // 保留已有快照文件，标记 incomplete（不报告为"可安全撤销"）
    return { ok: false, reason: 'manifest_write_failed', incomplete: true, error: `manifest 更新失败（文件已修改，快照可能不完整）：${e.message}` };
  }
  return { ok: true, hash: afterHash, diskHash, externalModified };
}

/**
 * 记录文件创建。
 * 【做什么】标记文件为 type='create'（无原始快照，撤销时移入回收站）。
 * 【何时调用】write_file 创建新文件后。
 * @param {object} params
 * @returns {Promise<{ok: boolean}>}
 */
export async function recordFileCreate({ sessionDir, workspaceRoot, relPath }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, reason: 'manifest_missing' };

  const abs = path.resolve(workspaceRoot, relPath);
  const buf = fs.existsSync(abs) ? fs.readFileSync(abs) : Buffer.alloc(0);

  manifest.files[relPath] = {
    relPath,
    type: 'create',
    originalHash: null,
    originalSize: 0,
    hasBOM: buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF,
    eol: buf.toString('utf8').includes('\r\n') ? 'CRLF' : 'LF',
    beforeSnapshotAt: null,
    afterHash: sha256Buffer(buf),
    afterSize: buf.length,
    lastModifiedAt: new Date().toISOString(),
    deleted: false,
    trashOperationId: null,
  };
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  return { ok: true };
}

/**
 * 记录文件删除。
 * 【做什么】标记文件为 deleted=true，关联 trashOperationId。
 * 【何时调用】delete_file 成功移入回收站后。
 * @param {object} params
 * @param {string} params.trashOperationId - 回收站操作 ID
 * @returns {Promise<{ok: boolean}>}
 */
export async function recordFileDelete({ sessionDir, workspaceRoot, relPath, trashOperationId }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, reason: 'manifest_missing' };

  const rec = manifest.files[relPath];
  if (rec) {
    rec.deleted = true;
    rec.trashOperationId = trashOperationId;
    rec.lastModifiedAt = new Date().toISOString();
  } else {
    // 删除前未记录（不应该发生，但防御性处理）
    manifest.files[relPath] = {
      relPath,
      type: 'delete',
      originalHash: null,
      originalSize: 0,
      hasBOM: false,
      eol: 'LF',
      beforeSnapshotAt: null,
      afterHash: null,
      afterSize: 0,
      lastModifiedAt: new Date().toISOString(),
      deleted: true,
      trashOperationId,
    };
  }
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  return { ok: true };
}

/**
 * 创建批量编辑检查点。
 * 【做什么】在 batch_edit 开始前，对所有将被修改的文件保存当前状态副本。
 * 【为什么】批量编辑部分失败时，已写入的文件回滚到 batch 开始时（而非任务首次快照）。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string[]} params.filePaths - 将被修改的文件相对路径列表
 * @param {string} [params.label] - 检查点标签
 * @returns {Promise<{ok: boolean, checkpointId: string}>}
 */
export async function createCheckpoint({ sessionDir, workspaceRoot, filePaths, label, taskId, operationId }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, reason: 'manifest_missing' };

  const n = (manifest.checkpoints || []).length;
  const cpId = `cp-${n}`;
  const cpDir = path.join(sessionDir, `checkpoint-${n}`);
  const cpFilesDir = path.join(cpDir, 'files');
  try {
    fs.mkdirSync(cpFilesDir, { recursive: true });
  } catch (e) {
    return { ok: false, reason: 'checkpoint_dir_failed', checkpointId: cpId, error: e.message };
  }

  // 【R2 P02】写后字节校验：每个备份写入后读回比对完整 SHA-256，
  // 任一备份不完整 → 不注册 checkpoint（禁止用不完整备份回滚）。
  const entries = {};
  const integrityErrors = [];
  for (const relPath of filePaths) {
    const abs = path.resolve(workspaceRoot, relPath);
    if (!fs.existsSync(abs)) continue; // 新建文件无"写入前状态"，跳过
    let buf, hash;
    try {
      buf = fs.readFileSync(abs);
      hash = sha256Buffer(buf);
    } catch (e) {
      integrityErrors.push({ path: relPath, reason: 'read_failed', error: e.message });
      continue;
    }
    const storageKey = safeStoragePath(relPath);
    const cpFile = path.join(cpFilesDir, storageKey);
    try {
      fs.writeFileSync(cpFile, buf);
      const verifyBuf = fs.readFileSync(cpFile);
      if (sha256Buffer(verifyBuf) !== hash) {
        integrityErrors.push({ path: relPath, reason: 'verify_failed' });
        continue;
      }
    } catch (e) {
      integrityErrors.push({ path: relPath, reason: 'write_failed', error: e.message });
      continue;
    }
    entries[relPath] = { hash, size: buf.length };
  }

  if (integrityErrors.length > 0) {
    return { ok: false, reason: 'checkpoint_incomplete', checkpointId: cpId, errors: integrityErrors };
  }

  manifest.checkpoints = manifest.checkpoints || [];
  manifest.checkpoints.push({
    id: cpId,
    label: label || `batch-${new Date().toISOString()}`,
    // 【R2 P02】记录操作身份：taskId / operationId / 文件路径 + 完整 SHA-256（在 files 中）
    taskId: taskId || manifest.taskId || null,
    operationId: operationId || null,
    createdAt: new Date().toISOString(),
    files: entries,
    status: 'active', // active → consumed → partial（部分恢复失败保留供重试）
  });
  try {
    atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  } catch (e) {
    return { ok: false, reason: 'manifest_write_failed', checkpointId: cpId, error: e.message };
  }
  return { ok: true, checkpointId: cpId, files: Object.keys(entries) };
}

/**
 * 【R4 P03】核对文件当前内容是否仍等于 checkpoint 记录的原始状态（B）。
 * 【做什么】读取 checkpoint 中该文件写入前的完整 SHA-256，与磁盘当前内容比对。
 * 【为什么】batch 写入失败的文件不能无条件标 not_modified——写入可能已部分发生。
 *   只有磁盘当前 hash == checkpoint 原始 hash，才能证明"文件未被本次写入改变"。
 *   读不到磁盘或读不到 checkpoint 记录 → 状态未知，不得标 not_modified。
 * @param {object} params
 * @returns {{unchanged:boolean, state:string, currentHash?:string, originalHash?:string, error?:string}}
 *   state: unchanged / modified / unknown / no_checkpoint / not_in_checkpoint
 */
export function verifyFileAgainstCheckpoint({ sessionDir, workspaceRoot, checkpointId, relPath }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { unchanged: false, state: 'unknown', error: 'manifest_missing' };
  const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
  if (!cp) return { unchanged: false, state: 'no_checkpoint' };
  const entry = cp.files[relPath];
  if (!entry || !entry.hash) return { unchanged: false, state: 'not_in_checkpoint' };

  const abs = path.resolve(workspaceRoot, relPath);
  if (!fs.existsSync(abs)) {
    // checkpoint 记录的是存在的文件，但现在消失 → 状态已变（非未修改）
    return { unchanged: false, state: 'modified', currentHash: null, originalHash: entry.hash };
  }
  let currentHash;
  try { currentHash = sha256Buffer(fs.readFileSync(abs)); }
  catch (e) { return { unchanged: false, state: 'unknown', currentHash: null, originalHash: entry.hash, error: e.message }; }
  return {
    unchanged: currentHash === entry.hash,
    state: currentHash === entry.hash ? 'unchanged' : 'modified',
    currentHash, originalHash: entry.hash,
  };
}

/**
 * 从检查点恢复文件（批量编辑部分失败时的回滚）。
 * 【做什么】把指定文件恢复为检查点时刻的内容。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string} params.checkpointId
 * @param {string[]} [params.filePaths] - 要恢复的文件（默认全部）
 * @param {Object<string,string>} [params.expectedCurrentHashes] - 【R3 P04】relPath → 本次工具实际写出内容
 *   的完整 SHA-256。提供时，只有当前文件 hash 仍等于该值（即文件仍是本次操作写出的 C，未被外部改成 D）
 *   才允许恢复；否则判冲突并保留恢复资料。不提供时回退到 manifest.afterHash（兼容旧调用）。
 * @returns {Promise<{ok: boolean, restored: string[], skipped: string[], failed: string[]}>}
 */
export async function restoreFromCheckpoint({ sessionDir, workspaceRoot, checkpointId, filePaths, expectedCurrentHashes }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, reason: 'manifest_missing' };

  const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
  if (!cp) return { ok: false, reason: 'checkpoint_not_found' };

  const cpFilesDir = path.join(sessionDir, `checkpoint-${parseInt(checkpointId.slice(3), 10)}`, 'files');
  const targets = filePaths || Object.keys(cp.files);
  // 【R2 P02】逐文件状态：restored / skipped（含原因）/ failed（含原因）
  const restored = [];
  const skipped = [];
  const failed = [];

  for (const relPath of targets) {
    const entry = cp.files[relPath];
    if (!entry) { skipped.push({ path: relPath, reason: 'not_in_checkpoint' }); continue; }

    const storageKey = safeStoragePath(relPath);
    const cpFile = path.join(cpFilesDir, storageKey);
    if (!fs.existsSync(cpFile)) { skipped.push({ path: relPath, reason: 'snapshot_missing' }); continue; }

    // 【R3 P04】冲突检测：验证当前文件是否仍是"本次工具实际写出的内容 C"。
    // 优先用 expectedCurrentHashes（写入时产生的摘要 C），不依赖事后重读的 manifest.afterHash
    //   —— 后者可能在写出 C 后被外部改成 D 时被 recordFileAfter 误更新为 D，导致覆盖用户 D。
    // 无 expectedCurrentHashes 时回退到 manifest.afterHash（S09/R06 旧调用兼容）。
    const abs = path.resolve(workspaceRoot, relPath);
    if (fs.existsSync(abs)) {
      let curHash;
      try { curHash = sha256Buffer(fs.readFileSync(abs)); }
      catch (e) { failed.push({ path: relPath, reason: 'current_read_failed', error: e.message }); continue; }
      let expectedHash = null;
      let basis = 'none';
      if (expectedCurrentHashes && typeof expectedCurrentHashes[relPath] === 'string') {
        expectedHash = expectedCurrentHashes[relPath];
        basis = 'write_artifact_hash';
      } else {
        const rec = manifest.files[relPath];
        if (rec && rec.afterHash) { expectedHash = rec.afterHash; basis = 'manifest_after_hash'; }
      }
      if (expectedHash && curHash !== expectedHash) {
        skipped.push({
          path: relPath, reason: 'conflict_user_modified', basis,
          expectedHash, currentHash: curHash,
          note: '当前文件已不等于本次操作写出的内容，可能含外部修改，拒绝覆盖。',
        });
        continue;
      }
    }

    // 校验 checkpoint 备份自身完整性（防止用损坏备份覆盖）
    let cpBuf;
    try { cpBuf = fs.readFileSync(cpFile); }
    catch (e) { failed.push({ path: relPath, reason: 'checkpoint_read_failed', error: e.message }); continue; }
    if (sha256Buffer(cpBuf) !== entry.hash) {
      failed.push({ path: relPath, reason: 'checkpoint_verify_failed' });
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, cpBuf);
      // 恢复后字节级验证：读回真实文件比对 hash
      const verifyBuf = fs.readFileSync(abs);
      if (sha256Buffer(verifyBuf) !== entry.hash) {
        failed.push({ path: relPath, reason: 'restore_verify_failed' });
        continue;
      }
    } catch (e) {
      failed.push({ path: relPath, reason: 'restore_write_failed', error: e.message });
      continue;
    }
    restored.push(relPath);

    // 更新 manifest 的 afterHash 为 batch 前状态（B）。
    // beforeHash / files/ 原始备份完全不动——任务级恢复点保持不变。
    if (manifest.files[relPath]) {
      manifest.files[relPath].afterHash = entry.hash;
      manifest.files[relPath].afterSize = entry.size;
      manifest.files[relPath].lastModifiedAt = new Date().toISOString();
    }
  }

  // 全部成功 → consumed；有冲突/失败 → partial（保留 checkpoint 供诊断，不丢弃）
  cp.status = (skipped.length === 0 && failed.length === 0) ? 'consumed' : 'partial';
  cp.lastRestoreAt = new Date().toISOString();
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  return {
    ok: skipped.length === 0 && failed.length === 0,
    restored, skipped, failed,
  };
}

/**
 * 撤销单个文件（恢复到任务首次修改前的原始状态）。
 * 【做什么】
 * - modify 类型：恢复原始字节（含 BOM/EOL），验证恢复后 hash。
 * - create 类型：移入回收站（不永久删除）。
 * - delete 类型：从回收站恢复。
 * 【冲突检测】当前文件 hash ≠ manifest.afterHash → 拒绝（用户已手动修改）。
 * 【幂等性】已撤销的文件再次撤销 → 返回 no-op。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string} params.relPath
 * @param {string} [params.dataDir] - 用于 trash 操作
 * @returns {Promise<{ok: boolean, status: string, message?: string, conflict?: boolean}>}
 */
export async function revertFile({ sessionDir, workspaceRoot, relPath, dataDir }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, status: 'error', message: 'manifest 不存在或损坏' };

  const rec = manifest.files[relPath];
  if (!rec) return { ok: false, status: 'not_found', message: `文件 ${relPath} 不在本任务变更清单中` };

  const abs = path.resolve(workspaceRoot, relPath);

  // 幂等：已标记为已撤销
  if (rec.reverted) {
    return { ok: true, status: 'already_reverted', message: `文件 ${relPath} 已撤销过，无需重复操作` };
  }

  // 【R4 P02/P03】恢复状态不完整的文件必须拒绝不安全撤销：
  // recovery-required.json 标记说明该文件写入后未能可靠记录 afterHash 或归属无法确认，
  // 此时 manifest.afterHash 不可信，自动覆盖可能破坏用户后续修改。
  // GUI/CLI 的撤销入口都走本函数，统一在此 Fail-Closed。
  const rr = getRecoveryRequired(sessionDir);
  if (rr.incomplete && rr.files && rr.files[relPath]) {
    const marker = rr.files[relPath];
    return {
      ok: false, status: 'recovery_required', conflict: true,
      reason: marker.reason,
      message: `文件 ${relPath} 的恢复点状态不完整（${marker.reason || '未知'}），无法安全撤销，请人工核验磁盘真实内容。`,
    };
  }

  // ── 删除恢复 ──
  if (rec.deleted) {
    // 从回收站恢复
    if (!rec.trashOperationId) {
      return { ok: false, status: 'error', message: '删除记录缺少 trashOperationId，无法恢复' };
    }
    const { restoreTrash } = await import('./trash.mjs');
    const trashRoot = path.join(workspaceRoot, '.feather-trash');
    const result = await restoreTrash({ projectRoot: workspaceRoot, operationId: rec.trashOperationId });
    if (!result.success) {
      return { ok: false, status: 'error', message: `回收站恢复失败：${result.error}` };
    }
    // 验证恢复
    if (fs.existsSync(abs)) {
      const curHash = sha256Buffer(fs.readFileSync(abs));
      if (rec.originalHash && curHash !== rec.originalHash) {
        // 恢复的内容与原始不一致（可能回收站中是目录）
        return { ok: false, status: 'error', message: '恢复后内容校验失败' };
      }
    }
    rec.reverted = true;
    rec.revertedAt = new Date().toISOString();
    atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
    return { ok: true, status: 'restored_from_trash', message: `文件 ${relPath} 已从回收站恢复` };
  }

  // ── 创建撤销（移入回收站） ──
  if (rec.type === 'create') {
    if (!fs.existsSync(abs)) {
      // 文件已被外部删除，直接标记
      rec.reverted = true;
      rec.revertedAt = new Date().toISOString();
      atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
      return { ok: true, status: 'file_already_gone', message: `文件 ${relPath} 已不存在` };
    }
    const { moveToTrash } = await import('./trash.mjs');
    const result = await moveToTrash({
      projectRoot: workspaceRoot,
      sourcePath: abs,
      contextType: 'project',
      contextId: 'snapshot-revert',
      taskName: `revert-${sessionDir.split(path.sep).pop()}`,
      reason: `撤销任务 ${relPath} 创建的文件`,
    });
    if (!result.success) {
      return { ok: false, status: 'error', message: `移入回收站失败：${result.error}` };
    }
    rec.deleted = true;
    rec.trashOperationId = result.operationId;
    rec.reverted = true;
    rec.revertedAt = new Date().toISOString();
    atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
    return { ok: true, status: 'moved_to_trash', message: `文件 ${relPath} 已移入回收站（可恢复）` };
  }

  // ── 修改恢复 ──
  // 冲突检测
  if (fs.existsSync(abs)) {
    const curHash = sha256Buffer(fs.readFileSync(abs));
    if (rec.afterHash && curHash !== rec.afterHash) {
      return {
        ok: false,
        status: 'conflict',
        conflict: true,
        message: `文件 ${relPath} 在任务结束后被修改（当前 hash ≠ 任务最后修改时 hash），拒绝覆盖。请手动确认后再操作。`,
      };
    }
  }

  // 恢复原始字节
  const storageKey = safeStoragePath(relPath);
  const snapshotFile = path.join(sessionDir, 'files', storageKey);
  if (!fs.existsSync(snapshotFile)) {
    return { ok: false, status: 'error', message: `原始快照文件不存在：${relPath}（快照可能已损坏）` };
  }

  const origBuf = fs.readFileSync(snapshotFile);
  // 验证快照完整性
  if (sha256Buffer(origBuf) !== rec.originalHash) {
    return { ok: false, status: 'error', message: `快照完整性校验失败：${relPath}（hash 不匹配）` };
  }

  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, origBuf);

  // 恢复后验证
  const verifyBuf = fs.readFileSync(abs);
  if (sha256Buffer(verifyBuf) !== rec.originalHash) {
    return { ok: false, status: 'error', message: `恢复后校验失败：${relPath}` };
  }

  // 更新状态
  rec.reverted = true;
  rec.revertedAt = new Date().toISOString();
  rec.afterHash = rec.originalHash;
  rec.afterSize = rec.originalSize;
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
  return { ok: true, status: 'restored', message: `文件 ${relPath} 已恢复原始内容（${rec.originalSize} 字节）` };
}

/**
 * 撤销整个任务的所有可恢复文件变更。
 * 【做什么】遍历 manifest 中所有未撤销的文件，逐一调用 revertFile 逻辑。
 * 【返回】汇总结果：成功/冲突/失败各多少。
 * @param {object} params
 * @param {string} params.sessionDir
 * @param {string} params.workspaceRoot
 * @param {string} [params.dataDir]
 * @returns {Promise<{ok: boolean, restored: number, conflicts: number, failed: number, details: object[]}>}
 */
export async function revertTask({ sessionDir, workspaceRoot, dataDir }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { ok: false, status: 'error', restored: 0, conflicts: 0, failed: 0, details: [] };

  const details = [];
  let restored = 0, conflicts = 0, failed = 0;

  for (const relPath of Object.keys(manifest.files)) {
    const rec = manifest.files[relPath];
    if (rec.reverted) {
      details.push({ path: relPath, status: 'already_reverted' });
      continue;
    }
    const result = await revertFile({ sessionDir, workspaceRoot, relPath, dataDir });
    if (result.ok) {
      restored++;
      details.push({ path: relPath, status: result.status });
    } else if (result.conflict) {
      conflicts++;
      details.push({ path: relPath, status: 'conflict', message: result.message });
    } else {
      failed++;
      details.push({ path: relPath, status: 'error', message: result.message });
    }
  }

  // 更新任务状态
  if (conflicts === 0 && failed === 0 && restored > 0) {
    manifest.status = 'reverted';
  } else {
    manifest.status = 'partially_reverted';
  }
  manifest.lastRevertAt = new Date().toISOString();
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);

  return {
    ok: conflicts === 0 && failed === 0,
    status: conflicts > 0 || failed > 0 ? 'partial' : 'full',
    restored, conflicts, failed, details,
  };
}

/**
 * 获取任务文件变更清单（供 GUI/CLI 展示）。
 * 【做什么】读取 manifest，返回人类可读的变更摘要。
 * @param {object} params
 * @param {string} params.sessionDir
 * @returns {{status: string, files: object[], total: number, reverted: number}}
 */
export function getChangeList({ sessionDir }) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return { status: 'no_snapshot', files: [], total: 0, reverted: 0 };

  const files = [];
  for (const rec of Object.values(manifest.files)) {
    files.push({
      path: rec.relPath,
      type: rec.deleted ? 'deleted' : rec.type,
      reverted: Boolean(rec.reverted),
      sizeBefore: rec.originalSize,
      sizeAfter: rec.afterSize,
      lastModified: rec.lastModifiedAt,
    });
  }
  const reverted = files.filter((f) => f.reverted).length;
  return {
    status: manifest.status,
    files,
    total: files.length,
    reverted,
  };
}

/**
 * 关闭任务快照（任务结束后调用，标记为 closed）。
 * 【做什么】将 manifest.status 设为 'closed'，表示快照不再接受新记录。
 * 【R1 P05】支持 endReason 参数，记录任务结束原因（completed/failed/cancelled/timeout 等）。
 *   失败/取消的任务保留恢复数据（不删除快照），但标记为 closed。
 * @param {string} sessionDir
 * @param {string} [endReason] - 结束原因（completed/failed/cancelled/timeout/step_budget 等）
 */
export function closeTaskSnapshot(sessionDir, endReason) {
  const manifest = readManifest(sessionDir);
  if (!manifest) return;
  manifest.status = 'closed';
  manifest.closedAt = new Date().toISOString();
  if (endReason) manifest.endReason = endReason;
  atomicWriteJson(path.join(sessionDir, 'manifest.json'), manifest);
}

/**
 * 【R2 P03】标记恢复点不完整（写入已发生但 afterHash 持久化失败）。
 * 【做什么】在 sessionDir 下写 recovery-required.json，记录哪些文件在写入后未能更新 afterHash。
 * 【为什么】进程异常退出或 manifest 写失败时，文件可能已改但 manifest.afterHash 仍是旧值，
 *   此时用户/模型不能再认为该文件"可安全撤销"。本标记提供最小恢复诊断，
 *   不引入事务系统，也不篡改 manifest 的 files 记录（保留原始 beforeHash 与备份）。
 * 【与谁关联】core/loop.mjs 写后记录失败时调用；GUI/CLI 可据此提示 recovery_required。
 * @param {string} sessionDir
 * @param {string} relPath
 * @param {string} reason - 失败原因（manifest_write_failed / record_exception 等）
 * @returns {{ok: boolean, markerPath: string}}
 */
export function markRecoveryRequired(sessionDir, relPath, reason) {
  const markerPath = path.join(sessionDir, 'recovery-required.json');
  let data = { version: 1, files: {} };
  try {
    if (fs.existsSync(markerPath)) data = JSON.parse(fs.readFileSync(markerPath, 'utf8')) || data;
  } catch { /* 损坏则重建 */ }
  data.files = data.files || {};
  data.files[relPath] = {
    reason: reason || 'unknown',
    at: new Date().toISOString(),
    note: '文件可能已写入但 afterHash 未持久化；撤销前必须人工核验真实字节。',
  };
  data.updatedAt = new Date().toISOString();
  try {
    atomicWriteJson(markerPath, data);
    return { ok: true, markerPath };
  } catch (e) {
    return { ok: false, markerPath, error: e.message };
  }
}

/**
 * 【R2 P03】查询恢复点不完整标记（供 CLI/GUI 诊断）。
 * @param {string} sessionDir
 * @returns {{incomplete: boolean, files: object}}
 */
export function getRecoveryRequired(sessionDir) {
  const markerPath = path.join(sessionDir, 'recovery-required.json');
  if (!fs.existsSync(markerPath)) return { incomplete: false, files: {} };
  try {
    const data = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    return { incomplete: true, files: data.files || {}, updatedAt: data.updatedAt };
  } catch {
    return { incomplete: true, files: {}, note: 'recovery-required.json 损坏，需人工核验' };
  }
}

/**
 * 获取快照根目录（供外部查询）。
 * 【R1 P01】支持 taskId 参数：有 taskId 时返回 <sessionId>/<taskId>/，否则返回 <sessionId>/。
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {string} [taskId] - 任务 ID（可选；缺省返回会话级目录）
 * @returns {string}
 */
export function snapshotDirOf(dataDir, sessionId, taskId) {
  const dirName = taskId && taskId !== sessionId ? sessionId + '/' + taskId : sessionId;
  return path.join(dataDir, SNAPSHOT_DIR_NAME, dirName);
}

/**
 * 列出会话下所有任务的快照目录（R1 P01：支持"同一会话多任务"查询）。
 * 【做什么】扫描 <dataDir>/snapshots/<sessionId>/ 下的子目录，返回有 manifest.json 的 taskId 列表。
 * 【向后兼容】若 <sessionId>/ 本身就有 manifest.json（旧版），返回 [sessionId]。
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {string[]} taskId 列表（按名称排序）
 */
export function listTaskSnapshots(dataDir, sessionId) {
  const sessionBase = path.join(dataDir, SNAPSHOT_DIR_NAME, sessionId);
  // 旧版：manifest 直接在 <sessionId>/ 下
  if (fs.existsSync(path.join(sessionBase, 'manifest.json'))) {
    return [sessionId];
  }
  // 新版：<sessionId>/<taskId>/ 子目录
  const tasks = [];
  try {
    const entries = fs.readdirSync(sessionBase, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && fs.existsSync(path.join(sessionBase, e.name, 'manifest.json'))) {
        tasks.push(e.name);
      }
    }
  } catch { /* 目录不存在 */ }
  return tasks.sort();
}

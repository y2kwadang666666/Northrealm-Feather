// Trash/recycle bin: safe file deletion with recovery capability and Git proxy support.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

const TRASH_DIR_NAME = '.feather-trash';

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function atomicWriteFile(targetPath, content) {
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
    fs.writeFileSync(targetPath, content);
  }
}

async function verifyDirectoryCopy(srcDir, destDir) {
  const srcFiles = [];
  const walk = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(base, full);
      if (e.isDirectory()) {
        walk(full, base);
      } else if (e.isFile()) {
        srcFiles.push({ rel, size: fs.statSync(full).size, sha256: sha256File(full) });
      }
    }
  };
  walk(srcDir, srcDir);

  const resolved = await Promise.all(srcFiles.map(async (f) => ({ ...f, sha256: await f.sha256 })));

  for (const src of resolved) {
    const destFile = path.join(destDir, src.rel);
    if (!fs.existsSync(destFile)) {
      return { ok: false, mismatch: `目标缺失文件：${src.rel}`, filesChecked: 0 };
    }
    const destSize = fs.statSync(destFile).size;
    if (destSize !== src.size) {
      return { ok: false, mismatch: `大小不一致：${src.rel} 源 ${src.size}B ≠ 目标 ${destSize}B`, filesChecked: 0 };
    }
    const destHash = await sha256File(destFile);
    if (destHash !== src.sha256) {
      return { ok: false, mismatch: `内容不一致：${src.rel} SHA-256 不匹配`, filesChecked: 0 };
    }
  }
  return { ok: true, filesChecked: resolved.length };
}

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

function ensureTrashRoot(projectRoot) {
  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  fs.mkdirSync(trashRoot, { recursive: true });
  return trashRoot;
}

function setupGitExclude(projectRoot) {
  const gitPath = path.join(projectRoot, '.git');
  if (!fs.existsSync(gitPath)) return;

  let realGitDir;
  const stat = fs.statSync(gitPath);
  if (stat.isDirectory()) {
    realGitDir = gitPath;
  } else {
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

function resolveTrashDir(projectRoot, contextType, contextId, operationId) {
  const trashRoot = ensureTrashRoot(projectRoot);
  const categoryDir = contextType === 'project' ? 'projects' : 'conversations';
  return path.join(trashRoot, categoryDir, contextId, operationId);
}

function validatePath(candidate, allowedRoot) {
  const realRoot = fs.realpathSync(allowedRoot);
  const realCandidate = path.resolve(candidate);
  if (!realCandidate.startsWith(realRoot + path.sep) && realCandidate !== realRoot) {
    return { ok: false, reason: `路径逃逸：${candidate} 不在 ${allowedRoot} 内` };
  }
  return { ok: true };
}

function collectFiles(dir, baseDir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(baseDir, full);
    if (e.isDirectory()) {
      results.push(...collectFiles(full, baseDir));
    } else if (e.isFile()) {
      let size = 0;
      try { size = fs.statSync(full).size; } catch { /* 忽略 */ }
      results.push({ relPath: rel, size, type: 'file' });
    }
  }
  return results;
}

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
      const srcSize = fs.statSync(s).size;
      const destSize = fs.statSync(d).size;
      if (srcSize !== destSize) {
        throw new Error(`复制校验失败：${e.name} 源 ${srcSize}B ≠ 目标 ${destSize}B`);
      }
    }
  }
}

export async function moveToTrash(params) {
  const {
    projectRoot,
    sourcePath,
    contextType = 'project',
    contextId = 'default',
    taskName = '',
    reason = '',
  } = params;

  const absSource = path.resolve(sourcePath);
  const realRoot = fs.realpathSync(projectRoot);

  if (!absSource.startsWith(realRoot + path.sep) && absSource !== realRoot) {
    return {
      success: false,
      error: `拒绝：源路径 ${absSource} 不在项目根 ${realRoot} 内`,
      sourcePreserved: true,
    };
  }

  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  if (absSource.startsWith(trashRoot + path.sep) || absSource === trashRoot) {
    return {
      success: false,
      error: `拒绝：不允许删除回收站目录 ${TRASH_DIR_NAME}`,
      sourcePreserved: true,
    };
  }

  if (!fs.existsSync(absSource)) {
    return {
      success: false,
      error: `源路径不存在：${absSource}`,
      sourcePreserved: true,
    };
  }

  setupGitExclude(projectRoot);

  const operationId = generateOperationId();
  const trashDir = resolveTrashDir(projectRoot, contextType, contextId, operationId);
  const filesDir = path.join(trashDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const metaFile = path.join(trashDir, 'metadata.json');

  const sourceStat = fs.statSync(absSource);
  const isDir = sourceStat.isDirectory();
  const fileName = path.basename(absSource);
  const destPath = path.join(filesDir, fileName);

  if (fs.existsSync(destPath)) {
    const uniqueName = `${fileName}-${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(destPath, path.join(filesDir, uniqueName));
  }

  const preMetadata = {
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
    moveMethod: null,
    totalBytes: 0,
    files: [],
    status: 'MOVING',
  };
  let preMetaWriteFailed = false;
  try {
    atomicWriteFile(metaFile, JSON.stringify(preMetadata, null, 2));
  } catch {
    preMetaWriteFailed = true;
  }

  let moveMethod = 'rename';
  let sourceRemoved = true;
  try {
    fs.renameSync(absSource, destPath);
  } catch (renameErr) {
    moveMethod = 'copy+unlink';
    let copyOk = false;
    try {
      if (isDir) {
        recursiveCopy(absSource, destPath);
        copyOk = true;
      } else {
        fs.copyFileSync(absSource, destPath);
        copyOk = true;
      }
    } catch (copyErr) {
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

    if (copyOk) {
      try {
        if (isDir) {
          const verify = await verifyDirectoryCopy(absSource, destPath);
          if (!verify.ok) {
            throw new Error(`目录校验失败：${verify.mismatch}`);
          }
        } else {
          const srcHash = await sha256File(absSource);
          const destHash = await sha256File(destPath);
          if (srcHash !== destHash) {
            throw new Error(`内容校验失败：${fileName} SHA-256 不匹配`);
          }
        }
      } catch (verifyErr) {
        try {
          if (fs.existsSync(destPath)) fs.rmSync(destPath, { recursive: true, force: true });
          fs.rmSync(trashDir, { recursive: true, force: true });
        } catch { /* 清理失败不影响报告 */ }
        return {
          success: false,
          error: `移动失败（校验阶段）：${renameErr.message} → ${verifyErr.message}`,
          sourcePreserved: true,
        };
      }
    }

    try {
      if (isDir) {
        fs.rmSync(absSource, { recursive: true, force: true });
      } else {
        fs.unlinkSync(absSource);
      }
    } catch {
      sourceRemoved = false;
    }
  }

  let files = [];
  let totalBytes = 0;
  try {
    if (isDir) {
      files = collectFiles(destPath, destPath);
    } else {
      const size = fs.statSync(destPath).size;
      files = [{ relPath: fileName, size, type: 'file' }];
      totalBytes = size;
    }
    totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  } catch { /* 收集失败不影响主流程 */ }

  const finalMetadata = {
    ...preMetadata,
    moveMethod,
    totalBytes,
    files,
    status: 'STORED',
  };
  let metaWriteFailed = false;
  try {
    atomicWriteFile(metaFile, JSON.stringify(finalMetadata, null, 2));
  } catch {
    metaWriteFailed = true;
  }

  return {
    success: true,
    message: (metaWriteFailed ? '⚠️ 元数据更新失败（预写元数据已存在），' : '') + (sourceRemoved ? '' : '⚠️ 源文件删除失败，') +
      `已移入回收站：${fileName}（${files.length} 个文件，${totalBytes} 字节）`,
    operationId,
    trashPath: destPath,
    filesMoved: files.length,
    totalBytes,
    sourcePreserved: !sourceRemoved,
  };
}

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
          let displayStatus = meta.status;
          if (meta.status === 'MOVING') {
            const filesDir = path.join(catDir, ctxDir.name, op.name, 'files');
            const hasFiles = fs.existsSync(filesDir) &&
              fs.readdirSync(filesDir, { recursive: true }).length > 0;
            if (hasFiles) {
              displayStatus = 'STORED (incomplete metadata)';
            }
          }
          entries.push({
            operationId: meta.operationId,
            contextType: meta.contextType,
            contextId: meta.contextId,
            deletedAt: meta.deletedAt,
            sourcePath: meta.sourcePath,
            isDirectory: meta.isDirectory,
            totalBytes: meta.totalBytes || 0,
            filesCount: meta.files?.length ?? 0,
            status: displayStatus,
          });
        } catch { /* 元数据损坏，跳过 */ }
      }
    }
  }

  entries.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));
  const totalBytes = entries.reduce((s, e) => s + e.totalBytes, 0);
  const filesCount = entries.reduce((s, e) => s + e.filesCount, 0);
  return { success: true, entries, totalBytes, filesCount };
}

export async function restoreTrash(params) {
  const { projectRoot, operationId, restoreTo } = params;

  const trashRoot = path.join(projectRoot, TRASH_DIR_NAME);
  if (!fs.existsSync(trashRoot)) {
    return { success: false, error: '回收站不存在或为空' };
  }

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

  const targetPath = restoreTo
    ? path.resolve(restoreTo)
    : meta.sourcePath;

  const realRoot = fs.realpathSync(projectRoot);
  if (!targetPath.startsWith(realRoot + path.sep) && targetPath !== realRoot) {
    return {
      success: false,
      error: `拒绝：恢复目标 ${targetPath} 不在项目根内`,
    };
  }

  const trashRootPath = path.join(projectRoot, TRASH_DIR_NAME);
  if (targetPath.startsWith(trashRootPath + path.sep) || targetPath === trashRootPath) {
    return {
      success: false,
      error: '拒绝：不能恢复到回收站目录内部',
    };
  }

  if (fs.existsSync(targetPath)) {
    return {
      success: false,
      conflict: true,
      error: `恢复目标已存在：${targetPath}。拒绝覆盖。请用 restoreTo 指定其他路径。`,
    };
  }

  try {
    const targetDir = path.dirname(targetPath);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.renameSync(actualTrashPath, targetPath);
  } catch (e) {
    try {
      const isDir = fs.statSync(actualTrashPath).isDirectory();
      if (isDir) {
        recursiveCopy(actualTrashPath, targetPath);
        const verify = await verifyDirectoryCopy(actualTrashPath, targetPath);
        if (!verify.ok) {
          try { fs.rmSync(targetPath, { recursive: true, force: true }); } catch { /* 忽略 */ }
          throw new Error(`恢复校验失败：${verify.mismatch}。回收站文件已保留。`);
        }
      } else {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(actualTrashPath, targetPath);
        const srcHash = await sha256File(actualTrashPath);
        const destHash = await sha256File(targetPath);
        if (srcHash !== destHash) {
          try { fs.unlinkSync(targetPath); } catch { /* 忽略 */ }
          throw new Error(`恢复校验失败：SHA-256 不匹配。回收站文件已保留。`);
        }
      }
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

  meta.status = 'restored';
  meta.restoredAt = new Date().toISOString();
  meta.restoredTo = targetPath;
  try {
    atomicWriteFile(metaFile, JSON.stringify(meta, null, 2));
  } catch { /* 元数据更新失败不影响主流程（文件已恢复成功） */ }

  return {
    success: true,
    message: `已恢复：${path.basename(targetPath)}（${meta.files?.length ?? 0} 个文件）`,
    restoredPath: targetPath,
    filesRestored: meta.files?.length ?? 0,
  };
}

export function getTrashDirName() {
  return TRASH_DIR_NAME;
}

export function ensureGitExclude(projectRoot) {
  setupGitExclude(projectRoot);
}

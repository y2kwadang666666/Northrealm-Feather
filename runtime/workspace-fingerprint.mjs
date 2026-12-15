// Workspace fingerprinting: hashes workspace file state for change detection and integrity verification.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SRC_DIRS = ['src', 'lib', 'test', 'tests', 'app', 'pkg', 'cmd', 'core', 'public', 'tools'];

export const SRC_EXTS = new Set([
  '.mjs', '.js', '.cjs', '.ts', '.json', '.md',
  '.txt', '.html', '.css', '.yml', '.yaml',
]);

export const RUNTIME_DIRS = new Set([
  'node_modules', '.git', 'data', '.workbuddy', 'dist', 'logs', 'sessions', 'artifacts', 'tmp',
]);

const MAX_DEPTH = 3;
const MAX_FILES = 400;

export function workspaceFingerprint(ws, opt = {}) {
  const root = ws?.root ?? ws;
  if (!root || typeof root !== 'string') return { hash: '', files: 0, truncated: false, dirs: [] };
  if (!fs.existsSync(root)) return { hash: '', files: 0, truncated: false, dirs: [] };

  const maxFiles = Number.isFinite(opt.maxFiles) ? opt.maxFiles : MAX_FILES;
  const maxDepth = Number.isFinite(opt.maxDepth) ? opt.maxDepth : MAX_DEPTH;

  const acc = [];
  let files = 0;
  let truncated = false;

  const collect = (dir, depth) => {
    if (truncated || depth > maxDepth) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (truncated) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (RUNTIME_DIRS.has(e.name)) continue;
        collect(full, depth + 1);
      } else if (e.isFile()) {
        if (!SRC_EXTS.has(path.extname(e.name).toLowerCase())) continue;
        if (files >= maxFiles) { truncated = true; return; }
        try {
          const buf = fs.readFileSync(full);
          acc.push(path.relative(root, full).split(path.sep).join('/')
            + ':' + crypto.createHash('md5').update(buf).digest('hex'));
          files += 1;
        } catch { /* 不可读跳过（权限/占用），不因单文件失败中断整体指纹 */ }
      }
    }
  };

  const present = SRC_DIRS.filter((d) => {
    try { return fs.statSync(path.join(root, d)).isDirectory(); } catch { return false; }
  });

  if (present.length > 0) {
    for (const d of present) collect(path.join(root, d), 0);
  } else {
    let ents = [];
    try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { /* ignore */ }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isFile() || !SRC_EXTS.has(path.extname(e.name).toLowerCase())) continue;
      if (files >= maxFiles) { truncated = true; break; }
      try {
        const buf = fs.readFileSync(path.join(root, e.name));
        acc.push(e.name + ':' + crypto.createHash('md5').update(buf).digest('hex'));
        files += 1;
      } catch { /* ignore */ }
    }
  }

  const hash = crypto.createHash('md5').update(acc.join('\n')).digest('hex');
  return { hash, files, truncated, dirs: present };
}

export function workspaceFingerprintHash(ws) {
  return workspaceFingerprint(ws).hash;
}

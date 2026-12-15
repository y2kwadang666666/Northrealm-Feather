// Internal backup utility for configuration and data.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyDir } from './lib/fsx.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const backupRoot = path.join(repoRoot, '工作用', '内部资料备份');
const dest = path.join(backupRoot, stamp);

const TEXT_EXTS = new Set(['.txt', '.md', '.json']);
const BACKUP_DIR = path.join('工作用', '内部资料备份');

function isBackupPath(p) {
  const rel = path.relative(repoRoot, p);
  return rel === BACKUP_DIR || rel.startsWith(BACKUP_DIR + path.sep);
}

function copyTextTree(srcDir, outDir) {
  let files = 0;
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, e.name);
    const o = path.join(outDir, e.name);
    if (isBackupPath(s)) continue;
    if (e.isDirectory()) {
      files += copyTextTree(s, o);
    } else if (TEXT_EXTS.has(path.extname(e.name).toLowerCase())) {
      if (fs.statSync(s).size > 5 * 1024 * 1024) continue;
      fs.mkdirSync(path.dirname(o), { recursive: true });
      fs.copyFileSync(s, o);
      files += 1;
    }
  }
  return files;
}

fs.mkdirSync(dest, { recursive: true });
let copiedFiles = 0;

const feats = path.join(repoRoot, 'docs', 'FEATURES.md');
if (fs.existsSync(feats)) {
  const o = path.join(dest, 'docs', 'FEATURES.md');
  fs.mkdirSync(path.dirname(o), { recursive: true });
  fs.copyFileSync(feats, o);
  copiedFiles += 1;
}

for (const d of ['internal', 'audits']) {
  const src = path.join(repoRoot, 'docs', d);
  if (!fs.existsSync(src)) continue;
  copyDir(src, path.join(dest, 'docs', d));
  copiedFiles += listFiles(src).length;
}

const workSrc = path.join(repoRoot, '工作用');
if (fs.existsSync(workSrc)) {
  copiedFiles += copyTextTree(workSrc, path.join(dest, '工作用'));
}

function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

const entries = [
  path.join('docs', 'FEATURES.md'),
  path.join('docs', 'internal'),
  path.join('docs', 'audits'),
  '工作用（仅 .txt/.md/.json 文本资料）',
].map((s) => `  - ${s}${fs.existsSync(path.join(repoRoot, s.replace(/（.*$/, ''))) ? '' : '  (源缺失，跳过)'}`);
const manifest = [
  `# 北境灵羽 · 内部资料本地备份`,
  `时间: ${stamp}`,
  `源仓库: ${repoRoot}`,
  `备份条目:`,
  ...entries,
  `复制文件数: ${copiedFiles}`,
  ``,
  `【边界声明】本备份仅供本地冗余，不上传任何远程仓库/网盘/公开渠道。`,
  `研发方法不公开是项目永久边界（见 docs/internal/PUBLISH-POLICY.md）。`,
].join('\n');
fs.writeFileSync(path.join(dest, 'MANIFEST.md'), manifest, 'utf8');

console.log(`内部资料备份完成 → ${dest}`);
console.log(`  复制文件 ${copiedFiles} 个；清单: MANIFEST.md`);
console.log(`  边界: 仅本地冗余，不进入公开仓库。`);

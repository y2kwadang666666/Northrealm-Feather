#!/usr/bin/env node
/**
 * 【做什么】把被 gitignore 的内部研发资料（能力台账/军规/审计/工作令）复制到本地备份目录，
 *   防止"未纳入公开仓库 = 研发约束可能丢失"。
 * 【为什么存在】NRF-WO-004 §P0.3 要求：检查被 gitignore 的内部军规、能力台账和审计文档
 *   是否具有可靠的本地保存及备份机制。此前这些资料只有单份、且 gitignore 后不在版本控制内，
 *   一旦误删即永久丢失。
 * 【如何实现】纯 Node 内置 fs 递归复制（不用 fs.cpSync：本机会让它静默杀进程，见 scripts/lib/fsx.mjs）。
 *   源 = docs/FEATURES.md + docs/internal/ + docs/audits/ + 工作用/；
 *   目标 = 工作用/内部资料备份/<YYYY-MM-DD-HHmmss>/（保留多份快照，只增不删）。
 * 【与谁关联】scripts/lib/fsx.mjs（copyDir）。备份目录位于"工作用/"下，该目录本身 gitignore，
 *   绝不进入公开仓库；也不做任何远程/网盘同步（那会违反"研发方法不公开"边界）。
 * 【不可破坏的约定】只做只读复制，从不修改源文件；备份失败必须报错而非静默跳过。
 *
 * 用法：node scripts/backup-internal.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyDir } from './lib/fsx.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const backupRoot = path.join(repoRoot, '工作用', '内部资料备份');
const dest = path.join(backupRoot, stamp);

/**
 * 要备份的相对路径（文件 + 目录），与 .gitignore 中标注"内部资料"的项一致。
 * 【注意】"工作用/"是发起人自行管理的目录，可能含大文件（模型/素材/二进制），
 *   只递归其中的文本资料（.txt/.md/.json），且必须排除"内部资料备份"自身（避免自引用膨胀）。
 */
const TEXT_EXTS = new Set(['.txt', '.md', '.json']);
const BACKUP_DIR = path.join('工作用', '内部资料备份');

function isBackupPath(p) {
  const rel = path.relative(repoRoot, p);
  return rel === BACKUP_DIR || rel.startsWith(BACKUP_DIR + path.sep);
}

/** 递归复制一个目录，但只保留文本资料；跳过备份目录自身与超大文件。 */
function copyTextTree(srcDir, outDir) {
  let files = 0;
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, e.name);
    const o = path.join(outDir, e.name);
    if (isBackupPath(s)) continue;          // 排除备份自身，杜绝自引用
    if (e.isDirectory()) {
      files += copyTextTree(s, o);
    } else if (TEXT_EXTS.has(path.extname(e.name).toLowerCase())) {
      if (fs.statSync(s).size > 5 * 1024 * 1024) continue; // 单文件 >5MB 跳过
      fs.mkdirSync(path.dirname(o), { recursive: true });
      fs.copyFileSync(s, o);
      files += 1;
    }
  }
  return files;
}

fs.mkdirSync(dest, { recursive: true });
let copiedFiles = 0;

// 1) 能力台账（单文件）
const feats = path.join(repoRoot, 'docs', 'FEATURES.md');
if (fs.existsSync(feats)) {
  const o = path.join(dest, 'docs', 'FEATURES.md');
  fs.mkdirSync(path.dirname(o), { recursive: true });
  fs.copyFileSync(feats, o);
  copiedFiles += 1;
}

// 2) 内部文档目录（全量复制，均为小文本）
for (const d of ['internal', 'audits']) {
  const src = path.join(repoRoot, 'docs', d);
  if (!fs.existsSync(src)) continue;
  copyDir(src, path.join(dest, 'docs', d));
  copiedFiles += listFiles(src).length;
}

// 3) 发起人工作用目录：仅文本资料
const workSrc = path.join(repoRoot, '工作用');
if (fs.existsSync(workSrc)) {
  copiedFiles += copyTextTree(workSrc, path.join(dest, '工作用'));
}

/** 递归列出目录下所有文件（用于计数）。 */
function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

// 写一份清单，便于人工核对"哪些内部资料被备份了"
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

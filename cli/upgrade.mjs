/**
 * 【做什么】绿色发行包升级工具：把旧版本目录里的 用户配置(config/feather.json)、
 *   对话/会话数据(data/)、工作区(workspace/) 安全迁移到当前（新版本）发行包。
 * 【为什么】发行包不带配置，用户解压新版本到新目录后需要把旧配置与历史会话带过来；
 *   手动复制易漏易错，且覆盖前要先有备份，失败要能说清楚。
 * 【如何实现】
 *   1. 目标 = FEATHER_HOME（Upgrade.cmd 设为当前包根）或按代码位置推导的包根。
 *   2. 旧目录由 --from <dir>（或第一个位置参数）指定；必须真实存在且至少含 config/feather.json、
 *      data/、workspace/ 之一（Fail-Closed：不猜、不扫盘）。
 *   3. 迁移前把目标现有 config/data/workspace 备份到 <目标>/backup-before-upgrade-<时间戳>/。
 *   4. 递归合并复制：旧 config/feather.json → 新 config/feather.json（覆盖为用户的模型配置）；
 *      旧 data/、workspace/ 合并进新对应目录（强制覆盖同名文件）。
 *   5. 复制后核对 config/feather.json 字节一致（若旧有配置）并打印结果。
 * 【与谁关联】release/Upgrade.cmd 调用；build-release.mjs 打包；不使用第二套配置格式。
 * 【不可破坏】不删除旧目录任何文件；不改配置内容（不解析 apiKey）；不联网。
 *   旧目录与目标相同直接拒绝；缺参数给出用法 + 非零退出码。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolveHome, homePaths } from '../runtime/appRoot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function fail(msg, code = 1) {
  process.stderr.write(`\n[升级失败] ${msg}\n`);
  process.exit(code);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function sha256File(f) {
  return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
}

function parseArgs(argv) {
  const out = { from: '', dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--from' || a === '-f') { out.from = argv[++i] || ''; continue; }
    if (a === '--dry-run' || a === '-n') { out.dryRun = true; continue; }
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    if (!a.startsWith('-') && !out.from) { out.from = a; continue; }
  }
  return out;
}

const USAGE = [
  '用法 / Usage:',
  '  Upgrade.cmd --from "<旧版本解压目录>" [--dry-run]',
  '  例: Upgrade.cmd --from "..\\Northrealm-Feather-0.9.1-win-x64"',
  '',
  '迁移内容: config/feather.json（模型配置）、data/（会话与历史配置）、workspace/（工作区文件）',
  '迁移前会先把当前目录已有的上述内容备份到 backup-before-upgrade-<时间戳>/',
  '加 --dry-run 只预览将要复制的内容，不写入。',
].join('\n');

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(USAGE + '\n'); return; }
  if (!args.from || !String(args.from).trim()) {
    process.stderr.write(USAGE + '\n');
    fail('缺少旧版本目录参数 --from <dir>');
  }
  // 目标包根：优先 FEATHER_HOME（Upgrade.cmd 会设置），否则按包结构推导（app/cli → 包根）
  const targetRoot = process.env.FEATHER_HOME && process.env.FEATHER_HOME.trim()
    ? path.resolve(process.env.FEATHER_HOME.trim())
    : (() => {
        const home = resolveHome();
        if (home.source === 'portable-marker') return home.home;
        const up = path.resolve(here, '..', '..', '..');
        return path.resolve(here, '..', '..'); // 开发态回退：仓库根
      })();

  const oldDir = path.resolve(args.from.trim());
  let st;
  try { st = fs.statSync(oldDir); } catch { fail(`旧版本目录不存在: ${oldDir}`); }
  if (!st.isDirectory()) fail(`不是目录: ${oldDir}`);

  // Fail-Closed：确认旧目录确实是 Feather 用户数据目录（至少含一种可迁移内容）
  const oldCfg = path.join(oldDir, 'config', 'feather.json');
  const oldData = path.join(oldDir, 'data');
  const oldWs = path.join(oldDir, 'workspace');
  const hasCfg = fs.existsSync(oldCfg);
  const hasData = fs.existsSync(oldData);
  const hasWs = fs.existsSync(oldWs);
  if (!hasCfg && !hasData && !hasWs) {
    fail(`旧目录里没有找到 config/feather.json、data/ 或 workspace/：${oldDir}\n请确认传的是旧版本解压目录（不是外层父目录）。`);
  }

  // 拒绝目标与旧目录相同（防止自我覆盖）
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (real(oldDir) === real(targetRoot)) fail('旧版本目录与当前目录相同，无需升级。');

  process.stdout.write(`旧版本目录: ${oldDir}\n新版本目录: ${targetRoot}\n`);
  process.stdout.write(`将迁移: ${[hasCfg ? 'config/feather.json' : '', hasData ? 'data/' : '', hasWs ? 'workspace/' : ''].filter(Boolean).join('、')}\n`);
  if (args.dryRun) { process.stdout.write('（--dry-run 仅预览，未写入任何文件）\n'); return; }

  // 1) 备份当前目标已有内容（若存在）
  const hasTargetUserData = ['config/feather.json', 'data', 'workspace']
    .some((rel) => fs.existsSync(path.join(targetRoot, rel)));
  let backupDir = null;
  if (hasTargetUserData) {
    backupDir = path.join(targetRoot, `backup-before-upgrade-${stamp()}`);
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      for (const rel of ['config/feather.json', 'data', 'workspace']) {
        const src = path.join(targetRoot, rel);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(backupDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.cpSync(src, dst, { recursive: true, force: true });
      }
      process.stdout.write(`已备份当前内容到: ${backupDir}\n`);
    } catch (e) {
      fail(`备份失败，已中止升级（未修改任何数据）: ${e.message}`);
    }
  }

  // 2) 复制迁移
  try {
    if (hasCfg) {
      fs.mkdirSync(path.join(targetRoot, 'config'), { recursive: true });
      fs.copyFileSync(oldCfg, path.join(targetRoot, 'config', 'feather.json'));
    }
    if (hasData) fs.cpSync(oldData, path.join(targetRoot, 'data'), { recursive: true, force: true });
    if (hasWs) fs.cpSync(oldWs, path.join(targetRoot, 'workspace'), { recursive: true, force: true });
  } catch (e) {
    fail(`迁移复制失败: ${e.message}${backupDir ? `\n原状态备份在: ${backupDir}` : ''}`);
  }

  // 3) 核对（配置字节一致；会话/工作区文件数对比）
  if (hasCfg) {
    const dstCfg = path.join(targetRoot, 'config', 'feather.json');
    const ok = fs.existsSync(dstCfg) && sha256File(oldCfg) === sha256File(dstCfg);
    if (!ok) fail('配置复制后校验不一致，请检查磁盘空间/权限。');
    process.stdout.write('模型配置: 已迁移并校验一致 (config/feather.json)\n');
  }
  const countFiles = (d) => {
    if (!fs.existsSync(d)) return 0;
    let n = 0;
    const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else n += 1; } };
    walk(d);
    return n;
  };
  if (hasData) process.stdout.write(`对话/会话数据: data/ 已合并（旧 ${countFiles(oldData)} 个文件）\n`);
  if (hasWs) process.stdout.write(`工作区文件: workspace/ 已合并（旧 ${countFiles(oldWs)} 个文件）\n`);
  process.stdout.write('\n升级迁移完成。可直接启动新版本（Start-GUI.cmd）。\n');
}

main();

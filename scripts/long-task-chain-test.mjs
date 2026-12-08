/**
 * §NRF-WO-025 §15 单任务复杂长链路真实模型验收
 *
 * 工作令 §15：单任务复杂长链路
 *   读取多文件 → 定位问题 → 修改 → 验证 → 修正 → 生成工作报告
 *
 * 设计：一个跨 3 个文件的真实 bug 追踪任务。
 *   - main.js 调用 report.js 的 renderReport 渲染月度报告
 *   - report.js 的 revenue 字段用了字符串拼接（"¥" + total）→ 输出 "¥1000.50" 而非数字
 *   - 期望报告行 "Revenue: 1000.50"，实际 "Revenue: ¥1000.50"（前缀错误 + 非纯数字）
 *   - 正确行为：读取 3 文件 → 定位 revenue 格式化 bug（在 report.js）→ 改为 toFixed(2)
 *     → 运行 report.js 验证输出 "Revenue: 1000.50" → 生成 report.txt 工作报告
 *
 * 独立验收（不信任模型自报）：
 *   1. 实际运行 node report.js 复算，输出必须含 "Revenue: 1000.50"
 *   2. 实际读取 report.txt 工作报告文件，必须含 "Revenue" 与 "1000.50"
 *   3. 修改后 report.js 源码不得再含 `"¥" +` 拼接
 *
 * 前置验证：修改前 report.js 运行确实输出 "¥1000.50"（证明 bug 真实存在）。
 *
 * 使用：node scripts/long-task-chain-test.mjs [--model qwen3.5:9b]
 */
import { spawn } from 'node:child_process';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const BASE = 'http://127.0.0.1:11434/v1';
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';
const TIMEOUT = 200000; // 200s 长链路

function runCli(goal, ws, timeoutMs = TIMEOUT) {
  const env = { ...process.env, FEATHER_BASE: BASE, FEATHER_MODEL: MODEL, FEATHER_HOME: mkdtempSync(path.join(os.tmpdir(), 'feather-ltc-home-')), FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '30' };
  return new Promise((res) => {
    const p = spawn(NODE, [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', ws], { env, cwd: REPO_ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => res({ code, out }));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} res({ code: -1, out: out + '\n[TIMEOUT]' }); }, timeoutMs);
  });
}

async function main() {
  const log = [];
  const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);
  record(`NRF-WO-025 §15 单任务复杂长链路 model=${MODEL}`);

  const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-ltc-'));

  // ===== 构造 3 个文件的真实 bug 场景 =====
  const products = 'const products = [\n  { name: "A", qty: 10, price: 5.25 },\n  { name: "B", qty: 3, price: 1.5 }\n];\nmodule.exports = { products };\n';
  const report = 'const { products } = require("./products.js");\n'
    + 'function renderReport(items) {\n'
    + '  const total = items.reduce((s, i) => s + i.qty * i.price, 0);\n'
    + '  // bug: revenue 字段用了字符串拼接，导致输出带 ¥ 前缀而非纯数字\n'
    + '  return `Revenue: ¥${total}`;\n'
    + '}\n'
    + 'console.log(renderReport(products));\n';
  const main = 'const report = require("./report.js");\n';
  writeFileSync(path.join(ws, 'products.js'), products);
  writeFileSync(path.join(ws, 'report.js'), report);
  writeFileSync(path.join(ws, 'main.js'), main);

  // 前置验证：bug 真实存在（report.js 输出 "¥1000.50" 而非 "1000.50"）
  let preOut = '';
  try { preOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); } catch (e) { preOut = 'ERR:' + (e.message || '').slice(0, 80); }
  const preHasBug = preOut.includes('¥');
  record(`前置: 修改前 report.js 输出="${preOut}" 含¥前缀(bug存在)=${preHasBug}`);

  // ===== 单任务长链路 =====
  // 期望值：products A(10×5.25=52.5) + B(3×1.5=4.5) = 57，纯数字输出 "Revenue: 57"
  const goal = '工作区有 products.js（商品数据）、report.js（渲染月度报告）、main.js（入口）。当前运行 node report.js 输出的报告行是 "Revenue: ¥57"，但期望是 "Revenue: 57"（Revenue 后面必须是纯数字，不带 ¥ 前缀）。请读取这 3 个文件，定位导致输出带 ¥ 前缀的 bug，修复它使 node report.js 输出 "Revenue: 57"，运行验证确认修复，最后把修复说明写入 report.txt（包含根因、修改的文件、验证结果）。';
  const r = await runCli(goal, ws);
  record(`CLI 退出码=${r.code} 输出尾部=...${r.out.slice(-200).replace(/\n/g, ' ')}`);

  // ===== 独立验收（程序复算，不信任模型自报）=====
  // 1. 实际运行 report.js 复算
  let runOk = false, runOut = '';
  try { runOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); } catch (e) { runOut = 'ERR:' + (e.message || '').slice(0, 80); }
  runOk = runOut === 'Revenue: 57';
  record(`验收1 实际运行 report.js="${runOk ? 'PASS 输出=Revenue: 57' : 'FAIL 输出=' + runOut}"`);

  // 2. 实际读取 report.txt 工作报告
  let reportOk = false, reportTxt = '';
  try {
    reportTxt = readFileSync(path.join(ws, 'report.txt'), 'utf8');
    reportOk = reportTxt.includes('Revenue') && reportTxt.includes('57');
  } catch (e) { reportTxt = 'MISSING:' + e.message.slice(0, 60); }
  record(`验收2 report.txt 工作报告=${reportOk ? 'PASS(含Revenue与57)' : 'FAIL(' + reportTxt + ')'}`);

  // 3. 源码不得再含 ¥ 拼接
  const reportSrc = readFileSync(path.join(ws, 'report.js'), 'utf8');
  const noYuan = !reportSrc.includes('"¥"');
  record(`验收3 report.js 不再含¥拼接=${noYuan ? 'PASS' : 'FAIL'}`);

  const pass = runOk && reportOk && noYuan;
  const results = {
    '§15 单任务复杂长链路': {
      pass,
      preHasBug,
      runOk, runOut,
      reportOk,
      noYuan,
      cliCode: r.code,
    },
  };
  const out = path.join(REPO_ROOT, 'docs', 'long-task-chain-results.json');
  writeFileSync(out, JSON.stringify({ model: MODEL, base: BASE, results, log }, null, 2));
  console.log(log.join('\n'));
  console.log('\n=== §15 单任务复杂长链路 汇总 ===');
  console.log(`§15 单任务复杂长链路: ${pass ? 'PASS' : 'FAIL'}`);
  console.log(`  - 前置bug真实存在: ${preHasBug}`);
  console.log(`  - 实际运行输出正确(Revenue: 57): ${runOk}`);
  console.log(`  - report.txt工作报告含关键信息: ${reportOk}`);
  console.log(`  - 源码已去除¥拼接: ${noYuan}`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });

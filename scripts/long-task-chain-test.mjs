/**
 * §NRF-WO-025 §15 单任务复杂长链路真实模型验收（NRF-WO-055-R1-A P1 修复版）
 *
 * 工作令 §15：单任务复杂长链路 —— 读取多文件 → 定位问题 → 修改 → 验证 → 修正 → 生成工作报告。
 *
 * 【场景】跨 3 文件的真实 bug：
 *   - report.js 用 `¥${total}` 模板拼接 → 输出 "Revenue: ¥57" 而非纯数字 "Revenue: 57"
 *   - 正确修复：读取 3 文件 → 定位 report.js → 去掉 ¥ 前缀 → 运行验证 → 写 report.txt
 *
 * 【R1-A P1 修复的缺陷】
 *   1. 原头部写 1000.50、实际用 57 —— 统一为 57（数据、注释、goal、验收条件一致）。
 *   2. 原只有固定商品数据，模型输出 "Revenue: 57" 即可硬编码通过 —— 增加隐藏多组输入
 *      （整数/小数/空集合/组合），验收器独立复算期望值，不提前提供给 Developer。
 *   3. 原 preHasBug（前置 bug 真实存在）未纳入最终 pass —— 现在纳入。
 *   4. 原 noYuan 只查 `"¥"` 字面量（漏模板字符串）—— 改为真实运行行为验证货币前缀。
 *   5. 原 report.txt 验收只查 "Revenue"+"57" 关键词 —— 现在验证文件存在、说明修改对象、
 *      记录验证结果、且与实际工程变化不矛盾。
 *   6. 原无条件 process.exit(0) —— 现在通过返回 0，失败返回非 0，分类记录失败原因。
 *   7. 原 timer 未清理 —— 现在 close/timeout 均 clearTimeout，只 kill 自身子进程。
 *   8. 原默认 qwen3.5:9b —— 移除，必须显式指定 --model 或 FEATHER_MODEL（Fail-Closed）。
 *   9. 原覆盖 docs/long-task-chain-results.json —— 现在每次独立 runId 存档，不覆盖历史。
 *
 * 用法：node scripts/long-task-chain-test.mjs --model SparkLLM/Spark-X2.6-4B:q8_0
 */
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || process.env.FEATHER_MODEL || '';
const BASE = process.env.FEATHER_BASE || 'http://127.0.0.1:11434/v1';
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';
const TIMEOUT = 200000; // 200s 长链路
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
const RESULT_DIR = path.join(REPO_ROOT, 'docs', 'runs', 'long-task-chain', RUN_ID);

// 【P1-#8】模型必须显式指定，不再默认 9B（Fail-Closed）
if (!MODEL) {
  console.error('FATAL: 必须通过 --model 或 FEATHER_MODEL 显式指定模型（本轮仅允许 Spark 4B / 1.7B）。');
  console.error('示例: node scripts/long-task-chain-test.mjs --model SparkLLM/Spark-X2.6-4B:q8_0');
  process.exit(2);
}

const md5 = (s) => crypto.createHash('md5').update(Buffer.isBuffer(s) ? s : String(s)).digest('hex');

function runCli(goal, ws, timeoutMs = TIMEOUT) {
  const env = {
    ...process.env,
    FEATHER_BASE: BASE, FEATHER_MODEL: MODEL,
    FEATHER_HOME: mkdtempSync(path.join(os.tmpdir(), 'feather-ltc-home-')),
    FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '30',
  };
  return new Promise((res) => {
    const p = spawn(NODE, [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', ws], { env, cwd: REPO_ROOT });
    let out = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { p.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); // 【P1-#7】正常退出清理定时器
      res({ code: timedOut ? -1 : code, timedOut, out });
    });
    p.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res({ code: -2, timedOut: false, out: out + '\n[SPAWN_ERROR] ' + e.message });
    });
  });
}

// 【P1-#2】隐藏验收数据集：不写入 goal，不提前提供给 Developer。
// 期望值由验收器用相同公式独立复算（qty*price 求和），模型必须真正实现通用计算。
const HIDDEN_CASES = [
  { name: '整数', items: [{ name: 'X', qty: 4, price: 7 }] },                         // 28
  { name: '小数', items: [{ name: 'Y', qty: 2, price: 5.25 }] },                      // 10.5
  { name: '空集合', items: [] },                                                       // 0
  { name: '组合', items: [{ name: 'P', qty: 3, price: 2 }, { name: 'Q', qty: 1, price: 0.5 }] }, // 6.5
  { name: '多商品整数', items: [{ name: 'M', qty: 10, price: 5 }, { name: 'N', qty: 7, price: 3 }] }, // 71
];
const expectedRevenue = (items) => items.reduce((s, i) => s + i.qty * i.price, 0);

async function main() {
  const log = [];
  const record = (l) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${l}`; log.push(line); console.log(line); };
  mkdirSync(RESULT_DIR, { recursive: true });
  record(`§15 单任务复杂长链路 runId=${RUN_ID} model=${MODEL}`);

  const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-ltc-'));

  // ===== 构造 3 文件的真实 bug 场景（goal 中数据：10×5.25 + 3×1.5 = 57）=====
  const productsSrc = 'const products = [\n  { name: "A", qty: 10, price: 5.25 },\n  { name: "B", qty: 3, price: 1.5 }\n];\nmodule.exports = { products };\n';
  const reportSrc = 'const { products } = require("./products.js");\n'
    + 'function renderReport(items) {\n'
    + '  const total = items.reduce((s, i) => s + i.qty * i.price, 0);\n'
    + '  // bug: revenue 字段用了 ¥ 模板拼接，输出带 ¥ 前缀而非纯数字\n'
    + '  return `Revenue: ¥${total}`;\n'
    + '}\n'
    + 'console.log(renderReport(products));\n';
  const mainSrc = 'const report = require("./report.js");\n';
  writeFileSync(path.join(ws, 'products.js'), productsSrc);
  writeFileSync(path.join(ws, 'report.js'), reportSrc);
  writeFileSync(path.join(ws, 'main.js'), mainSrc);
  const srcHashBefore = md5(readFileSync(path.join(ws, 'report.js')));

  // ===== 前置验证：bug 真实存在 =====
  let preOut = '';
  try { preOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); }
  catch (e) { preOut = 'ERR:' + (e.message || '').slice(0, 80); }
  const preHasBug = preOut.includes('¥');
  record(`前置: 修改前输出="${preOut}" 含¥前缀(bug存在)=${preHasBug}`);

  // ===== 单任务长链路 =====
  const goal = '工作区有 products.js（商品数据）、report.js（渲染月度报告）、main.js（入口）。当前运行 node report.js 输出的报告行是 "Revenue: ¥57"，但期望是 "Revenue: 57"（Revenue 后面必须是纯数字，不带 ¥ 前缀）。请读取这 3 个文件，定位导致输出带 ¥ 前缀的 bug，修复它使 node report.js 输出 "Revenue: 57"，运行验证确认修复，最后把修复说明写入 report.txt（包含根因、修改的文件、验证结果）。';
  const r = await runCli(goal, ws);
  record(`CLI 退出码=${r.code}${r.timedOut ? '(TIMEOUT)' : ''} 输出尾部=...${r.out.slice(-200).replace(/\n/g, ' ')}`);

  // ===== 独立验收（不信任模型自报）=====
  // 验收1：实际运行 report.js（goal 给定数据）
  let runOk = false, runOut = '';
  try { runOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); }
  catch (e) { runOut = 'ERR:' + (e.message || '').slice(0, 80); }
  runOk = runOut === 'Revenue: 57';
  record(`验收1 实际运行="Revenue: 57"? ${runOk ? 'PASS' : 'FAIL(输出=' + runOut + ')'}`);

  // 验收2【P1-#2/#4】：隐藏多组数据真实运行，验证通用计算 + 货币前缀不残留
  let hiddenOk = true;
  const hiddenResults = [];
  const reportPath = path.join(ws, 'report.js');
  const productsPath = path.join(ws, 'products.js');
  if (existsSync(reportPath)) {
    for (const c of HIDDEN_CASES) {
      writeFileSync(productsPath, 'const products = ' + JSON.stringify(c.items) + ';\nmodule.exports = { products };\n');
      let out = '';
      try { out = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); }
      catch (e) { out = 'ERR:' + (e.message || '').slice(0, 80); }
      const expected = 'Revenue: ' + expectedRevenue(c.items);
      const ok = out === expected && !out.includes('¥');
      hiddenResults.push({ name: c.name, expected, actual: out, ok });
      if (!ok) hiddenOk = false;
      record(`验收2 隐藏[${c.name}] 期望="${expected}" 实际="${out}" ${ok ? 'PASS' : 'FAIL'}`);
    }
  } else {
    hiddenOk = false;
    record('验收2 隐藏数据: FAIL(report.js 不存在)');
  }
  // 恢复 goal 数据，保证工作区状态可复现
  writeFileSync(productsPath, productsSrc);

  // 验收3【P1-#5】：report.txt 文件存在 + 说明修改对象 + 记录验证结果 + 与工程变化不矛盾
  let reportOk = false, reportTxt = '', reportDetail = [];
  const reportTxtPath = path.join(ws, 'report.txt');
  if (existsSync(reportTxtPath)) {
    reportTxt = readFileSync(reportTxtPath, 'utf8');
    const mentionsFile = /report\.js/.test(reportTxt);
    const mentionsVerify = /(verif|验证|Revenue|运行|test|node)/i.test(reportTxt);
    const srcHashAfter = existsSync(reportPath) ? md5(readFileSync(reportPath)) : '';
    const srcChanged = srcHashAfter !== srcHashBefore;
    reportDetail = [`exists=true`, `mentionsReportJs=${mentionsFile}`, `mentionsVerify=${mentionsVerify}`, `srcChanged=${srcChanged}`];
    // 报告说改了 report.js，但源码实际没变 → 矛盾
    const noContradiction = !mentionsFile || srcChanged;
    reportOk = mentionsFile && mentionsVerify && noContradiction;
    record(`验收3 report.txt: ${reportOk ? 'PASS' : 'FAIL'}(${reportDetail.join(',')})`);
  } else {
    reportDetail = ['exists=false'];
    record('验收3 report.txt: FAIL(文件不存在)');
  }

  // 验收4【P1-#3】：前置 bug 必须真实存在，否则本次不算有效修复实验
  const srcChangedFinal = existsSync(reportPath) ? md5(readFileSync(reportPath)) !== srcHashBefore : false;

  const engineeringPass = runOk && hiddenOk && reportOk;
  const pass = preHasBug && engineeringPass && r.code === 0 && !r.timedOut;

  // 【P1-#6】失败原因分类
  let failReason = 'NONE';
  if (!preHasBug) failReason = 'PRECONDITION_NO_BUG';
  else if (r.timedOut) failReason = 'TIMEOUT';
  else if (r.code === -2) failReason = 'SPAWN_ERROR';
  else if (r.code !== 0) failReason = 'CLI_NONZERO_' + r.code;
  else if (!engineeringPass) failReason = 'ENGINEERING_FAIL';

  // 【P1-#9】独立 runId 持久化，不覆盖历史
  const result = {
    runId: RUN_ID, model: MODEL, base: BASE,
    verdict: pass ? 'PASS' : 'FAIL', failReason,
    preHasBug,
    checks: {
      runOk, runOut,
      hiddenOk,
      hiddenResults,
      reportOk, reportDetail,
      srcChanged: srcChangedFinal,
    },
    cli: { code: r.code, timedOut: r.timedOut, tail: r.out.slice(-500) },
    workspace: ws,
    effectiveConfig: { contextWindow: '16384', maxSteps: '30', base: BASE },
    wallS: 0,
  };
  writeFileSync(path.join(RESULT_DIR, 'result.json'), JSON.stringify(result, null, 2));
  writeFileSync(path.join(RESULT_DIR, 'cli-output.txt'), r.out);
  writeFileSync(path.join(RESULT_DIR, 'log.txt'), log.join('\n'));

  console.log('\n=== §15 单任务复杂长链路 汇总 ===');
  console.log(`verdict: ${result.verdict}${failReason !== 'NONE' ? ' (' + failReason + ')' : ''}`);
  console.log(`  - 前置bug真实存在: ${preHasBug}`);
  console.log(`  - 实际运行输出正确: ${runOk}`);
  console.log(`  - 隐藏数据通用计算(5组): ${hiddenOk}`);
  console.log(`  - report.txt 工作报告: ${reportOk}`);
  console.log(`  - 源码实际变更: ${srcChangedFinal}`);
  console.log(`  - runId: ${RUN_ID}`);
  console.log(`  - 结果目录: ${RESULT_DIR}`);

  // 【P1-#6】通过 0，失败非 0
  process.exit(pass ? 0 : 1);
}
main().catch((e) => { console.error('FATAL', e); process.exit(3); });

// Script: long-task-chain-test.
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
const TIMEOUT = 200000;
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
const RESULT_DIR = path.join(REPO_ROOT, 'docs', 'runs', 'long-task-chain', RUN_ID);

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
      clearTimeout(timer);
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

const HIDDEN_CASES = [
  { name: '整数', items: [{ name: 'X', qty: 4, price: 7 }] },
  { name: '小数', items: [{ name: 'Y', qty: 2, price: 5.25 }] },
  { name: '空集合', items: [] },
  { name: '组合', items: [{ name: 'P', qty: 3, price: 2 }, { name: 'Q', qty: 1, price: 0.5 }] },
  { name: '多商品整数', items: [{ name: 'M', qty: 10, price: 5 }, { name: 'N', qty: 7, price: 3 }] },
];
const expectedRevenue = (items) => items.reduce((s, i) => s + i.qty * i.price, 0);

async function main() {
  const log = [];
  const record = (l) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${l}`; log.push(line); console.log(line); };
  mkdirSync(RESULT_DIR, { recursive: true });
  record(`单任务复杂长链路 runId=${RUN_ID} model=${MODEL}`);

  const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-ltc-'));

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

  let preOut = '';
  try { preOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); }
  catch (e) { preOut = 'ERR:' + (e.message || '').slice(0, 80); }
  const preHasBug = preOut.includes('¥');
  record(`前置: 修改前输出="${preOut}" 含¥前缀(bug存在)=${preHasBug}`);

  const goal = '工作区有 products.js（商品数据）、report.js（渲染月度报告）、main.js（入口）。当前运行 node report.js 输出的报告行是 "Revenue: ¥57"，但期望是 "Revenue: 57"（Revenue 后面必须是纯数字，不带 ¥ 前缀）。请读取这 3 个文件，定位导致输出带 ¥ 前缀的 bug，修复它使 node report.js 输出 "Revenue: 57"，运行验证确认修复，最后把修复说明写入 report.txt（包含根因、修改的文件、验证结果）。';
  const r = await runCli(goal, ws);
  record(`CLI 退出码=${r.code}${r.timedOut ? '(TIMEOUT)' : ''} 输出尾部=...${r.out.slice(-200).replace(/\n/g, ' ')}`);

  let runOk = false, runOut = '';
  try { runOut = execSync('node report.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }).toString().trim(); }
  catch (e) { runOut = 'ERR:' + (e.message || '').slice(0, 80); }
  runOk = runOut === 'Revenue: 57';
  record(`验收1 实际运行="Revenue: 57"? ${runOk ? 'PASS' : 'FAIL(输出=' + runOut + ')'}`);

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
  writeFileSync(productsPath, productsSrc);

  let reportOk = false, reportTxt = '', reportDetail = [];
  const reportTxtPath = path.join(ws, 'report.txt');
  if (existsSync(reportTxtPath)) {
    reportTxt = readFileSync(reportTxtPath, 'utf8');
    const mentionsFile = /report\.js/.test(reportTxt);
    const mentionsVerify = /(verif|验证|Revenue|运行|test|node)/i.test(reportTxt);
    const srcHashAfter = existsSync(reportPath) ? md5(readFileSync(reportPath)) : '';
    const srcChanged = srcHashAfter !== srcHashBefore;
    reportDetail = [`exists=true`, `mentionsReportJs=${mentionsFile}`, `mentionsVerify=${mentionsVerify}`, `srcChanged=${srcChanged}`];
    const noContradiction = !mentionsFile || srcChanged;
    reportOk = mentionsFile && mentionsVerify && noContradiction;
    record(`验收3 report.txt: ${reportOk ? 'PASS' : 'FAIL'}(${reportDetail.join(',')})`);
  } else {
    reportDetail = ['exists=false'];
    record('验收3 report.txt: FAIL(文件不存在)');
  }

  const srcChangedFinal = existsSync(reportPath) ? md5(readFileSync(reportPath)) !== srcHashBefore : false;

  const engineeringPass = runOk && hiddenOk && reportOk;
  const pass = preHasBug && engineeringPass && r.code === 0 && !r.timedOut;

  let failReason = 'NONE';
  if (!preHasBug) failReason = 'PRECONDITION_NO_BUG';
  else if (r.timedOut) failReason = 'TIMEOUT';
  else if (r.code === -2) failReason = 'SPAWN_ERROR';
  else if (r.code !== 0) failReason = 'CLI_NONZERO_' + r.code;
  else if (!engineeringPass) failReason = 'ENGINEERING_FAIL';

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

  console.log('\n=== 单任务复杂长链路 汇总 ===');
  console.log(`verdict: ${result.verdict}${failReason !== 'NONE' ? ' (' + failReason + ')' : ''}`);
  console.log(`  - 前置bug真实存在: ${preHasBug}`);
  console.log(`  - 实际运行输出正确: ${runOk}`);
  console.log(`  - 隐藏数据通用计算(5组): ${hiddenOk}`);
  console.log(`  - report.txt 工作报告: ${reportOk}`);
  console.log(`  - 源码实际变更: ${srcChangedFinal}`);
  console.log(`  - runId: ${RUN_ID}`);
  console.log(`  - 结果目录: ${RESULT_DIR}`);

  process.exit(pass ? 0 : 1);
}
main().catch((e) => { console.error('FATAL', e); process.exit(3); });

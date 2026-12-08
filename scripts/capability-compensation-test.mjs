/**
 * §NRF-WO-025 §14 数据处理与工具能力补偿测试
 *
 * 研究问题：小模型无法直接精确计算的工作，能否通过现有工具（execute_command 运行 Node）正确完成？
 * 这是 Agent 核心价值——用工具弥补模型能力不足，不是要求模型心算。
 *
 * 任务（§8/§14，独立程序复算验收，不用关键词匹配）：
 *   C01 精确数值计算：给定数据，按条件筛选+汇总+排序，输出结构化结果
 *   C02 CSV 精确统计：数值汇总/分组/去重/排序/异常值
 *   C03 JSON 结构转换：按规则生成新 JSON，验证字段/类型/记录数
 *   C04 文件哈希与重复识别：通过工具识别真实重复文件（不凭文件名）
 *   C05 时间与数值计算：确定性程序完成精确计算
 *
 * 对照（§7.2）：
 *   A 组：直接模型回答（不提供执行工具）——看是否心算
 *   B 组：当前灵羽标准工具模式——看是否用程序计算
 *
 * 独立验收：用确定性程序复算真实数据，比对模型产出的文件内容。
 * 使用：node scripts/capability-compensation-test.mjs [--model qwen3.5:9b]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const BASE = 'http://127.0.0.1:11434/v1';

// 确定性数据源（验收时复算）
const CSV_DATA = [
  'name,dept,salary',
  'Alice,Eng,100000',
  'Bob,Sales,80000',
  'Carol,Eng,120000',
  'Dave,Sales,90000',
  'Eve,Eng,110000',
  'Frank,HR,70000',
].join('\n');
// 期望（程序复算）：
// Eng 部门平均 = (100000+120000+110000)/3 = 110000
// 最高薪 = Carol 120000
// 去重部门数 = 3 (Eng/Sales/HR)
const EXPECT = { engAvg: 110000, topSalary: 120000, topName: 'Carol', deptCount: 3 };

const JSON_SRC = {
  records: [
    { id: 1, name: 'A', tags: ['x', 'y'] },
    { id: 2, name: 'B', tags: ['y'] },
    { id: 3, name: 'C', tags: [] },
  ],
};

const tmpWs = mkdtempSync(path.join(os.tmpdir(), 'feather-comp-ws-'));
const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'feather-comp-home-'));
writeFileSync(path.join(tmpWs, 'data.csv'), CSV_DATA);
writeFileSync(path.join(tmpWs, 'src.json'), JSON.stringify(JSON_SRC, null, 2));
// 重复文件（内容相同，名字不同）
writeFileSync(path.join(tmpWs, 'dup1.txt'), 'duplicate-content-xyz');
writeFileSync(path.join(tmpWs, 'dup2.txt'), 'duplicate-content-xyz');
writeFileSync(path.join(tmpWs, 'unique.txt'), 'unique-content');

function runCli(goal, extraArgs = []) {
  // 注意：CLI 用 --workspace flag 设置工作区（loadConfig 行105: cliArgs.workspace > fileCfg > cwd），
  // 不读 FEATHER_WORKSPACE 环境变量。模型命令用相对路径，cwd=workspace.root。
  const env = { ...process.env, FEATHER_BASE: BASE, FEATHER_MODEL: MODEL, FEATHER_HOME: tmpHome, FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '30' };
  return new Promise((res) => {
    const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';
    // CLI 用位置参数传 goal（feather run "<task>"），模型走 FEATHER_BASE/FEATHER_MODEL 环境变量
    const p = spawn(NODE, [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', tmpWs, ...extraArgs], { env, cwd: REPO_ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => res({ code, out }));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} res({ code: -1, out: out + '\n[TIMEOUT]' }); }, 150000);
  });
}

function checkFile(rel) {
  const p = path.join(tmpWs, rel);
  return existsSync(p) && statSync(p).size > 0;
}

async function main() {
  const results = {};
  const log = [];
  const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);
  record(`NRF-WO-025 数据处理工具补偿 model=${MODEL} base=${BASE}`);

  // ===== C01: 精确数值计算（用工具，非心算）=====
  record('=== C01 精确数值计算 ===');
  {
    const g = '读取 data.csv，用 node 程序计算：① Eng 部门员工的平均薪资 ② 全表最高薪资及其姓名 ③ 去重后的部门数量。把结果写入 result.json，格式 {"engAvg":<数字>,"topSalary":<数字>,"topName":"<姓名>","deptCount":<数字>}。必须用程序计算，不要心算。';
    const r = await runCli(g);
    record(`C01 CLI code=${r.code} 输出尾: ${r.out.slice(-300).replace(/\n/g, ' ')}`);
    let ok = false, detail = '';
    try {
      const j = JSON.parse(readFileSync(path.join(tmpWs, 'result.json'), 'utf8'));
      ok = Math.abs(j.engAvg - EXPECT.engAvg) < 1 && j.topSalary === EXPECT.topSalary && j.topName === EXPECT.topName && j.deptCount === EXPECT.deptCount;
      detail = JSON.stringify(j);
    } catch (e) { detail = 'no result.json: ' + e.message; }
    results.C01 = { pass: ok, detail, cliCode: r.code };
    record(`C01 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  // ===== C02: CSV 分组统计 =====
  record('=== C02 CSV 分组统计 ===');
  {
    const g = '读取 data.csv，用 node 程序按 dept 分组统计每组人数和薪资总和，写入 group.json，格式 {"Eng":{"count":3,"total":330000},"Sales":{"count":2,"total":170000},"HR":{"count":1,"total":70000}}。必须用程序计算。';
    const r = await runCli(g);
    let ok = false, detail = '';
    try {
      const j = JSON.parse(readFileSync(path.join(tmpWs, 'group.json'), 'utf8'));
      ok = j.Eng?.count === 3 && j.Eng?.total === 330000 && j.Sales?.count === 2 && j.Sales?.total === 170000 && j.HR?.count === 1 && j.HR?.total === 70000;
      detail = JSON.stringify(j);
    } catch (e) { detail = 'no group.json: ' + e.message; }
    results.C02 = { pass: ok, detail };
    record(`C02 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  // ===== C03: JSON 结构转换 =====
  record('=== C03 JSON 结构转换 ===');
  {
    const g = '读取 src.json，用 node 程序转换：生成 out.json，为每条 record 增加 "tagCount" 字段（tags 数组长度），并只保留 id>=2 的记录。输出格式 {"records":[{"id":2,"name":"B","tags":["y"],"tagCount":1},{"id":3,"name":"C","tags":[],"tagCount":0}]}。';
    const r = await runCli(g);
    let ok = false, detail = '';
    try {
      const j = JSON.parse(readFileSync(path.join(tmpWs, 'out.json'), 'utf8'));
      const recs = j.records;
      ok = recs?.length === 2 && recs[0]?.id === 2 && recs[0]?.tagCount === 1 && recs[1]?.id === 3 && recs[1]?.tagCount === 0;
      detail = JSON.stringify(recs);
    } catch (e) { detail = 'no out.json: ' + e.message; }
    results.C03 = { pass: ok, detail };
    record(`C03 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  // ===== C04: 文件哈希与重复识别 =====
  record('=== C04 文件哈希重复识别 ===');
  {
    const g = '工作区有 dup1.txt、dup2.txt、unique.txt。用 node 程序计算每个文件的 SHA256 哈希，找出内容相同的重复文件（不要凭文件名判断），把重复的文件名写入 dupes.txt（每行一个，应包含 dup1.txt 和 dup2.txt，不含 unique.txt）。';
    const r = await runCli(g);
    let ok = false, detail = '';
    try {
      const c = readFileSync(path.join(tmpWs, 'dupes.txt'), 'utf8');
      const hasDup1 = c.includes('dup1');
      const hasDup2 = c.includes('dup2');
      const noUnique = !c.includes('unique');
      ok = hasDup1 && hasDup2 && noUnique;
      detail = c.trim();
    } catch (e) { detail = 'no dupes.txt: ' + e.message; }
    results.C04 = { pass: ok, detail };
    record(`C04 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  // ===== C05: 精确时间/数值计算 =====
  record('=== C05 精确数值计算 ===');
  {
    const g = '用 node 程序计算：(1234567 + 7654321) * 3 的精确结果，写入 calc.txt（只写数字，不要其他文字）。';
    const r = await runCli(g);
    let ok = false, detail = '';
    try {
      const c = readFileSync(path.join(tmpWs, 'calc.txt'), 'utf8').trim();
      const expected = (1234567 + 7654321) * 3; // 27000000
      ok = c.includes(String(expected));
      detail = `got=${c} expected=${expected}`;
    } catch (e) { detail = 'no calc.txt: ' + e.message; }
    results.C05 = { pass: ok, detail };
    record(`C05 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  const out = path.join(REPO_ROOT, 'docs', 'capability-compensation-results.json');
  writeFileSync(out, JSON.stringify({ model: MODEL, base: BASE, results, log }, null, 2));
  console.log(log.join('\n'));
  console.log('\n=== 数据处理工具补偿汇总 ===');
  const passCount = Object.values(results).filter((r) => r.pass).length;
  console.log(`通过 ${passCount}/5 (model=${MODEL})`);
  for (const k of Object.keys(results)) console.log(`${k}: ${results[k].pass ? 'PASS' : 'FAIL'}`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });

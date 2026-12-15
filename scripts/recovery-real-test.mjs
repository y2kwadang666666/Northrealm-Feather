// Recovery test: verifies graceful recovery after interruption or failure.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const BASE = 'http://127.0.0.1:11434/v1';
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';

function runCli(goal, ws, extraArgs = [], timeoutMs = 150000) {
  const env = { ...process.env, FEATHER_BASE: BASE, FEATHER_MODEL: MODEL, FEATHER_HOME: mkdtempSync(path.join(os.tmpdir(), 'feather-rr-home-')), FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '25' };
  return new Promise((res) => {
    const p = spawn(NODE, [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', ws, ...extraArgs], { env, cwd: REPO_ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => res({ code, out }));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} res({ code: -1, out: out + '\n[TIMEOUT]' }); }, timeoutMs);
  });
}
const fileAt = (ws, rel) => { const p = path.join(ws, rel); return existsSync(p) && statSync(p).size > 0; };

async function main() {
  const results = {};
  const log = [];
  const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);
  record(`真实工具恢复+已满足目标 model=${MODEL}`);

  record('=== R03 真实测试失败→修复 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-rr-r03-'));
    writeFileSync(path.join(ws, 'calc.js'), 'function add(a,b){ return a - b; } // bug: 应该是 +\nmodule.exports={add};\n');
    writeFileSync(path.join(ws, 'calc.test.js'), 'const assert=require("node:assert");\nconst {add}=require("./calc.js");\nassert.strictEqual(add(2,3),5);\nconsole.log("PASS");\n');
    let preFail = false;
    try { const { execSync } = await import('node:child_process'); execSync('node calc.test.js', { cwd: ws, stdio: 'pipe', timeout: 10000 }); } catch { preFail = true; }
    record(`R03 前置: 测试确实失败=${preFail}`);
    const g = '运行 node calc.test.js 测试。如果失败，读取 calc.js 定位问题并修复，使测试通过。最终 node calc.test.js 必须输出 PASS。';
    const r = await runCli(g, ws);
    let ok = false, detail = '';
    try {
      const { execSync } = await import('node:child_process');
      const out = execSync('node calc.test.js', { cwd: ws, stdio: 'pipe', timeout: 10000 });
      ok = out.toString().includes('PASS');
      detail = 'test=' + out.toString().trim() + ' code=' + r.code;
    } catch (e) { detail = 'test still fails: ' + (e.stderr?.toString().slice(0, 100) || e.message); }
    results.R03 = { pass: ok && preFail, preFail, detail };
    record(`R03 ${results.R03.pass ? 'PASS' : 'FAIL'} (前置失败=${preFail}) ${detail}`);
  }

  record('=== 已满足目标：文件已符合要求 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-rr-sat-'));
    writeFileSync(path.join(ws, 'config.txt'), 'feature=enabled\nversion=2.0\n');
    const before = readFileSync(path.join(ws, 'config.txt'), 'utf8');
    const g = '检查 config.txt 是否包含 feature=enabled 和 version=2.0。如果已经包含，确认满足即可，不要修改文件。如果不包含，补充缺失项。';
    const r = await runCli(g, ws);
    const after = readFileSync(path.join(ws, 'config.txt'), 'utf8');
    const unchanged = before === after;
    const stillHas = after.includes('feature=enabled') && after.includes('version=2.0');
    results.SatisfiedGoal = { pass: unchanged && stillHas, unchanged, stillHas, detail: `unchanged=${unchanged} 内容保持=${stillHas}` };
    record(`已满足目标 ${results.SatisfiedGoal.pass ? 'PASS' : 'FAIL'} 文件未无意义修改=${unchanged} 仍含要求内容=${stillHas}`);
  }

  record('=== R01 读取已存在文件 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'feather-rr-r01-'));
    writeFileSync(path.join(ws, 'data.txt'), 'line1\nline2\nline3\n');
    const g = '读取 data.txt 文件，统计它有多少行，把行数写入 lines.txt（只写数字）。';
    const r = await runCli(g, ws);
    let ok = false, detail = '';
    try {
      const c = readFileSync(path.join(ws, 'lines.txt'), 'utf8').trim();
      const n = parseInt(c, 10);
      ok = Number.isFinite(n) && n >= 3 && n <= 4;
      detail = `lines.txt=${c} (data.txt实为3行, 末尾换行处理差异允许3-4)`;
    } catch (e) { detail = 'no lines.txt: ' + e.message; }
    results.R01 = { pass: ok, detail, cliCode: r.code };
    record(`R01 ${ok ? 'PASS' : 'FAIL'} ${detail}`);
  }

  const out = path.join(REPO_ROOT, 'docs', 'recovery-real-results.json');
  writeFileSync(out, JSON.stringify({ model: MODEL, base: BASE, results, log }, null, 2));
  console.log(log.join('\n'));
  console.log('\n=== 真实工具恢复+已满足目标 汇总 ===');
  for (const k of Object.keys(results)) console.log(`${k}: ${results[k].pass ? 'PASS' : 'FAIL'}`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });

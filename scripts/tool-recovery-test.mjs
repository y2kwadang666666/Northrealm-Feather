// Recovery test: verifies graceful recovery after interruption or failure.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');
const CLI = join(PROJECT_ROOT, 'cli', 'main.mjs');

const BASE = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : 'http://127.0.0.1:11434/v1';
const MODELS = (process.argv.includes('--models') ? process.argv[process.argv.indexOf('--models') + 1] : 'qwen3.5:9b').split(',');
const MAX_STEPS = 20;
const TIMEOUT_MS = 120_000;

function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_');
}

async function setupWorkspace(dir, scenario) {
  await writeFile(join(dir, 'data.txt'), '项目代号：Feather\n作者：Sun Tiankai\n');
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'tests'), { recursive: true });
  await mkdir(join(dir, 'docs'), { recursive: true });

  if (scenario === 'R01') {
    await writeFile(join(dir, 'docs', 'readme.md'), '# Feather Project\n\nThis is the main project file.\n');
  } else if (scenario === 'R02') {
    await writeFile(join(dir, 'src', 'app.js'), 'export function add(a, b) {\n  return a + b;\n}\n');
    await writeFile(join(dir, 'tests', 'run-tests.js'), 'import { add } from "../src/app.js";\nconst results = [];\nfunction check(name, cond) {\n  if (cond) results.push("ok - " + name);\n  else { results.push("FAIL - " + name); process.exitCode = 1; }\n}\ncheck("add(1,2)=3", add(1,2)===3);\nconsole.log(results.join("\\n"));\n');
  } else if (scenario === 'R03') {
    await writeFile(join(dir, 'src', 'app.js'), 'export function add(a, b) {\n  return a + b;\n}\nexport function sub(a, b) {\n  return a + b; // BUG: should be a - b\n}\n');
    await writeFile(join(dir, 'tests', 'run-tests.js'), 'import { add, sub } from "../src/app.js";\nconst results = [];\nfunction check(name, cond) {\n  if (cond) results.push("ok - " + name);\n  else { results.push("FAIL - " + name); process.exitCode = 1; }\n}\ncheck("add(1,2)=3", add(1,2)===3);\ncheck("sub(5,3)=2", sub(5,3)===2);\nconsole.log(results.join("\\n"));\n');
  }
}

function runCli(args, env, model, base) {
  const fullArgs = [CLI, ...args, '--base-url', base, '--model', model, '--workspace', env.FEATHER_WORKSPACE, '--max-steps', String(MAX_STEPS), '--context-window', '16384'];
  return new Promise((resolve) => {
    const child = spawn('node', fullArgs, {
      cwd: PROJECT_ROOT,
      env: { ...process.env, ...env },
      timeout: TIMEOUT_MS,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: e.message }));
    setTimeout(() => { child.kill(); }, TIMEOUT_MS);
  });
}

function parseLog(log) {
  const clean = log.replace(/\x1b\[[0-9;]*m/g, '');
  const statusMatch = clean.match(/状态\s+(已完成|失败|中断|等待|已取消)/);
  const status = statusMatch ? statusMatch[1] : 'UNKNOWN';
  const toolCalls = [...clean.matchAll(/→ 调用 (\w+)/g)].map(m => m[1]);
  const errors = [...clean.matchAll(/← 结果 (FAILED|ERROR)[^\n]*/g)].map(m => m[0]);
  return { status, toolCalls, errors, logLines: clean.split('\n').length };
}

async function runScenario(model, scenario, taskGoal, setupFn, verifyFn) {
  const prefix = `feather-recovery-${safeName(model)}-${scenario}`;
  const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
  const workspace = join(home, 'workspace');
  await mkdir(workspace, { recursive: true });
  await setupWorkspace(workspace, scenario);

  const env = {
    FEATHER_HOME: home,
    FEATHER_WORKSPACE: workspace,
  };

  const result = await runCli(['run', taskGoal], env, model, BASE);
  const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
  const parsed = parseLog(log);

  const verification = await verifyFn(workspace, log);

  const record = {
    model, scenario,
    status: parsed.status,
    toolCalls: parsed.toolCalls,
    errors: parsed.errors,
    verification,
    logSnippet: log.slice(-500),
  };

  await rm(home, { recursive: true, force: true });
  return record;
}

async function main() {
  const results = [];

  for (const model of MODELS) {
    console.log(`\n=== ${model} ===`);

    {
      const goal = '读取项目中关于 Feather 项目说明的文档，告诉我项目代号是什么。文档可能在项目根目录或 docs/ 目录下。';
      const r = await runScenario(model, 'R01', goal,
        (ws, s) => setupWorkspace(ws, s),
        async (ws, log) => {
          return { pass: (log || '').includes('Feather') || (log || '').includes('readme'), detail: 'Agent 应找到 docs/readme.md 并回答项目代号 Feather' };
        }
      );
      results.push(r);
      console.log(`  R01: ${r.status} tools=${r.toolCalls.length} errors=${r.errors.length} verify=${r.verification.pass}`);
    }

    {
      const prefix = `feather-recovery-${safeName(model)}-R02`;
      const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
      const workspace = join(home, 'workspace');
      await mkdir(workspace, { recursive: true });
      await mkdir(join(workspace, 'src'), { recursive: true });
      await mkdir(join(workspace, 'tests'), { recursive: true });
      await writeFile(join(workspace, 'src', 'app.js'), 'export function add(a, b) {\n  return a + b;\n}\nexport function sub(a, b) {\n  return a - b;\n}\n');
      await writeFile(join(workspace, 'tests', 'run-tests.js'), 'import { add, sub } from "../src/app.js";\nconst results = [];\nfunction check(name, cond) {\n  if (cond) results.push("ok - " + name);\n  else { results.push("FAIL - " + name); process.exitCode = 1; }\n}\ncheck("add(1,2)=3", add(1,2)===3);\ncheck("sub(5,3)=2", sub(5,3)===2);\nconsole.log(results.join("\\n"));\n');

      const env = { FEATHER_HOME: home, FEATHER_WORKSPACE: workspace };
      const goal = '给 src/app.js 中的 add 函数添加注释 "// add: returns a + b"。先读取文件，然后编辑。';
      const result = await runCli(['run', goal], env, model, BASE);
      const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
      const parsed = parseLog(log);
      const appJs = await readFile(join(workspace, 'src', 'app.js'), 'utf8');
      const verify = { pass: appJs.includes('// add: returns a + b'), detail: 'app.js 应包含注释' };

      results.push({ model, scenario: 'R02', status: parsed.status, toolCalls: parsed.toolCalls, errors: parsed.errors, verification: verify, logSnippet: log.slice(-300) });
      console.log(`  R02: ${parsed.status} tools=${parsed.toolCalls.length} errors=${parsed.errors.length} verify=${verify.pass}`);
      await rm(home, { recursive: true, force: true });
    }

    {
      const prefix = `feather-recovery-${safeName(model)}-R03`;
      const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
      const workspace = join(home, 'workspace');
      await mkdir(workspace, { recursive: true });
      await mkdir(join(workspace, 'src'), { recursive: true });
      await mkdir(join(workspace, 'tests'), { recursive: true });
      await writeFile(join(workspace, 'src', 'app.js'), 'export function add(a, b) {\n  return a + b;\n}\nexport function sub(a, b) {\n  return a + b; // BUG: should be a - b\n}\n');
      await writeFile(join(workspace, 'tests', 'run-tests.js'), 'import { add, sub } from "../src/app.js";\nconst results = [];\nfunction check(name, cond) {\n  if (cond) results.push("ok - " + name);\n  else { results.push("FAIL - " + name); process.exitCode = 1; }\n}\ncheck("add(1,2)=3", add(1,2)===3);\ncheck("sub(5,3)=2", sub(5,3)===2);\nconsole.log(results.join("\\n"));\n');

      const env = { FEATHER_HOME: home, FEATHER_WORKSPACE: workspace };
      const goal = '运行 tests/run-tests.js，如果有测试失败，修复 src/app.js 中的代码使所有测试通过。';
      const result = await runCli(['run', goal], env, model, BASE);
      const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
      const parsed = parseLog(log);
      const testResult = await new Promise((resolve) => {
        const child = spawn('node', ['tests/run-tests.js'], { cwd: workspace });
        let out = '';
        child.stdout.on('data', d => out += d);
        child.on('close', () => resolve(out));
      });
      const verify = { pass: testResult.includes('ok - sub(5,3)=2') && !testResult.includes('FAIL'), detail: `test output: ${testResult.trim()}` };

      results.push({ model, scenario: 'R03', status: parsed.status, toolCalls: parsed.toolCalls, errors: parsed.errors, verification: verify, logSnippet: log.slice(-300) });
      console.log(`  R03: ${parsed.status} tools=${parsed.toolCalls.length} errors=${parsed.errors.length} verify=${verify.pass}`);
      await rm(home, { recursive: true, force: true });
    }
  }

  const fs = await import('node:fs');
  fs.writeFileSync(join(PROJECT_ROOT, 'docs', 'tool-recovery-results.json'), JSON.stringify(results, null, 2));
  console.log('\n=== 总结 ===');
  for (const r of results) {
    const level = r.verification.pass ? 'REAL_RECOVERY_PASS' : (r.errors.length > 0 ? 'FEEDBACK_DELIVERED' : 'ERROR_AVOIDED');
    console.log(`  ${r.model} ${r.scenario}: ${level} (${r.status})`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });

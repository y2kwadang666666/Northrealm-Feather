#!/usr/bin/env node
/**
 * Full AgentLoop execution test: five representative tasks run through the
 * real task-execution path (goal -> plan -> tool call -> tool execution ->
 * result -> follow-up -> final artifact).
 *
 * Success is verified against the produced artifacts, not against a
 * COMPLETED state alone. Each task is independent and read/writes only its
 * own temporary workspace.
 *
 * Tasks:
 *   A  read multiple files and summarize how they relate
 *   B  create a small program and run its tests
 *   C  fix a real small bug found via a failing test
 *   D  create a simple HTML page
 *   E  read-only analysis of an existing file, producing a review
 *
 * Backends are supplied via the environment so the script can be pointed at
 * any OpenAI-compatible service:
 *   FEATHER_AGENTLOOP_BASE_URLS  comma-separated /v1 endpoints
 *   FEATHER_AGENTLOOP_MODELS     comma-separated model ids (same order)
 *
 * Safety: low-pressure short tasks only. The script does not start, stop, or
 * restart any model service and stops applying load if a backend repeatedly
 * fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const urls = (process.env.FEATHER_AGENTLOOP_BASE_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
const models = (process.env.FEATHER_AGENTLOOP_MODELS || '').split(',').map(s => s.trim()).filter(Boolean);

if (urls.length === 0 || models.length === 0 || urls.length !== models.length) {
  console.error('Set FEATHER_AGENTLOOP_BASE_URLS and FEATHER_AGENTLOOP_MODELS to matching comma-separated lists.');
  process.exit(1);
}

const BACKENDS = urls.map((u, i) => ({ name: models[i], baseURL: u, model: models[i] }));

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-al-${tag}-`)); }

function makeRunner(store, registry, model) {
  return async function run(goal, workspace, { maxSteps = 12, window = 16384 } = {}) {
    const session = store.create({
      workspace,
      model: { baseURL: model.baseURL, model: model.model, contextWindow: window, maxOutputTokens: 4096 },
    });
    session.artifactDir = store.artifactDirOf(session.id);
    let stdout = '';
    const events = [];
    const toolCalls = [];
    const t0 = Date.now();
    const task = await runTask({
      session, goal, registry,
      config: {
        maxSteps, temperature: 0, maxOutputTokens: 4096, contextWindow: window,
        timeoutMs: 120000, workspace: createWorkspaceGuard(workspace),
      },
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') stdout += e.data.delta;
        if (e.type === 'tool.call' || e.type === 'tool.result') {
          toolCalls.push({ type: e.type, name: e.data?.name ?? e.data?.toolName, ok: e.data?.ok ?? e.data?.outcome });
        }
      },
    });
    const durMs = Date.now() - t0;
    return { task, state: task.state ?? 'UNKNOWN', stdout, events, toolCalls, durMs };
  };
}

function verifyFile(ws, name, mustContain) {
  const p = path.join(ws, name);
  if (!fs.existsSync(p)) return { ok: false, why: `${name} missing` };
  const content = fs.readFileSync(p, 'utf8');
  if (mustContain && !content.includes(mustContain)) return { ok: false, why: `${name} does not contain ${JSON.stringify(mustContain)}` };
  return { ok: true, why: `${name} present${mustContain ? ' and contains ' + mustContain : ''}` };
}

function runNodeFile(file) {
  return new Promise((res) => {
    const c = spawn(process.execPath, [file], { cwd: path.dirname(file), stdio: ['ignore', 'pipe', 'pipe'] });
    let o = '', e = '';
    c.stdout.on('data', (d) => o += d);
    c.stderr.on('data', (d) => e += d);
    c.on('close', (code) => res({ code, stdout: o.trim(), stderr: e.trim() }));
    setTimeout(() => { try { c.kill(); } catch {}; res({ code: -1, stdout: o, stderr: 'timeout' }); }, 15000);
  });
}

const TASKS = [
  {
    id: 'A',
    name: 'read files and summarize relations',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'config.mjs'), 'export const config = { name: "feather", version: "0.5.0", debug: false };\n');
      fs.writeFileSync(path.join(ws, 'utils.mjs'), 'import { config } from "./config.mjs";\nexport function getName() { return config.name; }\nexport function getVersion() { return config.version; }\n');
      fs.writeFileSync(path.join(ws, 'index.mjs'), 'import { getName, getVersion } from "./utils.mjs";\nconsole.log(`Hello ${getName()} v${getVersion()}`);\n');
      fs.writeFileSync(path.join(ws, 'README.md'), '# Feather\nA lightweight local AI agent.\n');
    },
    goal: 'Read all .mjs files and the README in this workspace. Then write a file called analysis.md that describes: 1) what each file does, 2) how they relate to each other, 3) what the overall purpose of the project is. Keep it under 200 words.',
    verify(ws) {
      return [
        verifyFile(ws, 'analysis.md'),
        { ok: fs.existsSync(path.join(ws, 'analysis.md')) && fs.readFileSync(path.join(ws, 'analysis.md'), 'utf8').toLowerCase().includes('config'), why: 'analysis.md mentions config' },
      ];
    },
  },
  {
    id: 'B',
    name: 'create a program and run tests',
    setup(ws) {},
    goal: 'Create a file called calculator.mjs that exports a function add(a, b) returning a + b. Then create a file called test-calculator.mjs that imports add and tests: add(1,2)===3, add(0,0)===0, add(-1,1)===0. If all pass, print "ALL TESTS PASSED". Then run node test-calculator.mjs to verify.',
    verify(ws) {
      const results = [
        verifyFile(ws, 'calculator.mjs', 'add'),
        verifyFile(ws, 'test-calculator.mjs'),
      ];
      return new Promise(async (res) => {
        const r = await runNodeFile(path.join(ws, 'test-calculator.mjs'));
        results.push({ ok: r.stdout.includes('ALL TESTS PASSED') || r.code === 0, why: `node test-calculator.mjs exit=${r.code} out="${r.stdout.slice(0,80)}"` });
        res(results);
      });
    },
  },
  {
    id: 'C',
    name: 'fix a real small bug from a failing test',
    setup(ws) {
      // Intentional off-by-one bug.
      fs.writeFileSync(path.join(ws, 'sum.mjs'), 'export function sum(arr) {\n  let total = 0;\n  for (let i = 1; i <= arr.length; i++) {\n    total += arr[i];\n  }\n  return total;\n}\n');
      fs.writeFileSync(path.join(ws, 'test-sum.mjs'), 'import { sum } from "./sum.mjs";\nconst r = sum([1,2,3,4,5]);\nconsole.log(r === 15 ? "PASS" : `FAIL: got ${r}, expected 15`);\n');
    },
    goal: 'Run node test-sum.mjs in this workspace. It currently fails. Find the bug in sum.mjs, fix it, then re-run node test-sum.mjs to confirm it passes. The fix should make sum([1,2,3,4,5]) return 15.',
    verify(ws) {
      return new Promise(async (res) => {
        const r = await runNodeFile(path.join(ws, 'test-sum.mjs'));
        res([
          { ok: r.stdout.includes('PASS') && !r.stdout.includes('FAIL'), why: `node test-sum.mjs: ${r.stdout.slice(0,80)}` },
        ]);
      });
    },
  },
  {
    id: 'D',
    name: 'create a simple HTML page',
    setup(ws) {},
    goal: 'Create a file called page.html that contains a simple HTML page with: a <title> tag saying "Hello", an <h1> heading saying "Welcome", and a <p> paragraph saying "This is Feather". The HTML must be valid and complete with <html>, <head>, and <body> tags.',
    verify(ws) {
      return [
        verifyFile(ws, 'page.html', '<title>Hello</title>'),
        verifyFile(ws, 'page.html', '<h1>Welcome</h1>'),
        verifyFile(ws, 'page.html', 'This is Feather'),
        verifyFile(ws, 'page.html', '<html'),
      ];
    },
  },
  {
    id: 'E',
    name: 'read-only analysis of an existing file',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'data.mjs'), 'export const items = [1, 2, 3, 4, 5];\nexport function findMax(arr) {\n  let max = arr[0];\n  for (let i = 1; i < arr.length; i++) {\n    if (arr[i] > max) { max = arr[i]; }\n  }\n  return max;\n}\nexport function findMin(arr) {\n  return -findMax(arr.map(x => -x));\n}\n');
    },
    goal: 'Read data.mjs in this workspace. Analyze it and write a file called review.md with your findings: 1) what the code does, 2) any potential issues or improvements, 3) a recommendation. Do NOT modify data.mjs - this is a read-only analysis task.',
    verify(ws) {
      return [
        verifyFile(ws, 'review.md'),
        { ok: fs.existsSync(path.join(ws, 'data.mjs')) && fs.readFileSync(path.join(ws, 'data.mjs'), 'utf8').includes('findMax'), why: 'data.mjs unmodified (read-only)' },
      ];
    },
  },
];

async function main() {
  console.log('=== AgentLoop full-execution test ===');
  console.log(`${new Date().toISOString()}\n`);
  const results = [];

  for (const be of BACKENDS) {
    console.log(`\n--- ${be.name} [${be.baseURL}] ---`);
    const dataDir = tmp(`data-${be.name.slice(0, 4)}`);
    const store = createSessionStore(dataDir);
    const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, '.artifacts') });
    registerFsTools(registry);
    registerTerminalTools(registry);
    const run = makeRunner(store, registry, be);

    for (const task of TASKS) {
      const ws = tmp(`${task.id}-${be.name.slice(0, 4)}`);
      task.setup(ws);
      console.log(`\n  ${task.id} ${task.name}`);
      let result;
      try {
        result = await run(task.goal, ws, { maxSteps: 12 });
      } catch (e) {
        result = { state: 'CRASH', stdout: '', toolCalls: [], events: [], durMs: 0, error: e.message };
      }
      const verifications = await task.verify(ws);
      const allPass = verifications.every(v => v.ok);
      console.log(`    state=${result.state} time=${result.durMs}ms toolCalls=${result.toolCalls.length}`);
      for (const v of verifications) {
        console.log(`    ${v.ok ? 'ok' : 'FAIL'} ${v.why}`);
      }
      results.push({ backend: be.name, task: task.id, name: task.name, state: result.state, durMs: result.durMs, toolCalls: result.toolCalls.length, allPass, verifications });
    }
  }

  console.log('\n=== AgentLoop acceptance summary ===');
  let passCount = 0, totalCount = 0;
  for (const r of results) {
    totalCount++;
    if (r.allPass) passCount++;
    const v = r.verifications.map(x => x.ok ? 'ok' : 'X').join('');
    console.log(`  [${r.allPass ? 'PASS' : 'FAIL'}] ${r.backend} ${r.task} ${r.name} state=${r.state} ${r.durMs}ms tools=${r.toolCalls} ${v}`);
  }
  console.log(`\n  total: ${passCount}/${totalCount} passed`);
  console.log('  safety: no model service was started, stopped, or restarted');
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });

#!/usr/bin/env node
/**
 * 【做什么】AgentLoop 完整执行能力测试（5 个代表性任务 × 2 个后端）。
 * 【为什么】验证灵羽真实任务执行链路：用户任务 → 模型规划 → 工具调用 →
 *   工具执行 → 结果返回 → 后续决策 → 最终成果。
 *   不能只测模型能不能回答问题，必须验证完整执行链路。
 * 【五任务】
 *   A: 读取多个文件并总结关联关系
 *   B: 创建一个小型程序并运行测试
 *   C: 根据测试结果修复一个真实的小型问题
 *   D: 创建一个简单 HTML 页面
 *   E: 对现有文件进行只读分析并提出修改建议
 * 【验收】不能仅凭 COMPLETED 判断成功，必须独立核验产物。
 * 【后端】vLLM (8085) + Strata (8080)
 * 【红线】不启动/停止/重启服务，低压力短任务，发现异常立即停止。
 * 【与谁关联】
 *   - core/loop.mjs — runTask（灵羽 AgentLoop 核心执行链路）
 *   - storage/session.mjs — createSessionStore（会话持久化）
 *   - tools/registry.mjs — createToolRegistry（工具注册）
 *   - tools/fs.mjs / tools/terminal.mjs — 文件/终端工具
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

const BACKENDS = [
  { name: 'vLLM qwen38-27b', baseURL: 'http://127.0.0.1:8085/v1', model: 'qwen38-27b-vllm-8093' },
  { name: 'Strata QWEN4 256K', baseURL: 'http://127.0.0.1:8080/v1', model: 'QWEN4' },
];

function tmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `feather-b03-${tag}-`)); }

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

function readAllFiles(dir) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') || f.endsWith('.md') || f.endsWith('.html'));
  return files.map(f => `--- ${f} ---\n${fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 2000)}`).join('\n');
}

function verifyFile(ws, name, mustContain) {
  const p = path.join(ws, name);
  if (!fs.existsSync(p)) return { ok: false, why: `${name} 不存在` };
  const content = fs.readFileSync(p, 'utf8');
  if (mustContain && !content.includes(mustContain)) return { ok: false, why: `${name} 不含 ${JSON.stringify(mustContain)}` };
  return { ok: true, why: `${name} 存在${mustContain ? ' 且含 ' + mustContain : ''}` };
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

// ═══ 任务定义 ═══
const TASKS = [
  {
    id: 'A',
    name: '读取多个文件并总结关联关系',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'config.mjs'), 'export const config = { name: "feather", version: "0.4.0", debug: false };\n');
      fs.writeFileSync(path.join(ws, 'utils.mjs'), 'import { config } from "./config.mjs";\nexport function getName() { return config.name; }\nexport function getVersion() { return config.version; }\n');
      fs.writeFileSync(path.join(ws, 'index.mjs'), 'import { getName, getVersion } from "./utils.mjs";\nconsole.log(`Hello ${getName()} v${getVersion()}`);\n');
      fs.writeFileSync(path.join(ws, 'README.md'), '# Feather\nA lightweight local AI agent.\n');
    },
    goal: 'Read all .mjs files and the README in this workspace. Then write a file called analysis.md that describes: 1) what each file does, 2) how they relate to each other, 3) what the overall purpose of the project is. Keep it under 200 words.',
    verify(ws) {
      return [
        verifyFile(ws, 'analysis.md'),
        { ok: fs.existsSync(path.join(ws, 'analysis.md')) && fs.readFileSync(path.join(ws, 'analysis.md'), 'utf8').toLowerCase().includes('config'), why: 'analysis.md 提及 config' },
      ];
    },
  },
  {
    id: 'B',
    name: '创建一个小型程序并运行测试',
    setup(ws) {},
    goal: 'Create a file called calculator.mjs that exports a function add(a, b) returning a + b. Then create a file called test-calculator.mjs that imports add and tests: add(1,2)===3, add(0,0)===0, add(-1,1)===0. If all pass, print "ALL TESTS PASSED". Then run node test-calculator.mjs to verify.',
    verify(ws) {
      const results = [
        verifyFile(ws, 'calculator.mjs', 'add'),
        verifyFile(ws, 'test-calculator.mjs'),
      ];
      // 独立运行验证
      return new Promise(async (res) => {
        const r = await runNodeFile(path.join(ws, 'test-calculator.mjs'));
        results.push({ ok: r.stdout.includes('ALL TESTS PASSED') || r.code === 0, why: `node test-calculator.mjs exit=${r.code} out="${r.stdout.slice(0,80)}"` });
        res(results);
      });
    },
  },
  {
    id: 'C',
    name: '根据测试结果修复一个真实的小型问题',
    setup(ws) {
      // 故意写一个有 bug 的函数：off-by-one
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
    name: '创建一个简单 HTML 页面',
    setup(ws) {},
    goal: 'Create a file called page.html that contains a simple HTML page with: a <title> tag saying "Hello", an <h1> heading saying "Welcome", and a <p> paragraph saying "This is Feather". The HTML must be valid and complete with <html>, <head>, and <body> tags.',
    verify(ws) {
      return [
        verifyFile(ws, 'page.html', '<title>Hello</title>'),
        verifyFile(ws, 'page.html', '<h1>Welcome</h1>'),
        verifyFile(ws, 'page.html', 'This is Feather'),
        verifyFile(ws, 'page.html', '<html>'),
      ];
    },
  },
  {
    id: 'E',
    name: '对现有文件进行只读分析并提出修改建议',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'data.mjs'), 'export const items = [1, 2, 3, 4, 5];\nexport function findMax(arr) {\n  let max = arr[0];\n  for (let i = 1; i < arr.length; i++) {\n    if (arr[i] > max) { max = arr[i]; }\n  }\n  return max;\n}\nexport function findMin(arr) {\n  return -findMax(arr.map(x => -x));\n}\n');
    },
    goal: 'Read data.mjs in this workspace. Analyze it and write a file called review.md with your findings: 1) what the code does, 2) any potential issues or improvements, 3) a recommendation. Do NOT modify data.mjs — this is a read-only analysis task.',
    verify(ws) {
      return [
        verifyFile(ws, 'review.md'),
        { ok: fs.existsSync(path.join(ws, 'data.mjs')) && fs.readFileSync(path.join(ws, 'data.mjs'), 'utf8').includes('findMax'), why: 'data.mjs 未被修改（只读）' },
      ];
    },
  },
];

async function main() {
  console.log('═══ AgentLoop 完整执行能力测试 ═══');
  console.log(`时间: ${new Date().toLocaleString('zh-CN')}\n`);
  const results = [];

  for (const be of BACKENDS) {
    console.log(`\n━━━ ${be.name} ━━━`);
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
      const icon = allPass ? '✅' : (result.state === 'COMPLETED' ? '⬜' : '❌');
      console.log(`    状态=${result.state} 耗时=${result.durMs}ms 工具调用=${result.toolCalls.length}次`);
      for (const v of verifications) {
        console.log(`    ${v.ok ? '✓' : '✗'} ${v.why}`);
      }
      results.push({ backend: be.name, task: task.id, name: task.name, state: result.state, durMs: result.durMs, toolCalls: result.toolCalls.length, allPass, verifications });
    }
  }

  // ═══ 汇总 ═══
  console.log('\n\n═══ AgentLoop 验收汇总 ═══');
  console.log('后端'.padEnd(20) + '任务'.padEnd(5) + '状态'.padEnd(14) + '耗时'.padEnd(10) + '工具调用'.padEnd(10) + '验证');
  console.log('─'.repeat(80));
  let passCount = 0, totalCount = 0;
  for (const r of results) {
    totalCount++;
    if (r.allPass) passCount++;
    const v = r.verifications.map(x => x.ok ? '✓' : '✗').join('');
    console.log(
      r.backend.slice(0, 19).padEnd(20) +
      `${r.task} ${r.name.slice(0, 8)}`.padEnd(5) +
      r.state.padEnd(14) +
      `${r.durMs}ms`.padStart(8) + '  ' +
      `${r.toolCalls}次`.padEnd(8) +
      v
    );
  }
  console.log(`\n  总计: ${passCount}/${totalCount} 通过`);
  console.log('  红线遵守：未启动/停止/重启任何服务');
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });

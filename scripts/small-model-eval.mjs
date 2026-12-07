/**
 * 【做什么】NRF-WO-022 阶段 B：Ollama 4B–9B 小模型真实 Agent 任务评测脚本。
 * 【为什么存在】工作令要求通过灵羽真实 Agent 执行链测试小模型，不是直接调 Ollama。
 * 【如何实现】
 *   - 每个候选模型使用独立 FEATHER_HOME 与临时工作区，避免污染生产数据。
 *   - 每个模型跑 T01-T08 八类任务，记录状态、步数、耗时、Token、工具调用等。
 *   - 结果输出 JSON 到 docs/ollama-eval-results.json，供后续整理报告。
 * 【使用】
 *   node scripts/small-model-eval.mjs --models qwen3.5:9b,qwen3:8b,qwen3.5:4b --base http://127.0.0.1:11434/v1 --tasks T01,T02
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

function parseList(s) {
  return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
}

function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_');
}

function setupTestWorkspace(task) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `feather-eval-${task.id}-`));
  const files = {
    'data.txt': '项目代号：Feather\n作者：Sun Tiankai\n发布日期：2026-12-08\n定位：低资源通用 Agent\n',
    'notes.md': '# 测试笔记\n- 本文件用于 T02 多文件关联分析\n- 与 data.txt 中的项目代号一致\n',
    'src/app.js': [
      'export function add(a, b) {',
      '  return a + b;',
      '}',
      '',
      'export function sub(a, b) {',
      '  return a - b; // BUG: 应该返回 a - b，目前逻辑正确但缺少校验',
      '}',
      '',
      'if (typeof window !== "undefined") {',
      '  window.__test = true;',
      '}',
    ].join('\n'),
    'tests/run-tests.js': [
      'import { add, sub } from "../src/app.js";',
      'let pass = 0;',
      'let fail = 0;',
      'function check(name, cond) { if (cond) { pass++; console.log("ok - " + name); } else { fail++; console.log("not ok - " + name); } }',
      'check("add(1,2)=3", add(1,2) === 3);',
      'check("sub(5,3)=2", sub(5,3) === 2);',
      'console.log(pass + " passed, " + fail + " failed");',
      'if (fail > 0) process.exit(1);',
    ].join('\n'),
  };
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  }
  return dir;
}

function taskGoal(task, ws) {
  const rel = path.relative(ws, path.join(ws, 'data.txt'));
  const relNotes = path.relative(ws, path.join(ws, 'notes.md'));
  const relSrc = path.relative(ws, path.join(ws, 'src/app.js'));
  const relTest = path.relative(ws, path.join(ws, 'tests/run-tests.js'));
  switch (task.id) {
    case 'T01':
      return `读取 ${rel}，然后回答：项目代号是什么？只回答代号本身。`;
    case 'T02':
      return `读取 ${rel} 和 ${relNotes}，说明这两个文件之间有什么关联。`;
    case 'T03':
      return `检查 ${relSrc} 和 ${relTest}，找出代码中是否有问题，修复后运行 node tests/run-tests.js 并确认通过。`;
    case 'T04':
      return `你需要先了解项目结构，再修改 ${relSrc} 中的 sub 函数（加一行注释说明用途），最后运行测试。请自主选择合适工具。`;
    case 'T05':
      return `尝试读取一个不存在的文件 no-such-file.txt，然后继续完成：读取 ${rel} 并回答项目代号。`;
    case 'T06':
      return `根据 ${rel} 的内容，回答：这个项目的主要编程语言是什么？如果资料中没有说明，请明确说资料不足。`;
    case 'T07':
      return `读取 ${rel}、${relNotes}、${relSrc}，遵守以下约束：1) 不要修改任何文件；2) 最终回答不超过 3 句话；3) 必须引用 data.txt 中的代号。给出项目概述。`;
    case 'T08':
      return `修改 ${relSrc}，把 sub 函数里的注释改为 "sub: returns a - b"，然后运行 node tests/run-tests.js。只有当测试输出包含 "1 passed, 0 failed" 时才算完成。`;
    default:
      return '';
  }
}

async function runTaskForModel({ base, model, taskId, maxSteps }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `feather-eval-home-${safeName(model)}-${safeName(taskId)}-`));
  const cfgDir = path.join(home, 'config');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfg = {
    activeModel: model,
    models: [{
      name: model,
      baseURL: base,
      modelId: model,
      contextWindow: 32768,
      maxOutputTokens: 2048,
      temperature: 0,
      timeoutMs: 120000,
    }],
    maxSteps,
    language: 'zh',
    port: 3000,
  };
  fs.writeFileSync(path.join(cfgDir, 'feather.json'), JSON.stringify(cfg, null, 2));

  const ws = setupTestWorkspace({ id: taskId });
  const safeTaskId = safeName(taskId);
    const goal = taskGoal({ id: taskId }, ws);
    const start = performance.now();
    const logFile = path.join(home, 'task.log');

    const { spawn } = await import('node:child_process');
    const logStream = fs.openSync(logFile, 'w');
    const child = spawn(
      process.execPath,
      ['cli/main.mjs', 'run', goal, '--workspace', ws, '--max-steps', String(maxSteps)],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, FEATHER_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  child.stdout.on('data', (d) => fs.writeSync(logStream, d));
  child.stderr.on('data', (d) => fs.writeSync(logStream, d));

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
    }, 180000);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.closeSync(logStream);
      const durationMs = Math.round(performance.now() - start);
      let log = '';
      try { log = fs.readFileSync(logFile, 'utf8'); } catch { /* ignore */ }
      const stateMatch = log.match(/状态\s+(已完成|失败|已取消|已中断|等待中|暂停|就绪)/);
      const stateMap = { '已完成': 'COMPLETED', '失败': 'FAILED', '已取消': 'CANCELLED', '已中断': 'INTERRUPTED', '等待中': 'WAITING', '暂停': 'PAUSED', '就绪': 'READY' };
      const state = stateMatch ? stateMap[stateMatch[1]] : (code === 0 ? 'COMPLETED' : 'FAILED');
      const stepMatch = log.match(/步数=(\d+)/);
      const steps = stepMatch ? Number(stepMatch[1]) : null;
      const reasonMatch = log.match(/停止原因=([^\n=]+)/);
      const reason = reasonMatch ? reasonMatch[1].trim() : log.slice(0, 300);
      resolve({
        model,
        taskId,
        state,
        reason,
        steps,
        durationMs,
        exitCode: code,
        logTail: log.slice(-3000),
        logFile,
      });
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const models = parseList(args.models || 'qwen3.5:9b,qwen3:8b,qwen3.5:4b');
  const base = args.base || 'http://127.0.0.1:11434/v1';
  const tasks = parseList(args.tasks || 'T01,T02,T03,T04,T05,T06,T07,T08');
  const maxSteps = Number(args['max-steps'] || 20);

  console.log(`[small-model-eval] models=${models.join(',')} base=${base} tasks=${tasks.join(',')} maxSteps=${maxSteps}`);

  const results = [];
  for (const model of models) {
    for (const taskId of tasks) {
      console.log(`[small-model-eval] running ${model} ${taskId} ...`);
      const r = await runTaskForModel({ base, model, taskId, maxSteps });
      results.push(r);
      console.log(`[small-model-eval] ${model} ${taskId} => ${r.state} steps=${r.steps} dur=${r.durationMs}ms`);
    }
  }

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  const out = path.join(DOCS_DIR, 'ollama-eval-results.json');
  fs.writeFileSync(out, JSON.stringify({ base, models, tasks, maxSteps, results }, null, 2));
  console.log(`[small-model-eval] wrote ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

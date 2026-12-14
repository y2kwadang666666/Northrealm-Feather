/**
 * NRF-WO-071 CLI 模型身份与取消接线 —— 端到端测试
 *
 * 【做什么】用真实 CLI 子进程 + mock 模型服务验证两处 P0/P1 修复：
 *   - K1（P01 修复）：显式 --model 命中配置条目时，Authorization 用该条目自身 apiKey，
 *     而非全局 active 的 key（此前 adaptive=null 时 key 不覆盖 → 云端 key 发到错误端点 /
 *     所选云端条目拿不到自己的 key）。
 *   - K2（P02 修复）：--dual-agent 时 --abort-after-ms 取消钩子真实生效（此前该钩子注册在
 *     dual 分支 return 之后，双 Agent 自动取消永远不触发）。
 * 【为什么存在】WO-064 已修过 dual 路径的 apiKey（mkRoleCfg），但单 Agent 显式选模型路径
 *   仍留有同类缺陷；--abort-after-ms 是双 Agent 取消的唯一自动验收钩子，失效则该路径无法验证。
 * 【如何验证】模型为模拟（SSE 服务），但走真实 CLI 入口与真实 config 解析，验证的是身份/取消接线。
 * 【与谁关联】cli/main.mjs（loadConfig/cmdRun/abort timer）、models/gateway.mjs（Bearer 头）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `cli-ident-${tag}-`));

/** 记录每次请求 Authorization 头的 SSE 服务：第一轮工具调用（可选），第二轮文本完成。 */
function startCapturingServer({ toolFirst = false } = {}) {
  return new Promise((resolve) => {
    let n = 0;
    const authHeaders = [];
    const srv = http.createServer((req, res) => {
      n += 1;
      authHeaders.push(req.headers.authorization || '');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      if (toolFirst && n === 1) {
        res.write(frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"probe.txt"}' } }] } }] }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
      } else {
        res.write(frame({ choices: [{ delta: { content: 'DONE' } }] }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        res.write(frame({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }));
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      baseURL: `http://127.0.0.1:${srv.address().port}/v1`,
      authHeaders,
      hits: () => n,
      close: () => new Promise((r) => srv.close(r)),
    }));
  });
}

function writeConfig(dir, { activeName, models, topKey }) {
  const cfgPath = path.join(dir, 'feather.json');
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  const cfg = {
    activeModel: activeName,
    baseURL: models[0].baseURL, model: models[0].modelId,
    apiKey: topKey,
    maxSteps: 4, contextWindow: 16384, maxOutputTokens: 2048,
    models,
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  return cfgPath;
}

function runCli(args, env, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(repoRoot, 'cli', 'main.mjs'), ...args], {
      cwd: repoRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

test('K1: 显式 --model 命中条目 → Authorization 用条目自身 key（不用全局 active key）', async () => {
  const srv = await startCapturingServer({ toolFirst: false });
  const dir = tmp('k1');
  const cfgPath = writeConfig(dir, {
    activeName: 'alpha',
    topKey: 'KEY_GLOBAL_ACTIVE',
    models: [
      { name: 'alpha', baseURL: srv.baseURL, modelId: 'mock-alpha', apiKey: 'KEY_ALPHA', provider: 'openai' },
      { name: 'beta', baseURL: srv.baseURL, modelId: 'mock-beta', apiKey: 'KEY_BETA_OWN', provider: 'openai' },
    ],
  });
  try {
    const r = await runCli(
      ['run', '只输出 OK', '--model', 'beta', '--no-adaptive', '--quiet', '--workspace', tmp('ws'), '--data-dir', tmp('data')],
      { FEATHER_CONFIG: cfgPath, FEATHER_LANG: 'en' },
    );
    assert.ok(srv.authHeaders.length >= 1, '应发出真实模型请求');
    // 关键回归：显式选 beta → 必须带 beta 自己的 key，不得用全局 active 的 KEY_GLOBAL_ACTIVE
    assert.ok(
      srv.authHeaders.every((h) => h.includes('KEY_BETA_OWN')),
      `所有请求都应带 beta 自身 key，实际=${JSON.stringify(srv.authHeaders)}`,
    );
    assert.ok(
      srv.authHeaders.every((h) => !h.includes('KEY_GLOBAL_ACTIVE')),
      '不得把全局 active key 发到所选条目的端点',
    );
  } finally { await srv.close(); }
});

test('K2: --dual-agent + --abort-after-ms 取消钩子真实生效（dual 路径在途终止）', async () => {
  // 慢响应服务：让 dual 请求进入在途，等待 abort 触发
  const srv = await new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(frame({ choices: [{ delta: { content: 'TOO-LATE' } }] }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        res.write('data: [DONE]\n\n');
        res.end();
      }, 1500);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const dir = tmp('k2');
  const cfgPath = writeConfig(dir, {
    activeName: 'alpha', topKey: '',
    models: [
      { name: 'alpha', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, modelId: 'mock-a', apiKey: '', provider: 'openai' },
    ],
  });
  try {
    const started = Date.now();
    const r = await runCli(
      ['run', '做个双 Agent 任务', '--dual-agent', '--dual-model', 'alpha', '--rev-model', 'alpha',
        '--abort-after-ms', '300', '--workspace', tmp('ws2'), '--data-dir', tmp('data2')],
      { FEATHER_CONFIG: cfgPath, FEATHER_LANG: 'en' },
      30000,
    );
    const elapsed = Date.now() - started;
    // 修复前：abort timer 在 dual return 之后注册，不触发；请求跑满 1.5s×多步。
    // 修复后：abort 在 300ms 触发，dual 的 Dev 在途请求被中止，进程明显提前结束。
    assert.ok(
      /CANCELLED|已取消|cancel|abort/i.test(r.stdout + r.stderr),
      `dual 取消应有取消标记，stdout=${r.stdout.slice(-400)} stderr=${r.stderr.slice(-400)}`,
    );
    assert.ok(elapsed < 12000, `取消后应快速结束，实际 ${elapsed}ms`);
  } finally { await new Promise((res) => srv.close(res)); }
});

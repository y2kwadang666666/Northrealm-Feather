// Tests for cli-identity.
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
    assert.ok(
      /CANCELLED|已取消|cancel|abort/i.test(r.stdout + r.stderr),
      `dual 取消应有取消标记，stdout=${r.stdout.slice(-400)} stderr=${r.stderr.slice(-400)}`,
    );
    assert.ok(elapsed < 12000, `取消后应快速结束，实际 ${elapsed}ms`);
  } finally { await new Promise((res) => srv.close(res)); }
});

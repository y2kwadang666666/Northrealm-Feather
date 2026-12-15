// Tests for unit.fault-protocol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { runTask, resumeTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { getHealthMonitor, stopAllMonitors, ModelServiceState } from '../runtime/model-health.mjs';

function startFaultServer(script) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const behavior = script();
      if (behavior === '503') {
        res.writeHead(503, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'unavailable', type: 'unavailable' } }));
      }
      if (behavior === 'destroy') {
        return res.destroy();
      }
      if (behavior === 'timeout') {
        return;
      }
      if (behavior === 'truncate') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const payload = JSON.stringify({ choices: [{ delta: { content: 'part' } }] });
        res.write('data: ' + payload + String.fromCharCode(10, 10));
        return res.end();
      }
      if (behavior === 'badprotocol') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'bad protocol', type: 'invalid' } }));
      }
      if (behavior === '404') {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'model not found' } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'done' } }] }) + String.fromCharCode(10, 10));
      res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + String.fromCharCode(10, 10));
      res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }) + String.fromCharCode(10, 10));
      res.write('data: [DONE]' + String.fromCharCode(10, 10));
      return res.end();
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-fault-ws-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-fault-data-'));
const store = createSessionStore(dataDir);
const registry = createToolRegistry({ maxOutputChars: 4000, artifactDir: path.join(dataDir, 'artifacts') });
registerFsTools(registry, createWorkspaceGuard(tmpWs));
registerTerminalTools(registry, createWorkspaceGuard(tmpWs));

function mkSession(baseURL) {
  const s = store.create({ workspace: tmpWs, model: { baseURL, model: 'test-model', contextWindow: 8192, maxOutputTokens: 256 } });
  s.artifactDir = store.artifactDirOf(s.id);
  return s;
}
const CFG = (baseURL) => ({ maxSteps: 5, temperature: 0, maxOutputTokens: 256, contextWindow: 8192, timeoutMs: 8000, workspace: createWorkspaceGuard(tmpWs), model: { baseURL, model: 'test-model' } });

test('503 临时不可用 → 任务进入 WAITING（非无限重试）', async () => {
  const server = await startFaultServer(() => '503');
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '创建 a.txt', registry, config: CFG(baseURL) });
  } finally {
    server.close();
  }
  assert.equal(task.state, 'WAITING', `503 应进入 WAITING，实际 ${task.state}`);
});

test('404 模型不存在 → 不进入 WAITING（CONFIG 错误，不无限等待）', async () => {
  const server = await startFaultServer(() => '404');
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '创建 a.txt', registry, config: CFG(baseURL) });
  } finally {
    server.close();
  }
  assert.notEqual(task.state, 'WAITING', `404 不应进入 WAITING，实际 ${task.state}`);
});

test('连接中断(destroy) → 任务 WAITING 或 FAILED（非悬挂）', async () => {
  const server = await startFaultServer(() => 'destroy');
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '创建 a.txt', registry, config: CFG(baseURL) });
  } finally {
    server.close();
  }
  assert.ok(['WAITING', 'FAILED'].includes(task.state), `连接中断应 WAITING/FAILED，实际 ${task.state}`);
});

test('合法响应 → 任务 COMPLETED', async () => {
  const server = await startFaultServer(() => 'ok');
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '简单回答：1+1 等于几？', registry, config: CFG(baseURL) });
  } finally {
    server.close();
  }
  assert.equal(task.state, 'COMPLETED', `合法响应应 COMPLETED，实际 ${task.state}`);
});

test('恢复后 resumeTask 能继续 WAITING 任务', async () => {
  let mode = '503';
  const server = await startFaultServer(() => mode);
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '创建 a.txt', registry, config: CFG(baseURL) });
  } catch { /* ignore */ }
  if (task.state === 'WAITING') {
    mode = 'ok';
    const resumed = await resumeTask({ session, task, registry, config: CFG(baseURL) });
    assert.notEqual(resumed.state, 'WAITING', `恢复后应离开 WAITING，实际 ${resumed.state}`);
  }
  server.close();
  stopAllMonitors();
});

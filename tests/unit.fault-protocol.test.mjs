/**
 * §NRF-WO-025 §9.2 确定性故障协议与状态机测试（不依赖真实模型在线）
 *
 * 构造隔离测试模型端点（本地 HTTP 服务器），按脚本返回：
 *   - HTTP 503（临时不可用）
 *   - 连接中断（destroy）
 *   - 请求超时（不响应）
 *   - 截断响应
 *   - 错误协议
 *   - 合法恢复响应
 * 验证 Harness 的：
 *   - 错误分类（§8.1）：不同错误不同处理
 *   - 暂时性错误 → WAITING（非无限重试）
 *   - 不可恢复错误（401/404模型）→ CONFIG_ERROR / 不等待
 *   - 恢复后 resumeTask 能继续
 *
 * 【定位】这是确定性协议/状态机测试，验证 Harness 自身行为，
 *   不能称为真实模型自主恢复验收。其价值：Ollama 不可用时也能验证 Harness。
 */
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

/** 启动一个可控故障端点：script 函数 (reqIndex, req) → 响应行为 */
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
        return; // 不响应，让客户端超时
      }
      if (behavior === 'truncate') {
        // 流式但中途截断
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const payload = JSON.stringify({ choices: [{ delta: { content: 'part' } }] });
        res.write('data: ' + payload + String.fromCharCode(10, 10));
        return res.end(); // 提前结束
      }
      if (behavior === 'badprotocol') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'bad protocol', type: 'invalid' } }));
      }
      if (behavior === '404') {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'model not found' } }));
      }
      // 'ok'：合法响应（流式）
      // 【WO-057 P02.6】产品请求始终带 stream:true，服务端按 SSE 返回才是真实协议形态。
      // 原先返回 application/json，被 gateway 按 SSE 解析后内容为空；gateway 现对
      // 非流式响应显式报 MODEL_BAD_STREAM（Fail-Closed），模拟器必须与真实协议一致。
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
  // 503 是暂时性错误 → WAITING（等待服务恢复），非直接 FAILED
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
  // 404 模型不存在不是"服务暂时不可用"，不应进入长期 WAITING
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
  // 连接中断是暂时性错误 → WAITING（或超时后 FAILED），不能悬挂在 RUNNING
  assert.ok(['WAITING', 'FAILED'].includes(task.state), `连接中断应 WAITING/FAILED，实际 ${task.state}`);
});

test('合法响应 → 任务 COMPLETED', async () => {
  const server = await startFaultServer(() => 'ok');
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    // 【WO-057】此用例验证的是"协议合法时任务正常终结"，不应被工程完成判定语义绑架：
    // 原 goal「创建 a.txt 内容为 ok」属施工任务，而模拟服务只回 "done"、不调用任何工具，
    // 按 WO-056-R1 的完成判定应判 FAILED（A/B 实测：改动前同样 FAILED，属既存冲突）。
    // 改为问答型目标，让断言聚焦协议层行为。
    task = await runTask({ session, goal: '简单回答：1+1 等于几？', registry, config: CFG(baseURL) });
  } finally {
    server.close();
  }
  assert.equal(task.state, 'COMPLETED', `合法响应应 COMPLETED，实际 ${task.state}`);
});

test('恢复后 resumeTask 能继续 WAITING 任务', async () => {
  // 先 503 让任务 WAITING，然后恢复为 ok，验证 resumeTask 继续
  let mode = '503';
  const server = await startFaultServer(() => mode);
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const session = mkSession(baseURL);
  let task;
  try {
    task = await runTask({ session, goal: '创建 a.txt', registry, config: CFG(baseURL) });
  } catch { /* ignore */ }
  if (task.state === 'WAITING') {
    mode = 'ok'; // 恢复服务
    const resumed = await resumeTask({ session, task, registry, config: CFG(baseURL) });
    assert.notEqual(resumed.state, 'WAITING', `恢复后应离开 WAITING，实际 ${resumed.state}`);
  }
  server.close();
  stopAllMonitors();
});

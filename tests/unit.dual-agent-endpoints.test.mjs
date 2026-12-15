// Tests for unit.dual-agent-endpoints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveModelByName } from '../runtime/model-config.mjs';

function makeWs(tag) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `dual-ep-${tag}-`));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}
const PASS = 'Checked syntax and export. Verified requirement met, no logic gaps.\n' +
  '{"verdict":"PASS","findings":[],"checks":["syntax OK","export exists"],"evidence":["line 1 correct"]}';

test('EP01: Dev 用端点 A、Reviewer 用端点 B——真实请求各到正确端点', async () => {
  const ws = makeWs('ep01');
  const epA = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }] },
    { text: 'DEV report A.' },
  ], { modelId: 'dev-model-A' });
  const epB = await startMockModel([
    { text: PASS },
  ], { modelId: 'rev-model-B' });
  const cfg = baseCfg(ws);
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js', devCtx: null, revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epA.baseURL, model: 'dev-model-A', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      revConfig: { ...cfg, model: { baseURL: epB.baseURL, model: 'rev-model-B', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' } },
      signal: new AbortController().signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.verdict, 'PASS');
    assert.ok(epA.requests.length >= 2, '端点 A 应收到 Dev 请求');
    assert.ok(epA.requests.every((q) => q.body.model === 'dev-model-A'), '端点 A 只应是 dev-model-A 的请求');
    assert.ok(epB.requests.length >= 1, '端点 B 应收到 Reviewer 请求');
    assert.ok(epB.requests.every((q) => q.body.model === 'rev-model-B'), '端点 B 只应是 rev-model-B 的请求');
    assert.ok(!epA.requests.some((q) => q.body.model === 'rev-model-B'), '端点 A 不得出现 Reviewer 模型');
    assert.ok(!epB.requests.some((q) => q.body.model === 'dev-model-A'), '端点 B 不得出现 Developer 模型');
    assert.equal(r._diag.dev.model, 'dev-model-A');
    assert.equal(r._diag.rev.model, 'rev-model-B');
  } finally { await epA.close(); await epB.close(); }
});

test('EP02: resolveModelByName 精确取条目（不同端点配置）', () => {
  const cfg = {
    models: [
      { name: 'local-ollama', baseURL: 'http://127.0.0.1:11434', modelId: 'spark-4b', provider: 'ollama' },
      { name: 'cloud-openai', baseURL: 'https://api.example.com/v1', modelId: 'gpt-x', provider: 'openai', apiKey: 'sk-test' },
    ],
    activeModel: 'local-ollama',
  };
  const local = resolveModelByName(cfg, 'local-ollama');
  assert.ok(local);
  assert.equal(local.baseURL, 'http://127.0.0.1:11434');
  assert.equal(local.modelId, 'spark-4b');
  assert.equal(local.provider, 'ollama');
  const cloud = resolveModelByName(cfg, 'cloud-openai');
  assert.ok(cloud);
  assert.equal(cloud.baseURL, 'https://api.example.com/v1');
  assert.equal(cloud.modelId, 'gpt-x');
  assert.equal(cloud.provider, 'openai');
  assert.equal(resolveModelByName(cfg, 'nonexistent'), null);
  assert.equal(resolveModelByName({}, 'x'), null);
});

function baseCfg(ws) {
  return { workspace: createWorkspaceGuard(ws), dataDir: path.join(ws, 'data'), maxSteps: 8, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 30000 };
}

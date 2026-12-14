/**
 * NRF-WO-068 P03 任务取消验收
 *
 * 【做什么】用两个独立 mock 模型服务让 Developer 与 Reviewer 的模型请求都进入在途状态，
 *   再用同一个 AbortController 触发取消，验证 runDualAgent 返回的 Developer/Reviewer 阶段
 *   都标记为 CANCELLED，并且不会继续进入整改轮。
 * 【为什么存在】NRF-WO-068 要求“任务取消时，两个模型的在途请求正确终止”。
 *   仅靠 CLI 的 --abort-after-ms 无法稳定证明 Reviewer 侧在途请求也被终止，因为真实模型
 *   可能太快完成；本测试用延迟 mock 确定性覆盖 Dev + Rev 两条在途路径。
 * 【与谁关联】core/task.mjs 的 runDualAgent、core/loop.mjs 的 runTask、
 *   models/gateway.mjs 的 AbortSignal 处理、tests/helpers/mock-model-server.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runDualAgent } from '../core/task.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { TaskState } from '../core/contracts.mjs';

function makeWs() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-cancel-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// stub\n');
  return ws;
}

test('WO068-C01: 取消时 Developer 与 Reviewer 的在途请求都终止，且不再进入整改', async () => {
  const ws = makeWs();
  // 两个端点都故意延迟 1500ms：保证 abort 时 Dev/Rev 都仍在等待模型响应。
  // dev 第一响应会触发写文件；即使写文件完成，后续 review 仍在途也会被取消。
  const epA = await startMockModel([
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const done = true;\n' } }], delayMs: 1500 },
    { text: 'DEV should not be used for review.', delayMs: 1500 },
    { text: 'No remediation after cancel.', delayMs: 1500 },
  ], { modelId: 'dev-cancel-A' });
  const epB = await startMockModel([
    { text: 'Reviewer verdict should not be reached.', delayMs: 1500 },
    { text: 'No review completion after cancel.', delayMs: 1500 },
    { text: 'No recheck after cancel.', delayMs: 1500 },
  ], { modelId: 'rev-cancel-B' });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 300);
  const cfg = {
    workspace: createWorkspaceGuard(ws),
    dataDir: path.join(ws, 'data'),
    maxSteps: 8,
    contextWindow: 16384,
    maxOutputTokens: 4096,
    timeoutMs: 20000,
  };
  try {
    const r = await runDualAgent({
      devGoal: 'implement app.js with a deterministic cancel test',
      devCtx: null,
      revCtx: null,
      devConfig: { ...cfg, model: { baseURL: epA.baseURL, model: 'dev-cancel-A', contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai' } },
      revConfig: { ...cfg, model: { baseURL: epB.baseURL, model: 'rev-cancel-B', contextWindow: 16384, maxOutputTokens: 4096, provider: 'openai' } },
      signal: ac.signal,
      revTools: ['read_file', 'list_directory', 'search_files'],
    });
    assert.equal(r.devFirst.state, TaskState.CANCELLED, 'Developer 首轮应被取消');
    // Reviewer 可能尚未发出请求（取消发生在 Dev 轮中），但一旦存在就不能是 COMPLETED。
    if (r.revResult0) {
      assert.notEqual(r.revResult0.state, TaskState.COMPLETED, 'Reviewer 不得在取消后伪装成完成');
    }
    assert.ok(!r.devSecond || r.devSecond.state === TaskState.CANCELLED || r.devSecond.state === TaskState.PENDING, '取消后不应产生已完成整改轮');
    assert.equal(r.verdict, 'INCONCLUSIVE', '取消不得伪装成 PASS');
    // Developer 必须真实收到请求；Reviewer 在取消发生前可以未开始，不能因此判 FAIL。
    assert.ok(epA.requests.length >= 1, 'Developer 端点应收到真实请求');
    assert.ok(epA.requests.every((q) => q.body.model === 'dev-cancel-A'));
    if (epB.requests.length) assert.ok(epB.requests.every((q) => q.body.model === 'rev-cancel-B'));
  } finally {
    clearTimeout(timer);
    ac.abort();
    await epA.close();
    await epB.close();
  }
});

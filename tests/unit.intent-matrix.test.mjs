// Tests for unit.intent-matrix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const EXPLAIN = '这是一段解释性回答，说明概念与用法。';

async function runGoal(goal) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), '// NOT_IMPLEMENTED\n');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(ws, 'art') });
  registry.setDataDir(path.join(ws, 'data'));
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  const srv = await startMockModel([{ text: EXPLAIN }, { text: EXPLAIN }, { text: EXPLAIN }, { text: EXPLAIN }]);
  const session = createSessionStore(path.join(ws, 'data')).create({
    workspace: ws,
    model: { baseURL: srv.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' },
  });
  const task = await runTask({
    session, goal, registry,
    config: {
      maxSteps: 6, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 20000,
      workspace: guard, dataDir: path.join(ws, 'data'),
    },
  });
  await srv.close();
  return task.state;
}

for (const [id, goal] of [
  ['P1', '实现一个 CLI 命令 count'],
  ['P2', '修复 login 页面的 bug'],
  ['P3', '创建 src/utils.mjs，导出 sum 函数'],
]) {
  test(`${id}: 施工指令无产物 → FAILED（${goal}）`, async () => {
    assert.equal(await runGoal(goal), 'FAILED', '施工指令在无产物时不得判完成');
  });
}

for (const [id, goal] of [
  ['N1', 'Describe a development strategy'],
  ['N2', '解释一下 addEventListener 的用法'],
  ['N3', '分析这段代码的性能问题'],
  ['N4', '如何创建一个 React 项目？'],
  ['N5', '这个 fix 是做什么的？'],
  ['N6', 'What does "create" mean in this context?'],
]) {
  test(`${id}: 咨询讨论 → COMPLETED（${goal}）`, async () => {
    assert.equal(await runGoal(goal), 'COMPLETED', '咨询类任务不得因关键词被误判为施工失败');
  });
}

test('P4: 中文改写指令（"改成"）当前被当作问答 → 假完成（已知限制）', { todo: true }, async () => {
  assert.equal(await runGoal('把 README 里的错别字改成正确拼写'), 'FAILED',
    '已知假阴性：中文改写指令未被识别为施工任务');
});

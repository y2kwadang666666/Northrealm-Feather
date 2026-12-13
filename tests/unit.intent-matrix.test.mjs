/**
 * 任务意图判定正反例矩阵（WO-057 P03）
 *
 * 【做什么】用真实 runTask + 脚本化模型（只回文本、不调工具）跑 10 类典型 goal，
 *   确认"是否要求施工"的判定在真实路径上的行为。
 * 【为什么】总工要求"正反例研究而非扩充关键词"。这套矩阵是研究结论的可执行形式，
 *   同时守住两个方向：不能把讨论误判成施工失败（误伤），也不能把施工指令当成问答（假完成）。
 * 【判定依据】模型全程无工具调用、只给文本回答：
 *   - 判定为施工任务 → 无产物 → FAILED
 *   - 判定为问答任务 → COMPLETED
 * 【已知限制】末例 P4 是"假阴性"方向：中文改写指令（"改成/换成/替换为"）不在关键词表内，
 *   会被当作问答直接完成。这类无法用规则穷举，需用户通过 --inspect / GUI「仅分析」显式声明，
 *   或由 Reviewer 兜底。此处用 todo 标记，不计入通过率，也不假装已解决。
 * 【与谁关联】core/loop.mjs 的 reqImpl / isConsultation 判定。
 */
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

// ── 施工指令（模型未产出文件 → 必须判 FAILED，不能假完成）──
for (const [id, goal] of [
  ['P1', '实现一个 CLI 命令 count'],
  ['P2', '修复 login 页面的 bug'],
  ['P3', '创建 src/utils.mjs，导出 sum 函数'],
]) {
  test(`${id}: 施工指令无产物 → FAILED（${goal}）`, async () => {
    assert.equal(await runGoal(goal), 'FAILED', '施工指令在无产物时不得判完成');
  });
}

// ── 咨询/讨论（模型给文本回答 → 必须 COMPLETED，不能误判为施工失败）──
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

// ── 已知限制：改动类指令缺关键词 → 当前会假完成 ──
test('P4: 中文改写指令（"改成"）当前被当作问答 → 假完成（已知限制）', { todo: true }, async () => {
  // 期望行为：应判 FAILED（要求修改文件但无产物）。
  // 当前行为：COMPLETED。原因是"改成/换成/替换"不在 reqImpl 关键词表内。
  // 不通过扩充关键词修复（会陷入无限列举），改由 --inspect 反向声明或 Reviewer 兜底。
  assert.equal(await runGoal('把 README 里的错别字改成正确拼写'), 'FAILED',
    '已知假阴性：中文改写指令未被识别为施工任务');
});

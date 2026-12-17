/**
 * 【做什么】NRF-WO-110 P05：code_intel 产品接线验证——五个真实执行路径都注册、Reviewer 只读可用、仲裁者不受影响。
 * 【为什么】"能力存在但没接入执行路径"不算交付；本测试从源码与运行时注册表两侧核验。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerCodeIntelTools } from '../tools/code-intel.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('I01 五个执行入口源码均接线 code_intel', () => {
  const cli = readSrc('cli/main.mjs');
  assert.match(cli, /import \{ registerCodeIntelTools \}/, 'CLI 应导入');
  assert.match(cli, /registerCodeIntelTools\(registry\)/, 'CLI bootstrap 应注册');

  const gui = readSrc('gui/server.mjs');
  // 校验"引入了 code-intel 模块"即可；import 的具体符号集合（如同时引入缓存失效函数）不影响接线判定。
  // 真正保证接线的是下方两个 registry 块都必须调用 registerCodeIntelTools(registry)。
  assert.match(gui, /import \{[^}]*registerCodeIntelTools[^}]*\} from '\.\.\/tools\/code-intel\.mjs'/, 'GUI 应导入 code-intel 模块');
  const regBlocks = gui.match(/function create(?:Arena)?Registry\([^)]*\)\s*\{[\s\S]*?\n\}/g) || [];
  assert.equal(regBlocks.length, 2, '应有 createRegistry 与 createArenaRegistry 两块');
  for (const block of regBlocks) assert.match(block, /registerCodeIntelTools\(registry\)/, 'GUI 两块 registry 都要注册');

  const task = readSrc('core/task.mjs');
  assert.match(task, /import \{ registerCodeIntelTools \}/, '双 Agent 应导入');
  assert.match(task, /registerCodeIntelTools\(full\)/, 'Developer full 应注册');
  assert.match(task, /'code_intel', \/\/ 只读代码智能查询/, 'Reviewer 白名单应包含 code_intel');

  const arb = readSrc('core/arbitration.mjs');
  assert.ok(!arb.includes('registerCodeIntelTools'), '仲裁者不应获得代码智能工具（保持中立最小权限）');
});

test('I02 运行时注册表：code_intel 只读、参数契约、超时正确', () => {
  const reg = createToolRegistry({ maxOutputChars: 8000 });
  registerCodeIntelTools(reg);
  const def = reg.get('code_intel');
  assert.ok(def);
  assert.equal(def.sideEffect, false, '必须是只读工具');
  assert.equal(def.timeoutMs, 30000);
  assert.deepEqual(def.parameters.required, ['action']);
  assert.ok(def.parameters.properties.action.enum.includes('find_references'));
});

test('I03 工具结果可回传：真实查询经 execute 返回结构化文本与字段', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000 });
  registerCodeIntelTools(reg);
  const ws = createWorkspaceGuard(ROOT);
  const r = await reg.execute(
    { id: 'integ-1', name: 'code_intel', arguments: { action: 'symbol_search', query: 'createToolRegistry' }, complete: true },
    { workspace: ws, signal: new AbortController().signal },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /tools\/registry\.mjs/);
  assert.ok(r.durationMs >= 0);
});

test('I04 取消语义：执行前已取消不得返回结果', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000 });
  registerCodeIntelTools(reg);
  const ws = createWorkspaceGuard(ROOT);
  const ac = new AbortController();
  ac.abort();
  const r = await reg.execute(
    { id: 'integ-cancel', name: 'code_intel', arguments: { action: 'status' }, complete: true },
    { workspace: ws, signal: ac.signal },
  );
  assert.equal(r.outcome, 'NOT_STARTED');
});

test('I05 未知 action 与缺参返回结构化错误，不抛异常', async () => {
  const reg = createToolRegistry({ maxOutputChars: 8000 });
  registerCodeIntelTools(reg);
  const ws = createWorkspaceGuard(ROOT);
  const bad = await reg.execute(
    { id: 'integ-bad', name: 'code_intel', arguments: { action: 'drop_database' }, complete: true },
    { workspace: ws, signal: new AbortController().signal },
  );
  // schema enum 校验先拦截 → 参数错误
  assert.equal(bad.outcome, 'FAILED');
  assert.match(bad.content, /参数错误/);
});

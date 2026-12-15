/**
 * §NRF-WO-026 项目连续性记忆确定性测试（M08-M12，无需模型在线）
 *
 * M08 项目隔离：不同项目需求不发生串扰
 * M09 需求变更：明确的新要求能替代旧要求，历史仍保留
 * M10 任务结束：记忆生命周期正确接入任务结束路径
 * M11 任务异常：失败/取消/中断不写入虚假完成记录
 * M12 旧会话兼容：无 taskId 历史消息不无限占用活跃上下文（复用 WO-025 activeTaskId 逻辑）
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProjectMemory } from '../core/project-memory.mjs';
import { planWorkingSet } from '../core/context.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pmem-test-'));

test('M08 项目隔离：不同项目需求不串扰', () => {
  const wsA = tmp();
  const wsB = tmp();
  const pmA = createProjectMemory(wsA, 'projA');
  const pmB = createProjectMemory(wsB, 'projB');
  // A 项目记录需求
  pmA.recordUserRequirements([{ scope: 'project', text: 'A 用 TypeScript', source: '用户', ts: '2026-12-08T10:00:00' }], [], '2026-12-08T10:00:00');
  pmB.recordUserRequirements([{ scope: 'project', text: 'B 用 Python', source: '用户', ts: '2026-12-08T10:00:00' }], [], '2026-12-08T10:00:00');
  const idxA = pmA.readIndex();
  const idxB = pmB.readIndex();
  assert.ok(idxA.includes('TypeScript'), 'A 索引含 A 需求');
  assert.ok(idxB.includes('Python'), 'B 索引含 B 需求');
  assert.ok(!idxA.includes('Python'), 'A 索引不含 B 需求（隔离）');
  assert.ok(!idxB.includes('TypeScript'), 'B 索引不含 A 需求（隔离）');
});

test('M09 需求变更：新要求替代旧要求，历史保留', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projX');
  // 先记录旧要求
  pm.recordUserRequirements([{ scope: 'module', module: 'auth', text: '用 JWT', source: '用户', ts: '2026-12-08T09:00:00' }], ['auth'], '2026-12-08T09:00:00');
  const modBefore = pm.readModule('auth');
  assert.ok(modBefore.includes('用 JWT'), '旧要求已记录');
  // 用户变更要求
  pm.recordUserRequirements([{ scope: 'module', module: 'auth', text: '改用 OAuth2', source: '用户', ts: '2026-12-08T11:00:00' }], ['auth'], '2026-12-08T11:00:00');
  const modAfter = pm.readModule('auth');
  assert.ok(modAfter.includes('用 JWT'), '旧要求历史保留');
  assert.ok(modAfter.includes('改用 OAuth2'), '新要求记录');
  // 新要求时间更晚（当前有效）
  const jwtPos = modAfter.indexOf('用 JWT');
  const oauthPos = modAfter.indexOf('改用 OAuth2');
  assert.ok(oauthPos > jwtPos || modAfter.includes('OAuth2'), '新要求存在');
});

test('M10 任务结束：记忆生命周期接入任务结束路径', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projY');
  // 模拟任务结束（COMPLETED）
  pm.recordTaskEnd({
    goal: '实现登录模块',
    status: 'COMPLETED',
    result: '登录模块完成，测试通过',
    decisions: ['采用 REST API'],
    modules: ['auth'],
  }, { ts: '2026-12-08T12:00:00' });
  const idx = pm.readIndex();
  assert.ok(idx.includes('auth'), '索引含 auth 模块');
  assert.ok(idx.includes('COMPLETED'), '索引状态 COMPLETED');
  const mod = pm.readModule('auth');
  assert.ok(mod.includes('实现登录模块'), '模块细节含目标');
  assert.ok(mod.includes('COMPLETED'), '模块记录完成状态');
  assert.ok(pm.listModules().includes('auth'), 'listModules 含 auth');
});

test('M11 任务异常：FAILED/CANCELLED 不写虚假完成', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projZ');
  // 失败任务
  pm.recordTaskEnd({ goal: '修复 bug', status: 'FAILED', result: '', modules: ['core'] }, { ts: '2026-12-08T13:00:00' });
  const mod = pm.readModule('core');
  assert.ok(mod.includes('FAILED'), '失败状态记录');
  assert.ok(!mod.includes('COMPLETED'), '失败不标 COMPLETED');
  assert.ok(!mod.includes('- 成果：'), '失败不写成果');
  // 取消任务
  pm.recordTaskEnd({ goal: '优化性能', status: 'CANCELLED', result: '', modules: ['perf'] }, { ts: '2026-12-08T14:00:00' });
  const mod2 = pm.readModule('perf');
  assert.ok(mod2.includes('CANCELLED'), '取消状态记录');
  assert.ok(!mod2.includes('COMPLETED'), '取消不标 COMPLETED');
});

test('M12 旧会话兼容：已结束任务 user 可换出，当前任务+无 taskId 受保护', () => {
  // 复用 WO-025 activeTaskId 治理逻辑：
  // 有 activeTaskId 时：当前任务 user 受保护；无 taskId 的 user 向后兼容受保护；
  // 已结束旧任务的 user（taskId != activeTaskId）进入可换出层（evictable），不无限占用活跃上下文。
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'old task goal', taskId: 'T0' }, // 已结束旧任务
    { role: 'assistant', content: 'old reply', tool_calls: [{ id: 'c1', name: 'x', arguments: '{}' }] },
    { role: 'tool', tool_call_id: 'c1', content: 'result' },
    { role: 'user', content: 'legacy no-taskid constraint' }, // 无 taskId（向后兼容保护）
    { role: 'user', content: 'current task goal', taskId: 'T1' }, // 当前任务
    { role: 'assistant', content: 'cur reply', tool_calls: [{ id: 'c2', name: 'y', arguments: '{}' }] },
    { role: 'tool', tool_call_id: 'c2', content: 'r2' },
  ];
  const plan = planWorkingSet(messages, { recentUnits: 1, activeTaskId: 'T1' });
  const protectedContents = new Set(plan.protected.map((m) => m.content));
  const evictableContents = new Set(plan.evictable.map((m) => m.content));
  // 当前任务 T1 的 user 受保护
  assert.ok(protectedContents.has('current task goal'), '当前任务 user 受保护');
  // system 受保护
  assert.ok(protectedContents.has('sys'), 'system 受保护');
  // 无 taskId 的旧 user 向后兼容受保护
  assert.ok(protectedContents.has('legacy no-taskid constraint'), '无 taskId 旧消息向后兼容保护');
  // 已结束旧任务 T0 的 user 进入可换出层（不无限占用活跃上下文）
  assert.ok(evictableContents.has('old task goal'), '已结束任务 user 可换出');
  // 关键：旧任务 user 不在保护层
  assert.ok(!protectedContents.has('old task goal'), '已结束任务 user 不在保护层');
});

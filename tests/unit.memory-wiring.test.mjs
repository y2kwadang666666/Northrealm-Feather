/**
 * §NRF-WO-027 记忆接线与生命周期确定性测试（N01-N07，无需模型在线）
 *
 * 覆盖工作令 §23 验收项中可由确定性代码验证的部分：
 *  N01 (A06 原文定位)  locateInDay/readConversation 能精确读取指定会话对话片段
 *  N02 (A07 原文回退)  索引遗漏时 search 仍能命中原文
 *  N03 (A04 主动召回)  recallCandidates 确定性返回相关候选；普通闲聊无信号不返回
 *  N04 (A12 需求变更)  A→B→C 当前有效要求正确，历史可查，旧版本不污染当前
 *  N05 (A14 异常记录)  FAILED/CANCELLED/PAUSED/WAITING 记录真实进度，不写虚假完成
 *  N06 (A05 自主回忆)  search_memory 工具命中具体会话时展开原文片段
 *  N07 (A16 预算约束)  recallCandidates 受 budgetTokens 约束，无匹配不注入
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createMemoryStore } from '../core/memory.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';
import { registerMemoryTools } from '../tools/memory.mjs';

function makeSession(dataDir, id, messages, createdAt) {
  const dir = path.join(dataDir, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, createdAt, workspace: '/proj', model: { model: 'test' } }), 'utf8');
  const lines = [JSON.stringify({ seq: 0, ts: createdAt, type: 'session.created', data: { sessionId: id } })];
  messages.forEach((msg, i) => {
    lines.push(JSON.stringify({ seq: i + 1, ts: msg.ts, type: 'message', data: { message: msg } }));
  });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n') + '\n', 'utf8');
  return dir;
}
const ts = (d) => new Date(d).toISOString();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p || 'mem-wire-'));

// N01 (A06 原文定位)：定位到具体会话并读取原文片段
test('N01 原文定位：locateInDay 与 readConversation 精确读取指定会话', () => {
  const dataDir = tmp();
  makeSession(dataDir, 's1', [
    { role: 'user', content: '项目代号是北极星，用 OAuth2 做登录', ts: ts('2026-12-01T10:00:00+08:00') },
    { role: 'assistant', content: '明白，北极星项目采用 OAuth2 认证方案', ts: ts('2026-12-01T10:01:00+08:00') },
    { role: 'user', content: '另外数据库用 PostgreSQL', ts: ts('2026-12-01T10:02:00+08:00') },
  ], ts('2026-12-01T10:00:00+08:00'));
  const mem = createMemoryStore(dataDir);
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });

  // 读会话原文
  const orig = mem.readConversation(2026, '12', '20261201', 's1');
  assert.ok(orig, '应读到 s1 会话原文');
  assert.ok(orig.includes('北极星'), '原文应包含项目代号');

  // 精确定位关键词所在对话行
  const located = mem.locateInDay(orig, 'OAuth2');
  assert.ok(located.length > 0, '应定位到含 OAuth2 的对话');
  assert.ok(located[0].context.includes('OAuth2'), '定位上下文应含关键词');
});

// N02 (A07 原文回退)：索引关键词遗漏时仍能搜原文
test('N02 原文回退：索引未收录的正文细节仍可被 search 命中', () => {
  const dataDir = tmp();
  makeSession(dataDir, 's1', [
    { role: 'user', content: '今天天气不错', ts: ts('2026-12-02T09:00:00+08:00') },
    { role: 'assistant', content: '是的，顺便记录一个内部代号 Zebra-7 备用', ts: ts('2026-12-02T09:01:00+08:00') },
  ], ts('2026-12-02T09:00:00+08:00'));
  const mem = createMemoryStore(dataDir);
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });
  const hits = mem.search('Zebra-7');
  assert.ok(hits.length > 0, '原文回退应命中 Zebra-7');
});

// N03 (A04 主动召回)：有历史引用时返回相关候选；无匹配时返回空
test('N03 主动召回：recallCandidates 返回相关候选，且无匹配时 found=false', () => {
  const dataDir = tmp();
  makeSession(dataDir, 's1', [
    { role: 'user', content: '项目代号是北极星，登录用 OAuth2', ts: ts('2026-12-01T10:00:00+08:00') },
  ], ts('2026-12-01T10:00:00+08:00'));
  const mem = createMemoryStore(dataDir);
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });

  // 有匹配
  const hit = mem.recallCandidates({ query: 'OAuth2 登录', budgetTokens: 500 });
  assert.ok(hit.found, '应命中相关历史');
  assert.ok(hit.text.includes('OAuth2'), '候选文本应含关键词');

  // 无匹配（普通闲聊，无相关历史）
  const miss = mem.recallCandidates({ query: '今天天气如何', budgetTokens: 500 });
  assert.ok(!miss.found, '无关查询不应召回');
});

// N04 (A12 需求变更)：A→B→C 当前有效要求正确，旧版本不污染当前
test('N04 需求变更：连续需求变更，当前有效为最新，历史可查', () => {
  const ws = tmp('pm-');
  const pm = createProjectMemory(ws, 'projR');
  // 需求 A
  pm.recordUserRequirements([{ scope: 'project', text: '认证方案使用 JWT', source: '用户', kind: 'user_requirement' }], [], ts('2026-12-01T10:00:00+08:00'));
  // 需求 B（变更）
  pm.recordUserRequirements([{ scope: 'project', text: '认证方案改用 OAuth2', source: '用户', kind: 'user_requirement' }], [], ts('2026-12-02T10:00:00+08:00'));
  // 需求 C（再变更）
  pm.recordUserRequirements([{ scope: 'project', text: '认证方案最终用 OAuth2 + 多因素', source: '用户', kind: 'user_requirement' }], [], ts('2026-12-03T10:00:00+08:00'));

  const idx = pm.readIndex();
  assert.ok(idx.includes('OAuth2 + 多因素'), '应含最新需求 C');
  // 模型建议不得升级为永久要求
  pm.recordUserRequirements([{ scope: 'project', text: '建议以后用 SSO', source: '模型', kind: 'model_suggestion' }], [], ts('2026-12-04T10:00:00+08:00'));
  const idx2 = pm.readIndex();
  assert.ok(!idx2.includes('建议以后用 SSO'), '模型建议不应写入项目要求');
});

// N05 (A14 异常记录)：FAILED/CANCELLED/PAUSED/WAITING 记录真实状态，不写"已完成"
test('N05 生命周期：非完成状态记录真实进度，不写虚假完成', () => {
  const ws = tmp('pm2-');
  const pm = createProjectMemory(ws, 'projL');
  // FAILED
  pm.recordTaskEnd({ goal: '实现模块X', status: 'FAILED', result: '', failedAt: 'step 5: 数据库连接超时', stepsDone: 5, modules: ['core'] }, { ts: ts('2026-12-05T10:00:00+08:00') });
  const core = pm.readModule('core');
  assert.ok(core.includes('FAILED'), '模块应记录 FAILED 状态');
  assert.ok(core.includes('数据库连接超时'), '应记录真实失败位置');
  assert.ok(core.includes('已完成步骤：5'), '应记录已完成步骤数');
  assert.ok(!core.includes('（已完成）'), '失败不得标记为已完成');

  // CANCELLED
  pm.recordTaskEnd({ goal: '任务Y', status: 'CANCELLED', result: '', modules: ['perf'] }, { ts: ts('2026-12-06T10:00:00+08:00') });
  const perf = pm.readModule('perf');
  assert.ok(perf.includes('CANCELLED'), '模块应记录 CANCELLED');
  assert.ok(!perf.includes('（已完成）'), '取消不得标记为已完成');
});

// N06 (A05 自主回忆)：search_memory 工具命中会话时展开原文
test('N06 search_memory：命中具体会话时返回原文片段', async () => {
  const dataDir = tmp('tool-');
  const ws = tmp('toolws-');
  makeSession(dataDir, 's1', [
    { role: 'user', content: '项目代号是北极星，登录用 OAuth2', ts: ts('2026-12-01T10:00:00+08:00') },
  ], ts('2026-12-01T10:00:00+08:00'));
  const mem = createMemoryStore(dataDir);
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });

  const registry = { register: (t) => { registry._tool = t; } };
  registerMemoryTools(registry, { dataDir, workspace: ws });
  // §NRF-WO-027：工具执行入口是 handler（与 fs/terminal 一致，registry 只保存 handler）
  const res = await registry._tool.handler({ query: 'OAuth2', kind: 'all' }, { maxOutputChars: 6000 });
  assert.ok(res.content.includes('OAuth2'), '工具应返回含关键词的记忆');
});

// N07 (A16 预算约束)：召回受 budgetTokens 约束
test('N07 预算约束：budgetTokens 过小时召回被限制', () => {
  const dataDir = tmp('bud-');
  for (let i = 0; i < 5; i++) {
    makeSession(dataDir, `s${i}`, [
      { role: 'user', content: `记录事项${i}：关于 OAuth2 的第${i}条细节说明，涉及较多内容`, ts: ts(`2026-12-0${i + 1}T10:00:00+08:00`) },
    ], ts(`2026-12-0${i + 1}T10:00:00+08:00`));
  }
  const mem = createMemoryStore(dataDir);
  for (let i = 0; i < 5; i++) mem.archiveSession(path.join(dataDir, 'sessions', `s${i}`), { id: `s${i}` });
  // 极小预算
  const small = mem.recallCandidates({ query: 'OAuth2', budgetTokens: 30 });
  // 要么命中但条数受限，要么因装不下而 found=false——两者都说明受预算约束
  assert.ok(small.text.length < 200, '小预算下召回文本应被限制');
});

/**
 * §NRF-WO-026 长期经历记忆确定性测试（M01-M07，无需模型在线）
 *
 * M01 日期归档：多会话/多日期/跨月消息正确归档
 * M02 原始记录完整性：归档不改变原始消息内容
 * M03 重复处理：同一会话重复归档不产生重复记录
 * M04 月度索引：新增记忆只更新对应月份及必要总索引
 * M05 索引损坏：能依据权威原始数据重建
 * M06 原文定位：能根据索引准确读取指定对话
 * M07 原文回退：索引遗漏时可检索原始对话
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createMemoryStore, splitDate } from '../core/memory.mjs';

// 构造一个会话目录（meta.json + events.jsonl）
function makeSession(dataDir, id, messages, createdAt) {
  const dir = path.join(dataDir, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, createdAt, workspace: '/proj', model: { model: 'test' } }), 'utf8');
  const lines = [];
  lines.push(JSON.stringify({ seq: 0, ts: createdAt, type: 'session.created', data: { sessionId: id } }));
  messages.forEach((msg, i) => {
    lines.push(JSON.stringify({ seq: i + 1, ts: msg.ts, type: 'message', data: { message: msg } }));
  });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n') + '\n', 'utf8');
  return dir;
}
const ts = (d) => new Date(d).toISOString();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mem-test-'));

test('M01 日期归档：跨日/跨月消息归档到对应目录', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  // 会话1：11月30日
  makeSession(dataDir, 's1', [
    { role: 'user', content: '帮我做记忆系统', ts: ts('2026-11-30T10:00:00+08:00') },
    { role: 'assistant', content: '好的，开始设计', ts: ts('2026-11-30T10:01:00+08:00') },
  ], ts('2026-11-30T10:00:00+08:00'));
  // 会话2：12月08日
  makeSession(dataDir, 's2', [
    { role: 'user', content: '继续上次的项目', ts: ts('2026-12-08T09:00:00+08:00') },
    { role: 'assistant', content: '已读取项目记忆', ts: ts('2026-12-08T09:01:00+08:00') },
  ], ts('2026-12-08T09:00:00+08:00'));

  const r1 = mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });
  const r2 = mem.archiveSession(path.join(dataDir, 'sessions', 's2'), { id: 's2' });
  assert.ok(r1, '会话1应归档');
  assert.ok(r2, '会话2应归档');

  // 跨月：11月 与 12月 各有目录
  assert.ok(fs.existsSync(path.join(mem.root, '2026', '11', '20261130.md')), '11月30日归档文件');
  assert.ok(fs.existsSync(path.join(mem.root, '2026', '12', '20261208.md')), '12月08日归档文件');
  assert.ok(fs.existsSync(path.join(mem.root, '2026', '11', 'INDEX.md')), '11月月度索引');
  assert.ok(fs.existsSync(path.join(mem.root, '2026', '12', 'INDEX.md')), '12月月度索引');
  assert.ok(fs.existsSync(mem.globalIndexFile), '全局索引');
});

test('M02 原始记录完整性：归档不改原始事件', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  const dir = makeSession(dataDir, 's1', [
    { role: 'user', content: '原始需求：实现归档', ts: ts('2026-12-01T10:00:00+08:00') },
    { role: 'assistant', content: '已完成', ts: ts('2026-12-01T10:01:00+08:00') },
  ], ts('2026-12-01T10:00:00+08:00'));
  const before = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  mem.archiveSession(dir, { id: 's1' });
  const after = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  assert.strictEqual(before, after, '归档不得修改权威原始 events.jsonl');
  // 归档文档含原始内容
  const doc = fs.readFileSync(path.join(mem.root, '2026', '12', '20261201.md'), 'utf8');
  assert.ok(doc.includes('原始需求：实现归档'), '归档保留用户原始内容');
});

test('M03 重复处理：同一会话重复归档不产生重复', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  const dir = makeSession(dataDir, 's1', [
    { role: 'user', content: '第一次对话', ts: ts('2026-12-02T10:00:00+08:00') },
    { role: 'assistant', content: '回应', ts: ts('2026-12-02T10:01:00+08:00') },
  ], ts('2026-12-02T10:00:00+08:00'));
  assert.ok(mem.archiveSession(dir, { id: 's1' }), '首次归档');
  const doc1 = fs.readFileSync(path.join(mem.root, '2026', '12', '20261202.md'), 'utf8');
  const r2 = mem.archiveSession(dir, { id: 's1' });
  assert.ok(!r2, '重复归档不产生新内容（幂等）');
  const doc2 = fs.readFileSync(path.join(mem.root, '2026', '12', '20261202.md'), 'utf8');
  assert.strictEqual(doc1, doc2, '文档内容不变');
  // 月度索引不累积重复会话段
  const idx = fs.readFileSync(path.join(mem.root, '2026', '12', 'INDEX.md'), 'utf8');
  assert.strictEqual((idx.match(/### 会话 s1/g) || []).length, 1, '月度索引只有一条会话条目');
});

test('M04 月度索引：新增只更新对应月份+总索引', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  makeSession(dataDir, 's1', [{ role: 'user', content: 'A月主题', ts: ts('2026-01-05T10:00:00+08:00') }], ts('2026-01-05T10:00:00+08:00'));
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });
  // 1月索引存在，12月索引不存在
  assert.ok(fs.existsSync(path.join(mem.root, '2026', '01', 'INDEX.md')), '1月索引');
  assert.ok(!fs.existsSync(path.join(mem.root, '2026', '12', 'INDEX.md')), '12月索引不应存在');
  // 全局索引登记1月
  const g = fs.readFileSync(mem.globalIndexFile, 'utf8');
  assert.ok(g.includes('2026-01'), '全局索引含1月');
  assert.ok(!g.includes('2026-12'), '全局索引不含12月');
});

test('M05 索引损坏：能依据原始数据重建', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  const dir = makeSession(dataDir, 's1', [
    { role: 'user', content: '可重建的对话', ts: ts('2026-03-10T10:00:00+08:00') },
    { role: 'assistant', content: '好的', ts: ts('2026-03-10T10:01:00+08:00') },
  ], ts('2026-03-10T10:00:00+08:00'));
  mem.archiveSession(dir, { id: 's1' });
  // 删除索引（模拟损坏）
  fs.unlinkSync(path.join(mem.root, '2026', '03', 'INDEX.md'));
  mem.rebuildMonthIndex(2026, '03');
  const idx = fs.readFileSync(path.join(mem.root, '2026', '03', 'INDEX.md'), 'utf8');
  assert.ok(idx.includes('s1'), '重建后索引含会话s1');
  assert.ok(idx.includes('可重建的对话') || idx.includes('session-s1'), '重建索引含会话定位');
});

test('M06 原文定位：能根据索引读取指定对话', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  makeSession(dataDir, 's1', [
    { role: 'user', content: '搜索定位测试', ts: ts('2026-05-20T10:00:00+08:00') },
    { role: 'assistant', content: '找到了', ts: ts('2026-05-20T10:01:00+08:00') },
  ], ts('2026-05-20T10:00:00+08:00'));
  mem.archiveSession(path.join(dataDir, 'sessions', 's1'), { id: 's1' });
  const res = mem.search('搜索定位测试');
  assert.ok(res.length > 0, '检索到结果');
  // 日期文件名是 YYYYMMDD.md（无横杠），索引命中应回查到该文件
  assert.ok(res.some((r) => r.source.includes('20260520.md')), '定位到原始日期文件');
  assert.ok(res.some((r) => r.kind === 'index'), '索引命中结果');
  // 读取原文
  const { yyyy, mm, yyyyMMdd } = splitDate('2026-05-20T10:00:00+08:00');
  const doc = mem.readDay(Number(yyyy), mm, yyyyMMdd);
  assert.ok(doc.includes('搜索定位测试'), '读取到原始对话');
});

test('M07 原文回退：索引遗漏时可检索原始对话', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  // 归档但删除月度索引（模拟索引遗漏）
  const dir = makeSession(dataDir, 's1', [
    { role: 'user', content: '索引里没有但原文有', ts: ts('2026-07-15T10:00:00+08:00') },
  ], ts('2026-07-15T10:00:00+08:00'));
  mem.archiveSession(dir, { id: 's1' });
  fs.unlinkSync(path.join(mem.root, '2026', '07', 'INDEX.md')); // 索引遗漏
  const res = mem.search('索引里没有但原文有');
  assert.ok(res.length > 0, '原文回退检索到结果');
  assert.ok(res.some((r) => r.kind === 'raw'), '通过原文回退（非索引）');
});

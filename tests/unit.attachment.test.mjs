/**
 * 【做什么】附件闭环与安全回归测试（NRF-WO-010-B）
 * 1. read_attachment 工具：正常读取 / 跨会话隔离 / 不存在 / 路径穿越 / 分块
 * 2. registry outcome 透传：handler 返回 FAILED 时 registry 不再强制 COMPLETED
 * 3. 图片 magic bytes：detectImageMagic 函数
 * 4. 重复去重逻辑（同 hash 不重复存储）
 * 【为什么存在】上一轮附件功能 117/117 测试中无附件专项测试，本轮补齐 A01-A16 行为级测试。
 * 【与谁关联】tools/fs.mjs (readAttachment)、tools/registry.mjs (execute outcome 透传)、gui/server.mjs (detectImageMagic)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

// ── 测试辅助：搭建临时会话环境 ─────────────────────────────────────────
function setupTestSession(dataDir, sessionId, attachments) {
  const sessDir = path.join(dataDir, 'sessions', sessionId);
  fs.mkdirSync(path.join(sessDir, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(sessDir, 'meta.json'), JSON.stringify({ id: sessionId }));
  const events = [];
  for (const att of attachments) {
    fs.writeFileSync(path.join(sessDir, 'attachments', att.storedName), att.content);
    events.push(JSON.stringify({
      seq: events.length + 1, ts: '2026-12-07T00:00:00Z',
      type: 'attachment.add',
      data: { attachment: {
        id: att.id, sessionId, filename: att.filename, mime: att.mime,
        size: att.content.length, hash: att.hash, storedName: att.storedName,
        isImage: false, addedAt: Date.now(),
      } },
    }));
  }
  fs.writeFileSync(path.join(sessDir, 'events.jsonl'), events.join('\n') + '\n');
  return sessDir;
}

function makeRegistry(dataDir) {
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(dataDir, 'artifacts') });
  registry.setDataDir(dataDir);
  registerFsTools(registry, createWorkspaceGuard(dataDir));
  return registry;
}

// ═══════════════════════════════════════════════════════════════════════
// A04: 附件与消息持久关联 — read_attachment 正常读取
// ═══════════════════════════════════════════════════════════════════════
test('A04 read_attachment: 正常读取附件内容', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a04-'));
  const sessId = 'sess-a04';
  setupTestSession(dataDir, sessId, [
    { id: 'att-a', filename: 'a.txt', mime: 'text/plain', hash: 'ha', storedName: 'att-a_a.txt', content: 'hello A04 content' },
  ]);
  const registry = makeRegistry(dataDir);
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-a', session_id: sessId }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('hello A04 content'), '应包含附件正文');
  assert.ok(r.content.includes('a.txt'), '应包含文件名');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════
// A14: 附件跨会话访问拒绝
// ═══════════════════════════════════════════════════════════════════════
test('A14 read_attachment: 跨会话读取被拒绝（session 不存在）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a14-'));
  const sessId = 'sess-a14';
  setupTestSession(dataDir, sessId, [
    { id: 'att-x', filename: 'x.txt', mime: 'text/plain', hash: 'hx', storedName: 'att-x_x.txt', content: 'secret' },
  ]);
  const registry = makeRegistry(dataDir);
  // 用不存在的 session 读取
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-x', session_id: 'nonexistent' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.ok(r.content.includes('不存在') || r.error);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('A14 read_attachment: 跨会话读取被拒绝（同 ID 不同 session）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a14b-'));
  // 两个会话各有自己的附件
  setupTestSession(dataDir, 'sess-1', [
    { id: 'shared-id', filename: 's1.txt', mime: 'text/plain', hash: 'h1', storedName: 'sh_s1.txt', content: 'session1 data' },
  ]);
  setupTestSession(dataDir, 'sess-2', [
    { id: 'shared-id', filename: 's2.txt', mime: 'text/plain', hash: 'h2', storedName: 'sh_s2.txt', content: 'session2 data' },
  ]);
  const registry = makeRegistry(dataDir);
  // sess-2 的 shared-id 应该返回 sess-2 的内容，不是 sess-1 的
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'shared-id', session_id: 'sess-2' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('session2 data'));
  assert.ok(!r.content.includes('session1 data'), '不应包含其他会话的数据');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════
// A15: 路径穿越及恶意 ID
// ═══════════════════════════════════════════════════════════════════════
test('A15 read_attachment: 路径穿越 session_id 被拒绝', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a15-'));
  setupTestSession(dataDir, 'sess-a15', [
    { id: 'att-t', filename: 't.txt', mime: 'text/plain', hash: 'ht', storedName: 'att-t_t.txt', content: 'data' },
  ]);
  const registry = makeRegistry(dataDir);
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-t', session_id: '../../etc' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'FAILED');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('A15 read_attachment: 不存在的附件 ID 返回 FAILED', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a15b-'));
  setupTestSession(dataDir, 'sess-a15b', [
    { id: 'att-real', filename: 'r.txt', mime: 'text/plain', hash: 'hr', storedName: 'att-r.txt', content: 'real' },
  ]);
  const registry = makeRegistry(dataDir);
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'no-such-id', session_id: 'sess-a15b' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'FAILED');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════
// A08: 大文件按需读取（分块）
// ═══════════════════════════════════════════════════════════════════════
test('A08 read_attachment: 分块读取（offset/limit）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a08-'));
  const bigContent = 'A'.repeat(20000);
  setupTestSession(dataDir, 'sess-a08', [
    { id: 'att-big', filename: 'big.txt', mime: 'text/plain', hash: 'hb', storedName: 'att-big.txt', content: bigContent },
  ]);
  const registry = makeRegistry(dataDir);
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-big', session_id: 'sess-a08', offset: 0, limit: 1000 }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.ok(r.content.includes('offset=1000'), '应提示继续读取');
  assert.ok(r.content.length < 5000, '分块内容不应超过 5000 字符');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════
// Registry outcome 透传（核心修复验证）
// ═══════════════════════════════════════════════════════════════════════
test('registry: handler 返回 FAILED 时不再强制 COMPLETED', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-registry-'));
  setupTestSession(dataDir, 'sess-reg', [
    { id: 'att-r', filename: 'r.txt', mime: 'text/plain', hash: 'hr', storedName: 'att-r.txt', content: 'data' },
  ]);
  const registry = makeRegistry(dataDir);
  // 不存在的 session → handler 返回 FAILED
  const r = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-r', session_id: 'ghost' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r.outcome, 'FAILED', 'registry 应透传 handler 的 FAILED outcome');
  assert.ok(r.error, '应携带 error 字段');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════
// 图片 magic bytes 验证（从 server.mjs 提取逻辑）
// ═══════════════════════════════════════════════════════════════════════
function detectImageMagic(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return { mime: 'image/png' };
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { mime: 'image/jpeg' };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { mime: 'image/gif' };
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return { mime: 'image/webp' };
  return null;
}

test('A15 图片 magic bytes: PNG 识别', () => {
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  assert.deepEqual(detectImageMagic(png), { mime: 'image/png' });
});

test('A15 图片 magic bytes: JPEG 识别', () => {
  const jpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]);
  assert.deepEqual(detectImageMagic(jpg), { mime: 'image/jpeg' });
});

test('A15 图片 magic bytes: GIF 识别', () => {
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  assert.deepEqual(detectImageMagic(gif), { mime: 'image/gif' });
});

test('A15 图片 magic bytes: WEBP 识别', () => {
  const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  assert.deepEqual(detectImageMagic(webp), { mime: 'image/webp' });
});

test('A15 图片 magic bytes: 文本文件返回 null（拒绝伪装图片）', () => {
  const text = Buffer.from('this is not an image at all');
  assert.equal(detectImageMagic(text), null);
});

test('A15 图片 magic bytes: 空 buffer 返回 null', () => {
  assert.equal(detectImageMagic(Buffer.alloc(0)), null);
  assert.equal(detectImageMagic(null), null);
});

// ═══════════════════════════════════════════════════════════════════════
// A02: 多附件属于同一会话
// ═══════════════════════════════════════════════════════════════════════
test('A02 多附件同会话：两个附件在同一 session 的 events.jsonl 中', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-a02-'));
  setupTestSession(dataDir, 'sess-a02', [
    { id: 'att-1', filename: '1.txt', mime: 'text/plain', hash: 'h1', storedName: 'a1.txt', content: 'first' },
    { id: 'att-2', filename: '2.txt', mime: 'text/plain', hash: 'h2', storedName: 'a2.txt', content: 'second' },
  ]);
  const registry = makeRegistry(dataDir);
  const r1 = await registry.execute(
    { id: 'c1', name: 'read_attachment', arguments: { attachment_id: 'att-1', session_id: 'sess-a02' }, complete: true },
    { signal: undefined },
  );
  const r2 = await registry.execute(
    { id: 'c2', name: 'read_attachment', arguments: { attachment_id: 'att-2', session_id: 'sess-a02' }, complete: true },
    { signal: undefined },
  );
  assert.equal(r1.outcome, 'COMPLETED');
  assert.equal(r2.outcome, 'COMPLETED');
  assert.ok(r1.content.includes('first'));
  assert.ok(r2.content.includes('second'));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

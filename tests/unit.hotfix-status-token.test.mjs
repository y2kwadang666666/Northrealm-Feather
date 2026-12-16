/**
 * 底部统计 Token 口径回归。
 *
 * 【做什么】验证 status 快照在 usage 不可用时返回 null，不把占位 0 当成已确认 Token；实测 usage 正常返回数字。
 * 【为什么存在】事件流每轮都会 emit usage，缺失测量时 total_tokens=0/status=unavailable，旧快照直接透传会让界面显示 0 tok。
 * 【如何实现】临时数据目录创建真实事件日志，调用 createSessionStore().statusOf 断言快照字段。
 * 【与谁关联】storage/session.mjs、gui/public/static/app.js（底部与详情 Token 展示）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionStore } from '../storage/session.mjs';

function withStore(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix0901-status-'));
  try {
    const store = createSessionStore(path.join(root, 'data'));
    const session = store.create({
      workspace: root,
      model: { baseURL: 'http://127.0.0.1:1/v1', model: 'm', provider: 'openai', contextWindow: 4096, maxOutputTokens: 256 },
    });
    const task = { id: 't1', createdAt: new Date().toISOString(), state: 'RUNNING', stepIndex: 0 };
    session.events.append('task.created', { task });
    session.events.append('step.started', { taskId: 't1', step: 1 });
    session.events.append('model.request', { taskId: 't1', step: 1 });
    session.events.append('model.done', { taskId: 't1', step: 1, durationMs: 12 });
    return fn(store, session, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('P05: usage 不可用时快照 Token 为 null，但请求数仍真实保留', () => {
  withStore((store, session) => {
    session.events.append('usage', {
      taskId: 't1', step: 1,
      prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 1,
      source: 'unavailable', status: 'unavailable',
    });
    const st = store.statusOf(session.id);
    assert.ok(st?.runtime, 'runtime snapshot should exist');
    assert.equal(st.runtime.totalTokens, null, '未测量不得显示 0 Token');
    assert.equal(st.runtime.promptTokens, null);
    assert.equal(st.runtime.completionTokens, null);
    assert.equal(st.runtime.tokenSource, null);
    assert.equal(st.runtime.requests, 1, '请求数来自真实请求事件，不随 Token 缺失丢失');
  });
});

test('P05: 实测 usage 正常返回数值与来源', () => {
  withStore((store, session) => {
    session.events.append('usage', {
      taskId: 't1', step: 1,
      prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, requests: 1,
      source: 'measured', status: 'measured',
    });
    const st = store.statusOf(session.id);
    assert.equal(st.runtime.totalTokens, 15);
    assert.equal(st.runtime.promptTokens, 10);
    assert.equal(st.runtime.completionTokens, 5);
    assert.equal(st.runtime.tokenSource, 'measured');
  });
});

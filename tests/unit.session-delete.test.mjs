/**
 * 【做什么】0.95 会话删除修复测试：删除会话必须真正删除磁盘数据并从历史列表消失。
 * 【为什么】用户反馈“对话条无法删除”：store 无删除方法，DELETE 路由只删内存 Map，
 *   磁盘 data/sessions/<id> 仍在，GET /api/sessions 读磁盘立即把会话列回来。
 * 【如何验证】
 * - S01 真实 store：remove 删除会话目录与 artifacts、list 不再返回、其它会话不受影响、异常 id Fail-Closed。
 * - S02 真实 GUI HTTP：POST /api/sessions → GET 列表可见 → DELETE 200 → 磁盘目录消失 →
 *   GET 列表消失 → GET 详情 404 → 二次 DELETE 404 → 其它会话保留 → 越界 id 400。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSessionStore } from '../storage/session.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUI_SERVER = path.join(ROOT, 'gui', 'server.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('S01 store.remove：删磁盘会话目录与 artifacts，list 不再返回，保护其它会话与越界 id', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sess-del-store-'));
  const store = createSessionStore(data);
  const a = store.create({ workspace: path.join(data, 'ws'), model: { baseURL: 'http://x/v1', provider: 'openai', model: 'm', contextWindow: 1000, maxOutputTokens: 100 } });
  const b = store.create({ workspace: path.join(data, 'ws'), model: { baseURL: 'http://x/v1', provider: 'openai', model: 'm', contextWindow: 1000, maxOutputTokens: 100 } });
  store.addMessage(a, { role: 'user', content: '保留吗' });
  fs.writeFileSync(path.join(data, 'artifacts', a.id, 'a.txt'), 'x');
  assert.equal(store.list().length, 2);

  // 越界 / 非法 id 一律 Fail-Closed，不删任何东西
  for (const bad of ['', '.', '..', '../x', 'a/b', 'a\\b', '..\\x']) {
    const r = store.remove(bad);
    assert.equal(r.ok, false, `非法 id 应拒绝: ${JSON.stringify(bad)}`);
    assert.equal(r.removed, false);
  }
  assert.ok(fs.existsSync(path.join(data, 'sessions', a.id)));

  const r = store.remove(a.id);
  assert.equal(r.ok, true);
  assert.equal(r.removed, true);
  assert.equal(fs.existsSync(path.join(data, 'sessions', a.id)), false, '会话目录应被删除');
  assert.equal(fs.existsSync(path.join(data, 'artifacts', a.id)), false, 'artifacts 目录应被删除');
  const ids = store.list().map((s) => s.id);
  assert.deepEqual(ids, [b.id], '列表只剩未删除会话');
  assert.equal(store.open(a.id), null, '已删会话不可再打开');
  assert.ok(store.open(b.id), '其它会话仍可打开');

  // 二次删除：会话不存在，removed=false 但不抛错
  const again = store.remove(a.id);
  assert.equal(again.ok, true);
  assert.equal(again.removed, false);
});

test('S02 真实 GUI HTTP：删除会话后磁盘与列表同步移除，其它会话保留，异常 id 拒绝', async () => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sess-del-gui-'));
  fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'config', 'feather.json'), JSON.stringify({
    activeModel: 'm', models: [{ name: 'm', baseURL: 'http://127.0.0.1:9/v1', modelId: 'm', provider: 'openai' }],
    maxSteps: 20, port: 3000, language: 'zh', commandPolicy: { mode: 'deny-list', allow: [] },
  }), 'utf8');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [GUI_SERVER], {
    cwd: ROOT,
    env: { ...process.env, FEATHER_HOME: HOME, FEATHER_GUI_PORT: String(port), FEATHER_LANG: 'zh' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const t0 = Date.now();
    let up = false;
    while (Date.now() - t0 < 15000) {
      try { if ((await fetch(base + '/')).status === 200) { up = true; break; } } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(up, 'GUI 服务应启动');

    // 新建两个会话
    const c1 = await (await fetch(base + '/api/sessions', { method: 'POST' })).json();
    const c2 = await (await fetch(base + '/api/sessions', { method: 'POST' })).json();
    assert.ok(c1.id && c2.id);
    const sessDir = path.join(HOME, 'data', 'sessions', c1.id);
    assert.ok(fs.existsSync(path.join(sessDir, 'meta.json')), '新会话应落盘');

    // 列表可见
    let list = await (await fetch(base + '/api/sessions')).json();
    assert.ok(list.sessions.some((s) => s.id === c1.id), '删除前列表包含目标会话');

    // 删除目标会话
    const del = await fetch(base + '/api/sessions/' + c1.id, { method: 'DELETE' });
    const delBody = await del.json();
    assert.equal(del.status, 200);
    assert.equal(delBody.ok, true);
    assert.equal(delBody.removed, c1.id);

    // 磁盘真删 + 列表真消失 + 详情 404
    assert.equal(fs.existsSync(sessDir), false, '删除后磁盘会话目录应消失');
    list = await (await fetch(base + '/api/sessions')).json();
    assert.equal(list.sessions.some((s) => s.id === c1.id), false, '删除后列表不应再出现该会话');
    assert.ok(list.sessions.some((s) => s.id === c2.id), '其它会话必须保留');
    assert.ok(fs.existsSync(path.join(HOME, 'data', 'sessions', c2.id, 'meta.json')));
    const detail = await fetch(base + '/api/sessions/' + c1.id);
    assert.equal(detail.status, 404, '已删会话详情应 404');

    // 二次删除 → 404
    const del2 = await fetch(base + '/api/sessions/' + c1.id, { method: 'DELETE' });
    assert.equal(del2.status, 404);

    // 越界 / 非法 id → 400 且不误删
    const outside = path.join(HOME, 'data', 'sessions', '..', 'keep.txt');
    fs.writeFileSync(outside, 'keep');
    for (const bad of ['..%2Fkeep.txt', '%2e%2e', 'a%2Fb']) {
      const r = await fetch(base + '/api/sessions/' + bad, { method: 'DELETE' });
      // %2e%2e 被 WHATWG URL 规范化为上级路径（不进入 sessions DELETE 路由 → 404）；
      // 其余非法 id 命中路由校验 → 400。两者都绝不允许 200 或误删。
      assert.ok([400, 404].includes(r.status), `非法 id 必须拒绝: ${bad} -> ${r.status}`);
    }
    assert.ok(fs.existsSync(outside), '越界删除必须被拒绝');
  } finally {
    try { srv.kill('SIGKILL'); } catch {}
  }
});

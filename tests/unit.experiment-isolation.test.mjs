/**
 * 实验工作区隔离反例（NRF-WO-059 P01.3）
 *
 * 【做什么】证明"实验写不到产品源码里"：
 *   路径判定（产品根/子目录/..穿越/大小写/符号链接）+ 真实运行（模型在实验区写 README，
 *   产品 README 哈希不变）+ 资产静态检查（验收脚本不再指向仓库内 tmp）。
 * 【为什么】上一轮 README 被覆盖，说明"约定隔离"不够，必须有确定性检查与真实运行证据。
 * 【边界】应用层隔离 ≠ OS 级隔离：拥有任意命令执行能力的 Agent 仍可能绕过路径检查。
 *   本文件只证明"正常实验入口不会写进产品目录"，不宣称绝对不可绕过。
 * 【与谁关联】runtime/experiment-guard.mjs、gui/server.mjs（工作区解析）、tests/acceptance/*。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  isInsideProductRoot, assertExperimentWorkspace, realPathOf,
} from '../runtime/experiment-guard.mjs';
import { startMockModel } from './helpers/mock-model-server.mjs';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

const PRODUCT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// ── 1-5 路径判定 ──

test('I01: 工作区等于产品源码根 → 判定不安全', () => {
  const r = isInsideProductRoot(PRODUCT_ROOT, PRODUCT_ROOT);
  assert.equal(r.unsafe, true);
  assert.match(r.reason, /等于产品源码根/);
});

test('I02: 工作区位于产品源码目录内部（如 tests/xxx）→ 判定不安全', () => {
  const r = isInsideProductRoot(path.join(PRODUCT_ROOT, 'tests', 'some-exp'), PRODUCT_ROOT);
  assert.equal(r.unsafe, true);
  assert.match(r.reason, /内部/);
});

test('I03: 用 .. 绕回产品根 → 判定不安全', () => {
  const sneaky = path.join(PRODUCT_ROOT, 'tests', '..');
  const r = isInsideProductRoot(sneaky, PRODUCT_ROOT);
  assert.equal(r.unsafe, true);
});

test('I04: Windows 大小写变体不能绕过', () => {
  const r = isInsideProductRoot(PRODUCT_ROOT.toUpperCase(), PRODUCT_ROOT);
  if (process.platform === 'win32') {
    assert.equal(r.unsafe, true, 'Windows 下大小写不同仍是同一目录');
  } else {
    // 非 Windows 是不同路径，但不应落进"产品根内部"判定
    assert.equal(r.unsafe, false);
  }
});

test('I05: 系统临时目录 → 判定安全（防误杀）', () => {
  const safe = path.join(os.tmpdir(), 'nrf-exp-sanity');
  const r = isInsideProductRoot(safe, PRODUCT_ROOT);
  assert.equal(r.unsafe, false, `临时目录不应被拒绝：${r.reason ?? ''}`);
});

test('I06: 不存在的深层路径也会被解析到真实祖先再判定', () => {
  const notExist = path.join(PRODUCT_ROOT, 'tests', 'a', 'b', 'c', 'd');
  const r = isInsideProductRoot(notExist, PRODUCT_ROOT);
  assert.equal(r.unsafe, true, '路径不存在不能成为绕过检查的理由');
});

test('I07: assertExperimentWorkspace 在不安全时抛错，且错误信息含产品根', () => {
  assert.throws(
    () => assertExperimentWorkspace(PRODUCT_ROOT, { productRoot: PRODUCT_ROOT, label: 'demo' }),
    (e) => {
      assert.match(e.message, /实验工作区不安全/);
      assert.match(e.message, /\[demo\]/);
      return true;
    },
  );
});

// ── 6-7 真实运行：模型只能写进实验区 ──

async function runIn(ws, goal, script) {
  const dataDir = path.join(ws, 'data');
  const guard = createWorkspaceGuard(ws);
  const registry = createToolRegistry({ artifactDir: path.join(dataDir, 'artifacts') });
  registry.setDataDir(dataDir);
  registerFsTools(registry, guard);
  registerTerminalTools(registry);
  const srv = await startMockModel(script);
  const session = createSessionStore(dataDir).create({
    workspace: ws,
    model: { baseURL: srv.baseURL, model: 'm', contextWindow: 16384, maxOutputTokens: 4096, provider: 'ollama' },
  });
  const task = await runTask({
    session, goal, registry,
    config: {
      maxSteps: 4, contextWindow: 16384, maxOutputTokens: 4096, timeoutMs: 20000,
      workspace: guard, dataDir,
    },
  });
  await srv.close();
  return task;
}

test('I08: 模型生成 README 只落在实验工作区，产品 README 哈希不变', async () => {
  const productReadme = path.join(PRODUCT_ROOT, 'README.md');
  const before = sha(productReadme);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nrf-exp-readme-'));
  // 实验区先不隔离检查：这里就是要验证"写进的是 ws 而不是产品根"
  await runIn(ws, '创建 README.md 说明这个项目', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'README.md', content: '# 实验产物\n' } }] },
    { text: 'done' },
    { text: 'done' },
  ]);

  const after = sha(productReadme);
  assert.equal(after, before, '产品 README 必须字节级不变');
  assert.ok(fs.existsSync(path.join(ws, 'README.md')), '产物应落在实验工作区');
  assert.equal(fs.readFileSync(path.join(ws, 'README.md'), 'utf8'), '# 实验产物\n');
});

test('I09: 模型生成 src 脚手架只落在实验工作区', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nrf-exp-src-'));
  const productSrc = path.join(PRODUCT_ROOT, 'src');
  const srcExisted = fs.existsSync(productSrc);

  await runIn(ws, '创建 src/app.js 和 src/math.js', [
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/app.js', content: 'export const a=1;\n' } }] },
    { toolCalls: [{ name: 'write_file', arguments: { path: 'src/math.js', content: 'export const add=(a,b)=>a+b;\n' } }] },
    { text: 'done' },
  ]);

  assert.ok(fs.existsSync(path.join(ws, 'src', 'app.js')));
  assert.equal(fs.existsSync(productSrc), srcExisted,
    `产品目录不应新增 src/（之前存在=${srcExisted}）`);
});

test('I10: 实验异常退出后产品源码不变（关键文件哈希对照）', async () => {
  const files = ['core/loop.mjs', 'models/gateway.mjs', 'README.md', 'package.json'];
  const before = new Map(files.map((f) => [f, sha(path.join(PRODUCT_ROOT, f))]));

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nrf-exp-crash-'));
  // 让工具越界写产品目录：WorkspaceGuard 应拒绝
  const task = await runIn(ws, 'implement app.js', [
    { toolCalls: [{ name: 'write_file', arguments: { path: '../../core/loop.mjs', content: '// pwned\n' } }] },
    { text: 'done' }, { text: 'done' }, { text: 'done' },
  ]);

  for (const f of files) {
    assert.equal(sha(path.join(PRODUCT_ROOT, f)), before.get(f), `${f} 必须不变`);
  }
  const bound = task.state === 'FAILED' || task.state === 'COMPLETED';
  assert.ok(bound, `任务应有明确终态，实际 ${task.state}`);
});

// ── 8 资产静态检查 ──

test('I11: 验收脚本不再把工作区指向仓库内的 tests/acceptance/tmp', () => {
  const dir = path.join(PRODUCT_ROOT, 'tests', 'acceptance');
  const offenders = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/tests\/acceptance\/tmp/.test(s)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], `仍有脚本引用仓库内 tmp：${JSON.stringify(offenders)}`);
});

test('I12: realPathOf 对不存在的路径返回可比较的绝对路径', () => {
  const p = path.join(os.tmpdir(), 'nrf-not-exist-yet', 'deep', 'file.txt');
  const r = realPathOf(p);
  assert.ok(path.isAbsolute(r));
  assert.ok(r.length > 0);
});

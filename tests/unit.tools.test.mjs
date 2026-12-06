/**
 * 【做什么】工具层单元测试：参数校验、失败语义、输出预算、文件与命令工具、真值核验。
 * 【为什么存在】P10.1 要求覆盖工具注册/调用、参数校验、输出限制、超时取消。
 * 【如何实现】临时工作空间 + registry，直接调用 execute，断言 outcome 与磁盘真实状态。
 * 【与谁关联】tools/registry、tools/fs、tools/terminal、runtime/paths。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-tools-'));
  const artifactDir = path.join(root, '.artifacts');
  fs.mkdirSync(artifactDir, { recursive: true });
  const workspace = createWorkspaceGuard(root);
  const registry = createToolRegistry({ maxOutputChars: 200, artifactDir });
  registerFsTools(registry);
  registerTerminalTools(registry);
  return { root, workspace, registry, artifactDir };
}

test('参数校验：缺少必填参数 → TOOL_ARG_INVALID', async () => {
  const { workspace, registry } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'read_file', arguments: {}, complete: true },
    { workspace, artifactDir: '' },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'TOOL_ARG_INVALID');
  assert.match(r.content, /缺少必填参数/);
});

test('参数校验：未知参数被拒绝', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'read_file', arguments: { path: 'x.txt', bogus: 1 }, complete: true },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.match(r.content, /未知参数/);
});

test('未知工具 → TOOL_NOT_FOUND', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'no_such_tool', arguments: {}, complete: true },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'TOOL_NOT_FOUND');
});

test('不完整工具调用被拒执行（不得猜参数）', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'write_file', arguments: {}, complete: false, rawArguments: '{"path":"a"' },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'MODEL_INCOMPLETE_TOOL_CALL');
});

test('write_file 真实落盘，且能独立核验内容', async () => {
  const { root, workspace, registry } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'write_file', arguments: { path: 'a/b.txt', content: 'hello-feather' }, complete: true },
    { workspace, artifactDir: '' },
  );
  assert.equal(r.outcome, 'COMPLETED');
  const onDisk = fs.readFileSync(path.join(root, 'a/b.txt'), 'utf8');
  assert.equal(onDisk, 'hello-feather');
  assert.match(r.content, /新建/);
});

test('edit_file 未匹配时不得声称成功', async () => {
  const { root, workspace, registry } = makeEnv();
  fs.writeFileSync(path.join(root, 'e.txt'), 'abc');
  const r = await registry.execute(
    { id: 'c1', name: 'edit_file', arguments: { path: 'e.txt', find: 'zzz', replace: 'yyy' }, complete: true },
    { workspace, artifactDir: '' },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /未找到匹配/);
  assert.equal(fs.readFileSync(path.join(root, 'e.txt'), 'utf8'), 'abc', '文件不得被改动');
});

test('edit_file 命中时真实修改并可核验', async () => {
  const { root, workspace, registry } = makeEnv();
  fs.writeFileSync(path.join(root, 'e.txt'), 'port=8080');
  const r = await registry.execute(
    { id: 'c1', name: 'edit_file', arguments: { path: 'e.txt', find: '8080', replace: '8085' }, complete: true },
    { workspace, artifactDir: '' },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(fs.readFileSync(path.join(root, 'e.txt'), 'utf8'), 'port=8085');
});

test('read_file 支持行范围，不整文件灌入', async () => {
  const { root, workspace, registry } = makeEnv();
  const lines = Array.from({ length: 100 }, (_, i) => `L${i + 1}`).join('\n');
  fs.writeFileSync(path.join(root, 'big.txt'), lines);
  const r = await registry.execute(
    { id: 'c1', name: 'read_file', arguments: { path: 'big.txt', start_line: 10, max_lines: 5 }, complete: true },
    { workspace, artifactDir: '' },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /\[10-14\/100\]/);
  assert.match(r.content, /L10/);
  assert.doesNotMatch(r.content, /L99/);
});

test('输出预算：超限截断 + 全文落 artifact 可回读', async () => {
  const { root, workspace, registry } = makeEnv();
  fs.writeFileSync(path.join(root, 'huge.txt'), 'A'.repeat(500));
  const r = await registry.execute(
    { id: 'c1', name: 'read_file', arguments: { path: 'huge.txt' }, complete: true },
    { workspace, artifactDir: path.join(root, '.artifacts') },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.equal(r.truncated, true, '应被截断');
  assert.ok(r.artifact, '应产生 artifact 文件');
  assert.ok(fs.existsSync(r.artifact), 'artifact 必须真实存在');
  const full = fs.readFileSync(r.artifact, 'utf8');
  assert.equal(full.length >= 500, true, 'artifact 必须保留完整输出');
  assert.match(r.content, /已截断/);
  // ── NRF-WO-006 §P10.2 截断标记计入预算：最终回灌(正文+标记)必须 ≤ maxOutputChars ──
  // 旧实现回灌 = maxOutputChars + 标记长度(WO-005 实测 2000→2105)，标记游离在预算外，
  //   Context Builder 会低估真实发送量。修复后预算即"最终发送上限"。
  assert.ok(r.content.length <= 200,
    `截断后最终回灌必须 ≤ maxOutputChars(200)，实际=${r.content.length}（标记必须计入预算，不得超出）`);
});

// ── NRF-WO-006 §P10.2 直接锁截断预算语义：不同预算值下最终回灌恒 ≤ 预算 ──
// 旧实现回灌 = 预算 + 标记长度（WO-005 实测 2000→2105），标记游离在预算外。
// 修复后预算即"最终发送上限"，对任意预算值 content 长度恒 ≤ maxOutputChars。
test('applyOutputBudget：不同预算值下截断回灌恒 ≤ 预算（标记计入）', async () => {
  for (const budget of [500, 1000, 2000]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `feather-budget-${budget}-`));
    const artifactDir = path.join(root, '.artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    const workspace = createWorkspaceGuard(root);
    const registry = createToolRegistry({ maxOutputChars: budget, artifactDir });
    registerFsTools(registry);
    const p = path.join(root, 'big.txt');
    fs.writeFileSync(p, 'Y'.repeat(budget + 500)); // 超出预算，必触发截断
    const r = await registry.execute(
      { id: 'c1', name: 'read_file', arguments: { path: 'big.txt' }, complete: true },
      { workspace, artifactDir },
    );
    assert.equal(r.outcome, 'COMPLETED');
    assert.equal(r.truncated, true, `budget=${budget} 应截断`);
    assert.ok(r.content.length <= budget,
      `budget=${budget} 最终回灌 ${r.content.length} 必须 ≤ 预算 ${budget}（标记必须计入预算，旧实现会超出~80-120字符）`);
  }
});

test('execute_command 返回真实退出码与输出', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'execute_command', arguments: { command: 'node -e "console.log(1+1)"' }, complete: true },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'COMPLETED');
  assert.match(r.content, /退出码：0/);
  assert.match(r.content, /2/);
});

test('execute_command 非零退出码必须如实返回', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'execute_command', arguments: { command: 'node -e "process.exit(3)"' }, complete: true },
    { workspace, artifactDir },
  );
  assert.match(r.content, /退出码：3/);
});

test('副作用工具超时 → OUTCOME_UNKNOWN（禁止盲目重试）', async () => {
  const { root } = makeEnv();
  const workspace = createWorkspaceGuard(root);

  // 构造一个超时的副作用工具
  const registry = createToolRegistry({ maxOutputChars: 200, artifactDir: path.join(root, '.a') });
  registry.register({
    name: 'slow_write',
    description: '测试用：故意超时',
    parameters: { type: 'object', properties: {}, required: [] },
    sideEffect: true,
    timeoutMs: 150,
    handler: () => new Promise((r) => setTimeout(() => r({ content: 'done' }), 5000)),
  });

  const r = await registry.execute(
    { id: 'c1', name: 'slow_write', arguments: {}, complete: true },
    { workspace, artifactDir: path.join(root, '.a') },
  );
  assert.equal(r.outcome, 'OUTCOME_UNKNOWN');
  assert.match(r.content, /结果未知/);
  assert.match(r.content, /不要重复执行/);
});

test('路径穿越被工具层拦截（Fail-Closed）', async () => {
  const { workspace, registry, artifactDir } = makeEnv();
  const r = await registry.execute(
    { id: 'c1', name: 'read_file', arguments: { path: '../../../etc/passwd' }, complete: true },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'PATH_DENIED');
});

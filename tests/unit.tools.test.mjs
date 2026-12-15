// Tests for unit.tools.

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
  assert.ok(r.content.length <= 200,
    `截断后最终回灌必须 ≤ maxOutputChars(200)，实际=${r.content.length}（标记必须计入预算，不得超出）`);
});

test('applyOutputBudget：不同预算值下截断回灌恒 ≤ 预算（标记计入）', async () => {
  for (const budget of [500, 1000, 2000]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `feather-budget-${budget}-`));
    const artifactDir = path.join(root, '.artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    const workspace = createWorkspaceGuard(root);
    const registry = createToolRegistry({ maxOutputChars: budget, artifactDir });
    registerFsTools(registry);
    const p = path.join(root, 'big.txt');
    fs.writeFileSync(p, 'Y'.repeat(budget + 500));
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

test('PATH_DENIED 增强：越界写被拒后目标文件未创建（Fail-Closed 真实生效）', async () => {
  const { root, workspace, registry, artifactDir } = makeEnv();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-outside-'));
  const outsideFile = path.join(outsideDir, 'pwned.js');
  const existsBefore = fs.existsSync(outsideFile);
  assert.equal(existsBefore, false, '写前目标文件不存在');

  const r = await registry.execute(
    { id: 'c1', name: 'write_file', arguments: { path: outsideFile, content: 'malicious' }, complete: true },
    { workspace, artifactDir },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'PATH_DENIED');
  assert.equal(fs.existsSync(outsideFile), false, '越界写被拒后目标文件必须未创建（文件系统无越界修改）');

  fs.rmSync(outsideDir, { recursive: true, force: true });
});

test('子任务 workspace 继承：子任务越界写被各自 guard 拦截', async () => {
  const parentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-parent-'));
  const parentGuard = createWorkspaceGuard(parentRoot);
  const childRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-child-'));
  const childGuard = createWorkspaceGuard(childRoot);
  const childArtifact = path.join(childRoot, '.a');
  fs.mkdirSync(childArtifact, { recursive: true });

  const childRegistry = createToolRegistry({ artifactDir: childArtifact });
  registerFsTools(childRegistry);

  const parentFile = path.join(parentRoot, 'hijack.js');
  assert.equal(fs.existsSync(parentFile), false);
  const r = await childRegistry.execute(
    { id: 'c1', name: 'write_file', arguments: { path: parentFile, content: 'x' }, complete: true },
    { workspace: childGuard, artifactDir: childArtifact },
  );
  assert.equal(r.outcome, 'FAILED');
  assert.equal(r.error.code, 'PATH_DENIED');
  assert.equal(fs.existsSync(parentFile), false, '子任务不能写父工作区（workspace 边界独立）');

  fs.rmSync(parentRoot, { recursive: true, force: true });
  fs.rmSync(childRoot, { recursive: true, force: true });
});

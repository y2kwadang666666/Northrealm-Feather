/**
 * 【做什么】验证 `extractLastVerification` 的"通过"判据（工作令 §8-E / §20）。
 *
 * 【为什么存在】旧实现 `passed = exit === '0'` 会把 `ls` / `echo` / `cat` / `git status`
 * 这类**无关命令的成功**当成"任务验证已通过"，进而触发"请收尾"纠偏，
 * 让模型草率结束尚未完成的任务。工作令明确禁止"将退出码 0 直接解释为任务完成"。
 *
 * 【如何实现】直接构造 messages（assistant.tool_calls + tool 结果），断言 passed 字段。
 * 纯函数，不调模型、不写磁盘。
 *
 * 【与谁关联】core/context.mjs（extractLastVerification）、core/loop.mjs（verification_passed 纠偏）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { extractLastVerification } from '../core/context.mjs';

/** 构造「一次 execute_command + 其输出」的最小消息序列 */
function msgsWith(cmd, output, exitCode) {
  return [
    { role: 'user', content: '做点事' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_command', arguments: JSON.stringify({ command: cmd }) } }],
    },
    { role: 'tool', tool_call_id: 'c1', content: `命令：${cmd}\n退出码：${exitCode}\n--- stdout ---\n${output}` },
  ];
}

describe('验证证据判定（§8-E：退出码 0 ≠ 任务完成）', () => {
  test('自写脚本 "11 passed, 0 failed" + 退出码 0 → 判定通过', () => {
    const r = extractLastVerification(msgsWith('node test/run-all.js', '11 passed, 0 failed', 0));
    assert.ok(r);
    assert.equal(r.passed, true, '明确的 passed 计数应被判为通过');
    assert.equal(r.exit, '0');
  });

  test('node --test "# pass 189 / # fail 0" + 退出码 0 → 判定通过', () => {
    const r = extractLastVerification(msgsWith('npm test', '# pass 189\n# fail 0', 0));
    assert.ok(r);
    assert.equal(r.passed, true, 'node --test 的 # pass 计数也应被识别');
  });

  test('[§8-E 核心] 无关命令 `ls` 退出码 0 → 不得判定为"验证通过"', () => {
    const r = extractLastVerification(msgsWith('ls', './\t d  src/\t d  test/', 0));
    assert.ok(r, '仍应返回命令信息（供清单展示）');
    assert.equal(r.exit, '0');
    assert.equal(r.passed, false, 'ls 成功只说明命令执行了，不构成任务完成证据');
  });

  test('[§8-E 核心] `echo hi` 退出码 0 → passed 必须为 false', () => {
    const r = extractLastVerification(msgsWith('echo hi', 'hi', 0));
    assert.equal(r.passed, false);
  });

  test('[§8-E 核心] `git status` 退出码 0 → passed 必须为 false', () => {
    const r = extractLastVerification(msgsWith('git status', 'On branch main\nnothing to commit', 0));
    assert.equal(r.passed, false);
  });

  test('有失败计数 "3 passed, 2 failed" → 即使退出码 0 也判 false', () => {
    const r = extractLastVerification(msgsWith('node test.js', '3 passed, 2 failed', 0));
    assert.equal(r.passed, false);
  });

  test('node --test 有失败 "# pass 5 / # fail 2" → 判 false', () => {
    const r = extractLastVerification(msgsWith('npm test', '# pass 5\n# fail 2', 0));
    assert.equal(r.passed, false);
  });

  test('非零退出码 → 判 false（即使输出里有 passed 字样）', () => {
    const r = extractLastVerification(msgsWith('node t.js', '5 passed, 0 failed', 1));
    assert.equal(r.passed, false);
  });

  test('只有 "0 failed" 没有任何通过计数 → 保守判 false（不猜测）', () => {
    const r = extractLastVerification(msgsWith('node t.js', '0 failed', 0));
    assert.equal(r.passed, false, '缺少通过计数时宁可 false，不得把"没报错"当成"验证通过"');
  });

  test('从未执行过命令 → 返回 null', () => {
    const r = extractLastVerification([{ role: 'user', content: '只聊天' }, { role: 'assistant', content: '好的' }]);
    assert.equal(r, null);
  });

  test('取最近一次命令（后续命令覆盖先前结论）', () => {
    const msgs = [
      ...msgsWith('node test/run-all.js', '11 passed, 0 failed', 0),
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c2', type: 'function', function: { name: 'execute_command', arguments: JSON.stringify({ command: 'ls' }) } }],
      },
      { role: 'tool', tool_call_id: 'c2', content: '命令：ls\n退出码：0\n--- stdout ---\nsrc/ test/' },
    ];
    const r = extractLastVerification(msgs);
    assert.ok(r);
    assert.equal(r.cmd, 'ls');
    assert.equal(r.passed, false, '最新一条是 ls，不应沿用更早那次测试的结论');
  });
});

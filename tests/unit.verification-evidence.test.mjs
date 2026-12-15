// Tests for unit.verification-evidence.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { extractLastVerification } from '../core/context.mjs';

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

describe('[§3.2] 完成证据保守识别', () => {
  test('echo 打印 "14 passed" → 不构成验证通过（命令不是测试类）', () => {
    const r = extractLastVerification(msgsWith('echo "14 passed"', '14 passed', 0));
    assert.equal(r.passed, false);
  });

  test('cat 日志（正文含历史 "14 passed"）→ 不构成验证通过', () => {
    const r = extractLastVerification(msgsWith('cat build.log', 'old run: 14 passed\nnow broken', 0));
    assert.equal(r.passed, false, '日志正文里的历史通过记录不得冒充当前验证结论');
  });

  test('node -e 打印 "4 passed" → 不构成验证通过', () => {
    const r = extractLastVerification(msgsWith('node -e print', '4 passed', 0));
    assert.equal(r.passed, false);
  });

  test('"0 passed, 0 failed" → 不构成验证通过（一个用例都没跑）', () => {
    const r = extractLastVerification(msgsWith('node test/x.js', '0 passed, 0 failed', 0));
    assert.equal(r.passed, false, '零通过计数不表示验证成功');
  });

  test('测试命令真实全绿 → 判定通过', () => {
    const r = extractLastVerification(msgsWith('node test/x.js', '14 passed, 0 failed', 0));
    assert.equal(r.passed, true);
  });

  test('命令路径含 test/ 也能被识别为测试命令', () => {
    const r = extractLastVerification(msgsWith('node test/run-all.js', '11 passed, 0 failed', 0));
    assert.equal(r.passed, true, 'run-all.js 属于测试命令');
  });

  test('含子串但不是测试命令（latest/contest）→ 不误判', () => {
    const r1 = extractLastVerification(msgsWith('cat latest.md', '3 passed', 0));
    assert.equal(r1.passed, false);
    const r2 = extractLastVerification(msgsWith('cat contest.txt', '3 passed', 0));
    assert.equal(r2.passed, false);
  });

  test('测试输出被截断（只有半行）→ 保守判 false', () => {
    const r = extractLastVerification(msgsWith('node test/x.js', '12 pas', 0));
    assert.equal(r.passed, false);
  });
});

describe('[§3.3] 验证结果保守失效', () => {
  test('测试通过后又改文件 → 该结果不再作为当前通过证据', () => {
    const msgs = [
      ...msgsWith('node test/run-all.js', '11 passed, 0 failed', 0),
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'w1', type: 'function', function: { name: 'edit_file', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'w1', content: '已修改 a.js' },
    ];
    const r = extractLastVerification(msgs);
    assert.equal(r.passed, false, '改过文件后，旧测试结果不代表当前状态');
    assert.equal(r.stale, true, '应标记为已失效，便于上层观测');
  });

  test('测试通过后没有任何写入 → 仍视为有效证据', () => {
    const msgs = [
      ...msgsWith('node test/run-all.js', '11 passed, 0 failed', 0),
      { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'r1', content: 'body' },
    ];
    const r = extractLastVerification(msgs);
    assert.equal(r.passed, true, '纯只读复查不影响已验证结论');
    assert.equal(r.stale, false);
  });

  test('改文件后又重新跑测试且全绿 → 以最新一次为准', () => {
    const msgs = [
      ...msgsWith('node test/run-all.js', '11 passed, 0 failed', 0),
      { role: 'assistant', content: '', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'write_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'w1', content: 'ok' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'execute_command', arguments: JSON.stringify({ command: 'node test/run-all.js' }) } }] },
      { role: 'tool', tool_call_id: 'c2', content: '命令：node test/run-all.js\n退出码：0\n--- stdout ---\n11 passed, 0 failed' },
    ];
    const r = extractLastVerification(msgs);
    assert.equal(r.passed, true, '重新验证通过应恢复有效状态');
  });
});

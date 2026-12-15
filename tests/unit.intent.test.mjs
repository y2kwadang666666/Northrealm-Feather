/**
 * 【做什么】 回归测试：追加消息的意图分类、待回答问题判定、
 * 以及"停止"链路是否真的接通到服务端任务。
 * 【为什么存在】设计决策要求"新增修复必须有针对性的回归测试"。
 * 这几项能力此前不存在（消息一律当普通追加、停止只断 SSE），
 * 行为一旦回退，用户的问题会被吞掉、停止按钮会失效，必须能被测试挡住。
 * 【如何实现】
 * - 纯函数测试：classifyMessage / findPendingQuestion 的边界与负例；
 * - 源码断言：/api/chat 必须把 AbortSignal 传给 runTask，且存在 /api/cancel；
 * - drive 必须在每个 step 开始时清零注入标志，并在收尾时补答。
 * 【与谁关联】runtime/message-intent.mjs, core/loop.mjs, gui/server.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyMessage, findPendingQuestion, pendingQuestionHint,
  MessageKind, Priority,
} from '../runtime/message-intent.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('消息意图分类', () => {
  test('问题被识别为 question（优先级 HIGH）', () => {
    const cases = [
      '这个项目用的是什么许可证？',
      '现在进度到哪了？',
      '为什么要改这个文件',
      'what is the license?',
      '停止信号要不要传到工具里',
    ];
    for (const c of cases) {
      const r = classifyMessage(c);
      assert.equal(r.kind, MessageKind.QUESTION, `应判为问题: ${c}`);
      assert.equal(r.priority, Priority.HIGH);
      assert.equal(r.control, false);
    }
  });

  test('取消指令被识别为 cancel（优先级 URGENT，control=true）', () => {
    for (const c of ['取消', '停止吧', 'stop', '取消任务', '中断', 'cancel it']) {
      const r = classifyMessage(c);
      assert.equal(r.kind, MessageKind.CANCEL, `应判为取消: ${c}`);
      assert.equal(r.priority, Priority.URGENT);
      assert.equal(r.control, true);
    }
  });

  test('负例：描述"取消按钮"的正常需求不能被误判为取消指令', () => {
    const r = classifyMessage('取消按钮的样式改成蓝色');
    assert.notEqual(r.kind, MessageKind.CANCEL);
    assert.equal(r.control, false);
  });

  test('暂停 / 改目标 / 约束 / 普通任务分类正确', () => {
    assert.equal(classifyMessage('暂停一下').kind, MessageKind.PAUSE);
    assert.equal(classifyMessage('pause').kind, MessageKind.PAUSE);
    assert.equal(classifyMessage('改成只读取 README.md').kind, MessageKind.REDIRECT);
    assert.equal(classifyMessage('注意不要修改 config').kind, MessageKind.CONSTRAINT);
    assert.equal(classifyMessage('必须加单元测试').kind, MessageKind.CONSTRAINT);
    assert.equal(classifyMessage('帮我读一下 package.json').kind, MessageKind.TASK);
  });

  test('空消息与纯空白有确定行为', () => {
    const r = classifyMessage('   ');
    assert.equal(r.reason, 'empty');
    assert.equal(r.control, false);
  });
});

describe('待回答问题判定', () => {
  test('问题之后没有助手回复 → 判定为待回答', () => {
    const msgs = [
      { role: 'user', content: '做点事' },
      { role: 'assistant', content: '好的' },
      { role: 'user', content: '顺便问一下 7 乘 8？', intent: { kind: MessageKind.QUESTION } },
    ];
    const p = findPendingQuestion(msgs);
    assert.ok(p);
    assert.equal(p.content, '顺便问一下 7 乘 8？');
  });

  test('问题之后已有助手回复 → 不再算待回答', () => {
    const msgs = [
      { role: 'user', content: '顺便问一下 7 乘 8？', intent: { kind: MessageKind.QUESTION } },
      { role: 'assistant', content: '56' },
    ];
    assert.equal(findPendingQuestion(msgs), null);
  });

  test('[NRF-WO-020] 插话后模型继续调工具（content 为空）→ 仍判定为待回答', () => {
    // 【为什么必须测】用户在模型**生成过程中**插话，消息会落在本轮 assistant 之前；
    // 该 assistant 通常只有 tool_calls、content 为空。旧实现"遇到 assistant 就返回 null"，
    // 于是问题被永久吞掉（V06 实测：0 次回答，任务照常 COMPLETED，用户永远得不到回应）。
    const msgs = [
      { role: 'user', content: '做点事' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] },
      { role: 'tool', tool_call_id: 'c1', content: 'body' },
      { role: 'user', content: '现在进度如何？', intent: { kind: MessageKind.QUESTION } },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c2', name: 'edit_file', arguments: '{}' }] },
    ];
    const p = findPendingQuestion(msgs);
    assert.ok(p, '工具调用轮次的空 content assistant 不应被当成"已回答"');
    assert.equal(p.content, '现在进度如何？');
  });

  test('[NRF-WO-020] 插话后在工具轮次顺带写了文本 → 视为已回答', () => {
    const msgs = [
      { role: 'user', content: '现在进度如何？', intent: { kind: MessageKind.QUESTION } },
      {
        role: 'assistant',
        content: '已改完两个文件，还差 format.js',
        tool_calls: [{ id: 'c1', name: 'edit_file', arguments: '{}' }],
      },
    ];
    assert.equal(findPendingQuestion(msgs), null);
  });

  test('非 question 类型的追加不会被当成待回答问题', () => {
    const msgs = [
      { role: 'user', content: '做点事' },
      { role: 'user', content: '注意不要改 config', intent: { kind: MessageKind.CONSTRAINT } },
    ];
    assert.equal(findPendingQuestion(msgs), null);
  });

  test('提示文案非空且提到"第一行"', () => {
    const h = pendingQuestionHint();
    assert.ok(h.length > 10);
    assert.match(h, /第一行/);
  });
});

describe('停止链路已真实接通（源码断言）', () => {
  test('/api/chat 必须把 AbortSignal 传给 runTask', () => {
    const src = read('gui/server.mjs');
    assert.match(src, /const controller = new AbortController\(\)/,
      '/api/chat 需为每个任务建立 AbortController');
    assert.match(src, /signal:\s*controller\.signal/,
      'runTask 必须收到 signal，否则停止不生效');
    assert.match(src, /runningTasks\.set\(/, '需要登记正在运行的任务');
  });

  test('存在 /api/cancel 端点且会 abort', () => {
    const src = read('gui/server.mjs');
    assert.match(src, /pathname === '\/api\/cancel'/);
    assert.match(src, /controller\.abort\('user-cancel'\)/);
  });

  test('没有运行中的任务时如实返回，而不是假装已停止', () => {
    const src = read('gui/server.mjs');
    assert.match(src, /action: 'no-running-task'/);
  });

  test('注入的取消类消息直接中止，不写入模型上下文', () => {
    const src = read('gui/server.mjs');
    assert.match(src, /intent\.kind === MessageKind\.CANCEL/);
    assert.match(src, /action: 'cancelling'/);
  });

  test('暂停：安全边界暂停（PAUSED 状态机）', () => {
    const src = read('gui/server.mjs');
    assert.match(src, /pauseRequested/);
    assert.match(src, /action: 'pausing'/);
    const loopSrc = read('core/loop.mjs');
    assert.match(loopSrc, /TaskState\.PAUSED/);
    const contractsSrc = read('core/contracts.mjs');
    assert.match(contractsSrc, /PAUSED: 'PAUSED'/);
    assert.match(contractsSrc, /PAUSED: \['RUNNING', 'CANCELLED'\]/);
  });
});

describe('loop 的追加消费与收尾补答（源码断言）', () => {
  test('每个 step 开始时清零注入标志', () => {
    const src = read('core/loop.mjs');
    assert.match(src, /session\.injectedSinceLastStep = false/);
  });

  test('收尾前若注入未被回答则补一轮（且有一次性保护）', () => {
    const src = read('core/loop.mjs');
    // 【§NRF-WO-020】旧判据 `injectedSinceLastStep && lastUser` 有真实缺陷：
    // 该标志在每个 step 开始时被清零，而用户通常在模型生成过程中插话，
    // 下一个 step 一开始就已归零，收尾时根本看不到 → 问题被静默吞掉。
    // 新判据由 findPendingQuestion 驱动：只有出现"带文本的 assistant"才算已回答。
    assert.match(src, /pendingQ && !task\.pendingQuestionAnswered/);
    assert.match(src, /task\.question_priority/);
  });

  test('待回答问题会进入本轮请求（优先回答）', () => {
    const src = read('core/loop.mjs');
    assert.match(src, /findPendingQuestion\(session\.messages\)/);
    // 【§NRF-WO-020】从"拼进 system 提示"改为"消息末尾临时 user 提醒 + 专门回答轮"。
    // 实测依据（V06/16K）：system 方式下 hint 连续 8 轮都在（355→515 tokens），
    // 模型 8 轮全部无视，且每轮多付 160 tokens 并破坏整段前缀。
    assert.match(src, /\[Harness\] 用户在你执行任务期间提了一个问题/);
    assert.match(src, /_forceAnswerStep/);
  });
});

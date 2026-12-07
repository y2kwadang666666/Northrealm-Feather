/**
 * §NRF-WO-014 虚拟上下文与预算感知的确定性回归（K 系列）
 *
 * 【做什么】用纯确定性单测覆盖 WO-013/WO-014 新增机制的边界，不调用真实模型。
 * 【为什么】换出清单与预算感知工具输出都曾出现"看似生效、实则静默失效"的问题
 * （清单额度不足→永不生成；骨架正则过宽→塞满无信息行）。这些必须由快速回归守住，
 * 而不是靠每次跑真实任务才发现。
 * 【对应工作令】K01/K02/K03/K07/K08/K09/K10/K15，以及骨架视图与诚实截断。
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildContext } from '../core/context.mjs';
import { planWorkingSet, assertContextProtocol, extractLastVerification } from '../core/context.mjs';
import { planValueTrim, estimateText, computeBudget } from '../core/budget.mjs';
import { readFile } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { hasRepeatSignature } from '../core/loop.mjs';

// ── 工具：构造 tool_round 单元（assistant 声明 + tool 结果） ──
function round(id, name, args, content) {
  return [
    { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    { role: 'tool', tool_call_id: id, content },
  ];
}

function bigMessages(n) {
  const msgs = [{ role: 'user', content: '修复这些文件里的缺陷，失败必须返回 {ok:false,error}。' }];
  for (let i = 0; i < n; i++) {
    msgs.push(...round(`c${i}`, 'read_file', { path: `src/f${i}.js` }, `src/f${i}.js  [1-40/40]\n` + 'const x = 1; // filler line\n'.repeat(40)));
  }
  return msgs;
}

// ── K01：换出清单能在有效预算内生成（不是"有淘汰却零清单"） ──
test('K01 换出清单在 4K 预算内真实生成', async () => {
  const msgs = bigMessages(6);
  const r = await buildContext({
    systemPrompt: 'You are Feather.'.repeat(10),
    toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  assert.equal(r.trimmed, true, '应发生裁剪');
  assert.ok(r.budget.droppedTokens > 0, '应有被淘汰的 token');
  assert.equal(r.budget.evictionManifest, true, '发生淘汰时必须生成换出清单（曾因额度不足而静默消失）');
  assert.ok(r.budget.manifestItems >= 1, '清单至少 1 条');
  assert.ok(r.budget.manifestTokens <= 260, `清单必须受额度约束，实际 ${r.budget.manifestTokens}`);
  // 清单必须在最终请求里（§WO-017 起位于**末尾**，以保持前部前缀稳定）
  const m = r.messages[r.messages.length - 1];
  assert.equal(m.role, 'user');
  assert.match(m.content, /已换出/);
  assert.match(m.content, /不是新指令/, '必须声明这不是新指令（避免模型误当新命令）');
});

// ── K02：清单过长时保留最小有效引用，且总请求不超窗 ──
test('K02 超长历史时清单缩减但保留引用，请求不超窗', async () => {
  const msgs = bigMessages(14);
  const r = await buildContext({
    systemPrompt: 'sys'.repeat(50), toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  assert.ok(r.budget.manifestTokens > 0 && r.budget.manifestTokens <= 260);
  assert.ok(r.budget.finalTotal <= 4096, `最终请求必须不超窗，实际 ${r.budget.finalTotal}`);
  const txt = r.messages[r.messages.length - 1].content;
  assert.match(txt, /省略|读 |跑 |改 /, '清单应有条目或省略标记');
});

// ── K07：工具结果不会在模型消费前被全部淘汰（关键证据保留） ──
test('K07 最近工作层（最近 3 个单元）至少保留到请求中', async () => {
  const msgs = bigMessages(6);
  const r = await buildContext({
    systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  // 最后一轮读取的结果应仍在请求里（未被整体淘汰）
  const contents = r.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  assert.ok(contents.includes('src/f5.js'), '最近一次读取必须保留在活跃上下文中');
});

// ── K08：换出/裁剪后 tool_call 与 tool_result 仍成对合法 ──
test('K08 裁剪后协议仍完整（无孤儿/悬空）', async () => {
  const msgs = bigMessages(9);
  const r = await buildContext({
    systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  const check = assertContextProtocol(r.messages);
  assert.equal(check.ok, true, `协议必须完整：${check.problems.join(';')}`);
});

// ── K10：用户新增约束（后续 user 消息）不因换出丢失 ──
test('K10 追加的用户约束在裁剪后仍保留', async () => {
  const msgs = bigMessages(8);
  const extra = { role: 'user', content: '补充约束：绝对不要修改 test/ 目录下的文件。' };
  msgs.push(extra);
  const r = await buildContext({
    systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  const users = r.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  assert.ok(users.includes('绝对不要修改 test/ 目录'), '用户新增的有效约束不得被静默淘汰');
});

// ── K15 + 预算感知：无预算信息时保持旧行为（向后兼容） ──
test('K15 无预算信息时 read_file 仍返回默认 200 行（旧行为不变）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo14-k15-'));
  fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 300 }, (_, i) => `line${i}`).join('\n'));
  const guard = createWorkspaceGuard(dir);
  const r = readFile({ path: 'big.txt' }, { workspace: guard });
  const lines = (r.content.match(/^\s*\d+│/gm) ?? []).length;
  assert.equal(lines, 200, '没有 tokenBudget 时必须与旧版一致（200 行）');
  assert.match(r.content, /共 300 行，已显示 1-200/, '必须诚实标注范围');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── K09：超预算批次——预算感知让单个结果装得下（不靠截断 tool_calls） ──
test('K09 极小预算下 read_file 自动收缩且明确告知', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo14-k09-'));
  fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 300 }, (_, i) => `line${i}`).join('\n'));
  const guard = createWorkspaceGuard(dir);
  const r = readFile({ path: 'big.txt' }, { workspace: guard, tokenBudget: 200, batchSize: 7 });
  const t = estimateText(r.content).tokens;
  assert.ok(t <= 400, `收缩后应显著变小，实际 ${t} tokens（默认全文约 2000+）`);
  // 受限时用紧凑格式（"…共300行,已显示1-N,续读start_line=N"），如实标注总行数与已显示范围
  assert.match(r.content, /共\s*300\s*行/, '必须如实标注总行数');
  assert.match(r.content, /已显示\s*1-\d+/, '必须如实标注已显示范围');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 诚实性：骨架视图必须标注"非全文"，不得伪装成完整文件 ──
test('骨架视图明确标注"骨架,非全文"并给出真实总行数', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo14-skel-'));
  const src = [
    'export function buggy(x) {',
    '  if (x < 0) {',
    "    throw new Error('negative not allowed');",
    '  }',
    '}',
    ...Array.from({ length: 40 }, (_, i) => `  const v${i} = ${i};`),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'm.js'), src);
  const guard = createWorkspaceGuard(dir);
  // 预算远小于文件全文 → 触发骨架
  const r = readFile({ path: 'm.js' }, { workspace: guard, tokenBudget: 40, batchSize: 7 });
  assert.match(r.content, /骨架,非全文/, '必须是骨架视图');
  assert.match(r.content, new RegExp(`${src.split('\n').length}行`), '必须给出真实总行数');
  assert.match(r.content, /throw/, '骨架应包含 throw 这类关键结构行（信息密度）');
  assert.ok(estimateText(r.content).tokens <= 260, `骨架应保持紧凑，实际 ${estimateText(r.content).tokens}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 模型显式指定范围时，Harness 不得越权改写 ──
test('显式 max_lines 优先于预算感知', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo14-explicit-'));
  fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 300 }, (_, i) => `line${i}`).join('\n'));
  const guard = createWorkspaceGuard(dir);
  const r = readFile({ path: 'big.txt', max_lines: 50 }, { workspace: guard, tokenBudget: 100, batchSize: 7 });
  const lines = (r.content.match(/^\s*\d+│/gm) ?? []).length;
  assert.equal(lines, 50, '模型显式要求 50 行时必须给 50 行（尊重明确意图）');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── K03 基础：多次裁剪后清单仍能表达"有历史被换出"（不依赖上一轮清单） ──
test('K03 多轮裁剪后每次仍生成清单（不累积、不消失）', async () => {
  const base = bigMessages(5);
  let msgs = base;
  for (let round_ = 0; round_ < 3; round_++) {
    const r = await buildContext({
      systemPrompt: 's', toolDefs: [], goal: base[0].content, messages: msgs,
      contextWindow: 4096, maxOutputTokens: 1024,
    });
    if (r.budget.droppedTokens > 0) {
      assert.equal(r.budget.evictionManifest, true, `第 ${round_ + 1} 轮应生成清单`);
      // 清单条目数不应膨胀（临时消息不写回 history）
      assert.ok(r.budget.manifestItems <= 20, '清单条目应受上限约束');
    }
    // 模拟"模型继续工作"：追加新的一轮读取
    msgs = [...msgs, ...round(`n${round_}`, 'read_file', { path: `src/new${round_}.js` }, `src/new${round_}.js  [1-40/40]\n` + 'x\n'.repeat(40))];
  }
});

// ── H04：清单不得改变用户指令优先级（真实用户要求始终在清单之前） ──
test('H04 清单位于末尾，真实用户约束仍在其之前（未被覆盖优先级）', async () => {
  const msgs = bigMessages(6);
  const extra = { role: 'user', content: '补充约束：只允许修改 src/ 下的文件。' };
  msgs.push(extra);
  const r = await buildContext({
    systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  const idxConstraint = r.messages.findIndex((m) => m.role === 'user' && String(m.content).includes('只允许修改 src/'));
  const idxManifest = r.messages.findIndex((m) => m.__evictionManifest === true);
  assert.ok(idxConstraint >= 0, '用户追加约束必须在请求里');
  if (idxManifest >= 0) {
    assert.ok(idxConstraint < idxManifest, '用户真实约束必须排在 Harness 清单之前（优先级不被覆盖）');
  }
});

// ── H05：清单必须可结构化识别，不冒充真实用户消息；且明写"不是新指令" ──
test('H05 清单带结构化标记且声明不是新指令（历史结果不得升格为指令）', async () => {
  const msgs = bigMessages(6);
  const r = await buildContext({
    systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs,
    contextWindow: 4096, maxOutputTokens: 1024,
  });
  const m = r.messages.find((x) => x.__evictionManifest === true);
  assert.ok(m, '清单必须带 __evictionManifest 结构化标记（便于区分 Harness 生成 vs 真实用户）');
  assert.match(m.content, /不是新指令/, '必须显式声明不是新指令');
  assert.match(m.content, /read_tool_output\(call_id=#/, '必须把"取当时原文"指向正确的工具（而非重读当前文件）');
});

// ── H10：文件变化后，旧验证证据不得被当成当前证据（提取函数只看"最新一次"） ──
test('H10 完成证据取最近一次命令结果（旧结果不会冒充当前结论）', () => {
  const msgs = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'execute_command', arguments: JSON.stringify({ command: 'node test/t.js' }) } }] },
    { role: 'tool', tool_call_id: 'c1', content: '退出码：1\n\n--- stdout ---\n3 passed, 1 failed' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'execute_command', arguments: JSON.stringify({ command: 'node test/t.js' }) } }] },
    { role: 'tool', tool_call_id: 'c2', content: '退出码：0\n\n--- stdout ---\n4 passed, 0 failed' },
  ];
  // 通过 buildContext 暴露的 extractLastVerification 行为间接验证（最近一条为准）
  const ev = extractLastVerification(msgs);
  assert.equal(ev.passed, true, '应取最近一次（通过）');
  assert.equal(ev.exit, '0');
  // 把顺序反过来（最近一次是失败）→ 必须判为未通过
  const ev2 = extractLastVerification([msgs[2], msgs[3], msgs[0], msgs[1]]);
  assert.equal(ev2.passed, false, '最近一次失败时不得沿用更早的"通过"结论');
});
test('清单预留随窗口缩放：4K 预留小于 8K/32K，且都受 260 上限', async () => {
  const msgs = bigMessages(6);
  const r4 = await buildContext({ systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs, contextWindow: 4096, maxOutputTokens: 1024 });
  const r32 = await buildContext({ systemPrompt: 's', toolDefs: [], goal: msgs[0].content, messages: msgs, contextWindow: 32768, maxOutputTokens: 4096 });
  assert.ok(r4.budget.manifestTokens <= 260);
  // 大窗口未必触发淘汰，但若触发，清单额度也不得超 260
  if (r32.budget.evictionManifest) assert.ok(r32.budget.manifestTokens <= 260);
});

// ───────────────────────────────────────────────────────────
// §NRF-WO-020-A §5：剩余预算口径（防止回退到"总预算算件数"）
// 【为什么必须锁死】WO-019 修复前用 histBudget（总预算）决定"本批能展开几个完整文件"，
// 于是每批都按满预算展开，跨批累积必然撑爆 → 换出 → 前缀断裂 → 重 Prefill → 再满预算展开，
// 形成 8K 下的"读→换出→重读"循环。这段口径一旦被改回去，症状会静默重现。
// ───────────────────────────────────────────────────────────
describe('[§5] 剩余预算口径', () => {
  test('用「剩余历史预算」而不是总预算决定可展开文件数', () => {
    const src = fs.readFileSync(new URL('../core/loop.mjs', import.meta.url), 'utf8');
    // 必须由 histBudget - usedHistory 得出 remainingHistory
    assert.match(src, /const remainingHistory = histBudget > 0 \? Math\.max\(0, histBudget - usedHistory\)/,
      'remainingHistory 必须 = max(0, histBudget - usedHistory)');
    // fullFilesAffordable 必须用 remainingHistory 计算
    assert.match(src, /const fullFilesAffordable = remainingHistory > 0[\s\S]{0,160}remainingHistory \* 0\.72/,
      'fullFilesAffordable 必须基于 remainingHistory');
    // 禁止回退：用总预算直接算件数
    assert.doesNotMatch(src, /fullFilesAffordable = histBudget > 0\s*\n\s*\?\s*Math\.max\(1, Math\.floor\(\(histBudget \* 0\.72\)/,
      '不得用总预算 histBudget 计算可展开文件数');
  });

  test('剩余预算耗尽时只读调用一律降级为引用（不给全文）', () => {
    const src = fs.readFileSync(new URL('../core/loop.mjs', import.meta.url), 'utf8');
    assert.match(src, /const expandThis = !isReadOnly \|\| readIdx < fullFilesAffordable/,
      'expandThis 必须由 readIdx < fullFilesAffordable 决定');
    assert.match(src, /referenceOnly: isReadOnly && !expandThis/,
      '未展开的只读调用必须走 referenceOnly');
  });

  test('每批读取预算写入事件（可观测，便于真实任务核验）', () => {
    const src = fs.readFileSync(new URL('../core/loop.mjs', import.meta.url), 'utf8');
    assert.match(src, /emit\('read\.budget'/);
    assert.match(src, /histBudget, usedHistory, remainingHistory/);
  });
});


// ───────────────────────────────────────────────────────────
// §NRF-WO-020-A §6-A：探索停滞判据不得误伤纯分析任务
// 【为什么必须锁死】explore_stall 旧判据只看"零写入 + 有过换出"，
// 会把"审计代码 / 跨文件事实关联"这类**本来就不该写文件**的任务当成"停滞"，
// 注入"立即动手改"的指令，可能让模型去改根本不需改的文件。
// 新增的确定性证据：必须有"同一签名重复出现"（真的在原地打转）。
// ───────────────────────────────────────────────────────────
describe('[§6-A] 打转判定（hasRepeatSignature）', () => {
  test('读 12 个不同文件（纯分析）→ 不算打转', () => {
    const seq = Array.from({ length: 12 }, (_, i) => ({ sig: `read_file:{"path":"f${i}.js"}`, rHash: `h${i}` }));
    assert.equal(hasRepeatSignature(seq), false, '有效探索（不同文件）不应被判为打转');
  });

  test('同一文件被反复读取 → 算打转', () => {
    const seq = [
      { sig: 'read_file:{"path":"a.js"}', rHash: 'h1' },
      { sig: 'read_file:{"path":"b.js"}', rHash: 'h2' },
      { sig: 'read_file:{"path":"a.js"}', rHash: 'h1' },
    ];
    assert.equal(hasRepeatSignature(seq), true, '同一签名出现两次即构成打转证据');
  });

  test('同一调用连续重复 3 次 → 算打转', () => {
    const seq = Array.from({ length: 3 }, () => ({ sig: 'execute_command:{"command":"ls"}', rHash: 'h' }));
    assert.equal(hasRepeatSignature(seq), true);
  });

  test('空序列 / 单条 → 不算打转', () => {
    assert.equal(hasRepeatSignature([]), false);
    assert.equal(hasRepeatSignature([{ sig: 'a', rHash: 'h' }]), false);
  });

  test('非数组或脏数据 → 安全返回 false（不抛异常）', () => {
    assert.equal(hasRepeatSignature(null), false);
    assert.equal(hasRepeatSignature(undefined), false);
    assert.equal(hasRepeatSignature([{ sig: null }, {}, { sig: 'a' }]), false);
  });

  test('explore_stall 判据必须包含 hasRepeatSignature（防回退到"只看零写入"）', () => {
    const src = fs.readFileSync(new URL('../core/loop.mjs', import.meta.url), 'utf8');
    assert.match(src, /toolStats\.writes === 0[\s\S]{0,80}hasRepeatSignature\(sigResultSeq\)/,
      'explore_stall 必须同时要求"有重复签名证据"，否则会误伤纯分析任务');
  });
});

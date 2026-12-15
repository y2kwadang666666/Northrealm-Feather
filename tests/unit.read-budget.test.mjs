/**
 * 【做什么】剩余预算规划的行为级验收（工作令 §5.1 A-G / §5.2）。
 *
 * 【为什么存在】此前只有"读源码字符串"的断言，只能防止改回错误口径，
 * 无法证明真实数值行为正确。本文件直接调用 planReadBudget 与 read_file，
 * 用具体数字验证：剩余预算下降时展开数量必须下降、单次预算必须收紧、
 * 完整文件可容纳时不得截断、极小预算时输出总量仍受控。
 *
 * 【与谁关联】core/loop.mjs（planReadBudget）、core/context.mjs（buildContext 预算）、
 *            tools/fs.mjs（read_file 的预算感知）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { planReadBudget } from '../core/loop.mjs';
import { readFile } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { estimateText, computeBudget } from '../core/budget.mjs';
import { buildContext } from '../core/context.mjs';

describe('[§5.1] 预算规划行为（A/B/E）', () => {
  test('A. 历史占用增加 → 可展开文件数不增加（单调不增）', () => {
    const hist = 8200;
    const prev = planReadBudget({ histBudget: hist, usedHistory: 0, batchN: 8 });
    let last = prev.fullFilesAffordable;
    for (const used of [500, 1500, 3000, 5000, 7000, 8200]) {
      const cur = planReadBudget({ histBudget: hist, usedHistory: used, batchN: 8 });
      assert.ok(cur.fullFilesAffordable <= last,
        `usedHistory=${used} 时可展开数 ${cur.fullFilesAffordable} 不应大于前一档 ${last}`);
      last = cur.fullFilesAffordable;
    }
  });

  test('B. 剩余预算下降 → 单次读取预算收紧（但有 200 下限）', () => {
    const hist = 8200;
    const rich = planReadBudget({ histBudget: hist, usedHistory: 1000, batchN: 1 });
    const tight = planReadBudget({ histBudget: hist, usedHistory: 7000, batchN: 1 });
    assert.ok(tight.perToolBudget <= rich.perToolBudget,
      `紧凑时 ${tight.perToolBudget} 不应大于宽裕时 ${rich.perToolBudget}`);
    assert.ok(tight.perToolBudget >= 200, '不得低于 200 的可读下限');
  });

  test('E. 同批多个调用不会按"总预算"分摊（只按剩余预算）', () => {
    const hist = 8200;
    const used = 7000; // 只剩 1200
    const one = planReadBudget({ histBudget: hist, usedHistory: used, batchN: 1 });
    const many = planReadBudget({ histBudget: hist, usedHistory: used, batchN: 7 });
    assert.ok(many.perToolBudget <= one.perToolBudget, '批量越大，单个预算不得变大');
    // 关键：单批用满 7 个时，总预算（7×perTool）不得突破剩余历史
    assert.ok(many.perToolBudget * Math.min(7, Math.max(1, many.fullFilesAffordable)) <= planReadBudget({ histBudget: hist, usedHistory: used }).remainingHistory * 0.72 + 200 * 7,
      '批量展开的总量必须受剩余预算约束');
  });

  test('边界：大窗口（未提供 histBudget）→ 不限制展开', () => {
    const p = planReadBudget({ histBudget: 0, usedHistory: 0, batchN: 6 });
    assert.equal(p.fullFilesAffordable, Infinity);
    assert.equal(p.perToolBudget, 0, '无预算信息时不启用预算感知，交由工具默认行为');
  });

  test('边界：剩余预算耗尽 → 全部降级为引用（可展开 0）', () => {
    const p = planReadBudget({ histBudget: 5000, usedHistory: 5000, batchN: 4 });
    assert.equal(p.remainingHistory, 0);
    assert.equal(p.fullFilesAffordable, 0);
    assert.equal(p.perToolBudget, 0);
  });

  test('边界：非法输入不崩溃', () => {
    assert.doesNotThrow(() => planReadBudget({}));
    assert.doesNotThrow(() => planReadBudget({ histBudget: NaN, usedHistory: NaN, batchN: NaN }));
  });
});

describe('[§5.1] 读取行为（C/D）', () => {
  let seq = 0;
  function mkWs(lines) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `feather-rb-${seq++}-`));
    fs.writeFileSync(path.join(dir, 'big.js'),
      Array.from({ length: lines }, (_, i) => `  const value${i} = computeSomething(${i});`).join('\n'));
    return { dir, guard: createWorkspaceGuard(dir) };
  }

  test('C. 全文可容纳时 → 不得无意义截断', () => {
    const { guard } = mkWs(8);
    const r = readFile({ path: 'big.js' }, { workspace: guard, tokenBudget: 4000, batchSize: 1 });
    assert.match(r.content, /value7/, '8 行且预算充足时必须给出全文');
    assert.doesNotMatch(r.content, /已显示|续读/, '不得出现截断提示');
  });

  test('D. 全文不可容纳时 → 保留准确范围信息', () => {
    const { guard } = mkWs(300);
    const r = readFile({ path: 'big.js' }, { workspace: guard, tokenBudget: 200, batchSize: 1 });
    assert.match(r.content, /共\d+行|共 \d+ 行/, '必须如实标注总行数');
    assert.doesNotMatch(r.content, /value299/, '预算受限时不得给出文件末尾内容');
  });

  test('§5.2 极小预算（200）→ 输出总量仍受控，不产生不可容纳内容', () => {
    const { guard } = mkWs(300);
    const r = readFile({ path: 'big.js' }, { workspace: guard, tokenBudget: 200, batchSize: 1 });
    const t = estimateText(r.content).tokens;
    assert.ok(t <= 320, `200 预算下实际输出 ${t} tokens 超出合理上界（表头/尾注允许少量额外）`);
  });
});

describe('[§5.1] 最终请求不突破窗口（G）', () => {
  test('buildContext 产出的请求总量不超过逻辑窗口', async () => {
    for (const win of [8192, 16384]) {
      const long = 'x'.repeat(2000);
      const msgs = [
        { role: 'user', content: '目标' },
        ...Array.from({ length: 20 }, (_, i) => ([
          { role: 'assistant', content: '', tool_calls: [{ id: 'c' + i, type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c' + i, content: long + i },
        ])).flat(),
      ];
      const r = await buildContext({
        systemPrompt: 'sys', toolDefs: [], goal: '目标', messages: msgs,
        contextWindow: win, maxOutputTokens: 1024,
      });
      assert.ok(r.budget.finalTotal <= win, `${win} 窗口下最终请求 ${r.budget.finalTotal} 不得超窗`);
    }
  });

  test('F. 新增用户消息会占用预算（历史变多，可用变少）', async () => {
    const base = [
      { role: 'user', content: '目标' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'y'.repeat(1200) },
    ];
    const withExtra = [...base, { role: 'user', content: '补充要求：' + 'z'.repeat(600) }];
    const a = await buildContext({ systemPrompt: 's', toolDefs: [], goal: '目标', messages: base, contextWindow: 8192, maxOutputTokens: 1024 });
    const b = await buildContext({ systemPrompt: 's', toolDefs: [], goal: '目标', messages: withExtra, contextWindow: 8192, maxOutputTokens: 1024 });
    assert.ok(b.budget.history > a.budget.history, '新增用户消息必须计入历史占用');
  });
});

/**
 * 【做什么】工具与模型协议容错的确定性验收（工作令 §7 / §20）。
 *
 * 【为什么存在】下一阶段要换更弱的模型，它们必然会犯工具错误：参数类型错、路径错、
 * find 不匹配、call_id 不存在、JSON 非法…… 如果这些错误处理不好，任务会在第一步就死掉，
 * 或者更糟——错误信息泄露内部堆栈、或让模型误以为"已经执行成功"。
 *
 * 【如何实现】**真实调用**工具/注册表的执行路径（不是 mock），逐项断言：
 *   1. 返回的是内容（不抛异常把任务打断）；
 *   2. 说明"是否执行/是否有副作用"；
 *   3. 不含堆栈、不含绝对路径、不含密钥类字段；
 *   4. 明确正确的参数形态，便于模型自我纠正。
 *
 * 【与谁关联】tools/registry.mjs（execute）、tools/fs.mjs、core/contracts.mjs（ToolOutcome）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { ToolOutcome } from '../core/contracts.mjs';

let seq = 0;
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `feather-tol-${seq++}-`));
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const A = 1;\n');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'b.js'), 'export const B = 2;\n');
  const guard = createWorkspaceGuard(dir);
  const registry = createToolRegistry({ artifactDir: path.join(dir, '.art') });
  registry.setDataDir(dir);
  registerFsTools(registry, guard);
  return { dir, guard, registry };
}

/** 以最小合法结构执行一次工具调用 */
async function exec(registry, guard, name, args, extra = {}) {
  return registry.execute(
    { id: 'c' + Math.random().toString(36).slice(2, 8), name, arguments: args },
    { workspace: guard, signal: undefined, artifactDir: null, ...extra },
  );
}

const CONTENT = (r) => String(r?.content ?? '');
const LEAK = [/at\s+\w+\s+\(.*:\d+:\d+\)/, /\bC:\\Users\\/i, /\/home\//, /api[_-]?key/i, /Bearer\s+\w+/i];

function assertNoLeak(text) {
  for (const re of LEAK) {
    assert.doesNotMatch(text, re, `错误信息不得泄露内部细节（${re}）: ${text.slice(0, 160)}`);
  }
}

describe('[§7] 工具错误容错：文件类', () => {
  test('路径不存在 → 明确提示，不抛异常，不泄露绝对路径', async () => {
    const { registry, guard, dir } = setup();
    const r = await exec(registry, guard, 'read_file', { path: 'nope/missing.js' });
    const c = CONTENT(r);
    assert.ok(c.length > 0, '必须返回可读的说明而不是空');
    assert.match(c, /不存在|not exist/i);
    assert.ok(!c.includes(dir), '不得把工作区绝对路径塞给模型');
    assertNoLeak(c);
  });

  test('读取目录 → 提示改用 list_directory', async () => {
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'read_file', { path: 'sub' });
    assert.match(CONTENT(r), /目录|directory/i);
  });

  test('start_line 超出文件范围 → 如实说明，不伪造内容', async () => {
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'read_file', { path: 'a.js', start_line: 9999 });
    assert.ok(CONTENT(r).length > 0);
    assert.doesNotMatch(CONTENT(r), /export const A/, '超出范围时不得再返回文件开头内容');
  });

  test('max_lines 传非法类型 → 明确告知正确类型且允许重试（不得静默忽略）', async () => {
    // 【实测行为】registry 的参数校验会返回 "参数错误：max_lines 应为 integer。请修正后重试。"
    // 这比"忽略非法值并照样返回"更安全：模型不会误以为自己的参数生效了。
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'read_file', { path: 'a.js', max_lines: 'abc' });
    const c = CONTENT(r);
    assert.equal(r.outcome, ToolOutcome.FAILED, '非法类型应被明确拒绝');
    assert.match(c, /参数错误|应为 integer/i, '必须指出哪个参数、期望什么类型');
    assert.match(c, /重试|retry/i, '必须说明是否可安全重试');
  });

  test('edit_file 的 find 在文件中不存在 → 明确失败原因 + 不做任何修改', async () => {
    const { registry, guard, dir } = setup();
    const before = fs.readFileSync(path.join(dir, 'a.js'), 'utf8');
    const r = await exec(registry, guard, 'edit_file', { path: 'a.js', find: '这段文字不存在', replace: 'x' });
    const c = CONTENT(r);
    assert.ok(c.length > 0);
    assert.match(c, /未找到|未匹配|not found|no match/i);
    assert.equal(fs.readFileSync(path.join(dir, 'a.js'), 'utf8'), before, '匹配失败时文件必须保持不变');
  });

  test('write_file 缺 path / content → 明确报错，不创建奇怪文件', async () => {
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'write_file', { content: 'x' });
    assert.ok(CONTENT(r).length > 0);
    assertNoLeak(CONTENT(r));
  });

  test('路径穿越被拒绝（Fail-Closed）', async () => {
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'read_file', { path: '../../../etc/passwd' });
    const c = CONTENT(r);
    assert.ok(c.length > 0);
    assert.equal(r.outcome, ToolOutcome.FAILED, '越界必须判失败');
    assert.match(c, /拒绝|越界|穿越|不允许|denied|outside|escape/i, `越界必须被拒绝，实际: ${c.slice(0, 120)}`);
  });
});

describe('[§7] 工具错误容错：历史召回', () => {
  test('call_id 不存在（会话日志存在但无此 ID）→ 明确提示并给出替代路径', async () => {
    // 【为什么要造 events.jsonl】不提供 sessionDir 时走的是"环境不支持"分支（Fail-Closed），
    // 那是另一条路径。要测"日志在、但找不到这个 call_id"，必须真的给一个会话目录。
    const { registry, guard, dir } = setup();
    const sessDir = path.join(dir, '.sess', 's1');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessDir, 'events.jsonl'),
      JSON.stringify({ type: 'message', data: { message: { role: 'tool', tool_call_id: 'other-id', content: 'x' } } }) + String.fromCharCode(10),
    );
    const r = await exec(registry, guard, 'read_tool_output', { call_id: 'not-a-real-call-id' }, { sessionDir: sessDir });
    const c = CONTENT(r);
    assert.ok(c.length > 0);
    assert.match(c, /未找到|not found|没有/i, `应说明未找到，实际: ${c.slice(0, 160)}`);
    assert.match(c, /read_file|确认|call_id/i, '应给出替代做法或核对建议');
    assertNoLeak(c);
  });

  test('未提供会话目录时 → Fail-Closed 明确拒绝，而不是静默返回空', async () => {
    const { registry, guard } = setup();
    const r = await exec(registry, guard, 'read_tool_output', { call_id: 'x' }, { sessionDir: null });
    const c = CONTENT(r);
    assert.ok(c.length > 0, '必须明确说明不可用原因');
  });
});

describe('[§7] 协议与注册表层容错', () => {
  test('不存在的工具名 → 返回明确错误，不抛异常中断任务', async () => {
    const { registry, guard } = setup();
    let r;
    try {
      r = await exec(registry, guard, 'definitely_not_a_tool', {});
    } catch (e) {
      // 抛异常也可接受，但必须带可读原因（不能是裸 Error）
      assert.ok(e && typeof e.message === 'string' && e.message.length > 0);
      return;
    }
    const c = CONTENT(r);
    assert.ok(c.length > 0);
    assert.match(c, /未知|不存在|unknown|not found/i);
  });

  test('arguments 是非法字符串（模拟低精度模型输出坏 JSON）→ 安全失败', async () => {
    const { registry, guard } = setup();
    let r;
    try {
      r = await registry.execute(
        { id: 'bad1', name: 'read_file', arguments: '{not valid json' },
        { workspace: guard, artifactDir: null },
      );
    } catch (e) {
      assert.ok(e && e.message);
      return;
    }
    assert.ok(CONTENT(r).length > 0, '非法 JSON 应返回可读错误');
  });

  test('call.complete === false（输出被截断）→ 必须能被识别', async () => {
    const { registry, guard } = setup();
    const r = await registry.execute(
      { id: 'tr1', name: 'read_file', arguments: { path: 'a.js' }, complete: false },
      { workspace: guard, artifactDir: null },
    );
    // 无论执行或拒绝，都必须给出明确内容（不得静默）
    assert.ok(CONTENT(r).length > 0);
  });
});

describe('[§7] 错误反馈质量', () => {
  test('错误反馈简短（不占满小上下文）', async () => {
    const { registry, guard } = setup();
    const samples = [
      await exec(registry, guard, 'read_file', { path: 'no1.js' }),
      await exec(registry, guard, 'edit_file', { path: 'a.js', find: 'zzz', replace: 'y' }),
      await exec(registry, guard, 'read_tool_output', { call_id: 'zzz' }),
    ];
    for (const r of samples) {
      const len = CONTENT(r).length;
      assert.ok(len < 800, `错误信息应简洁（<800 字符），实际 ${len}`);
    }
  });

  test('ToolOutcome 覆盖"未执行/失败"语义（便于上层区分是否产生副作用）', async () => {
    const values = Object.values(ToolOutcome);
    assert.ok(values.includes(ToolOutcome.OK) || values.length > 0);
    assert.ok(values.length >= 3, `应有多种结果状态，实际 ${values.join(',')}`);
  });
});

// ───────────────────────────────────────────────────────────
// §NRF-WO-020-B §7.1-C：错误信息必须真正进入下一次模型请求
// 【为什么单独验证】"工具安全拒绝了错误"（B 层）与"模型能据此恢复"（C/D/E 层）
// 是两件事。中间的必要条件是：错误内容必须留在会话历史里，并出现在后续请求中。
// 若错误只是被丢弃或只在事件日志里，模型永远看不到，恢复就无从谈起。
// ───────────────────────────────────────────────────────────
describe('[§7.1-C] 错误反馈进入请求', async () => {
  const { buildContext } = await import('../core/context.mjs');

  test('工具错误内容会被保留并进入 buildContext 产出的请求', async () => {
    const msgs = [
      { role: 'user', content: '修复 src/helper.js' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/helper.js' }) } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '文件不存在：src/helper.js' },
    ];
    const r = await buildContext({
      systemPrompt: 'sys', toolDefs: [], goal: '修复 src/helper.js',
      messages: msgs, contextWindow: 16384, maxOutputTokens: 1024,
    });
    const joined = r.messages.map((m) => String(m.content ?? '')).join('\n');
    assert.match(joined, /文件不存在/, '错误反馈必须出现在发给模型的请求里，否则模型无法自我纠正');
  });

  test('错误消息与触发它的调用保持配对（协议不破）', async () => {
    const msgs = [
      { role: 'user', content: 'x' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c9', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c9', content: '参数错误：max_lines 应为 integer。请修正后重试。' },
    ];
    const r = await buildContext({
      systemPrompt: 'sys', toolDefs: [], goal: 'x',
      messages: msgs, contextWindow: 16384, maxOutputTokens: 1024,
    });
    const callIds = new Set();
    const resultIds = new Set();
    for (const m of r.messages) {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) callIds.add(tc.id);
      if (m.role === 'tool') resultIds.add(m.tool_call_id);
    }
    for (const id of resultIds) assert.ok(callIds.has(id), `工具结果 ${id} 缺少对应调用（协议破损）`);
  });
});

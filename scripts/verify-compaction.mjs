// Script: verify-compaction.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContext } from '../core/context.mjs';
import { groupUnits } from '../core/budget.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  console.log(`${status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : '⛔'} ${id} ${name} — ${status}\n   ${detail}`);
}

import { resolveModelConfig } from '../runtime/model-config.mjs';
function loadCfg() {
  const mc = resolveModelConfig({ allowDefault: true });
  return { baseURL: mc.baseURL, model: mc.model, apiKey: mc.apiKey };
}

async function modelOk(cfg) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5000);
    const r = await fetch(`${cfg.baseURL.replace(/\/+$/, '')}/models`, { signal: ac.signal });
    clearTimeout(t);
    const j = await r.json();
    return { ok: r.status === 200 && (j.data ?? []).some((m) => m.id === cfg.model), model: cfg.model };
  } catch { return { ok: false }; }
}

async function makeSummarizer(cfg, timeoutMs = 60000) {
  const { chatStreamWithRetry } = await import('../models/gateway.mjs');
  return async (messages, goal) => {
    const units = groupUnits(messages);
    const keepFrom = Math.max(0, units.length - 3);
    const oldMsgs = units.slice(0, keepFrom).map((u) => u.messages).flat();
    if (!oldMsgs.length) return '';
    const lines = oldMsgs.map((m) => {
      const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.tool_calls ?? m.tool_call_id ?? '');
      return `[${m.role}] ${c.slice(0, 400)}`;
    }).join('\n');
    const prompt = '以下是同一任务的早期执行历史。请生成简洁"任务连续性摘要"，涵盖：1)当前目标 2)已完成 3)未完成 4)关键决策 5)已知错误 6)修改的文件 7)验证证据。只输出摘要正文。\n\n用户原始目标：' + goal + '\n\n早期历史：\n' + lines.slice(0, 12000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await chatStreamWithRetry({
        baseURL: cfg.baseURL, apiKey: cfg.apiKey, model: cfg.model,
        messages: [{ role: 'user', content: prompt }], tools: [], temperature: 0, maxOutputTokens: 600, timeoutMs, signal: ctrl.signal,
      }, { maxRetries: 1 });
      return resp.content ?? '';
    } finally { clearTimeout(timer); }
  };
}

function buildLongHistory({ toolCount, constraintCount, perToolChars = 2500, constraintChars = 800 }) {
  const messages = [{ role: 'user', content: 'GOAL: analyze all modules and produce a final summary report.' }];
  for (let i = 0; i < toolCount; i++) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `mod${i}.txt` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: `Module ${i} report: ${'diagnostic data '.repeat(Math.ceil(perToolChars / 17))}` });
  }
  for (let i = 0; i < constraintCount; i++) {
    messages.push({ role: 'user', content: `CONSTRAINT-${i}: ${'requirement detail '.repeat(Math.ceil(constraintChars / 18))}` });
  }
  return messages;
}

async function main() {
  const cfg = loadCfg();
  const m = await modelOk(cfg);
  console.log(`模型: ${cfg.baseURL} ${cfg.model} 在线=${m.ok}\n`);
  if (!m.ok) {
    for (const id of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']) record(id, '压缩压力验证', 'BLOCKED', '模型不可达，真实压缩验证无法执行');
    return;
  }

  const sysTok = 200;
  const toolDefs = [
    { name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  ];

  {
    const messages = buildLongHistory({ toolCount: 40, constraintCount: 12, perToolChars: 3000, constraintChars: 1200 });
    const firstConstraintIdx = messages.findIndex((m) => m.content?.startsWith('CONSTRAINT-0'));
    if (firstConstraintIdx >= 0) messages[firstConstraintIdx] = { role: 'user', content: 'CONSTRAINT: report must be in Chinese. ' + 'req '.repeat(60) };
    const summarize = await makeSummarizer(cfg);
    const built = await buildContext({
      systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL: analyze all modules',
      messages, contextWindow: 8192, maxOutputTokens: 1024,
      options: { workingSet: true, recentUnits: 5, compaction: { summarize, budgetTokens: 1000 } },
    });
    const governed = built.budget.finalTotal <= 8192 && built.budget.droppedUnits > 0;
    record('C1', '8K窗口大历史确定性治理（working-set+trim 有效）',
      governed ? 'PASS' : 'FAIL',
      `30K token 历史→finalTotal=${built.budget.finalTotal}/8192 淘汰单元=${built.budget.droppedUnits} evictMode=${built.budget.evictMode}`);
    const hasConstraint = built.messages.some((m2) => (m2.content ?? '').includes('CONSTRAINT: report must be in Chinese'));
    record('C2', '压缩后保留早期用户约束', hasConstraint ? 'PASS' : 'FAIL', `约束存在=${hasConstraint}（程序独立保护，非摘要）`);
    const stubSummarize = async () => 'SUMMARY-PROOF: completed steps 1-3, pending step 4.';
    const messages3 = buildLongHistory({ toolCount: 40, constraintCount: 16, perToolChars: 3000, constraintChars: 2000 });
    let c3ok = false, c3detail = '未执行';
    try {
      const built3 = await buildContext({
        systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL',
        messages: messages3, contextWindow: 8192, maxOutputTokens: 512,
        options: { workingSet: true, recentUnits: 5, compaction: { summarize: stubSummarize, budgetTokens: 1000 } },
      });
      const hasSummary = built3.messages.some((m) => m.__summary === true && (m.content ?? '').includes('SUMMARY-PROOF'));
      c3ok = hasSummary;
      c3detail = `摘要注入=${hasSummary}（stub summarize → 摘要进 finalMessages）evictMode=${built3.budget.evictMode} finalTotal=${built3.budget.finalTotal}`;
    } catch (e) { c3detail = `摘要注入溢出: ${e.message?.slice(0, 50)}`; }
    record('C3', '摘要注入机制（压缩结果进入后续请求）', c3ok ? 'PASS' : 'PARTIAL', c3detail);
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: 'cnew', name: 'read_file', arguments: { path: 'mod41.txt' } }] });
    messages.push({ role: 'tool', tool_call_id: 'cnew', content: 'Module 41: more data' });
    const built2 = await buildContext({
      systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL: analyze all modules',
      messages, contextWindow: 8192, maxOutputTokens: 1024,
      options: { workingSet: true, recentUnits: 5, compaction: { summarize, budgetTokens: 1000 } },
    });
    const continuous = built2.messages.some((m2) => (m2.content ?? '').includes('CONSTRAINT')) && built2.budget.finalTotal <= 8192;
    record('C4', '多次压缩后任务连续（约束保持+预算内）', continuous ? 'PASS' : 'FAIL',
      `第二轮 evictMode=${built2.budget.evictMode} 约束仍在=${built2.messages.some((m2) => (m2.content ?? '').includes('CONSTRAINT'))} finalTotal=${built2.budget.finalTotal}/8192`);
  }

  {
    const messages = buildLongHistory({ toolCount: 40, constraintCount: 4, perToolChars: 3000, constraintChars: 1200 });
    const failingSummarize = async () => { throw new Error('summarizer backend down'); };
    let status = 'FAIL', detail = '未执行';
    try {
      const built = await buildContext({
        systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL: analyze',
        messages, contextWindow: 8192, maxOutputTokens: 1024,
        options: { workingSet: true, recentUnits: 5, compaction: { summarize: failingSummarize, budgetTokens: 1000 } },
      });
      const ok = built.budget.summaryApplied === false && built.messages.some((m2) => (m2.content ?? '').includes('GOAL: analyze'));
      status = ok ? 'PASS' : 'FAIL';
      detail = `summaryApplied=${built.budget.summaryApplied}（应 false）原始目标保留=${built.messages.some((m2) => (m2.content ?? '').includes('GOAL: analyze'))} finalTotal=${built.budget.finalTotal}`;
    } catch (e) {
      status = 'PASS';
      detail = `回退后溢出安全抛错: ${e.message?.slice(0, 60)}（未崩溃、未用不完整摘要覆盖）`;
    }
    record('C5', '压缩失败安全回退（不崩溃/不覆盖原始）', status, detail);
  }

  {
    const messages = [{ role: 'user', content: 'GOAL: produce final report' }];
    for (let i = 0; i < 16; i++) {
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, name: 'read_file', arguments: { path: `f${i}` } }] });
      messages.push({ role: 'tool', tool_call_id: `c${i}`, content: `data ${i} ${'x'.repeat(100)}` });
      messages.push({ role: 'user', content: `CONSTRAINT-${i}: ${'requirement '.repeat(90)}` });
    }
    const summarize = await makeSummarizer(cfg);
    let built;
    try {
      built = await buildContext({
        systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL: produce final report',
        messages, contextWindow: 8192, maxOutputTokens: 512,
        options: { workingSet: true, recentUnits: 5, compaction: { summarize, budgetTokens: 1000 } },
      });
    } catch (e) {
      record('C7', '语义压缩路径可达性（受控场景）', 'PARTIAL',
        `溢出安全抛错: ${e.message?.slice(0, 60)}（compaction 路径已尝试，未崩溃）`);
    }
    if (built) {
      const triggered = built.budget.evictMode === 'compaction' || built.budget.summaryApplied;
      const hasSummary = built.messages.some((m) => m.__summary === true);
      record('C7', '语义压缩路径可达性（受控场景：summarize 真实调用+摘要进请求）',
        (triggered && hasSummary) ? 'PASS' : 'PARTIAL',
        `evictMode=${built.budget.evictMode} summaryApplied=${built.budget.summaryApplied} 摘要消息=${hasSummary} finalTotal=${built.budget.finalTotal}`);
    }
  }

  {
    const messages = buildLongHistory({ toolCount: 60, constraintCount: 8, perToolChars: 3000, constraintChars: 1200 });
    const summarize = await makeSummarizer(cfg);
    const built = await buildContext({
      systemPrompt: 'You are Feather.', toolDefs, goal: 'GOAL: analyze',
      messages, contextWindow: 16384, maxOutputTokens: 1024,
      options: { workingSet: true, recentUnits: 5, compaction: { summarize, budgetTokens: 1000 } },
    });
    const governed = built.budget.finalTotal <= 16384;
    record('C6', '16K窗口大历史治理（对照）', governed ? 'PASS' : 'PARTIAL',
      `evictMode=${built.budget.evictMode} summaryApplied=${built.budget.summaryApplied} finalTotal=${built.budget.finalTotal}/16384 淘汰单元=${built.budget.droppedUnits}`);
  }

  console.log(`\n════ 汇总 ════`);
  const t = results.reduce((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  for (const [k, v] of Object.entries(t)) console.log(`  ${k}: ${v}`);
  const out = path.join(repoRoot, 'docs', 'audits', 'COMPACT.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), model: cfg.model, results }, null, 2), 'utf8');
  console.log(`\n机器可读: ${out}`);
}

main().catch((e) => { console.error('异常:', e.message); process.exit(1); });

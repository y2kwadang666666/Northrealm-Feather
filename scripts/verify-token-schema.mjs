#!/usr/bin/env node
/**
 * 【做什么】直接测量 delegate_task 工具 schema 的 token 成本（NRF-WO-007-A §3.2）。
 * 【为什么存在】WO-006 的 C/E 对照只记录了**聚合** prompt token（576 累计差，2 请求），
 *   用 576÷2=288 推断"每请求 schema 成本"只是**平均值**，不能证明精确成本。
 *   本实验**只改变 tools 定义（加/不加 delegate_task），其余请求内容（system/messages/采样）完全一致**，
 *   直接测量 Provider 返回的 usage 差，得到 schema 的真实边际成本——不靠除法推算。
 * 【如何实现】
 *   - 同一 goal（简单单目标任务）+ 同一 system 提示 + 同一采样参数。
 *   - A 组：tools = [fs/terminal 基础工具]（不含 delegate_task）。
 *   - B 组：tools = [基础工具 + delegate_task]。
 *   - 用 models/gateway.chatStream 直接发送（绕过 drive 循环，避免 messages 累积差异）。
 *   - 各发 N 次，记录每次 prompt/completion/total usage + tools 数量。
 * 【与谁关联】models/gateway（chatStream/toOpenAITools）、tools/registry（工具定义）、core/task（delegate_task 定义）。
 * 【不可破坏的约定】
 *   - 只读现有 gateway/registry，不改任何算法/协议。
 *   - 模型端点来自统一配置（scripts/model-config.mjs，§3.1）。
 *   - 历史归因（576/288）在本报告中明确标记为"未完全验证"（原始请求不存在）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveModelConfig, probeModels } from '../runtime/model-config.mjs';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { chatStream, toOpenAITools } = await import('../models/gateway.mjs');
const { createToolRegistry } = await import('../tools/registry.mjs');
const { registerFsTools } = await import('../tools/fs.mjs');
const { registerTerminalTools } = await import('../tools/terminal.mjs');
const { registerDelegationTool } = await import('../core/task.mjs');

const N = Number(process.env.SCHEMA_N ?? 3); // 每组重复次数
const log = (...a) => console.log(...a);

async function main() {
  const mc = resolveModelConfig({ allowDefault: false });
  if (!mc.configured) { log(`[BLOCKED] ${mc.hint}`); process.exit(3); }
  const probe = await probeModels(mc.baseURL);
  if (!probe.ok || probe.ids.length === 0) {
    log(`[BLOCKED] 模型不可达：${probe.error || '无模型'} @ ${mc.baseURL}`);
    process.exit(3);
  }
  const model = mc.model || probe.ids[0];
  log(`模型: ${model} @ ${mc.baseURL}（每组 ${N} 次，仅 tools 定义不同）\n`);

  // 构造工具定义：基础工具（fs+terminal）与 基础+delegate_task
  const mkRegistry = (withDelegate) => {
    const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(os.tmpdir(), 'schema-art') });
    registerFsTools(reg); registerTerminalTools(reg);
    if (withDelegate) {
      // 只取 delegate_task 的 schema 定义；handler 不会被调用（模型对简单任务不会拆）
      registerDelegationTool(reg, {
        session: { id: 'schema-probe', messages: [] },
        config: {}, model: { baseURL: mc.baseURL, model, contextWindow: 32768, maxOutputTokens: 4096 },
        workspace: os.tmpdir(), dataDir: os.tmpdir(), depth: 0, maxSubtasks: 1,
      });
    }
    return reg;
  };
  const baseTools = mkRegistry(false);
  const fullTools = mkRegistry(true);
  const baseDefs = baseTools.list ? baseTools.list() : baseTools.defs;
  const fullDefs = fullTools.list ? fullTools.list() : fullTools.defs;
  const baseOA = toOpenAITools(baseDefs);
  const fullOA = toOpenAITools(fullDefs);
  log(`工具集合: 基础=${baseOA.map((t) => t.function.name).join(',')}（${baseOA.length}个）`);
  log(`           全量=${fullOA.map((t) => t.function.name).join(',')}（${fullOA.length}个）\n`);

  // 完全相同的请求内容：同一 goal、同一 system、同一采样
  const system = '你是一个本地编程助手。直接完成用户任务，使用可用工具。回答简洁。';
  const goal = '计算 17 乘以 23 等于多少，只给出最终数字。';
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: goal },
  ];

  const runGroup = async (label, toolsOA) => {
    const rows = [];
    for (let i = 0; i < N; i++) {
      let prompt = 0, completion = 0, total = 0, source = 'UNAVAILABLE';
      let err = null;
      try {
        const r = await chatStream({
          model,
          baseURL: mc.baseURL,
          apiKey: mc.apiKey,
          messages,
          tools: toolsOA,
          temperature: 0,
          maxOutputTokens: 64,
          timeoutMs: 30000,
        });
        // chatStream 返回 { usage: { prompt_tokens, completion_tokens, total_tokens, source }, ... }
        const u = r.usage ?? {};
        prompt = u.prompt_tokens ?? 0;
        completion = u.completion_tokens ?? 0;
        total = u.total_tokens ?? 0;
        source = u.source ?? 'UNAVAILABLE';
      } catch (e) {
        err = e.message;
      }
      rows.push({ run: i + 1, prompt, completion, total, source, tools: toolsOA.length, err });
    }
    return { label, tools: toolsOA.length, rows };
  };

  const A = await runGroup('A 基础工具(无delegate_task)', baseOA);
  const B = await runGroup('B 全量工具(含delegate_task)', fullOA);

  const avg = (r) => r.rows.reduce((s, x) => s + (x.prompt || 0), 0) / r.rows.length;
  const delta = avg(B) - avg(A);
  log('\n── 结果（仅 tools 定义不同，其余完全一致）──');
  for (const g of [A, B]) {
    log(`  ${g.label}（tools=${g.tools}）: 平均 prompt=${avg(g).toFixed(1)} · 逐次=[${g.rows.map((r) => r.prompt).join(', ')}]`);
  }
  log(`\n  边际 schema 成本（B-A，同请求仅多 delegate_task schema）≈ ${delta.toFixed(1)} prompt tokens/请求`);
  log(`  注：这是 Provider 实测边际值，非 576÷2 推算。历史 WO-006 的 288/576 为聚合平均值（未完全验证）。`);

  // 保存证据
  const out = {
    at: new Date().toISOString(),
    model, base: mc.baseURL, n: N,
    system, goal,
    a: A, b: B,
    avgPromptA: +avg(A).toFixed(1),
    avgPromptB: +avg(B).toFixed(1),
    marginalSchemaCost: +delta.toFixed(1),
    note: '同请求仅 tools 定义不同（加/不加 delegate_task），其余 system/messages/采样完全一致。marginalSchemaCost 为 Provider 实测边际 prompt token 差。历史 WO-006 的 576(累计)/288(均值) 标记为未完全验证。',
  };
  const fp = path.join(repoRoot, 'docs', 'audits', 'NRF-WO-007-TOKEN-SCHEMA-CONTROL.json');
  fs.writeFileSync(fp, JSON.stringify(out, null, 2));
  log(`\n证据: ${fp}`);
}

main().catch((e) => { console.error(e); process.exit(1); });

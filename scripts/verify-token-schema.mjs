// Script: verify-token-schema.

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

const N = Number(process.env.SCHEMA_N ?? 3);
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

  const mkRegistry = (withDelegate) => {
    const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(os.tmpdir(), 'schema-art') });
    registerFsTools(reg); registerTerminalTools(reg);
    if (withDelegate) {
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
  log(`  注：这是 Provider 实测边际值，非 576÷2 推算。历史对照的 288/576 为聚合平均值（未完全验证）。`);

  const out = {
    at: new Date().toISOString(),
    model, base: mc.baseURL, n: N,
    system, goal,
    a: A, b: B,
    avgPromptA: +avg(A).toFixed(1),
    avgPromptB: +avg(B).toFixed(1),
    marginalSchemaCost: +delta.toFixed(1),
    note: '同请求仅 tools 定义不同（加/不加 delegate_task），其余 system/messages/采样完全一致。marginalSchemaCost 为 Provider 实测边际 prompt token 差。历史对照的 576(累计)/288(均值) 标记为未完全验证。',
  };
  const fp = path.join(repoRoot, 'docs', 'audits', 'TOKEN-SCHEMA-CONTROL.json');
  fs.writeFileSync(fp, JSON.stringify(out, null, 2));
  log(`\n证据: ${fp}`);
}

main().catch((e) => { console.error(e); process.exit(1); });

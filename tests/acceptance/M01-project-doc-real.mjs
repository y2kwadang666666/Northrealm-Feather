#!/usr/bin/env node
/**
 * M01 真实运行验收：跨会话项目约定（工作令 §15 M01 / §20）
 *
 * 【做什么】同一工作区顺序开两个**独立会话**（各自 store.create，模拟用户关掉再新开），
 * 每个会话跑一个简单任务，从事件日志读取 system token 与是否包含约定正文。
 *
 * 【为什么需要真实运行】单元测试只能证明"函数加载了文件"，不能证明
 * "这条约定真的进入了发给模型的请求"。本脚本用 context.built.budget.system 的
 * 真实 token 变化作为证据（有约定 vs 无约定对照），不依赖模型是否"遵守"约定。
 *
 * 【用例】
 *   A 组：工作区**无** AGENTS.md → 记录 system tokens（基线）
 *   B 组：同工作区**有** AGENTS.md → 两个会话各自的 system tokens
 * 断言：B 组 system tokens 明显大于 A 组，且两个会话一致（跨会话持续生效）。
 *
 * 用法：node tests/acceptance/M01-project-doc-real.mjs [ctxWindow]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';

const ctxWindow = parseInt(process.argv[2] || '16384', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-m01-ws-${tag}`);
const DD = path.join(os.tmpdir(), `nrf-accept-m01-data-${tag}`);

function buildWorkspace(withAgents) {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DD, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'src', 'util.js'), 'export const NAME = "feather";\nexport const VERSION = "0.1.0";\n');
  if (withAgents) {
    fs.writeFileSync(path.join(WS, 'AGENTS.md'), [
      '# 项目约定',
      '- 技术栈：原生 Node.js ESM，**禁止引入任何第三方 npm 运行依赖**。',
      '- 测试入口：`node test/run-all.js`。',
      '- 目录 `src/legacy/` 为历史兼容代码，**不得修改**。',
      '- 代码风格：2 空格缩进，单引号。',
    ].join('\n'));
  }
}

const cfg = resolveModelConfig({});

async function runOneSession(label) {
  const store = createSessionStore(path.join(DD, label));
  const guard = createWorkspaceGuard(WS);
  const registry = createToolRegistry({ artifactDir: path.join(DD, label, 'artifacts') });
  registry.setDataDir(path.join(DD, label));
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const session = store.create({
    workspace: WS,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
  });

  const events = [];
  const task = await runTask({
    session,
    goal: 'src/util.js 里 VERSION 常量是多少？只回答版本号，不要做其他事。',
    registry,
    config: {
      maxSteps: 6, temperature: 0, maxOutputTokens: cfg.maxOutputTokens,
      contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey,
    },
    onEvent: (e) => events.push(e),
  });

  const built = events.find((e) => e.type === 'context.built');
  const sys = built?.data?.budget?.system ?? null;
  const req = events.find((e) => e.type === 'model.request');
  return { state: task.state, systemTokens: sys, steps: task.stepIndex, estTokens: req?.data?.estimatedTokens ?? null };
}

const out = {};
for (const [label, withAgents] of [['A-无约定', false], ['B1-有约定-会话1', true], ['B2-有约定-会话2', true]]) {
  buildWorkspace(withAgents);
  const r = await runOneSession(label);
  out[label] = r;
  console.log(`[${label}] state=${r.state} systemTokens=${r.systemTokens} steps=${r.steps}`);
}

const a = out['A-无约定'].systemTokens;
const b1 = out['B1-有约定-会话1'].systemTokens;
const b2 = out['B2-有约定-会话2'].systemTokens;
const delta = (b1 ?? 0) - (a ?? 0);

console.log('\n=== M01 判定 ===');
console.log(`无约定 system=${a} | 会话1=${b1} | 会话2=${b2} | 增量=${delta}`);
const pass =
  a != null && b1 != null && b2 != null
  && delta > 30                 // 约定确实进入了请求
  && Math.abs(b1 - b2) <= 2     // 两个会话一致 → 跨会话持续生效
  && out['A-无约定'].state === 'COMPLETED'
  && out['B1-有约定-会话1'].state === 'COMPLETED'
  && out['B2-有约定-会话2'].state === 'COMPLETED';
console.log('M01 结果:', pass ? 'PASS' : 'FAIL');

fs.writeFileSync(
  path.join(os.tmpdir(), `nrf-accept-m01-report-${tag}.json`),
  JSON.stringify({ ctxWindow, out, delta, verdict: pass ? 'PASS' : 'FAIL' }, null, 2),
);
process.exit(pass ? 0 : 1);

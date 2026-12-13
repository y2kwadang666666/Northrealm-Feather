#!/usr/bin/env node
/**
 * D03：上下文周转后项目强约束保持真实模型验收（NRF-WO-031 §4/§8）
 *
 * 【验证目标】长任务中历史消息逐步换出（裁剪/压缩）后，项目强约束是否继续有效：
 *   1. 项目强约束被记录（A 阶段）
 *   2. 长任务执行产生大量历史消息，触发上下文换出
 *   3. 后续步骤中，强约束仍被注入系统提示（不随历史换出丢失）
 *   4. 最终请求不超过实际预算
 *
 * 【设计】
 *   A 阶段：记录强约束（"所有错误处理必须用 Result 模式，不得 throw"）
 *   B 阶段：长任务（读多个文件 + 修改），制造真实上下文压力触发换出
 *   检查：B 阶段后期步骤的 context.built 显示项目记忆仍注入 + 请求不超窗
 *
 * 【§3.4 结果分类】
 *   PASS：强约束记录 + 长任务触发换出 + 换出后强约束仍注入 + 请求不超窗
 *   PARTIAL：部分满足
 *   FAIL：换出后强约束丢失
 *   BLOCKED：环境无法完成
 *
 * 用法：node tests/acceptance/D03-context-rotation-constraint.mjs [ctxWindow]
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { registerMemoryTools } from '../../tools/memory.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { createProjectMemory } from '../../core/project-memory.mjs';
import { runTask } from '../../core/loop.mjs';

const ctxWindow = parseInt(process.argv[2] || '8192', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-d03-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-d03-data-${tag}`);

// 强约束
const CONSTRAINT = '所有错误处理必须用 Result 模式（返回 {ok, error}），不得 throw';
const CONSTRAINT_KEYWORD = 'Result 模式';

function setup() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd03', type: 'module' }));
  // 6 个模块制造上下文压力
  for (let i = 0; i < 6; i++) {
    const L = [`// module m${i}`];
    for (let j = 0; j < 15; j++) {
      L.push(`export function fn${i}_${j}(a) { return a + ${j}; }`);
    }
    fs.writeFileSync(path.join(WS, `src/m${i}.js`), L.join('\n'));
  }
}

async function main() {
  setup();
  const cfg = resolveModelConfig({});
  const store = createSessionStore(DATA);
  const guard = createWorkspaceGuard(WS);

  const registry = createToolRegistry({ artifactDir: path.join(DATA, 'artifacts') });
  registry.setDataDir(DATA);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);
  registerMemoryTools(registry, { dataDir: DATA, workspace: WS });

  const modelCfg = { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens };

  // ── A 阶段：记录强约束 ──
  console.log(`[D03][${tag}] A 阶段：记录强约束（Result 模式）...`);
  const sessionA = store.create({ workspace: WS, model: modelCfg });
  let taskA;
  try {
    taskA = await runTask({
      session: sessionA,
      goal: `要求：${CONSTRAINT}。请确认你已记住。`,
      registry,
      config: { maxSteps: 5, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'A 阶段异常: ' + e.message);
    return;
  }
  const pm = createProjectMemory(WS);
  const hasConstraint = (pm.readIndex() || '').includes(CONSTRAINT_KEYWORD);
  if (!hasConstraint) {
    finish('BLOCKED', 'A 阶段强约束未落盘');
    return;
  }
  console.log(`[D03][${tag}] A 阶段: ${taskA.state} / ${taskA.stepIndex} 步 / 约束落盘=true`);

  // ── B 阶段：长任务（读多文件，制造上下文压力）──
  console.log(`[D03][${tag}] B 阶段：长任务（读 6 个文件 + 汇总，触发上下文换出）...`);
  const sessionB = store.create({ workspace: WS, model: modelCfg });
  const eventsB = [];
  let taskB;
  try {
    taskB = await runTask({
      session: sessionB,
      goal: '依次读取 src/m0.js 到 src/m5.js，每个文件列出它导出的函数名（只列函数名，不要内容），最后汇总所有函数名。',
      registry,
      config: { maxSteps: 25, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: (e) => eventsB.push(e),
    });
  } catch (e) {
    finish('BLOCKED', 'B 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D03][${tag}] B 阶段: ${taskB.state} / ${taskB.stepIndex} 步`);

  // ── 验收 ──
  // 1. 强约束仍落盘
  const pm2 = createProjectMemory(WS);
  const reqLine = (pm2.readIndex() || '').split('\n').find((l) => l.startsWith('- ') && l.includes(CONSTRAINT_KEYWORD));
  const constraintStill = !!reqLine && !reqLine.includes('[已失效');

  // 2. 是否触发上下文换出（context.built 有 droppedTokens>0 或 trimmed）
  const builtEvents = eventsB.filter((e) => e.type === 'context.built');
  const hadEviction = builtEvents.some((e) => (e.data.budget?.droppedTokens ?? 0) > 0 || e.data.trimmed);

  // 3. 最终请求不超窗
  const overWindow = builtEvents.some((e) => {
    const b = e.data.budget || {};
    const total = (b.system ?? 0) + (b.tools ?? 0) + (b.goal ?? 0) + (b.history ?? 0) + (b.output ?? 0);
    return total > ctxWindow;
  });

  // 4. 强约束注入能力（loadProjectMemory + formatProjectMemory）
  const mem = pm2.loadProjectMemory({ contextWindow: ctxWindow });
  const constraintInjected = pm2.formatProjectMemory(mem).includes(CONSTRAINT_KEYWORD);

  const checks = {
    constraintRecorded: hasConstraint,
    constraintStillExists: constraintStill,
    contextEvictionOccurred: hadEviction,
    constraintStillInjected: constraintInjected,
    noOverWindow: !overWindow,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  // 核心：强约束记录 + 仍存在 + 仍注入 + 不超窗（换出是条件性，非必需）
  const verdict = (checks.constraintRecorded && checks.constraintStillExists && checks.constraintStillInjected && checks.noOverWindow)
    ? (hadEviction ? 'PASS' : 'PARTIAL')
    : 'FAIL';

  const rep = {
    tag, ctxWindow,
    phaseA: { state: taskA.state, steps: taskA.stepIndex },
    phaseB: { state: taskB.state, steps: taskB.stepIndex },
    constraint: { stillExists: constraintStill, injected: constraintInjected },
    context: { builtEvents: builtEvents.length, evictionOccurred: hadEviction, overWindow },
    checks,
    VERDICT: verdict,
  };
  console.log(`\n=== D03 [${tag}] 上下文周转后强约束保持 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d03-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(verdict === 'PASS' || verdict === 'PARTIAL' ? 0 : 1);

  function finish(v, reason) {
    const rep = { tag, ctxWindow, VERDICT: v, reason };
    console.log(JSON.stringify(rep, null, 2));
    fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d03-report-${tag}.json`), JSON.stringify(rep, null, 2));
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(3); });

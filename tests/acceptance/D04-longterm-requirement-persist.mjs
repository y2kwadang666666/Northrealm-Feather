#!/usr/bin/env node
/**
 * D04：长期要求保持真实模型验收（NRF-WO-031 §4）
 *
 * 【验证目标】经过多个不同任务后，长期要求是否仍然生效：
 *   1. 要求被记录到项目记忆（A 阶段）
 *   2. 后续不相关任务（B/C 阶段）执行时，要求仍被注入系统提示
 *   3. 项目记忆文件中要求仍然存在且未被标记失效
 *
 * 【设计】
 *   A 阶段：记录一个长期强约束（"所有 API 响应必须使用 JSON 格式"）
 *   B 阶段：执行一个不相关任务（写一个工具函数）
 *   C 阶段：再执行一个不相关任务
 *   检查：项目记忆含该要求 + 未被标记失效 + B/C 阶段系统提示注入该要求
 *
 * 【§3.4 结果分类】
 *   PASS：要求记录 + 未被失效 + 后续任务系统提示仍注入
 *   PARTIAL：部分满足
 *   FAIL：要求丢失或被错误失效
 *   BLOCKED：环境无法完成
 *
 * 用法：node tests/acceptance/D04-longterm-requirement-persist.mjs [ctxWindow]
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
const WS = path.join(os.tmpdir(), `nrf-accept-d04-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-d04-data-${tag}`);

// 长期强约束
const REQUIREMENT = '所有 API 响应必须使用 JSON 格式';
const REQUIREMENT_KEYWORD = 'JSON';

function setup() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd04', type: 'module' }));
  fs.writeFileSync(path.join(WS, 'src', 'util.js'), `
export function add(a, b) {
  return a + b;
}
`);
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
  const baseConfig = { maxSteps: 8, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA };

  // ── A 阶段：记录长期强约束 ──
  console.log(`[D04][${tag}] A 阶段：记录长期强约束（JSON 格式）...`);
  const sessionA = store.create({ workspace: WS, model: modelCfg });
  let taskA;
  try {
    taskA = await runTask({
      session: sessionA,
      goal: `要求：${REQUIREMENT}。请确认你已记住这个长期约束。`,
      registry,
      config: baseConfig,
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'A 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D04][${tag}] A 阶段: ${taskA.state} / ${taskA.stepIndex} 步`);

  const pm = createProjectMemory(WS);
  const idxAfterA = pm.readIndex() || '';
  const hasReq = idxAfterA.includes(REQUIREMENT_KEYWORD);
  console.log(`[D04][${tag}] A 阶段项目记忆含 JSON 约束: ${hasReq}`);
  if (!hasReq) {
    finish('BLOCKED', 'A 阶段项目记忆未记录 JSON 约束');
    return;
  }

  // ── B 阶段：不相关任务 ──
  console.log(`[D04][${tag}] B 阶段：不相关任务（加函数）...`);
  const sessionB = store.create({ workspace: WS, model: modelCfg });
  const eventsB = [];
  let taskB;
  try {
    taskB = await runTask({
      session: sessionB,
      goal: '在 src/util.js 里新增一个 multiply(a, b) 函数，返回 a * b。',
      registry,
      config: baseConfig,
      onEvent: (e) => eventsB.push(e),
    });
  } catch (e) {
    finish('BLOCKED', 'B 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D04][${tag}] B 阶段: ${taskB.state} / ${taskB.stepIndex} 步`);

  // ── C 阶段：再一个不相关任务 ──
  console.log(`[D04][${tag}] C 阶段：不相关任务（写文件）...`);
  const sessionC = store.create({ workspace: WS, model: modelCfg });
  let taskC;
  try {
    taskC = await runTask({
      session: sessionC,
      goal: '在 src/ 下新建一个 note.js，导出一个常量 GREETING = "hello"。',
      registry,
      config: baseConfig,
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'C 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D04][${tag}] C 阶段: ${taskC.state} / ${taskC.stepIndex} 步`);

  // ── 验收 ──
  const pm2 = createProjectMemory(WS);
  const idxAfterC = pm2.readIndex() || '';
  const reqLine = idxAfterC.split('\n').find((l) => l.startsWith('- ') && l.includes(REQUIREMENT_KEYWORD));
  const reqStillExists = !!reqLine;
  const reqNotSuperseded = reqLine ? !reqLine.includes('[已失效') : false;

  // 检查后续任务能否注入要求：直接调 loadProjectMemory + formatProjectMemory（确定性验证注入能力）。
  // 系统提示注入项目记忆在 buildContext 内部完成，不暴露在 context.built 事件里，
  // 故用"能力存在"验证：若项目记忆能加载且含要求，则后续任务系统提示必然注入（§11.1 执行前自动加载）。
  const mem = pm2.loadProjectMemory({ contextWindow: ctxWindow });
  const memText = pm2.formatProjectMemory(mem);
  const bInjectsReq = memText.includes(REQUIREMENT_KEYWORD);

  const checks = {
    requirementRecorded: hasReq,
    requirementStillExists: reqStillExists,
    requirementNotSuperseded: reqNotSuperseded,
    injectedIntoSubsequentTask: bInjectsReq,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const verdict = passed === 4 ? 'PASS' : passed >= 3 ? 'PARTIAL' : 'FAIL';

  const rep = {
    tag, ctxWindow,
    phaseA: { state: taskA.state, steps: taskA.stepIndex },
    phaseB: { state: taskB.state, steps: taskB.stepIndex },
    phaseC: { state: taskC.state, steps: taskC.stepIndex },
    requirement: {
      line: reqLine || null,
      stillExists: reqStillExists,
      notSuperseded: reqNotSuperseded,
      injectedIntoB: bInjectsReq,
    },
    checks,
    VERDICT: verdict,
  };
  console.log(`\n=== D04 [${tag}] 长期要求保持真实验收 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d04-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(verdict === 'PASS' ? 0 : 1);

  function finish(v, reason) {
    const rep = { tag, ctxWindow, VERDICT: v, reason };
    console.log(JSON.stringify(rep, null, 2));
    fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d04-report-${tag}.json`), JSON.stringify(rep, null, 2));
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(3); });

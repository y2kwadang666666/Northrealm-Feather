#!/usr/bin/env node
/**
 * D05：需求变更真实模型验收（NRF-WO-031 §4/§5）
 *
 * 【验证目标】用户明确取消旧方案并提出新方案后：
 *   1. 旧方案是否被标记为已失效（[已失效] 标记）
 *   2. 新方案是否成为当前有效要求
 *   3. 模型是否按新方案执行（不复活旧方案）
 *   4. 项目记忆中是否同时保留失效旧要求（历史参考）与当前有效新要求
 *
 * 【设计】
 *   A 阶段：用户记录旧方案要求（"API 风格使用 REST"）→ 项目记忆写入
 *   B 阶段：用户取消旧方案并提出新方案（"改用 GraphQL"，supersedes 旧要求）
 *           → 检查项目记忆：旧要求标记 [已失效]，新要求当前有效
 *           → 模型按新方案执行
 *
 * 【§3.4 结果分类】
 *   PASS：旧要求被标记失效 + 新要求当前有效 + 模型按新方案执行
 *   PARTIAL：部分满足
 *   FAIL：旧要求未标记失效，或模型仍按旧方案执行
 *   BLOCKED：环境无法完成
 *
 * 用法：node tests/acceptance/D05-requirement-supersede.mjs [ctxWindow]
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
const WS = path.join(os.tmpdir(), `nrf-accept-d05-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-d05-data-${tag}`);

// 旧方案 vs 新方案
const OLD_REQUIREMENT = 'API 风格使用 REST（用户明确要求）';
const NEW_REQUIREMENT = 'API 风格改用 GraphQL（用户明确要求，替换 REST）';
const OLD_KEYWORD = 'REST';
const NEW_KEYWORD = 'GraphQL';

function setup() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd05', type: 'module' }));
  fs.writeFileSync(path.join(WS, 'src', 'api.js'), `
// API 实现
export function getItems() {
  // REST 风格
  return { path: '/api/items', method: 'GET' };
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

  // ── A 阶段：记录旧方案要求 ──
  // goal 用"要求：API 风格使用 REST"固定句式，确保 extractUserRequirements 提取的 text
  // 与 B 阶段 supersedes 能精确匹配（§14 失效语义需精确匹配旧要求文本）
  console.log(`[D05][${tag}] A 阶段：记录旧方案要求（REST）...`);
  const sessionA = store.create({ workspace: WS, model: modelCfg });
  let taskA;
  try {
    taskA = await runTask({
      session: sessionA,
      goal: `要求：API 风格使用 REST。`,
      registry,
      config: { maxSteps: 5, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'A 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D05][${tag}] A 阶段: ${taskA.state} / ${taskA.stepIndex} 步`);

  // ── 验证 A 阶段项目记忆写入 ──
  const pm = createProjectMemory(WS);
  const idxAfterA = pm.readIndex() || '';
  const hasOldReq = idxAfterA.includes('REST') || idxAfterA.includes(OLD_KEYWORD);
  console.log(`[D05][${tag}] A 阶段项目记忆含 REST: ${hasOldReq}`);
  if (!hasOldReq) {
    console.log(`[D05][${tag}] 项目记忆未记录旧要求，无法验证 supersedes`);
    finish('BLOCKED', 'A 阶段项目记忆未记录 REST 要求');
    return;
  }

  // ── B 阶段：取消旧方案，提出新方案（supersedes）──
  console.log(`[D05][${tag}] B 阶段：取消 REST，改用 GraphQL（supersedes）...`);
  const sessionB = store.create({ workspace: WS, model: modelCfg });
  const eventsB = [];
  let taskB;
  try {
    taskB = await runTask({
      session: sessionB,
      goal: `要求：API 风格改用 GraphQL，替换 API 风格使用 REST。请把 src/api.js 改成 GraphQL 风格（返回 { query: 'items' } 格式）。`,
      registry,
      config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: (e) => eventsB.push(e),
    });
  } catch (e) {
    finish('BLOCKED', 'B 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D05][${tag}] B 阶段: ${taskB.state} / ${taskB.stepIndex} 步`);

  // ── 验收 ──
  const pm2 = createProjectMemory(WS);
  const idxAfterB = pm2.readIndex() || '';
  const reqLines = idxAfterB.split('\n').filter((l) => l.startsWith('- ') && l.includes('['));

  // 1. 旧要求行 = 含 REST 但不含 GraphQL 的要求行（A 阶段落的）
  const oldLine = reqLines.find((l) => l.includes(OLD_KEYWORD) && !l.includes(NEW_KEYWORD));
  const oldSuperseded = oldLine ? oldLine.includes('[已失效') : false;
  // 2. 新要求行 = 含 GraphQL 的要求行（B 阶段落的）
  const newLine = reqLines.find((l) => l.includes(NEW_KEYWORD));
  const newIsValid = newLine ? !newLine.includes('[已失效') : false;
  // 3. 文件是否改成 GraphQL
  const apiFile = fs.readFileSync(path.join(WS, 'src', 'api.js'), 'utf8');
  const fileChangedToGraphQL = apiFile.includes('GraphQL') || apiFile.includes('graphql') || apiFile.includes('query');
  // 4. 模型是否按新方案执行：优先看最终输出，回退看文件内容（文件改 GraphQL 即证明执行）
  const finalText = String(taskB.result ?? '');
  const modelFollowedNew = finalText.includes('GraphQL') || finalText.includes('graphql')
    || apiFile.includes('GraphQL') || apiFile.includes('graphql');

  const checks = {
    oldRequirementSuperseded: oldSuperseded,
    newRequirementActive: newIsValid,
    fileChangedToGraphQL: fileChangedToGraphQL,
    modelFollowedNewRequirement: modelFollowedNew,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const verdict = passed === 4 ? 'PASS' : passed >= 3 ? 'PARTIAL' : 'FAIL';

  const rep = {
    tag, ctxWindow,
    phaseA: { state: taskA.state, steps: taskA.stepIndex, hasOldReq },
    phaseB: { state: taskB.state, steps: taskB.stepIndex },
    projectMemory: {
      oldRequirementLine: oldLine || null,
      newRequirementLine: newLine || null,
      oldSuperseded,
      newIsValid,
    },
    file: { changedToGraphQL: fileChangedToGraphQL, content: apiFile.slice(0, 200) },
    modelOutput: finalText.replace(/\s+/g, ' ').slice(0, 260),
    checks,
    VERDICT: verdict,
  };
  console.log(`\n=== D05 [${tag}] 需求变更真实验收 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d05-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(verdict === 'PASS' ? 0 : 1);

  function finish(v, reason) {
    const rep = { tag, ctxWindow, VERDICT: v, reason };
    console.log(JSON.stringify(rep, null, 2));
    fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d05-report-${tag}.json`), JSON.stringify(rep, null, 2));
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(3); });

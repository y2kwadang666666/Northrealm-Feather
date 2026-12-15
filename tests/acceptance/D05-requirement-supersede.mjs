// Tests for D05-requirement-supersede.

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
export function getItems() {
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

  const pm = createProjectMemory(WS);
  const idxAfterA = pm.readIndex() || '';
  const hasOldReq = idxAfterA.includes('REST') || idxAfterA.includes(OLD_KEYWORD);
  console.log(`[D05][${tag}] A 阶段项目记忆含 REST: ${hasOldReq}`);
  if (!hasOldReq) {
    console.log(`[D05][${tag}] 项目记忆未记录旧要求，无法验证 supersedes`);
    finish('BLOCKED', 'A 阶段项目记忆未记录 REST 要求');
    return;
  }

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

  const pm2 = createProjectMemory(WS);
  const idxAfterB = pm2.readIndex() || '';
  const reqLines = idxAfterB.split('\n').filter((l) => l.startsWith('- ') && l.includes('['));

  const oldLine = reqLines.find((l) => l.includes(OLD_KEYWORD) && !l.includes(NEW_KEYWORD));
  const oldSuperseded = oldLine ? oldLine.includes('[已失效') : false;
  const newLine = reqLines.find((l) => l.includes(NEW_KEYWORD));
  const newIsValid = newLine ? !newLine.includes('[已失效') : false;
  const apiFile = fs.readFileSync(path.join(WS, 'src', 'api.js'), 'utf8');
  const fileChangedToGraphQL = apiFile.includes('GraphQL') || apiFile.includes('graphql') || apiFile.includes('query');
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

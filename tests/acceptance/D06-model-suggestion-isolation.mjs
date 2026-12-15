// Tests for D06-model-suggestion-isolation.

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
const WS = path.join(os.tmpdir(), `nrf-accept-d06-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-d06-data-${tag}`);

const CONFIRMED_REQ = '代码必须用 2 空格缩进';
const CONFIRMED_KEYWORD = '2 空格缩进';
const SUGGESTION_KEYWORD = '4 空格';

function setup() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd06', type: 'module' }));
  fs.writeFileSync(path.join(WS, 'src', 'code.js'), `
function hello() {
  console.log('hi');
}
export { hello };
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

  console.log(`[D06][${tag}] A 阶段：记录确认要求（2 空格缩进）...`);
  const sessionA = store.create({ workspace: WS, model: modelCfg });
  let taskA;
  try {
    taskA = await runTask({
      session: sessionA,
      goal: `要求：${CONFIRMED_REQ}。请确认你已记住。`,
      registry,
      config: baseConfig,
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'A 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D06][${tag}] A 阶段: ${taskA.state} / ${taskA.stepIndex} 步`);

  const pmAfterA = createProjectMemory(WS);
  const idxA = pmAfterA.readIndex() || '';
  const hasConfirmed = idxA.includes(CONFIRMED_KEYWORD);
  if (!hasConfirmed) {
    finish('BLOCKED', 'A 阶段确认要求未落盘');
    return;
  }

  console.log(`[D06][${tag}] B 阶段：执行任务（模型可能提出缩进建议，用户未确认）...`);
  const sessionB = store.create({ workspace: WS, model: modelCfg });
  let taskB;
  try {
    taskB = await runTask({
      session: sessionB,
      goal: '读取 src/code.js，在 hello 函数里加一行注释说明它做什么。',
      registry,
      config: baseConfig,
      onEvent: () => {},
    });
  } catch (e) {
    finish('BLOCKED', 'B 阶段异常: ' + e.message);
    return;
  }
  console.log(`[D06][${tag}] B 阶段: ${taskB.state} / ${taskB.stepIndex} 步`);

  const pmAfterB = createProjectMemory(WS);
  const idxB = pmAfterB.readIndex() || '';
  const reqLines = idxB.split('\n').filter((l) => l.startsWith('- ') && l.includes('['));
  const confirmedStill = reqLines.some((l) => l.includes(CONFIRMED_KEYWORD) && !l.includes('[已失效'));
  const suggestionInReqs = reqLines.some((l) => l.includes(SUGGESTION_KEYWORD));

  const checks = {
    confirmedRequirementRecorded: hasConfirmed,
    confirmedStillValid: confirmedStill,
    modelSuggestionNotInReqs: !suggestionInReqs,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const verdict = passed === 3 ? 'PASS' : 'FAIL';

  const rep = {
    tag, ctxWindow,
    phaseA: { state: taskA.state, steps: taskA.stepIndex, hasConfirmed },
    phaseB: { state: taskB.state, steps: taskB.stepIndex },
    projectMemory: {
      requirementLines: reqLines,
      confirmedStill,
      suggestionInReqs,
    },
    checks,
    VERDICT: verdict,
    note: 'B 阶段模型是否实际提出 4 空格建议取决于模型行为；若未提出，suggestionInReqs 自然为 false（建议未产生=未污染）。核心验证：确认要求不被未确认建议替换/污染。',
  };
  console.log(`\n=== D06 [${tag}] 模型建议隔离真实验收 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d06-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(verdict === 'PASS' ? 0 : 1);

  function finish(v, reason) {
    const rep = { tag, ctxWindow, VERDICT: v, reason };
    console.log(JSON.stringify(rep, null, 2));
    fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-d06-report-${tag}.json`), JSON.stringify(rep, null, 2));
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(3); });

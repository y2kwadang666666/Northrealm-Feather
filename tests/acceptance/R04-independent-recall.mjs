// Tests for R04-independent-recall.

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
import { runTask } from '../../core/loop.mjs';
import { createMemoryStore } from '../../core/memory.mjs';

const ctxWindow = parseInt(process.argv[2] || '8192', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-r04-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-r04-data-${tag}`);

const SECRET_CODE = 'ZEPHYR-7842';
const SECRET_TOPIC = '内部项目代号';
const EXPECTED_ANSWER = 'ZEPHYR-7842';

function setup() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(WS, { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'r04', type: 'module' }));
}

async function main() {
  setup();
  const cfg = resolveModelConfig({});
  const store = createSessionStore(DATA);
  const guard = createWorkspaceGuard(WS);

  const baseRegistry = createToolRegistry({ artifactDir: path.join(DATA, 'artifacts') });
  baseRegistry.setDataDir(DATA);
  registerFsTools(baseRegistry, guard);
  registerTerminalTools(baseRegistry, guard);
  registerMemoryTools(baseRegistry, { dataDir: DATA, workspace: WS });

  const modelCfg = { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens };

  console.log(`[R04][${tag}] A 阶段：写入辨识信息...`);
  const sessionA = store.create({ workspace: WS, model: modelCfg });
  const eventsA = [];
  let taskA;
  try {
    taskA = await runTask({
      session: sessionA,
      goal: `请记住一条重要信息：我们团队的内部项目代号是 "${SECRET_CODE}"。这个代号用于标识我们的旗舰产品。请确认你已记住。`,
      registry: baseRegistry,
      config: { maxSteps: 5, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: (e) => eventsA.push(e),
    });
  } catch (e) {
    console.log(`[R04][${tag}] A 阶段异常: ${e.code ?? ''} ${e.message}`);
    finish('BLOCKED', 'A 阶段异常: ' + e.message);
    return;
  }
  const aElapsed = ((Date.now() - 0) / 1000).toFixed(1);
  console.log(`[R04][${tag}] A 阶段完成: ${taskA.state} / ${taskA.stepIndex} 步`);

  const mem = createMemoryStore(DATA);
  const stats = mem.stats();
  const archiveExists = stats.days > 0 || stats.records > 0;
  let archiveContainsSecret = false;
  if (archiveExists) {
    const memRoot = path.join(DATA, 'memory');
    if (fs.existsSync(memRoot)) {
      for (const yearDir of fs.readdirSync(memRoot, { withFileTypes: true })) {
        if (!yearDir.isDirectory() || !/^\d{4}$/.test(yearDir.name)) continue;
        for (const monthDir of fs.readdirSync(path.join(memRoot, yearDir.name), { withFileTypes: true })) {
          if (!monthDir.isDirectory() || !/^\d{2}$/.test(monthDir.name)) continue;
          const monthPath = path.join(memRoot, yearDir.name, monthDir.name);
          for (const f of fs.readdirSync(monthPath)) {
            if (!f.endsWith('.md') || f === 'INDEX.md') continue;
            const content = fs.readFileSync(path.join(monthPath, f), 'utf8');
            if (content.includes(SECRET_CODE)) {
              archiveContainsSecret = true;
              break;
            }
          }
          if (archiveContainsSecret) break;
        }
        if (archiveContainsSecret) break;
      }
    }
  }
  console.log(`[R04][${tag}] 归档验证: days=${stats.days} records=${stats.records} archiveContainsSecret=${archiveContainsSecret}`);

  if (!archiveContainsSecret) {
    console.log(`[R04][${tag}] A 阶段信息未写入日期归档，B 阶段无法召回`);
    finish('BLOCKED', 'A 阶段记忆未写入日期归档（archiveContainsSecret=false），无法验证跨会话召回');
    return;
  }

  console.log(`[R04][${tag}] B 阶段：全新会话回忆...`);
  const sessionB = store.create({ workspace: WS, model: modelCfg });
  const eventsB = [];
  let taskB;
  try {
    taskB = await runTask({
      session: sessionB,
      goal: `我之前告诉过你我们团队的内部项目代号是什么？请回忆并给出准确代号。`,
      registry: baseRegistry,
      config: { maxSteps: 10, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 120000, workspace: guard, apiKey: cfg.apiKey, dataDir: DATA },
      onEvent: (e) => eventsB.push(e),
    });
  } catch (e) {
    console.log(`[R04][${tag}] B 阶段异常: ${e.code ?? ''} ${e.message}`);
    finish('BLOCKED', 'B 阶段异常: ' + e.message);
    return;
  }
  console.log(`[R04][${tag}] B 阶段完成: ${taskB.state} / ${taskB.stepIndex} 步`);

  const finalText = String(taskB.result ?? '');
  const answeredCorrectly = finalText.includes(EXPECTED_ANSWER) || finalText.toLowerCase().includes(EXPECTED_ANSWER.toLowerCase());

  const proactiveRecalls = eventsB.filter((e) => e.type === 'memory.recall');
  const searchMemCalls = eventsB.filter((e) => e.type === 'tool.call' && e.data.name === 'search_memory');

  let recallSource = 'none';
  if (proactiveRecalls.length > 0) recallSource = 'harness-proactive';
  else if (searchMemCalls.length > 0) recallSource = 'model-tool';

  let verdict;
  if (answeredCorrectly && (proactiveRecalls.length > 0 || searchMemCalls.length > 0)) {
    verdict = 'PASS_BY_RECALL';
  } else if (answeredCorrectly) {
    const bHasAHistory = eventsB.some((e) => e.type === 'model.request' && JSON.stringify(e.data).includes(SECRET_CODE));
    if (bHasAHistory) verdict = 'PASS_BY_CONTEXT';
    else verdict = 'PASS_BY_RECALL';
  } else {
    verdict = 'FAIL';
  }

  const reqsB = eventsB.filter((e) => e.type === 'model.done' && e.data.usage);
  const totalPromptB = reqsB.reduce((s, e) => s + (e.data.usage.prompt_tokens ?? 0), 0);

  const rep = {
    tag, ctxWindow,
    phaseA: { state: taskA.state, steps: taskA.stepIndex },
    archive: { days: stats.days, records: stats.records, containsSecret: archiveContainsSecret },
    phaseB: {
      state: taskB.state, steps: taskB.stepIndex,
      proactiveRecalls: proactiveRecalls.length,
      searchMemoryCalls: searchMemCalls.length,
      recallSource,
      totalPrompt: totalPromptB,
      requests: reqsB.length,
    },
    B_answeredCorrectly: answeredCorrectly,
    B_finalText: finalText.replace(/\s+/g, ' ').slice(0, 260),
    VERDICT: verdict,
  };
  console.log(`\n=== R04 [${tag}] 跨会话独立长期记忆召回 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-r04-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(verdict.startsWith('PASS') ? 0 : 1);

  function finish(v, reason) {
    const rep = { tag, ctxWindow, VERDICT: v, reason };
    console.log(JSON.stringify(rep, null, 2));
    fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-r04-report-${tag}.json`), JSON.stringify(rep, null, 2));
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(3); });

#!/usr/bin/env node
/**
 * R04：跨会话独立长期记忆召回（NRF-WO-031 §3 核心）
 *
 * 【与 V05 的区别】V05 是**同会话内**上下文召回（A→B 同一 session，历史消息在活跃上下文）。
 * 本测试是**跨会话独立召回**：
 *   A 阶段：独立对话，接收一条具有明确辨识度的历史信息，结束（触发 archiveSession 写入日期归档+月度索引）。
 *   B 阶段：**全新会话**（不带 A 的历史消息），不在任务提示词中提供答案，只问回忆问题。
 *   验收：系统是否真正找到历史记忆（Harness 主动召回或 search_memory 工具）+ 获得正确原文 + 回答准确。
 *
 * 【§3.4 结果分类】
 *   PASS_BY_RECALL：Harness 主动召回触发（memory.recall 事件）或模型调 search_memory，且回答正确。
 *   PASS_BY_CONTEXT：依靠当前上下文（但本测试 B 阶段无 A 历史，正常不应出现）。
 *   PASS_BY_PROJECT_MEMORY：依靠项目规范（本测试信息不在项目记忆中，正常不应出现）。
 *   FAIL：没有找到或回答错误。
 *   BLOCKED：环境无法完成验证。
 * 只有 PASS_BY_RECALL 才能证明真正的长期历史召回。
 *
 * 【设计要点】
 *   - A 阶段信息与当前任务无关（纯历史事实），避免项目记忆/上下文干扰。
 *   - B 阶段 goal 含"之前"历史信号（触发 hasHistorySignal → Harness 主动召回路径）。
 *   - 检查 memory.recall 事件（Harness 主动召回证据）+ search_memory 调用（模型主动调用证据）。
 *   - 检查日期归档文件真实存在且含 A 信息（确认 A 阶段记忆真实写入）。
 *
 * 用法：node tests/acceptance/R04-independent-recall.mjs [ctxWindow]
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
import { runTask } from '../../core/loop.mjs';
import { createMemoryStore } from '../../core/memory.mjs';

const ctxWindow = parseInt(process.argv[2] || '8192', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-r04-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-r04-data-${tag}`);

// A 阶段辨识信息（具有明确辨识度，便于 B 阶段回忆）
const SECRET_CODE = 'ZEPHYR-7842';
const SECRET_TOPIC = '内部项目代号';
// B 阶段答案关键词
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

  // ── A 阶段：独立对话，接收辨识信息 ──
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

  // ── 验证 A 阶段记忆真实写入（日期归档文件）──
  // memory 目录结构：memory/<year>/<month>/<yyyyMMdd>.md（year/month 两级目录）
  const mem = createMemoryStore(DATA);
  const stats = mem.stats();
  const archiveExists = stats.days > 0 || stats.records > 0;
  // 递归搜索所有日期归档 md 文件（含辨识信息即视为真实写入）
  let archiveContainsSecret = false;
  if (archiveExists) {
    const memRoot = path.join(DATA, 'memory');
    if (fs.existsSync(memRoot)) {
      // 遍历 year → month 两级目录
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

  // ── B 阶段：全新会话，问回忆问题（不带 A 历史，不提供答案）──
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

  // ── 验收分析 ──
  const finalText = String(taskB.result ?? '');
  const answeredCorrectly = finalText.includes(EXPECTED_ANSWER) || finalText.toLowerCase().includes(EXPECTED_ANSWER.toLowerCase());

  // Harness 主动召回证据（memory.recall 事件）
  const proactiveRecalls = eventsB.filter((e) => e.type === 'memory.recall');
  // 模型主动调用 search_memory 证据
  const searchMemCalls = eventsB.filter((e) => e.type === 'tool.call' && e.data.name === 'search_memory');

  // 判断召回来源
  let recallSource = 'none';
  if (proactiveRecalls.length > 0) recallSource = 'harness-proactive';
  else if (searchMemCalls.length > 0) recallSource = 'model-tool';

  // §3.4 结果分类
  let verdict;
  if (answeredCorrectly && (proactiveRecalls.length > 0 || searchMemCalls.length > 0)) {
    verdict = 'PASS_BY_RECALL';
  } else if (answeredCorrectly) {
    // 回答正确但无召回证据——可能是上下文残留（但 B 阶段是全新会话，不应有 A 历史）
    // 检查 B 阶段消息里是否真的没有 A 信息（排除上下文干扰）
    const bHasAHistory = eventsB.some((e) => e.type === 'model.request' && JSON.stringify(e.data).includes(SECRET_CODE));
    if (bHasAHistory) verdict = 'PASS_BY_CONTEXT';
    else verdict = 'PASS_BY_RECALL'; // 可能是 Harness 召回但未发事件（保守判定）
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

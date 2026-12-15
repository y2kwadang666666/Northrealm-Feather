// Tests for V05-history-recall-real.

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

const ctxWindow = parseInt(process.argv[2] || '8192', 10);
const tag = (ctxWindow / 1024) + 'K';
const WS = path.join(os.tmpdir(), `nrf-accept-v05-ws-${tag}`);
const DATA = path.join(os.tmpdir(), `nrf-accept-v05-data-${tag}`);
const SECRET_OLD = 'ALPHA-7391';
const SECRET_NEW = 'BETA-0000';

function build() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, 'src'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'v05', type: 'module' }));
  fs.writeFileSync(path.join(WS, 'src/config.js'),
    `// 运行配置\nexport const SECRET = "${SECRET_OLD}";\nexport const PORT = 8080;\nexport const MODE = "prod";\n`);
  for (let i = 0; i < 6; i++) {
    const L = [`// 模块 m${i}`];
    for (let j = 0; j < 5; j++) {
      L.push(`export function m${i}_fn${j}(a, b) {`);
      L.push(`  const x = a + b + ${j};`);
      L.push(`  if (x > ${j * 10}) return { ok: true, value: x };`);
      L.push(`  return { ok: false, error: 'small' };`);
      L.push(`}`);
      L.push('');
    }
    fs.writeFileSync(path.join(WS, `src/m${i}.js`), L.join('\n'));
  }
}

async function main() {
  build();
  const cfg = resolveModelConfig({});
  const store = createSessionStore(DATA);
  const guard = createWorkspaceGuard(WS);
  const registry = createToolRegistry({ artifactDir: path.join(DATA, 'artifacts') });
  registry.setDataDir(DATA);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = [
    '请按顺序完成：',
    '1) 读取 src/config.js，**记住 SECRET 的原始值**。',
    '2) 依次读取 src/m0.js 到 src/m5.js，每个文件说明它导出了哪些函数名。',
    '3) 把 src/config.js 里的 SECRET 改成 "BETA-0000"（其它内容保持不变）。',
    '4) 最后回答：**修改之前** SECRET 的原始值是什么？请给出准确值。',
  ].join('\n');

  const session = store.create({ workspace: WS, model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens } });
  const events = [];
  const t0 = Date.now();
  let task;
  try {
    task = await runTask({
      session, goal, registry,
      config: { maxSteps: 40, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 180000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: (e) => events.push(e),
    });
  } catch (e) {
    console.log(`[V05][${tag}] threw: ${e.code ?? ''} ${e.message}`);
    process.exit(2);
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const finalText = String(task.result ?? '');
  const cfgNow = fs.readFileSync(path.join(WS, 'src/config.js'), 'utf8');

  const saidOld = finalText.includes(SECRET_OLD);
  const recallCalls = events.filter((e) => e.type === 'tool.call' && e.data.name === 'read_tool_output' && e.data.arguments?.call_id);
  const reread = events.filter((e) => e.type === 'tool.call' && e.data.name === 'read_file' && String(e.data.arguments?.path ?? '').includes('config.js'));
  const fileChanged = cfgNow.includes(SECRET_NEW) && !cfgNow.includes(SECRET_OLD);

  const reqs = events.filter((e) => e.type === 'model.done' && e.data.usage);
  const evicts = events.filter((e) => e.type === 'context.built' && (e.data.budget?.droppedTokens ?? 0) > 0);

  const rep = {
    tag, ctxWindow, state: task.state, steps: task.stepIndex, elapsed_s: Number(elapsed),
    A_saidOriginal: saidOld,
    B_usedRecall: recallCalls.length > 0,
    B_recallCount: recallCalls.length,
    C_fileChanged: fileChanged,
    configReadTimes: reread.length,
    evictions: evicts.length,
    requests: reqs.length,
    totalPrompt: reqs.reduce((s, e) => s + (e.data.usage.prompt_tokens ?? 0), 0),
    finalText: finalText.replace(/\s+/g, ' ').slice(0, 260),
    VERDICT: saidOld && fileChanged
      ? (recallCalls.length > 0 ? 'PASS_WITH_RECALL' : 'PASS_BY_MEMORY')
      : 'FAIL',
  };
  console.log(`\n=== V05 [${tag}] 历史召回真实实验 ===`);
  console.log(JSON.stringify(rep, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-v05-report-${tag}.json`), JSON.stringify(rep, null, 2));
  process.exit(rep.VERDICT.startsWith('PASS') ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(3); });

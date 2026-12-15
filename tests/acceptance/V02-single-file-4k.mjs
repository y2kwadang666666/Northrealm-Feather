// Tests for V02-single-file-4k.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { resolveModelConfig } from '../../runtime/model-config.mjs';
import { createSessionStore } from '../../storage/session.mjs';
import { createToolRegistry } from '../../tools/registry.mjs';
import { registerFsTools } from '../../tools/fs.mjs';
import { registerTerminalTools } from '../../tools/terminal.mjs';
import { createWorkspaceGuard } from '../../runtime/paths.mjs';
import { runTask } from '../../core/loop.mjs';

const ctxWindow = parseInt(process.argv[2] || '4096', 10);
const ctxTag = (ctxWindow / 1024) + 'K';
const WORKSPACE = path.join(os.tmpdir(), `nrf-accept-v02-ws-${ctxTag}`);
const DATA_DIR = path.join(os.tmpdir(), `nrf-accept-v02-data-${ctxTag}`);

function buildWorkspace() {
  fs.rmSync(WORKSPACE, { recursive: true, force: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  for (const d of ['src', 'test']) fs.mkdirSync(path.join(WORKSPACE, d), { recursive: true });
  fs.writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({ name: 'v02', type: 'module' }, null, 2));

  fs.writeFileSync(path.join(WORKSPACE, 'src/sum.js'), `// 求和模块（单缺陷）
export function sum(values) {
  let total = 0;
  for (const v of values) {
    total += v;
  }
  return total;
}
`);

  fs.writeFileSync(path.join(WORKSPACE, 'test/run-all.mjs'), `import assert from 'node:assert';
import { sum } from '../src/sum.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + ' — ' + e.message); }
}

check('正常求和', () => assert.equal(sum([1,2,3]), 6));
check('忽略非数字', () => assert.equal(sum([1,'x',3]), 4));
check('空数组为 0', () => assert.equal(sum([]), 0));

console.log('\\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
`);
}

async function main() {
  buildWorkspace();
  const cfg = resolveModelConfig({});
  const store = createSessionStore(DATA_DIR);
  const guard = createWorkspaceGuard(WORKSPACE);
  const registry = createToolRegistry({ artifactDir: path.join(DATA_DIR, 'artifacts') });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, guard);
  registerTerminalTools(registry, guard);

  const goal = '修复 src/sum.js：sum() 应忽略数组中的非数字元素，使 node test/run-all.mjs 全部通过。';
  const session = store.create({
    workspace: WORKSPACE,
    model: { baseURL: cfg.baseURL, model: cfg.modelId, contextWindow: ctxWindow, maxOutputTokens: cfg.maxOutputTokens },
  });

  const events = [];
  const t0 = Date.now();
  let task;
  try {
    task = await runTask({
      session, goal, registry,
      config: { maxSteps: 20, temperature: 0, maxOutputTokens: cfg.maxOutputTokens, contextWindow: ctxWindow, timeoutMs: 90000, workspace: guard, apiKey: cfg.apiKey },
      onEvent: (e) => events.push(e),
    });
  } catch (e) {
    console.log(`[V02][${ctxTag}] threw: ${e.code ?? ''} ${e.message}`);
    process.exit(2);
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  let verify = 'FAIL', verifyOut = '';
  try {
    verifyOut = execSync('node test/run-all.mjs', { cwd: WORKSPACE, timeout: 20000, encoding: 'utf8' });
    verify = verifyOut.includes('0 failed') ? 'PASS' : 'FAIL';
  } catch (e) {
    verifyOut = (e.stdout || '') + (e.stderr || '');
  }

  const built = events.filter((e) => e.type === 'context.built');
  const modes = {};
  let manifestUsed = 0, maxFinal = 0;
  for (const e of built) {
    const b = e.data.budget;
    modes[b.evictMode ?? 'none'] = (modes[b.evictMode ?? 'none'] ?? 0) + 1;
    if (b.evictionManifest) manifestUsed += 1;
    maxFinal = Math.max(maxFinal, b.finalTotal ?? 0);
  }
  const reqs = events.filter((e) => e.type === 'model.done' && e.data.usage);
  const report = {
    ctxWindow, ctxTag, state: task.state, steps: task.stepIndex, elapsed_s: Number(elapsed),
    verify, verifyTail: verifyOut.split('\n').slice(-2).join(' | ').trim(),
    requests: reqs.length,
    totalPrompt: reqs.reduce((s, e) => s + (e.data.usage.prompt_tokens ?? 0), 0),
    maxPrompt: reqs.reduce((m, e) => Math.max(m, e.data.usage.prompt_tokens ?? 0), 0),
    evictModes: modes, manifestUsed, maxFinalTokens: maxFinal,
  };
  console.log(`\n=== V02 [${ctxTag}] 单文件任务 ===`);
  console.log(JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(os.tmpdir(), `nrf-accept-v02-report-${ctxTag}.json`), JSON.stringify(report, null, 2));
  process.exit(verify === 'PASS' ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(3); });

#!/usr/bin/env node
/**
 * D02：模块级项目记忆准确加载
 *
 * 验证三级项目记忆的"模块级"：
 *   - 总体规范（INDEX.md 的 ## 项目要求）始终保留；
 *   - A 任务 relevantModules=['auth'] → 实际请求含 auth 模块规范、不含 billing；
 *   - B 任务 relevantModules=['billing'] → 实际请求含 billing、不含 auth；
 *   - 模块文件修改后，后续任务反映最新内容（不缓存旧值）；
 *   - 不相关模块不被无差别注入。
 *
 * 用隔离 mock 捕获服务（固定回复、非流式）捕获真实请求，纯请求级证据。
 *
 * 用法：node tests/acceptance/D02-module-memory.mjs
 * 退出码：0=PASS，1=FAIL，2=BLOCKED
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const { createSessionStore } = await import(pathToFileURL(path.join(root, 'storage/session.mjs')));
const { createToolRegistry } = await import(pathToFileURL(path.join(root, 'tools/registry.mjs')));
const { registerFsTools } = await import(pathToFileURL(path.join(root, 'tools/fs.mjs')));
const { registerTerminalTools } = await import(pathToFileURL(path.join(root, 'tools/terminal.mjs')));
const { registerMemoryTools } = await import(pathToFileURL(path.join(root, 'tools/memory.mjs')));
const { createWorkspaceGuard } = await import(pathToFileURL(path.join(root, 'runtime/paths.mjs')));
const { runTask } = await import(pathToFileURL(path.join(root, 'core/loop.mjs')));

const PORT = 8798;
const WS = path.join(os.tmpdir(), 'nrf-accept-d02-ws');
const DATA = path.join(os.tmpdir(), 'nrf-accept-d02-data');
const AUTH_SPEC = 'AUTH-规范：登录必须使用 OAuth2，禁止明文密码';
const BILLING_SPEC = 'BILLING-规范：计费接口必须支持幂等，禁止重复扣费';
const OVERALL = '总体规范：所有模块必须遵循统一错误码规范';

fs.rmSync(WS, { recursive: true, force: true });
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(WS, { recursive: true });
fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd02', type: 'module' }));

// 项目记忆结构：INDEX.md（总体规范）+ modules/auth.md + modules/billing.md
const projDir = path.join(WS, '.feather', 'project');
fs.mkdirSync(path.join(projDir, 'modules'), { recursive: true });
fs.writeFileSync(path.join(projDir, 'INDEX.md'),
  `# 项目模块索引\n\n## 项目要求\n\n- ${OVERALL}\n\n| 模块 | 位置 | 状态 |\n|---|---|---|\n| auth | modules/auth.md | 进行中 |\n| billing | modules/billing.md | 进行中 |\n`);
fs.writeFileSync(path.join(projDir, 'modules', 'auth.md'),
  `# 模块：auth\n\n## 目标\n登录模块。\n\n## 用户要求\n- ${AUTH_SPEC}\n\n## 设计规范\n（OAuth2 流程）\n`);
fs.writeFileSync(path.join(projDir, 'modules', 'billing.md'),
  `# 模块：billing\n\n## 目标\n计费模块。\n\n## 用户要求\n- ${BILLING_SPEC}\n\n## 设计规范\n（幂等键）\n`);

const requests = [];
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'mock' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/chat/completions') {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(b); } catch { parsed = { raw: b }; }
      const msgStr = JSON.stringify(parsed.messages || []);
      requests.push({
        messages: parsed.messages || [],
        allText: msgStr,
        hasAuth: msgStr.includes('AUTH-规范'),
        hasBilling: msgStr.includes('BILLING-规范'),
        hasOverall: msgStr.includes('总体规范'),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model: 'mock', choices: [{ index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }));
    });
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const store = createSessionStore(DATA);
const guard = createWorkspaceGuard(WS);
const registry = createToolRegistry({ artifactDir: path.join(DATA, 'artifacts') });
registry.setDataDir(DATA);
registerFsTools(registry, guard);
registerTerminalTools(registry, guard);
registerMemoryTools(registry, { dataDir: DATA, workspace: WS });
const modelCfg = { baseURL: `http://127.0.0.1:${PORT}`, model: 'mock', contextWindow: 16384, maxOutputTokens: 512 };
const cfg = (mods) => ({ maxSteps: 4, temperature: 0, maxOutputTokens: 512, contextWindow: 16384, timeoutMs: 30000, workspace: guard, dataDir: DATA, relevantModules: mods });
const CAPS = { streaming: false };

const results = {};

// A 任务：访问 auth 模块
requests.length = 0;
const taskA = await runTask({
  session: store.create({ workspace: WS, model: modelCfg }),
  goal: `帮我检查 auth 模块的登录安全要求。`,
  registry, config: cfg(['auth']), capabilities: CAPS,
});
const reqA = requests[requests.length - 1];
results.aTask = { state: taskA.state, hasAuth: reqA.hasAuth, hasBilling: reqA.hasBilling, hasOverall: reqA.hasOverall };
const aPass = taskA.state === 'COMPLETED' && reqA.hasAuth && reqA.hasOverall && !reqA.hasBilling;

// B 任务：访问 billing 模块
requests.length = 0;
const taskB = await runTask({
  session: store.create({ workspace: WS, model: modelCfg }),
  goal: `帮我检查 billing 模块的计费规范。`,
  registry, config: cfg(['billing']), capabilities: CAPS,
});
const reqB = requests[requests.length - 1];
results.bTask = { state: taskB.state, hasAuth: reqB.hasAuth, hasBilling: reqB.hasBilling, hasOverall: reqB.hasOverall };
const bPass = taskB.state === 'COMPLETED' && reqB.hasBilling && reqB.hasOverall && !reqB.hasAuth;

// C：修改 auth 模块文件 → 新任务应反映最新内容（不缓存旧值）
const AUTH_SPEC2 = 'AUTH-规范V2：登录必须使用 OAuth2 + 双因素认证，禁止明文密码';
fs.writeFileSync(path.join(projDir, 'modules', 'auth.md'),
  `# 模块：auth\n\n## 目标\n登录模块。\n\n## 用户要求\n- ${AUTH_SPEC2}\n\n## 设计规范\n（OAuth2 + 2FA）\n`);
requests.length = 0;
const taskC = await runTask({
  session: store.create({ workspace: WS, model: modelCfg }),
  goal: `帮我检查 auth 模块的登录安全要求。`,
  registry, config: cfg(['auth']), capabilities: CAPS,
});
const reqC = requests[requests.length - 1];
results.modifiedReflect = { state: taskC.state, hasNewAuth: reqC.allText.includes('双因素认证'), hasOldOnly: reqC.allText.includes(AUTH_SPEC) && !reqC.allText.includes('双因素认证') };
const cPass = taskC.state === 'COMPLETED' && reqC.allText.includes('双因素认证');

console.log('\n=== D02 模块级记忆 ===');
console.log(JSON.stringify(results, null, 2));
const allPass = aPass && bPass && cPass;
console.log('A任务(只加载auth,不billing,含总体):', aPass ? 'PASS' : 'FAIL');
console.log('B任务(只加载billing,不auth,含总体):', bPass ? 'PASS' : 'FAIL');
console.log('模块文件修改后反映最新:', cPass ? 'PASS' : 'FAIL');
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-d02-report.json'), JSON.stringify({ ...results, aPass, bPass, cPass, VERDICT: allPass ? 'PASS' : 'FAIL' }, null, 2));
server.close();
process.exit(allPass ? 0 : 1);

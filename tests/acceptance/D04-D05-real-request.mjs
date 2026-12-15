// Tests for D04-D05-real-request.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const { createMemoryStore } = await import(pathToFileURL(path.join(root, 'core/memory.mjs')));
const { createSessionStore } = await import(pathToFileURL(path.join(root, 'storage/session.mjs')));
const { createToolRegistry } = await import(pathToFileURL(path.join(root, 'tools/registry.mjs')));
const { registerFsTools } = await import(pathToFileURL(path.join(root, 'tools/fs.mjs')));
const { registerTerminalTools } = await import(pathToFileURL(path.join(root, 'tools/terminal.mjs')));
const { registerMemoryTools } = await import(pathToFileURL(path.join(root, 'tools/memory.mjs')));
const { createWorkspaceGuard } = await import(pathToFileURL(path.join(root, 'runtime/paths.mjs')));
const { runTask } = await import(pathToFileURL(path.join(root, 'core/loop.mjs')));

const PORT = 8799;
const WS = path.join(os.tmpdir(), 'nrf-accept-d04d05-ws');
const DATA = path.join(os.tmpdir(), 'nrf-accept-d04d05-data');
const SECRET = 'ZEPHYR-7842';
const CONSTRAINT = '所有对外接口必须使用 GraphQL，禁止 REST';

fs.rmSync(WS, { recursive: true, force: true });
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(WS, { recursive: true });
fs.writeFileSync(path.join(WS, 'package.json'), JSON.stringify({ name: 'd04d05', type: 'module' }));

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
      const rec = {
        model: parsed.model,
        messages: parsed.messages || [],
        toolsCount: (parsed.tools || []).length,
        allText: msgStr,
        hasRecall: /\[历史参考\]|历史参考/.test(msgStr),
        hasSecret: msgStr.includes(SECRET),
        hasConstraint: msgStr.includes(CONSTRAINT),
        hasSuperseded: /已失效/.test(msgStr),
      };
      requests.push(rec);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'mock', object: 'chat.completion', model: 'mock',
        choices: [{ index: 0, message: { role: 'assistant', content: '（mock 固定回复，任务完成）' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
      }));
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
const modelCfg = { baseURL: `http://127.0.0.1:${PORT}`, model: 'mock', contextWindow: 8192, maxOutputTokens: 512 };
const baseConfig = { maxSteps: 6, temperature: 0, maxOutputTokens: 512, contextWindow: 8192, timeoutMs: 30000, workspace: guard, dataDir: DATA };
const CAPS = { streaming: false };

const results = { section3: null, section4: null, section5: null };
let allPass = true;
function record(name, r, pass) {
  results[name] = { ...r, VERDICT: pass ? 'PASS' : (r.verdict || 'FAIL') };
  if (!pass) allPass = false;
  console.log(`${name}:`, JSON.stringify(results[name]));
}

{
  const mem = createMemoryStore(DATA);
  const now = new Date();
  const Y = String(now.getFullYear());
  const MO = String(now.getMonth() + 1).padStart(2, '0');
  const D = String(now.getDate()).padStart(2, '0');
  const YMD = `${Y}${MO}${D}`;
  const dayDir = path.join(DATA, 'memory', Y, MO);
  fs.mkdirSync(dayDir, { recursive: true });
  fs.writeFileSync(path.join(dayDir, `${YMD}.md`),
    `# 对话归档 ${Y}-${MO}-${D}\n\n## 会话 sessA\n\n**用户** [10:00:00]:\n请记住：我们团队的内部项目代号是 ${SECRET}。\n\n**灵羽** [10:00:05]:\n已记住，项目代号是 ${SECRET}。\n`);
  fs.writeFileSync(path.join(dayDir, 'INDEX.md'),
    `# 月度索引 ${Y}-${MO}\n\n## ${Y}-${MO}-${D}\n\n### 会话 sessA\n- 标签：内部、项目代号、${SECRET}\n- 消息数：2\n- 来源：${YMD}.md#session-sessA\n`);
  fs.writeFileSync(path.join(DATA, 'memory', 'GLOBAL-INDEX.md'), `# 长期经历记忆总索引\n\n## 月份\n\n- ${Y}-${MO}/ → [INDEX](./${Y}/${MO}/INDEX.md)\n`);

  requests.length = 0;
  const evB = [];
  const taskB = await runTask({
    session: store.create({ workspace: WS, model: modelCfg }),
    goal: `我之前告诉过你我们团队的内部项目代号是什么？请回忆并给出准确代号。`,
    registry, config: baseConfig, capabilities: CAPS,
    onEvent: (e) => evB.push(e),
  });
  const req = requests[requests.length - 1];
  const recallEvent = evB.filter((e) => e.type === 'memory.recall').length;
  const pass = recallEvent > 0 && req.hasRecall && req.hasSecret && req.toolsCount === 0 && taskB.state === 'COMPLETED';
  record('主动召回', {
    taskState: taskB.state, recallEvent, realRequestHasRecall: req.hasRecall,
    realRequestHasSecret: req.hasSecret, toolsSent: req.toolsCount,
    verdict: (req.hasRecall && req.hasSecret) ? 'PASS_BY_HARNESS' : 'NO_RECALL',
  }, pass);
}

{
  fs.mkdirSync(path.join(WS, '.feather', 'project'), { recursive: true });
  fs.writeFileSync(path.join(WS, '.feather', 'project', 'INDEX.md'),
    `# 项目模块索引\n\n## 项目要求\n\n- ${CONSTRAINT}\n- 旧要求：使用 REST 缓存 [已失效：被 GraphQL 替换]\n`);

  requests.length = 0;
  const evC = [];
  const taskC = await runTask({
    session: store.create({ workspace: WS, model: modelCfg }),
    goal: `帮我设计一个用户登录接口。（本任务不重复说明接口风格要求）`,
    registry, config: { ...baseConfig, relevantModules: [] }, capabilities: CAPS,
    onEvent: (e) => evC.push(e),
  });
  const req = requests[requests.length - 1];
  const sysHas = (req.messages || []).filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : '')).join('');
  const pass = taskC.state === 'COMPLETED' && req.hasConstraint && sysHas.includes(CONSTRAINT);
  record('项目强约束注入', {
    taskState: taskC.state, realRequestHasConstraint: req.hasConstraint,
    systemHasConstraint: sysHas.includes(CONSTRAINT),
    realRequestHasSuperseded: req.hasSuperseded,
  }, pass);
}

{
  const sessD = store.create({ workspace: WS, model: modelCfg });
  const longHistory = [];
  for (let i = 0; i < 600; i++) {
    longHistory.push({ role: 'user', content: `普通历史消息 ${i}：关于变量命名、目录结构、日志格式、依赖版本的冗长闲聊，与当前接口规范任务无直接关系。`, taskId: `old-task-${i}` });
    longHistory.push({ role: 'assistant', content: `回复 ${i}：好的。`, taskId: `old-task-${i}` });
  }
  sessD.messages.push(...longHistory);
  const beforeMsgs = longHistory.length + 1;

  requests.length = 0;
  const evD = [];
  const taskD = await runTask({
    session: sessD,
    goal: `基于项目要求，帮我确认当前接口规范。`,
    registry, config: { ...baseConfig, contextWindow: 65536, relevantModules: [], compaction: false }, capabilities: CAPS,
    onEvent: (e) => evD.push(e),
  });
  const req = requests[requests.length - 1];
  const realMsgCount = req ? (req.messages || []).length : 0;
  const evicted = realMsgCount < beforeMsgs / 2;
  const oldHistoryGone = req ? !/普通历史消息 0|普通历史消息 500/.test(req.allText) : false;
  const pass = taskD.state === 'COMPLETED' && evicted && oldHistoryGone && req.hasConstraint && req.hasSuperseded;
  record('真实淘汰后强约束保持', {
    taskState: taskD.state, beforeMsgs, realMsgCount,
    evicted: evicted ? 'working-set' : 'none',
    oldHistoryEvicted: oldHistoryGone,
    realRequestHasConstraint: req.hasConstraint,
    realRequestHasSuperseded: req.hasSuperseded,
  }, pass);
}

console.log('\n=== 汇总 ===');
console.log(JSON.stringify(results, null, 2));
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-d04d05-report.json'), JSON.stringify(results, null, 2));
server.close();
process.exit(allPass ? 0 : 1);

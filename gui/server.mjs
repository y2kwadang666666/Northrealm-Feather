/**
 * 【做什么】Feather GUI 服务器：Node 内置 HTTP + SSE，复用统一 Agent Core（runTask）。
 *   双栏聊天界面：左侧会话管理，右侧聊天及任务执行。
 * 【为什么存在】NRF-WO-007-B §10：最小可用 GUI，不等待核心算法研究结束。
 *   禁止建立第二套 Agent Loop；禁止浏览器端自行执行核心任务调度。
 * 【如何实现】
 *   - HTTP 服务监听 127.0.0.1（默认端口 3000，可配置）。
 *   - 静态文件：gui/public/ 下的 HTML/CSS/JS。
 *   - SSE 端点 /api/chat：接收 {sessionId, message}，创建/复用 session，
 *     调用 runTask（与 CLI 完全同一套 Core），通过 SSE 流式推送事件。
 *   - 会话管理：/api/sessions 列出/创建/删除会话。
 *   - 模型配置：/api/config 获取/更新模型配置（复用 runtime/model-config）。
 *   - 安全：Host/Origin 校验，仅允许 127.0.0.1 访问。
 * 【与谁关联】core/loop.mjs（runTask）、runtime/model-config.mjs、storage/session.mjs、tools/*。
 * 【不可破坏的约定】
 *   - 不引入 Electron / 大型前端框架 / 第三方 npm 依赖。
 *   - 本地服务默认仅监听 127.0.0.1。
 *   - 无私人模型配置/密钥暴露到前端。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runTask } from '../core/loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveModelConfig, listConfiguredModels } from '../runtime/model-config.mjs';
import { getHealthMonitor, allMonitorsSnapshot, ModelServiceState } from '../runtime/model-health.mjs';
import { resumeTask } from '../core/loop.mjs';
import { homePaths, resolveHome } from '../runtime/appRoot.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// ── 配置 ──
// NRF-WO-009 P0-1 修复：config 从 const 改为 let，PUT /api/config 切换模型时刷新
let config = resolveModelConfig({});
const HOME = resolveHome().home;
const HP = homePaths(HOME);
const DATA_DIR = HP.dataDir;
const PORT = Number(process.env.FEATHER_GUI_PORT || 3000);
const HOST = '127.0.0.1';

// ── 存储 ──
const store = createSessionStore(DATA_DIR);
const sessions = new Map(); // id → session object

// ── 工作目录（GUI 默认使用程序根）──
const WORKSPACE = path.resolve(__dirname, '..');

function createRegistry() {
  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(DATA_DIR, 'artifacts'),
  });
  registerFsTools(registry, createWorkspaceGuard(WORKSPACE));
  registerTerminalTools(registry, createWorkspaceGuard(WORKSPACE));
  return registry;
}

// ── 安全：Host/Origin 校验 ──
function checkOrigin(req) {
  const origin = req.headers.origin || req.headers.referer || '';
  if (origin && !origin.startsWith(`http://${HOST}`) && !origin.startsWith(`http://localhost`)) {
    return false;
  }
  return true;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': `http://${HOST}:${PORT}` });
  res.end(JSON.stringify(data));
}

function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': `http://${HOST}:${PORT}`,
  });
  res.write(': connected\n\n');
  // 注册到广播列表（模型状态变化时推送给所有客户端）
  sseClients.add(res);
  res.on('close', () => sseClients.delete(res));
}

function sseSend(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ── 路由 ──
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': `http://${HOST}:${PORT}`,
        'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    if (!checkOrigin(req)) {
      json(res, 403, { error: 'origin denied' });
      return;
    }

    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    // ── 静态文件 ──
    if (pathname === '/' || pathname === '/index.html') {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (pathname.startsWith('/static/')) {
      // NRF-WO-008 §P8 安全：防路径穿越（resolve 后必须仍在 PUBLIC_DIR 内）
      // NRF-WO-009-B P1 根因修复：原实现 `'.' + pathname.slice(7)` 把 '/static/style.css'
      //   切成 './style.css' → 解析到 gui/public/style.css（不存在）→ CSS/JS 全部 404。
      //   '/static/' 是 8 个字符；正确做法是保留完整 pathname（'.' + '/static/style.css'
      //   → './static/style.css'），或按 slice('/static/'.length) 取相对路径。
      //   此处统一用完整 pathname，路径穿越防护仍由下方 startsWith 校验保证。
      const file = path.resolve(PUBLIC_DIR, '.' + pathname);
      if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
        json(res, 403, { error: 'forbidden' });
        return;
      }
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file);
        const types = { '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
        res.writeHead(200, { 'Content-Type': types[ext] || 'text/plain; charset=utf-8' });
        res.end(fs.readFileSync(file));
        return;
      }
      json(res, 404, { error: 'not found' });
      return;
    }

    // ── API: 会话列表 ──
    if (pathname === '/api/sessions' && req.method === 'GET') {
      const list = store.list ? store.list() : [];
      json(res, 200, { sessions: list });
      return;
    }

    // ── API: 创建会话 ──
    if (pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readBody(req);
      const session = store.create({
        workspace: WORKSPACE,
        model: {
          baseURL: config.baseURL,
          model: config.model,
          contextWindow: config.contextWindow,
          maxOutputTokens: config.maxOutputTokens,
        },
      });
      session.artifactDir = store.artifactDirOf(session.id);
      sessions.set(session.id, session);
      json(res, 201, { id: session.id });
      return;
    }

    // ── API: 会话实时状态（NRF-WO-009-C 右侧状态面板）──
    // 只读快照：任务/上下文/运行时三组指标全部来自事件日志，缺失一律 null。
    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/status') && req.method === 'GET') {
      const parts = pathname.split('/').filter(Boolean); // ['api','sessions','<id>','status']
      const id = parts[2];
      if (!id) {
        json(res, 400, { error: 'session id required' });
        return;
      }
      try {
        const snap = store.statusOf(id);
        if (!snap) {
          json(res, 404, { error: 'session not found' });
          return;
        }
        // 步骤预算来自当前配置（不在事件里），由服务端补齐，前端不自行猜测
        json(res, 200, { ...snap, stepBudget: config.maxSteps || 12 });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

    // ── API: 获取会话历史消息（NRF-WO-009 P0-4 修复：浏览器刷新后恢复聊天历史）──
    if (pathname.startsWith('/api/sessions/') && req.method === 'GET') {
      const id = pathname.split('/').pop();
      if (!id || id === 'new') {
        json(res, 404, { error: 'not found' });
        return;
      }
      try {
        const opened = store.open(id);
        if (!opened) {
          json(res, 404, { error: 'session not found' });
          return;
        }
        // 提取消息列表（user/assistant/tool 角色）
        const msgs = opened.messages.map((m) => ({
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        }));
        json(res, 200, {
          id: opened.id,
          messages: msgs,
          lastTask: opened.lastTask ? {
            id: opened.lastTask.id,
            state: opened.lastTask.state,
            stopReason: opened.lastTask.stopReason || '',
          } : null,
        });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

    // ── API: 删除会话 ──
    if (pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
      const id = pathname.split('/').pop();
      sessions.delete(id);
      json(res, 200, { ok: true });
      return;
    }

    // ── API: 模型配置 ──
    if (pathname === '/api/config' && req.method === 'GET') {
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const models = listConfiguredModels(cfg).map((m) => {
        // NRF-WO-008 §P8 安全：不向前端明文返回 apiKey（仅保留是否有密钥的布尔标记）
        const { apiKey, ...rest } = m;
        return { ...rest, hasKey: Boolean(apiKey) };
      });
      json(res, 200, {
        models,
        activeModel: cfg.activeModel || (models[0]?.name),
        contextWindow: config.contextWindow,
        maxOutputTokens: config.maxOutputTokens,
        maxSteps: cfg.maxSteps || 12,
      });
      return;
    }

    // ── API: 切换模型（NRF-WO-008 §P3.3/§P7）──
    if (pathname === '/api/config' && req.method === 'PUT') {
      const body = await readBody(req);
      if (!body.activeModel) {
        json(res, 400, { error: 'activeModel required' });
        return;
      }
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const models = listConfiguredModels(cfg);
      // 校验目标模型已配置（不静默切换到未配置的模型）
      if (!models.some((m) => m.name === body.activeModel)) {
        json(res, 400, { error: `model not configured: ${body.activeModel}` });
        return;
      }
      cfg.activeModel = body.activeModel;
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      // NRF-WO-009 P0-1 修复：刷新进程内 config，确保新任务使用新模型
      config = resolveModelConfig({ cliName: body.activeModel });
      // 更新健康监测器（切换到新模型的 baseURL/model）
      const newModel = models.find((m) => m.name === body.activeModel);
      if (newModel) {
        const newBase = newModel.baseURL;
        if (newBase !== config.baseURL) {
          healthMonitor?.stop();
          healthMonitor = getHealthMonitor(newBase, newModel.modelId, (evt) => {
            broadcastModelEvent(evt);
            if (evt.type === 'model.recovered') autoResumeWaitingTasks();
          });
        }
      }
      json(res, 200, { ok: true, activeModel: cfg.activeModel });
      return;
    }

    // ── API: 保存/更新模型（NRF-WO-009-A 模型 CRUD）──
    if (pathname === '/api/config/save-model' && req.method === 'POST') {
      const body = await readBody(req);
      const { model, idx } = body;
      if (!model?.name || !model?.baseURL || !model?.modelId) {
        json(res, 400, { error: 'name, baseURL, modelId required' });
        return;
      }
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      if (!Array.isArray(cfg.models)) cfg.models = [];
      // idx >= 0 → 更新；idx < 0 或 undefined → 新增
      if (typeof idx === 'number' && idx >= 0 && idx < cfg.models.length) {
        // 更新：保留原 apiKey（如果新提交未提供）
        if (!model.apiKey) model.apiKey = cfg.models[idx].apiKey || '';
        cfg.models[idx] = model;
      } else {
        cfg.models.push(model);
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      // 刷新进程内 config
      config = resolveModelConfig({});
      json(res, 200, { ok: true });
      return;
    }

    // ── API: 删除模型（NRF-WO-009-A 模型 CRUD）──
    if (pathname === '/api/config/delete-model' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.name) {
        json(res, 400, { error: 'name required' });
        return;
      }
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const before = cfg.models?.length || 0;
      cfg.models = (cfg.models || []).filter((m) => m.name !== body.name);
      if (cfg.models.length === before) {
        json(res, 404, { error: 'model not found' });
        return;
      }
      // 如果删除的是当前激活模型，切到第一个可用模型
      if (cfg.activeModel === body.name) {
        cfg.activeModel = cfg.models[0]?.name || '';
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      config = resolveModelConfig({});
      // 更新健康监测器
      if (config.baseURL) {
        healthMonitor?.stop();
        healthMonitor = getHealthMonitor(config.baseURL, config.model, (evt) => {
          broadcastModelEvent(evt);
          if (evt.type === 'model.recovered') autoResumeWaitingTasks();
        });
      }
      json(res, 200, { ok: true });
      return;
    }

    // ── API: 模型服务状态（NRF-WO-008 §P4）──
    if (pathname === '/api/model-status' && req.method === 'GET') {
      const snap = healthMonitor?.snapshot() ?? { state: 'UNCONFIGURED' };
      json(res, 200, { ...snap, allMonitors: allMonitorsSnapshot() });
      return;
    }

    // ── API: 模型连接测试 ──
    if (pathname === '/api/config/test' && req.method === 'POST') {
      const body = await readBody(req);
      const base = body.baseURL || config.baseURL;
      const model = body.modelId || config.model;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        const resp = await fetch(`${base.replace(/\/$/, '')}/models`, { signal: ctrl.signal });
        clearTimeout(timer);
        const j = await resp.json();
        const ids = (j.data || []).map((m) => m.id);
        json(res, 200, { ok: true, base, model, ids, found: ids.includes(model) });
      } catch (e) {
        json(res, 200, { ok: false, base, model, error: e.message });
      }
      return;
    }

    // ── API: 运行期间追加指令（NRF-WO-009 P0-3 修复：等待/运行期间插话持久化）──
    if (pathname === '/api/inject' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message } = body;
      if (!sessionId || !message) {
        json(res, 400, { error: 'sessionId and message required' });
        return;
      }
      // 查找已有 session（内存或磁盘）
      let session = sessions.get(sessionId);
      if (!session) {
        try { session = store.open(sessionId); } catch { /* not found */ }
      }
      if (!session) {
        json(res, 404, { error: 'session not found' });
        return;
      }
      // 写入事件日志（持久化）+ 内存消息
      const userMsg = { role: 'user', content: message };
      session.events.append('message', { message: userMsg });
      session.messages.push(userMsg);
      // 广播给所有 SSE 客户端
      broadcastModelEvent({ type: 'message.injected', data: { sessionId, message } });
      json(res, 200, { ok: true, injected: message });
      return;
    }

    // ── API: 聊天（SSE 流式）──
    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message } = body;
      if (!message) {
        json(res, 400, { error: 'message required' });
        return;
      }

      sseInit(res);
      let heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);

      try {
        let session = sessions.get(sessionId);
        if (!session) {
          session = store.create({
            workspace: WORKSPACE,
            model: {
              baseURL: config.baseURL,
              model: config.model,
              contextWindow: config.contextWindow,
              maxOutputTokens: config.maxOutputTokens,
            },
          });
          session.artifactDir = store.artifactDirOf(session.id);
          sessions.set(session.id, session);
        }

        const registry = createRegistry();
        sseSend(res, 'session', { id: session.id });

        const task = await runTask({
          session,
          goal: message,
          registry,
          config: {
            maxSteps: 12,
            temperature: 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
          },
          onEvent: (e) => {
            sseSend(res, e.type, e.data);
            if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') {
              sseSend(res, 'delta', { text: e.data.delta });
            }
          },
        });

        sseSend(res, 'done', {
          state: task.state,
          stopReason: task.stopReason || '',
          usage: task.usage || null,
        });
      } catch (e) {
        sseSend(res, 'error', { message: e.message });
      } finally {
        clearInterval(heartbeat);
        res.end();
      }
      return;
    }

    // ── 404 ──
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

// NRF-WO-008 §P8 安全：请求体大小限制（1MB），超限断开防止内存耗尽
const MAX_BODY_BYTES = 1024 * 1024;
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        resolve({});
        return;
      }
      data += c;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

// ── NRF-WO-008 §P1/P2/P4：模型服务健康监测 + 任务自动恢复 ──
// 监测器状态变化时：① SSE 广播给所有已连接客户端 ② 自动恢复 WAITING 任务
const sseClients = new Set(); // 所有活跃的 SSE 响应（用于广播模型状态）

function broadcastModelEvent(evt) {
  for (const res of sseClients) {
    try {
      sseSend(res, evt.type, evt.data);
    } catch { /* 客户端已断开 */ }
  }
}

// 创建健康监测器（复用 config 中的 baseURL/model）
let healthMonitor = null;
if (config.baseURL) {
  healthMonitor = getHealthMonitor(config.baseURL, config.model, (evt) => {
    broadcastModelEvent(evt);
    // 服务恢复 → 自动继续 WAITING 任务
    if (evt.type === 'model.recovered') {
      autoResumeWaitingTasks();
    }
  });
}

// 自动恢复所有 WAITING 状态的任务（模型服务恢复后触发）
// NRF-WO-009 P0-2 修复：从 store 读取 lastTask（而非内存 Map 中的空数组），
// 确保进程重启后 WAITING 任务也能被自动恢复。
async function autoResumeWaitingTasks() {
  const list = store.list(100);
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    const task = session.lastTask;
    if (!task) continue;
    // 只恢复 WAITING(model_unavailable) 任务；用户取消/已完成/进行中 不恢复
    if (task.state !== 'WAITING') continue;
    if (task.stopReason?.startsWith('user-cancel')) continue;
    if (!task.stopReason?.startsWith('model_unavailable')) continue;
    try {
      const registry = createRegistry();
      await resumeTask({
        session, task, registry,
        config: {
          maxSteps: config.maxSteps || 12,
          temperature: 0,
          maxOutputTokens: config.maxOutputTokens,
          contextWindow: config.contextWindow,
          timeoutMs: config.timeoutMs || 120000,
          workspace: createWorkspaceGuard(WORKSPACE),
        },
        onEvent: (e) => broadcastModelEvent(e),
      });
      // 广播恢复事件给所有 SSE 客户端
      broadcastModelEvent({ type: 'task.resumed', data: { taskId: task.id, sessionId: meta.id } });
    } catch (e) {
      // 恢复失败不阻塞其他任务
      broadcastModelEvent({ type: 'task.resume_failed', data: { taskId: task.id, error: e.message } });
    }
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Feather GUI: http://${HOST}:${PORT}`);
  console.log(`  model: ${config.model} @ ${config.baseURL}`);
  console.log(`  workspace: ${WORKSPACE}`);
  console.log(`  data: ${DATA_DIR}`);
  if (healthMonitor) {
    console.log(`  model health: ${healthMonitor.state}`);
  }
  // NRF-WO-009 P1：启动时扫描并恢复 WAITING 任务
  //   场景 A（正常退出→重启）：WAITING 任务保持 WAITING 状态
  //   场景 C/D/E（模型离线/恢复时重启）：根据模型当前状态决定恢复策略
  //   场景 F（用户取消）：CANCELLED 是终态，不受影响
  startupRecoverWaitingTasks();
});

/**
 * NRF-WO-009 P1：启动时恢复 WAITING 任务。
 * 扫描所有会话的 lastTask，找到 WAITING(model_unavailable) 状态的任务，
 * 根据模型服务当前状态决定是否立即恢复：
 *   - 模型可用 → 立即 resume
 *   - 模型不可用 → 保持 WAITING（healthMonitor 恢复后会自动触发 autoResumeWaitingTasks）
 * 防重复：跳过已在 sessions Map 中活跃的任务。
 */
async function startupRecoverWaitingTasks() {
  const list = store.list(200);
  let recovered = 0;
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    const task = session.lastTask;
    if (!task || task.state !== 'WAITING') continue;
    if (!task.stopReason?.startsWith('model_unavailable')) continue;
    // 防重复：如果该 session 已在内存中活跃，跳过
    if (sessions.has(meta.id)) continue;
    sessions.set(meta.id, session);
    // 模型可用 → 立即恢复
    if (healthMonitor?.state === 'AVAILABLE' || config.baseURL === '') {
      try {
        const registry = createRegistry();
        await resumeTask({
          session, task, registry,
          config: {
            maxSteps: config.maxSteps || 12,
            temperature: 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
          },
          onEvent: (e) => broadcastModelEvent(e),
        });
        recovered++;
        console.log(`  [startup-recover] task ${task.id} in session ${meta.id} resumed (model available)`);
      } catch (e) {
        console.warn(`  [startup-recover] task ${task.id} resume failed: ${e.message}`);
      }
    } else {
      console.log(`  [startup-recover] task ${task.id} in session ${meta.id} kept WAITING (model ${healthMonitor?.state ?? 'UNCONFIGURED'})`);
    }
  }
  if (recovered > 0) {
    console.log(`  [startup-recover] ${recovered} task(s) recovered at startup`);
  }
}

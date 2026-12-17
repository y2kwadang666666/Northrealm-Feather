/**
 * 【做什么】Feather GUI 服务器：Node 内置 HTTP + SSE，复用统一 Agent Core（runTask）。
 * 双栏聊天界面：左侧会话管理，右侧聊天及任务执行。
 * 【为什么存在】：最小可用 GUI，不等待核心算法研究结束。
 * 禁止建立第二套 Agent Loop；禁止浏览器端自行执行核心任务调度。
 * 【如何实现】
 * - HTTP 服务监听 127.0.0.1（默认端口 3000，可配置）。
 * - 静态文件：gui/public/ 下的 HTML/CSS/JS。
 * - SSE 端点 /api/chat：接收 {sessionId, message}，创建/复用 session，
 * 调用 runTask（与 CLI 完全同一套 Core），通过 SSE 流式推送事件。
 * - 会话管理：/api/sessions 列出/创建/删除会话。
 * - 模型配置：/api/config 获取/更新模型配置（复用 runtime/model-config）。
 * - 安全：Host/Origin 校验，仅允许 127.0.0.1 访问。
 * 【与谁关联】core/loop.mjs（runTask）、runtime/model-config.mjs、storage/session.mjs、tools/*
 * 【不可破坏的约定】
 * - 不引入 Electron / 大型前端框架 / 第三方 npm 依赖。
 * - 本地服务默认仅监听 127.0.0.1。
 * - 无私人模型配置/密钥暴露到前端。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runTask, resumeTask } from '../core/loop.mjs';
import { runDualAgent, summarizeDualUsage } from '../core/task.mjs';
// 【NRF-WO-078 P01】统一 usage 展示结构（single/dual/arbitration 三路径兼容）。
import { toDisplayUsage } from '../core/usage.mjs';
import {
  createCompetition, loadCompetition, competitionExists, applyVerdict, correctVerdict,
  setCompetitionArbModel,
  championIntro, competitionFeedback, VERDICT_RULES,
} from '../core/competition.mjs';
import { runArbitration, verdictToKind, ARBITER_VERDICTS } from '../core/arbitration.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerMemoryTools } from '../tools/memory.mjs';
import { registerRenderTools } from '../tools/render.mjs';
// code_intel：GUI 普通对话与 Arena 的双 Developer 都注册，代码理解能力在所有执行入口一致可用。
import { registerCodeIntelTools, invalidateCodeIntelCache } from '../tools/code-intel.mjs';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveModelConfig, listConfiguredModels, resolveModelByName, buildModelCapabilityProfile, probeModels, normalizeModelBaseURL, ensureDefaultConfig } from '../runtime/model-config.mjs';
import { planTaskAssignment, decideReviewRisk, buildRunCostRecord, resolveAdaptiveExecution } from '../core/adaptive.mjs';
import { getHealthMonitor, allMonitorsSnapshot, ModelServiceState } from '../runtime/model-health.mjs';
import { classifyMessage, MessageKind, findPendingQuestion } from '../runtime/message-intent.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { homePaths, resolveHome } from '../runtime/appRoot.mjs';
import { loadProjectDoc } from '../runtime/project-doc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// 发行版本号：从 package.json 读取，保持与发行包一致
let APP_VERSION = '0.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  APP_VERSION = pkg.version || '0.0.0';
} catch { /* fallback */ }

// ── API Key 轻量加密（AES-256-GCM，密钥派生自配置文件保存时的 workspace 绑定） ──────────
// 目的：feather.json 里不存明文 apiKey，但无需外部密钥文件（便携绿色要求）。
// 强度：防"翻文件看到明文"，非防"拿到机器 + 知道算法的人"。
// 【NRF-WO-072 P01】加密必须使用真实保存上下文 WORKSPACE，并把该绑定写进 credentialWorkspace；
// 这样程序重启或进程工作目录变化后，解密端仍能用配置内绑定恢复原 Key。
const _keyDerive = (workspace) => {
  const material = 'feather::' + path.resolve(workspace || '');
  return crypto.scryptSync(material, 'feather-salt-v1', 32);
};
function encryptApiKey(plain, workspace) {
  if (!plain) return '';
  const key = _keyDerive(workspace);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `enc:${iv.toString('base64')}:${ct.toString('base64')}:${cipher.getAuthTag().toString('base64')}`;
}
function decryptApiKey(stored, credentialWorkspace, cfgWorkspace) {
  if (!stored) return '';
  if (!stored.startsWith('enc:')) return stored; // 旧明文 → 原样返回（兼容）
  const parts = stored.split(':');
  if (parts.length < 4) return '';
  try {
    const key = _keyDerive(credentialWorkspace || cfgWorkspace || '');
    const iv = Buffer.from(parts[1], 'base64');
    const ct = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(ct, 'utf8') + decipher.final('utf8');
  } catch { return ''; }
}

// 配置
// P0-1 修复：config 从 const 改为 let，PUT /api/config 切换模型时刷新
const HOME = resolveHome().home;
const HP = homePaths(HOME);
// 【升级/首次运行】发行包不再携带 config/feather.json：缺失时自动建空白默认配置；
// 已有配置（用户旧的模型配置）一律沿用，不覆盖。
ensureDefaultConfig(HOME);
let config = resolveModelConfig({});
const DATA_DIR = HP.dataDir;
// 服务端口：优先级 命令行 --port > env FEATHER_GUI_PORT > config.port > 3000。
// 支持 --port 3001 形式；改动 config.port 需重启生效。
function parsePortArg(argv) {
  const i = argv.indexOf('--port');
  if (i !== -1 && argv[i + 1]) return Number(argv[i + 1]);
  return NaN;
}
const PORT = Number(parsePortArg(process.argv) || process.env.FEATHER_GUI_PORT || config.port || 3000);
const HOST = '127.0.0.1';

// 存储
const store = createSessionStore(DATA_DIR);
const sessions = new Map(); // id → session object
/**
 * 正在运行的任务控制器（sessionId → { controller, startedAt, message }）。
 * 【为什么需要】此前 /api/chat 没有把 AbortSignal 传给 runTask，前端"停止"只断开 SSE，
 * 服务端任务继续执行（工具照跑），停止按钮不生效。这里保存控制器，供
 * POST /api/cancel 与 /api/inject 的取消类指令真实中止执行。
 */
const runningTasks = new Map();

/**
 * 工作区解析
 * 【做什么】确定 Agent 可以在哪个目录里读写文件。
 * 【为什么改】旧实现硬编码 `path.resolve(__dirname, '..')`，即**产品源码根目录**。
 * Agent 因此可以在灵羽自己的源码里施工：上一轮 README 被覆盖成"Web 项目-基础函数库"、
 * `src/` 脚手架落进产品目录，都是这个默认值造成的。产品入口不该把源码目录当作用户工作区。
 * 【优先级】命令行 --workspace > 环境变量 FEATHER_WORKSPACE > config.workspace > <我>用户目录/workspace
 * 【与谁关联】createRegistry / session 创建 / competitionId 派生。
 */
const PRODUCT_ROOT = path.resolve(__dirname, '..');
function parseWorkspaceArg(argv) {
  const i = argv.indexOf('--workspace');
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}
const WORKSPACE = (() => {
  const chosen = parseWorkspaceArg(process.argv)
    || process.env.FEATHER_WORKSPACE
    || config.workspace
    || path.join(HOME, 'workspace');
  const abs = path.resolve(chosen);
  try { fs.mkdirSync(abs, { recursive: true }); } catch { /* 无法创建时交由后续守卫报错 */ }
  return abs;
})();
const WORKSPACE_IS_PRODUCT_ROOT = path.resolve(WORKSPACE) === PRODUCT_ROOT;

function createRegistry() {
  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(DATA_DIR, 'artifacts'),
  });
  // 注入 dataDir 供 read_attachment 工具读取会话附件
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, createWorkspaceGuard(WORKSPACE));
  registerDocumentTools(registry);
  registerDocumentCreateTools(registry, createWorkspaceGuard(WORKSPACE));
  registerTerminalTools(registry, createWorkspaceGuard(WORKSPACE));
  // /GUI 聊天注册记忆检索工具（此前 GUI 路径无 search_memory，
  // 导致 GUI 用户无法主动检索历史/项目记忆，与 CLI 行为不一致）。
  // 与 CLI 使用同一 DATA_DIR + WORKSPACE，保证两套入口记忆行为一致（同一数据根）。
  registerMemoryTools(registry, { dataDir: DATA_DIR, workspace: createWorkspaceGuard(WORKSPACE) });
  registerRenderTools(registry);
  registerCodeIntelTools(registry); // GUI 普通对话代码智能查询
  return registry;
}

/**
 * createArenaRegistry — 为指定工作区创建独立工具注册表（AI 大师跑分用）。
 * 与 createRegistry 相同结构，但工作区隔离到参数指定的 ws。
 */
function createArenaRegistry(ws) {
  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(DATA_DIR, 'artifacts', '_arena'),
  });
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, createWorkspaceGuard(ws));
  registerDocumentTools(registry);
  registerDocumentCreateTools(registry, createWorkspaceGuard(ws));
  registerTerminalTools(registry, createWorkspaceGuard(ws));
  registerRenderTools(registry);
  registerCodeIntelTools(registry); // Arena 独立工作区代码智能查询（按 ws 隔离）
  return registry;
}

/**
 * collectArenaFiles — 收集工作区内的产出文件（排除隐藏目录和 node_modules）。
 */
function collectArenaFiles(dir) {
  const files = [];
  try {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else files.push(path.relative(dir, full));
      }
    };
    walk(dir);
  } catch {}
  return files;
}

// 安全：Host + Origin 校验（ 加固）
// 【为什么】localhost 上的其他服务（任意端口）不应能调用本地 Agent API。
// DNS Rebinding 防护：Host 头必须精确匹配 127.0.0.1:PORT 或 localhost:PORT。
function checkOrigin(req) {
  // 1. Host 校验（防 DNS Rebinding）
  const host = (req.headers.host || '').replace(/['"]/g, '');
  if (!host) return false;
  const allowedHosts = new Set([
    `127.0.0.1:${PORT}`,
    `localhost:${PORT}`,
    `[::1]:${PORT}`,
  ]);
  if (!allowedHosts.has(host.toLowerCase())) return false;

  // 2. Origin 校验（防跨站请求）
  const origin = req.headers.origin || req.headers.referer || '';
  if (origin) {
    const allowedOrigins = [
      `http://${HOST}:${PORT}`,
      `http://localhost:${PORT}`,
    ];
    if (!allowedOrigins.some((ao) => origin.startsWith(ao))) return false;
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

// 路由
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

 // 静态文件
 // 【修复】首页与 /static/* 此前不带任何缓存头、也无 ETag/Last-Modified，且 0.9.1 与 0.95 的资源
 // URL 同为 ?v=4：覆盖升级后浏览器可能直接复用旧缓存的 HTML/JS/CSS 而不回源，
 // 出现新旧资源混用、刷新后才恢复的异常。本机静态资源极小，统一 no-store 强制每次取最新。
    if (pathname === '/' || pathname === '/index.html') {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    if (pathname.startsWith('/static/')) {
 // 安全：防路径穿越（resolve 后必须仍在 PUBLIC_DIR 内）
 // P1 根因修复：原实现 `'.' + pathname.slice` 把 '/static/style.css'
 // 切成 './style.css' → 解析到 gui/public/style.css（不存在）→ CSS/JS 全部 404。
 // '/static/' 是 8 个字符；正确做法是保留完整 pathname（'.' + '/static/style.css'
 // → './static/style.css'），或按 slice('/static/'.length) 取相对路径。
 // 此处统一用完整 pathname，路径穿越防护仍由下方 startsWith 校验保证。
      const file = path.resolve(PUBLIC_DIR, '.' + pathname);
      if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
        json(res, 403, { error: 'forbidden' });
        return;
      }
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file);
        const types = { '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
        res.writeHead(200, { 'Content-Type': types[ext] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(file));
        return;
      }
      json(res, 404, { error: 'not found' });
      return;
    }

    // ── 最强AI（AI Champion）竞赛接口 ────────────────────────────────────
    // 比赛标识默认由项目派生（单项目单比赛）；新对话可传自定义 id 建独立比赛。
    const defaultCompetitionId = () => `project-${path.basename(WORKSPACE)}`;

    // GET /api/champion?competitionId=xxx → 当前比分 / 待裁决 / 历史
    if (pathname === '/api/champion' && req.method === 'GET') {
      const q = new URL(req.url, `http://${HOST}:${PORT}`);
      const competitionId = q.searchParams.get('competitionId') || defaultCompetitionId();
      if (!competitionExists({ dataDir: DATA_DIR, competitionId })) {
        json(res, 200, { exists: false, competitionId, rules: VERDICT_RULES });
        return;
      }
      try {
        const comp = loadCompetition({ dataDir: DATA_DIR, competitionId });
        json(res, 200, {
          exists: true,
          competitionId: comp.competitionId,
          initialStars: comp.initialStars,
          dev: comp.dev,
          rev: comp.rev,
          arbModel: comp.arbModel || '',
          verdicts: comp.verdicts,
          rules: VERDICT_RULES,
        });
      } catch (e) {
        // 账本损坏：明确报告，不静默重置
        json(res, 500, { error: 'ledger_corrupted', message: e.message, competitionId });
      }
      return;
    }

    // POST /api/champion/create → 新建比赛（已存在则不覆盖）
    if (pathname === '/api/champion/create' && req.method === 'POST') {
      const body = await readBody(req);
      const competitionId = body.competitionId || defaultCompetitionId();
      const initialStars = body.initialStars == null ? 1000 : Number(body.initialStars);
      try {
        const comp = createCompetition({
          dataDir: DATA_DIR,
          competitionId,
          projectId: body.projectId || path.basename(WORKSPACE),
          conversationId: body.conversationId || '',
          initialStars,
          devModel: body.devModel || '',
          revModel: body.revModel || '',
          arbModel: body.arbModel || '',
        });
        json(res, 200, {
          ok: true, competitionId: comp.competitionId,
          initialStars: comp.initialStars, dev: comp.dev, rev: comp.rev,
          arbModel: comp.arbModel || '',
        });
      } catch (e) {
        json(res, 400, { error: 'create_failed', message: e.message });
      }
      return;
    }

    // POST /api/champion/arb-model → 更新已有比赛的仲裁模型（NRF-WO-076 P01）
    // 幂等：重复设置同一值不产生副作用。不改变比分/裁决历史。
    if (pathname === '/api/champion/arb-model' && req.method === 'POST') {
      const body = await readBody(req);
      const competitionId = body.competitionId || defaultCompetitionId();
      if (!competitionExists({ dataDir: DATA_DIR, competitionId })) {
        json(res, 404, { error: 'competition_not_found', competitionId });
        return;
      }
      try {
        const comp = setCompetitionArbModel({
          dataDir: DATA_DIR, competitionId, arbModel: body.arbModel || '',
        });
        json(res, 200, { ok: true, competitionId, arbModel: comp.arbModel || '' });
      } catch (e) {
        json(res, 400, { error: 'set_arb_model_failed', message: e.message });
      }
      return;
    }

    // POST /api/champion/verdict → 人工/调度 AI 裁决（唯一改星入口）
    if (pathname === '/api/champion/verdict' && req.method === 'POST') {
      const body = await readBody(req);
      const competitionId = body.competitionId || defaultCompetitionId();
      const kind = body.kind;
      const verdictId = body.verdictId || (body.corrects ? `corrects:${body.corrects}` : '');
      try {
        const r = body.corrects
          ? correctVerdict({
            dataDir: DATA_DIR, competitionId, originalVerdictId: body.corrects,
            kind, reason: body.reason || '', source: body.source || 'user', taskId: body.taskId || '',
          })
          : applyVerdict({
            dataDir: DATA_DIR, competitionId, kind, verdictId,
            reason: body.reason || '', source: body.source || 'user',
            taskId: body.taskId || '', defectId: body.defectId || '',
          });
        const comp = loadCompetition({ dataDir: DATA_DIR, competitionId });
        json(res, 200, {
          applied: r.applied, duplicate: !!r.duplicate,
          dev: comp.dev.stars, rev: comp.rev.stars,
          verdicts: comp.verdicts.length,
        });
      } catch (e) {
        json(res, 400, { error: 'verdict_failed', message: e.message });
      }
      return;
    }

    // POST /api/champion/arbitrate → 委托调度 AI 独立裁决（不自动结算）
    // 只返回结论，用户确认后再调 /api/champion/verdict 才改星。
    if (pathname === '/api/champion/arbitrate' && req.method === 'POST') {
      const body = await readBody(req);
      const competitionId = body.competitionId || defaultCompetitionId();
      if (!body.reviewerClaim && !body.developerRebuttal) {
        json(res, 400, { error: 'need_material', message: 'reviewerClaim or developerRebuttal required' });
        return;
      }
      try {
        // 裁决模型身份来源（Fail-Closed，禁止静默回退全局 activeModel）：
        // 1) 请求体显式 model（前端传比赛选定模型）
        // 2) 比赛账本绑定的裁决模型
        // 3) 比赛账本绑定的 Developer 模型
        // 都来自配置名或真实 modelId；配置名需经现有 model-config 解析成完整条目。
        const compForModel = competitionExists({ dataDir: DATA_DIR, competitionId })
          ? loadCompetition({ dataDir: DATA_DIR, competitionId }) : null;
        const candidate = body.model
          || compForModel?.arbModel
          || compForModel?.dev?.model
          || '';
        if (!candidate) {
          json(res, 400, {
            error: 'no_arbiter_model', settled: false, competitionId,
            message: 'no explicit arbiter model: set competition model or pass model',
          });
          return;
        }
        // 命中配置名 → 用该配置条目的完整连接信息（从 models 数组按 name 精确取，
        // 不用 resolveModelConfig({cliName})：后者仍取全局 active 的 baseURL/model，会串味）；
        // 否则 candidate 已是真实 modelId → 沿用当前端点连接信息。
        // 【NRF-WO-071 P04 修复】统一走 resolveModelByName（name 精确 → modelId → 歧义 null），
        // 此前仅按 name 匹配：前端传真实 modelId（app.js:3415）时 matched=null → 落回全局
        // baseURL + candidate，造成"模型身份正确但请求发往错误端点"。命中用条目自身 apiKey；
        // 未命中（candidate 已是 modelId）才沿用全局端点/key，且 fail-closed 不对歧义静默取首项。
        const matched = resolveModelByName(config, candidate);
        let arbModelCfg;
        if (matched) {
          arbModelCfg = {
            baseURL: matched.baseURL || config.baseURL,
            model: matched.modelId || matched.model || candidate,
            contextWindow: Number(matched.contextWindow || config.contextWindow),
            maxOutputTokens: Number(matched.maxOutputTokens || config.maxOutputTokens),
            provider: matched.provider || config.provider,
            apiKey: matched.apiKey || '',
          };
        } else {
          arbModelCfg = { baseURL: config.baseURL, model: candidate, contextWindow: config.contextWindow,
            maxOutputTokens: config.maxOutputTokens, provider: config.provider, apiKey: config.apiKey || '' };
        }
        const wantModel = arbModelCfg.model;
        // 【NRF-WO-076 P01 / NRF-WO-077 P01 修复】独立性判定（在 runArbitration 前计算）。
        // 【做什么】按物理身份（baseURL + modelId）比对仲裁模型与两名参赛者，输出 independent。
        // 【为什么改】WO-076 首版用 config.models.find(by modelId) 猜参赛者端点，与实际请求口径
        // 不一致：mkCfg（:626）与仲裁解析（:403）都走 resolveModelByName（name 优先→modelId→歧义 null
        // →回退全局 baseURL）。当"同 modelId 多端点 + activeModel 指向非首项"时，.find() 取首项端点
        // 与实际回退端点分叉 → 真实运行中已复现"仲裁与 Dev 物理相同却报 independent=true"（Fail-Open）。
        // 【如何实现】参赛者端点复用 resolveModelByName 同口径解析（歧义 null → 回退全局 config.baseURL，
        // 与实际请求 mkCfg 完全一致）；仅在能确定三方物理身份时才判定 true/false，
        // 任一身份无法确认（无参赛者配置 / 端点为空）→ 'unknown'（Fail-Closed，不伪称独立）。
        // 【与谁关联】mkCfg(:626)、仲裁解析(:403)、core/adaptive.mjs::samePhysical(:558)、
        //   FEATURES.md §23.4 独立性契约。
        const physicalKey = (entry, fallbackModel) => {
          const model = (entry?.modelId || entry?.model || fallbackModel || '').toLowerCase();
          const base = (entry?.baseURL || config.baseURL || '').toLowerCase().replace(/\/+$/, '');
          return { model, base };
        };
        const resolved = (selector) => resolveModelByName(config, selector);
        const devSelector = compForModel?.dev?.model || '';
        const revSelector = compForModel?.rev?.model || '';
        const arbResolved = matched; // 仲裁用已解析的 matched（歧义时为 null，arbModelCfg 已回退全局）
        const arbKey = physicalKey(arbResolved, wantModel);
        const devKey = physicalKey(resolved(devSelector), devSelector);
        const revKey = physicalKey(resolved(revSelector), revSelector);
        let independent;
        if (!arbKey.base || ((devSelector && !devKey.base) || (revSelector && !revKey.base))) {
          independent = 'unknown'; // 端点无法确认 → 不静默假设独立
        } else {
          const sameAsDev = Boolean(devKey.model && devKey.base && arbKey.model === devKey.model && arbKey.base === devKey.base);
          const sameAsRev = Boolean(revKey.model && revKey.base && arbKey.model === revKey.model && arbKey.base === revKey.base);
          independent = !(sameAsDev || sameAsRev);
        }
        const arb = await runArbitration({
          dataDir: DATA_DIR,
          workspace: createWorkspaceGuard(WORKSPACE),
          model: arbModelCfg,
          requirement: body.requirement || '',
          reviewerClaim: body.reviewerClaim || '',
          developerRebuttal: body.developerRebuttal || '',
          testEvidence: body.testEvidence || '',
          filesHint: body.filesHint || '',
          maxSteps: Number(body.maxSteps) > 0 ? Number(body.maxSteps) : 6,
        });
        json(res, 200, {
          ok: arb.ok,
          verdict: arb.verdict,
          reason: arb.reason,
          evidence: arb.evidence,
          suggestedKind: arb.verdict ? verdictToKind(arb.verdict) : null,
          allowed: ARBITER_VERDICTS,
          // 未采纳前不改星；用户需显式确认
          settled: false,
          sessionId: arb.sessionId,
          usage: arb.usage,
          // 【NRF-WO-078 P01】仲裁 usage 统一展示结构（camelCase + 状态），
          // 原 snake_case usage 字段保留不变，供既有消费者使用。
          usageDisplay: toDisplayUsage(arb.usage),
          rawHead: (arb.raw || '').slice(0, 1200),
          competitionId,
          // 真实裁决模型身份（G03 取证用）；来自显式请求或比赛选定模型，不伪造
          model: wantModel,
          // 【NRF-WO-076 P01】独立性标记：物理身份（baseURL+modelId）与参赛者是否相同
          independent,
          arbModelBase: arbModelCfg.baseURL || '',
        });
      } catch (e) {
        // 裁决模型不可用/无有效结论：保持待裁决，不静默改星
        json(res, 200, {
          ok: false, verdict: null, settled: false, competitionId,
          error: 'arbitration_failed', message: e.message,
        });
      }
      return;
    }

    // ── /api/plan: 本地优先自适应规划（POST，只读，不产生模型调用） ──────────
    // 【NRF-WO-066 P03】接受 { goal, risk?, difficulty?, fileCount? } → 返回模型能力档案 +
    // 任务难度/风险 + 建议主模型与原因 + 是否建议独立审核。纯决策展示，不改动状态、不调用模型。
    // 与 /api/dual-agent 独立：本端点只"出建议"，真正施工仍由用户确认后走 dual-agent。
    if (pathname === '/api/plan' && req.method === 'POST') {
      const body = await readBody(req);
      const goal = body.goal || body.message || '';
      if (!goal) { json(res, 400, { error: 'goal required' }); return; }
      const hints = {};
      if (['low', 'med', 'high'].includes(body.risk)) hints.risk = body.risk;
      if (['easy', 'hard'].includes(body.difficulty)) hints.difficulty = body.difficulty;
      if (Number.isFinite(Number(body.fileCount)) && Number(body.fileCount) > 0) hints.fileCount = Number(body.fileCount);

      // 探测各端点可用性（短超时，失败不致命）
      const models = Array.isArray(config.models) ? config.models : [];
      const probe = {};
      const bases = [...new Set(models.map((m) => m.baseURL).filter(Boolean))];
      await Promise.all(bases.map(async (b) => {
        try { probe[b] = await probeModels(b, 3000); } catch { probe[b] = { ok: false, ids: [], error: 'probe error' }; }
      }));

      const profiles = buildModelCapabilityProfile({ models }, probe);
      const plan = planTaskAssignment({ goal, profiles, hints });
      const review = decideReviewRisk({ zone: plan.zone, risk: plan.risk, strongModelAvailable: !!plan.cloudName });
      json(res, 200, { ok: true, profiles, plan, review });
      return;
    }

    // ── /api/dual-agent: 双 Agent 编排端点（POST） ──────────────────────
    // 接受 { goal, devModel?, revModel?, champion? } → SSE 推送事件流
    // champion: true 时按比赛注入游戏介绍与真实星数（不注入则按普通双 Agent 运行）
    if (pathname === '/api/dual-agent' && req.method === 'POST') {
      const body = await readBody(req);
      const goal = body.goal || body.message || '';
      let devModel = body.devModel || body.dev_model || config.model;
      let revModel = body.revModel || body.rev_model || config.model;
      const maxSteps = body.maxSteps || config.maxSteps || 20;
      const useChampion = body.champion === true;
      const competitionId = body.competitionId || `project-${path.basename(WORKSPACE)}`;
      // 前端按当前界面语言显式传入 zh/en；未传时仅在配置明确为 zh/en 时采用，
      // 否则保持原有英文报告/无语言指令行为（兼容 API 调用与既有测试）。
      const requestLanguage = (body.language === 'zh' || body.language === 'en')
        ? body.language
        : ((config.language === 'zh' || config.language === 'en') ? config.language : '');
      const reportLanguage = requestLanguage || 'en';

      // 【NRF-WO-067 P03】GUI 自适应接线：与 CLI 共用 resolveAdaptiveExecution（同一套调度逻辑）。
      // 当 adaptive=true 且用户未显式指定 devModel/revModel 时，按任务难度从用户已配置
      // models[] 里选执行者/审核者；用户显式选模一律优先（不擅改用户配置）。
      // 决策只影响"用哪个已配置模型"，不硬编码模型、不改配置、不加第二套调度中心。
      let adaptiveDecision = null;
      if (body.adaptive === true && !body.devModel && !body.revModel && !body.dev_model && !body.rev_model) {
        const models = Array.isArray(config.models) ? config.models : [];
        if (models.length > 0) {
          const probe = {};
          const bases = [...new Set(models.map((m) => m.baseURL).filter(Boolean))];
          await Promise.all(bases.map(async (b) => {
            try { probe[b] = await probeModels(b, 2500); } catch { probe[b] = { ok: false, ids: [] }; }
          }));
          const profiles = buildModelCapabilityProfile({ models }, probe);
          const hints = {};
          if (['low', 'med', 'high'].includes(body.risk)) hints.risk = body.risk;
          if (['easy', 'hard'].includes(body.difficulty)) hints.difficulty = body.difficulty;
          adaptiveDecision = resolveAdaptiveExecution({ goal, profiles, hints });
          // 决策 → 角色模型（回退活动模型并标明，Fail-Closed 不静默替换）。
          if (adaptiveDecision.executorName) {
            devModel = adaptiveDecision.executorName;
            revModel = adaptiveDecision.reviewerName || adaptiveDecision.executorName;
          }
        }
      }

      // 【NRF-WO-064 P01.1/P07.3-12 模型服务可用性预检】validate=true 时只校验两个
      // 角色各自端点可达性 + 模型是否在 /models 列表中，返回明确结果（可用/不可用 + 原因），
      // 不发起真实推理、不静默替换模型。供 GUI 启动前提示"某角色模型服务不可用"。
      if (body.validate === true) {
        const checkRole = async (mdl) => {
          const byName = resolveModelByName(config, mdl);
          const base = byName?.baseURL || config.baseURL;
          const modelId = byName?.modelId || mdl || config.model;
          if (!base) return { ok: false, role: mdl, base, modelId, error: 'no endpoint configured' };
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            const resp = await fetch(`${normalizeModelBaseURL(base)}/models`, { signal: ctrl.signal });
            clearTimeout(timer);
            if (resp.status !== 200) return { ok: false, role: mdl, base, modelId, error: `HTTP ${resp.status}` };
            const j = await resp.json();
            const ids = (j.data || []).map((m) => m.id);
            return { ok: true, role: mdl, base, modelId, found: ids.includes(modelId), ids };
          } catch (e) {
            return { ok: false, role: mdl, base, modelId, error: e.message };
          }
        };
        const [devCheck, revCheck] = await Promise.all([checkRole(devModel), checkRole(revModel)]);
        // 【NRF-WO-071 P05 修复】bothOk 此前只看 HTTP 200（ok），忽略 found：
        // 模型不在 /models 列表（found=false）仍被判"两端点都 OK"，与 Fail-Closed 相悖。
        // 保留 bothOk 旧字段（向后兼容），新增 bothUsable = ok && found 作为真实可用判据。
        const usable = (c) => c.ok === true && c.found === true;
        json(res, 200, {
          ok: true, dev: devCheck, rev: revCheck,
          bothOk: devCheck.ok && revCheck.ok,
          bothUsable: usable(devCheck) && usable(revCheck),
        });
        return;
      }

      if (!goal) { json(res, 400, { error: 'goal required' }); return; }

      // 【NRF-WO-065 P04 修复】最强AI 任务持久化：把本次任务文本写入当前会话事件流，
      // 刷新后由前端 loadHistory 恢复（此前 dual-agent 只在当前 DOM 渲染、刷新即丢失，
      // 与普通 chat 的"刷新恢复"能力不一致）。会话不存在时跳过，绝不阻断任务。
      const dualSessionId = body.sessionId || body.conversationId || '';
      let dualSess = null;
      if (dualSessionId) { try { dualSess = store.open(dualSessionId); } catch { dualSess = null; } }
      if (dualSess) { try { dualSess.events.append('message', { message: { role: 'user', content: goal } }); } catch { /* 持久化失败不阻断 */ } }

      // 【NRF-WO-073 P1 修复】双 Agent（竞争/自适应）此前无法真正取消：端点不注册
      // runningTasks、也不向 runDualAgent 传 signal，前端 abort 只断开 SSE，服务端两个角色
      // 继续真实执行。这里建立服务端 controller 并注册，使"停止"按钮（/api/cancel）与客户端
      // 断连都能中止真实请求。不改 runDualAgent 内核——它本就支持 signal（CLI 已在用）。
      const dualController = new AbortController();
      const dualTaskKey = dualSessionId || `dual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      runningTasks.set(dualTaskKey, { controller: dualController, session: dualSess, startedAt: Date.now(), message: goal });
      let dualFinished = false;
      req.on('close', () => {
        // 正常结束时 finally 已置 dualFinished；仅中途断开才中止真实任务。
        if (!dualFinished && !dualController.signal.aborted) dualController.abort('client-closed');
      });

      sseInit(res);
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      sseSend(res, 'started', {
        goal, devModel, revModel, champion: useChampion, competitionId,
        // 【NRF-WO-067 P03】自适应决策随 started 事件下发，供 GUI 展示"选了什么、为什么"。
        adaptive: adaptiveDecision ? {
          mode: adaptiveDecision.mode, zone: adaptiveDecision.zone, risk: adaptiveDecision.risk,
          executorName: adaptiveDecision.executorName, reviewerName: adaptiveDecision.reviewerName,
          reasons: adaptiveDecision.reasons, escalation: adaptiveDecision.escalation,
        } : null,
      });
      try {
        // 【NRF-WO-066 P06】端点是否本机（localhost/127.0.0.1/0.0.0.0/::1），用于本地/云端成本归因。
        // 纯字符串判断，不联网；剥离端口后比较。
        const isLocalEndpoint = (baseURL) => {
          const host = (String(baseURL || '').replace(/^https?:\/\//, '').split('/')[0] || '').toLowerCase();
          const bare = host.split(':')[0];
          return bare === 'localhost' || bare === '127.0.0.1' || bare === '0.0.0.0' || bare === '::1';
        };
        // 【NRF-WO-064 P01 自由模型组合】mkCfg 按名字精确解析该角色选定的模型：
        // 命中 models[] 配置条目 → 用该模型**自己**的 baseURL/modelId/provider（支持 Dev 用
        // 端点 A + Rev 用端点 B 的不同组合）；未命中 → mdl 已是真实 modelId，沿用全局
        // 端点连接信息（不静默回退到别的模型条目）。绝不静默落到与所选不同的模型。
        const mkCfg = (mdl) => {
          const byName = resolveModelByName(config, mdl);
          const m = byName || {
            baseURL: config.baseURL, modelId: mdl || config.model,
            provider: config.provider,
            contextWindow: config.contextWindow,
            maxOutputTokens: config.maxOutputTokens,
            timeoutMs: config.timeoutMs || 120000,
            temperature: config.temperature ?? 0,
            apiKey: config.apiKey || '',
          };
          return {
            model: { baseURL: m.baseURL, model: m.modelId, contextWindow: m.contextWindow, maxOutputTokens: m.maxOutputTokens, provider: m.provider },
            maxSteps,
            temperature: m.temperature ?? 0,
            maxOutputTokens: m.maxOutputTokens,
            contextWindow: m.contextWindow,
            timeoutMs: m.timeoutMs,
            apiKey: m.apiKey,
            // 【NRF-WO-073 P1 修复】模型条目上配置的 reasoningEffort 此前在双 Agent 路径
            // 完全失效：resolveModelByName 已解析该字段，但 mkCfg 未透传、runDualAgent 调用
            // 也未传 devReasoningEffort/revReasoningEffort。补在 config 上供下方读取并传入。
            reasoningEffort: m.reasoningEffort,
            language: requestLanguage || undefined,
            workspace: createWorkspaceGuard(WORKSPACE),
            dataDir: DATA_DIR,
            maxOutputChars: 8000,
          };
        };

        // 【NRF-WO-075 P01 修复】自适应 single 模式真正单执行：此前 GUI 无论 adaptive 决策是
        // single/dual 都无条件 runDualAgent（启动 Developer + Reviewer 两个模型），与 CLI
        // （main.mjs::useDualAgent = adaptive.mode === 'dual'）不一致：简单任务被无意义地
        // 启动审核、SSE 显示"单 Agent"却实际双模型调用，违背"省成本"承诺（adaptive.mjs 契约）。
        // 最小修复：single 且非竞赛（竞赛必须双模型对抗）时，复用现有 runTask + mkCfg(devModel)
        // 走单模型执行，SSE 契约（started 已发 / final / done）与前端保持一致，不重建内核。
        // 与谁关联：core/adaptive.mjs(resolveAdaptiveExecution::mode)、cli/main.mjs(useDualAgent)、
        //   core/task.mjs(runDualAgent)、gui/public/static/app.js(runAdaptiveTask 消费 final/done)。
        if (adaptiveDecision?.mode === 'single' && !useChampion) {
          const singleCfg = mkCfg(devModel); // 自适应选中的执行者（已含 apiKey/reasoningEffort）
          let singleSess = dualSess;
          if (!singleSess) {
            singleSess = store.create({
              workspace: WORKSPACE,
              model: { baseURL: singleCfg.model.baseURL, model: singleCfg.model.model, provider: singleCfg.model.provider || config.provider || 'openai',
                contextWindow: singleCfg.contextWindow, maxOutputTokens: singleCfg.maxOutputTokens },
            });
            singleSess.artifactDir = store.artifactDirOf(singleSess.id);
            sessions.set(singleSess.id, singleSess);
          }
          const singleRegistry = createRegistry();
          sseSend(res, 'session', { id: singleSess.id });
          const singleTask = await runTask({
            session: singleSess,
            goal,
            registry: singleRegistry,
            signal: dualController.signal,
            config: { ...singleCfg, persona: config.persona || '', taskIntent: undefined },
            reasoningEffort: singleCfg.reasoningEffort,
            onEvent: (e) => {
              sseSend(res, e.type, e.data);
              if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') {
                sseSend(res, 'delta', { text: e.data.delta });
              }
            },
          });
          const singleText = String(singleTask?.result ?? '');
          // final 契约与 dual 路径一致：devFirst 承载单任务结果，其余留空；前端按 finalReport 渲染。
          sseSend(res, 'final', {
            devFirst: { state: singleTask?.state, steps: singleTask?.stepIndex, result: singleText },
            revResult: { state: 'SKIPPED', steps: 0, result: '' },
            devSecond: { state: 'SKIPPED', steps: 0, result: '' },
            finalReport: singleText,
            verdict: '',
            remediationExecutor: 'none',
            emptyShellPass: false,
            // 【NRF-WO-078 P01】single 分支 usage 结构与 dual(summarizeDualUsage) 对齐：
            // 统一 {developer,reviewer,total} × {prompt,completion,total,requests}，
            // 各角色附 source/status（严格区分 measured/unavailable/pending），
            // 保留全部旧字段（total/requests）不破坏既有消费者。
            usage: (() => {
              const d = toDisplayUsage(singleTask?.usage);
              const role = (x) => ({ prompt: x.promptTokens, completion: x.completionTokens, total: x.totalTokens, requests: x.requests, source: x.source, status: x.status });
              const zero = role(toDisplayUsage(null));
              return { developer: role(d), reviewer: { ...zero }, total: role(d) };
            })(),
            revDelta: null,
            _diag: null,
            protocol: 'single-adaptive',
            adaptive: { mode: 'single', executorName: devModel },
          });
          if (singleSess) { try { singleSess.events.append('message', { message: { role: 'assistant', content: singleText } }); } catch { /* 持久化失败不阻断 */ } }
          sseSend(res, 'done', { ok: true, mode: 'single' });
        } else {
        // 最强AI：注入游戏介绍（含真实星数）+ 记录模型身份
        let champion;
        if (useChampion) {
          let comp = competitionExists({ dataDir: DATA_DIR, competitionId })
            ? loadCompetition({ dataDir: DATA_DIR, competitionId })
            : createCompetition({
              dataDir: DATA_DIR, competitionId,
              projectId: path.basename(WORKSPACE), conversationId: body.conversationId || '',
              initialStars: Number(body.initialStars) >= 1000 ? Number(body.initialStars) : 1000,
              devModel, revModel,
            });
          champion = {
            devIntro: championIntro({ role: 'developer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
            revIntro: championIntro({ role: 'reviewer', devStars: comp.dev.stars, revStars: comp.rev.stars }),
            // 上一轮已裁决结果反馈（来自本场比赛账本；无裁决时为空串，不注入任何内容）。
            // 这让连续多轮竞赛真正闭环：星数与上一轮结论进入双方的真实模型请求。
            devFeedback: competitionFeedback(comp, { role: 'developer' }),
            revFeedback: competitionFeedback(comp, { role: 'reviewer' }),
          };
          sseSend(res, 'champion', {
            competitionId, initialStars: comp.initialStars,
            dev: comp.dev.stars, rev: comp.rev.stars,
          });
        }

        // 【NRF-WO-064 P02/P07】整改执行者：'developer'（默认，原 Developer 整改）
        // | 'reviewer'（用户授权 Reviewer 直接整改，角色转换）。GUI 通过简洁授权按钮
        // 传入；CLI 复用同一生产核心与授权语义。
        const remediateExecutor = body.remediateExecutor === 'reviewer' ? 'reviewer' : 'developer';

        // 【NRF-WO-073 P1 修复】各角色使用自己模型配置的推理强度（low/medium/high/xhigh），
        // 与 maxSteps/provider 一样属于"模型身份"的一部分；不再让该配置在双 Agent 中失效。
        const devCfg073 = mkCfg(devModel);
        const revCfg073 = mkCfg(revModel);
        // 双 Agent 事件附带真实角色与阶段事件，供前端实时反馈（开发者/审核者/整改/复审），
        // 不改变原有事件字段；临时会话不写当前会话 events，前端据此维护运行态展示。
        const dualAgentEvent = (role) => (e) => {
          const payload = e.data && typeof e.data === 'object'
            ? { ...e.data, dualRole: role }
            : { data: e.data, dualRole: role };
          sseSend(res, e.type, payload);
        };
        const r = await runDualAgent({
          devGoal: goal,
          devCtx: { onEvent: dualAgentEvent('developer') },
          revCtx: { onEvent: dualAgentEvent('reviewer') },
          devConfig: devCfg073,
          revConfig: revCfg073,
          devReasoningEffort: devCfg073.reasoningEffort,
          revReasoningEffort: revCfg073.reasoningEffort,
          signal: dualController.signal, // 【NRF-WO-073 P1】让"停止"/断连真正中止双 Agent
          remediateExecutor,
          onEvent: (e) => sseSend(res, e.type, e.data),
          language: reportLanguage,
          ...(champion ? { champion } : {}),
        });
        sseSend(res, 'final', {
          devFirst: { state: r.devFirst?.state, steps: r.devFirst?.stepIndex, result: r.devFirst?.result ?? '' },
          revResult: { state: r.revResult0?.state, steps: r.revResult0?.stepIndex, result: r.revResult0?.result ?? '' },
          devSecond: { state: r.devSecond?.state, steps: r.devSecond?.stepIndex, result: r.devSecond?.result ?? '' },
          finalReport: r.finalReport || '',
          verdict: r.verdict,
          remediationExecutor: r.remediationExecutor,   // 【NRF-WO-064 P02/P04】整改执行者
          emptyShellPass: r.emptyShellPass === true,    // 【NRF-WO-064 P05】空壳 PASS 是否被降级
          usage: summarizeDualUsage(r),  // 【NRF-WO-065 P06】按角色聚合 Token（Dev/Rev 分归因）
          // 【NRF-WO-066 P06】本地/云端 + 规划/施工/审核/整改 成本记录：
          // devIsLocal/reviewerIsLocal 依据各角色端点是否本机（resolveModelByName 的 baseURL 判定）。
          // 缺省按本地（灵羽本地优先）；绝不把未告知的模型当云端计费。
          costRecord: buildRunCostRecord(r, {
            devIsLocal: isLocalEndpoint(mkCfg(devModel).model?.baseURL),
            reviewerIsLocal: isLocalEndpoint(mkCfg(revModel).model?.baseURL),
            remediationExecutor: r.remediationExecutor,
          }),
          revDelta: r.revDelta,          // 恒为 null：积分只由真实裁决改变
          _diag: r._diag || null,
          protocol: r.protocol || '3.31-v3',
        });
        // 任务报告写入会话（供刷新恢复）
        if (dualSess) { try { dualSess.events.append('message', { message: { role: 'assistant', content: String(r.finalReport || '') } }); } catch { /* 持久化失败不阻断 */ } }
        sseSend(res, 'done', { ok: true });
        } // end if(single)/else(dual) —— NRF-WO-075 P01
      } catch (e) {
        sseSend(res, 'error', { message: e.message });
      } finally {
        dualFinished = true;
        runningTasks.delete(dualTaskKey); // 【NRF-WO-073 P1】任务结束即注销，避免 /api/cancel 误命中
        clearInterval(heartbeat);
        res.end();
      }
      return;
    }

 // ── /api/arena: AI 大师跑分（双 Developer 并行竞赛） ──────────────────
 // 接受 { task, modelA?, modelB?, timeoutMs? } → SSE 推送事件流
 // 两个 Developer 在独立 Session / 独立工作区 / 独立上下文中并行执行同一任务，
 // 完成后由第三方 AI 盲评（100 分制），输出对比报告。
    if (pathname === '/api/arena' && req.method === 'POST') {
      const body = await readBody(req);
      const taskPrompt = body.task || body.goal || '';
      if (!taskPrompt) { json(res, 400, { error: 'task required' }); return; }

      const modelA = body.modelA || body.devModel || config.name;
      const modelB = body.modelB || body.revModel || config.name;
      const timeoutMs = Math.min(body.timeoutMs || 600000, 900000); // 最大 15min
      const maxSteps = body.maxSteps || 40;

      const arenaController = new AbortController();
      const arenaKey = `arena-${Date.now()}`;
      runningTasks.set(arenaKey, { controller: arenaController, startedAt: Date.now(), message: taskPrompt });
      let arenaFinished = false;
      req.on('close', () => {
        if (!arenaFinished && !arenaController.signal.aborted) arenaController.abort('client-closed');
      });

      sseInit(res);
      const hb = setInterval(() => res.write(': keepalive\n\n'), 15000);
      sseSend(res, 'started', { modelA, modelB, timeoutMs, maxSteps, task: taskPrompt.slice(0, 200) });

      // 独立工作区：data/arena/arena-A-<ts> / arena-B-<ts>
      const ts = Date.now();
      const wsA = path.join(DATA_DIR, 'arena', `A-${ts}`);
      const wsB = path.join(DATA_DIR, 'arena', `B-${ts}`);
      fs.mkdirSync(wsA, { recursive: true });
      fs.mkdirSync(wsB, { recursive: true });

      const mkArenaCfg = (mdl, ws) => {
        const byName = resolveModelByName(config, mdl);
        const m = byName || { baseURL: config.baseURL, modelId: mdl || config.model, provider: config.provider };
        return {
          model: { baseURL: m.baseURL, model: m.modelId, contextWindow: m.contextWindow || 32768, maxOutputTokens: m.maxOutputTokens || 4096, provider: m.provider || config.provider || 'openai' },
          maxSteps,
          temperature: m.temperature ?? 0,
          maxOutputTokens: m.maxOutputTokens || 4096,
          contextWindow: m.contextWindow || 32768,
          timeoutMs: m.timeoutMs || 120000,
          apiKey: m.apiKey || '',
          workspace: createWorkspaceGuard(ws),
          dataDir: DATA_DIR,
          maxOutputChars: 8000,
        };
      };

      const runOneDev = async (label, mdl, ws) => {
        const t0 = Date.now();
        sseSend(res, 'dev-start', { label, model: mdl, workspace: ws });
        try {
          const cfg = mkArenaCfg(mdl, ws);
          const sess = store.create({
            workspace: ws,
            model: { baseURL: cfg.model.baseURL, model: cfg.model.model, provider: cfg.model.provider },
            createdBy: 'arena',
          });
          sess.artifactDir = store.artifactDirOf(sess.id);
          const reg = createArenaRegistry(ws);
          const task = await runTask({
            session: sess,
            goal: taskPrompt,
            registry: reg,
            signal: arenaController.signal,
            config: { ...cfg, persona: '', taskIntent: undefined },
            onEvent: (e) => {
              if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') {
                sseSend(res, 'dev-delta', { label, text: e.data.delta });
              }
              if (['tool.call', 'tool.result', 'task.state'].includes(e.type)) {
                sseSend(res, e.type, { label, ...e.data });
              }
            },
          });
          const durationMs = Date.now() - t0;
          const files = collectArenaFiles(ws);
          const m = task.metrics || {};
          sseSend(res, 'dev-done', {
            label, model: mdl, state: task.state, durationMs,
            steps: m.steps, tools: m.calls, files,
            stopReason: task.stopReason || null,
          });
          return { label, model: mdl, state: task.state, durationMs, steps: m.steps, tools: m.calls, files, result: String(task.result || ''), stopReason: task.stopReason };
        } catch (err) {
          const durationMs = Date.now() - t0;
          sseSend(res, 'dev-done', { label, model: mdl, state: 'ERROR', durationMs, error: err.message });
          return { label, model: mdl, state: 'ERROR', durationMs, error: err.message, files: [], result: '' };
        }
      };

      try {
        // 并行执行两个 Developer
        const [resultA, resultB] = await Promise.all([
          runOneDev('A', modelA, wsA),
          runOneDev('B', modelB, wsB),
        ]);

        sseSend(res, 'comparison', { A: resultA, B: resultB });

        // 第三方 AI 盲评（可选：如果配置了评判模型）
        const judgeModel = body.judgeModel || config.name;
        if (judgeModel && judgeModel !== modelA && judgeModel !== modelB) {
          sseSend(res, 'judging', { judge: judgeModel });
          try {
            const judgeCfg = mkArenaCfg(judgeModel, wsA);
            const judgeSess = store.create({
              workspace: wsA,
              model: { baseURL: judgeCfg.model.baseURL, model: judgeCfg.model.model, provider: judgeCfg.model.provider },
              createdBy: 'arena-judge',
            });
            judgeSess.artifactDir = store.artifactDirOf(judgeSess.id);
            const judgeReg = createArenaRegistry(wsA);
            const judgeGoal = [
              'You are an impartial engineering judge. Score each developer\'s work on a 100-point scale.',
              `Task: ${taskPrompt}`,
              '',
              `Developer A (${resultA.model}): state=${resultA.state}, steps=${resultA.steps}, files=${resultA.files.join(', ') || 'none'}`,
              resultA.result?.slice(0, 2000) || '',
              '',
              `Developer B (${resultB.model}): state=${resultB.state}, steps=${resultB.steps}, files=${resultB.files.join(', ') || 'none'}`,
              resultB.result?.slice(0, 2000) || '',
              '',
              'Score each on: correctness(40), completeness(30), code quality(20), efficiency(10).',
              'Respond with JSON: {"A":{"total":N,"correctness":N,"completeness":N,"quality":N,"efficiency":N},"B":{"total":N,"correctness":N,"completeness":N,"quality":N,"efficiency":N},"winner":"A|B|tie","reasoning":"..."}',
            ].join('\n');
            const judgeTask = await runTask({
              session: judgeSess,
              goal: judgeGoal,
              registry: judgeReg,
              signal: arenaController.signal,
              config: { ...judgeCfg, persona: '', maxSteps: 5 },
            });
            const judgeText = String(judgeTask.result || '');
            let scores = null;
            try { scores = JSON.parse(judgeText.match(/\{[\s\S]*\}/)?.[0] || 'null'); } catch { /* non-JSON */ }
            sseSend(res, 'verdict', { A: resultA, B: resultB, scores, raw: judgeText.slice(0, 3000) });
          } catch (e) {
            sseSend(res, 'verdict', { A: resultA, B: resultB, scores: null, error: e.message });
          }
        } else {
          // 同一模型对跑 → 无盲评，直接对比
          sseSend(res, 'verdict', { A: resultA, B: resultB, scores: null, note: 'same-model race' });
        }

        sseSend(res, 'done', { ok: true });
      } catch (err) {
        sseSend(res, 'error', { message: err.message });
        sseSend(res, 'done', { ok: false });
      } finally {
        arenaFinished = true;
        runningTasks.delete(arenaKey);
        clearInterval(hb);
        res.end();
      }
      return;
    }

 // API: 会话列表
    if (pathname === '/api/sessions' && req.method === 'GET') {
      const list = store.list ? store.list() : [];
      json(res, 200, { sessions: list });
      return;
    }

 // API: 创建会话
    if (pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readBody(req);
      // 【NRF-WO-080 P01 修复】此前新建会话未传 provider → storage/session.mjs 落默认
      // 'openai-compatible'（与 /api/chat 的 activeModelObj?.provider || config.provider || 'openai'
      // 不一致，Ollama 原生路由被绕过）。这里与 /api/chat 对齐传入真实 provider。
      const activeModelObj = (Array.isArray(config.models) &&
        config.models.find((m) => m.name === config.name)) || null;
      const session = store.create({
        workspace: WORKSPACE,
        model: {
          baseURL: config.baseURL,
          model: config.model,
          provider: activeModelObj?.provider || config.provider || 'openai',
          contextWindow: config.contextWindow,
          maxOutputTokens: config.maxOutputTokens,
        },
      });
      session.artifactDir = store.artifactDirOf(session.id);
      sessions.set(session.id, session);
      json(res, 201, { id: session.id });
      return;
    }

 // API: 运行环境 / 版本（设置中心"关于"分类，只读）
    if (pathname === '/api/env' && req.method === 'GET') {
      json(res, 200, {
        node: process.version,
        os: process.platform,
        arch: process.arch,
        dataDir: DATA_DIR,
        workspace: WORKSPACE,
        version: APP_VERSION, // 从 package.json 动态读取（见 scripts/build-release.mjs）
      });
      return;
    }

 // API: 项目约定（AGENTS.md）状态（设置中心"记忆"分类，只读）
 // 复用 runtime/project-doc 的同一加载逻辑，与 Agent 实际注入的约定一致。
    if (pathname === '/api/session-doc' && req.method === 'GET') {
      const doc = loadProjectDoc(WORKSPACE, { contextWindow: config.contextWindow });
      json(res, 200, {
        found: !!doc,
        path: doc ? doc.source : 'AGENTS.md',
        tokens: doc ? doc.tokens : 0,
        clipped: doc ? doc.clipped : false,
        text: doc ? doc.text : '',
      });
      return;
    }

 // API: 保存项目约定（AGENTS.md）——设置中心"记忆"分类可编辑
 // 安全：workspace 路径守卫 + 只写 AGENTS.md 文件，不碰其他文件。
    if (pathname === '/api/session-doc' && req.method === 'PUT') {
      const body = await readBody(req);
      const text = typeof body?.text === 'string' ? body.text : '';
      const file = path.join(WORKSPACE, 'AGENTS.md');
      // 路径守卫：确保写入路径在 workspace 内
      if (!file.startsWith(path.resolve(WORKSPACE) + path.sep) && file !== path.resolve(WORKSPACE) + path.sep + 'AGENTS.md') {
        json(res, 403, { error: 'path outside workspace' });
        return;
      }
      try {
        fs.writeFileSync(file, text, 'utf8');
        json(res, 200, { ok: true, path: 'AGENTS.md', bytes: Buffer.byteLength(text) });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // GUI 最小接线：记忆页查看长期经历记忆 + 项目连续性记忆（复用 createMemoryStore/createProjectMemory）
 // 安全：只读展示，不暴露 API Key/凭据（记忆存储本身已不含凭据，）。
    if (pathname === '/api/memory' && req.method === 'GET') {
      try {
        const { createMemoryStore } = await import('../core/memory.mjs');
        const { createProjectMemory } = await import('../core/project-memory.mjs');
        const mem = createMemoryStore(DATA_DIR);
        const pm = createProjectMemory(WORKSPACE);
        const memStats = mem.stats();
        const project = {
          hasIndex: fs.existsSync(pm.indexFile),
          index: pm.readIndex().slice(0, 4000),
          modules: pm.listModules(),
        };
        json(res, 200, {
          longterm: {
            root: memStats.root,
            months: memStats.months,
            days: memStats.days,
            records: memStats.records,
            hasGlobalIndex: memStats.globalIndex,
          },
          project,
        });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 合并导入配置（设置中心"数据"分类）
 // 安全：只合并 models 数组（按 name 去重，已存在则更新）、activeModel/maxSteps/language 可选覆盖；
 // 不接受任意顶层字段，避免注入非预期配置项。导入前校验 JSON 结构与模型字段完整性。
 // 【NRF-WO-075 P04】导入的明文 apiKey 落盘前必须加密（与 save-model 同口径），杜绝明文落盘。
    if (pathname === '/api/config/import' && req.method === 'POST') {
      const body = await readBody(req);
      const data = body?.data;
      if (!data || typeof data !== 'object' || !Array.isArray(data.models)) {
        json(res, 400, { error: 'invalid config: models array required' });
        return;
      }
      // 校验每个模型必填字段
      for (const m of data.models) {
        if (!m || typeof m.name !== 'string' || !m.name || typeof m.baseURL !== 'string' || !m.baseURL || typeof m.modelId !== 'string' || !m.modelId) {
          json(res, 400, { error: 'invalid model entry: name/baseURL/modelId required' });
          return;
        }
      }
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      if (!Array.isArray(cfg.models)) cfg.models = [];
      const byName = new Map(cfg.models.map((m) => [m.name, m]));
      let added = 0, updated = 0;
      for (const m of data.models) {
        if (byName.has(m.name)) {
          // 更新：保留原 apiKey（导入默认不含密钥）
          byName.set(m.name, { ...byName.get(m.name), ...m, apiKey: byName.get(m.name).apiKey || m.apiKey || '' });
          updated++;
        } else {
          cfg.models.push(m);
          byName.set(m.name, m);
          added++;
        }
      }
      // 可选覆盖全局项（仅当导入文件明确提供且合法）
      if (data.activeModel && byName.has(data.activeModel)) cfg.activeModel = data.activeModel;
      if (Number.isInteger(data.maxSteps) && data.maxSteps >= 1 && data.maxSteps <= 200) cfg.maxSteps = data.maxSteps;
      if (data.language === 'zh' || data.language === 'en') cfg.language = data.language;
      // 【NRF-WO-075 P04 修复】导入路径此前直接落盘 models，若导入文件携带明文 apiKey
      // 则明文写入 feather.json，违反"落盘必加密"不变量（save-model 路径已加密，二者不一致）。
      // 最小修复：复用与 save-model 相同的加密口径——只加密本次新提交的明文 key（非 enc:），
      // 写入 credentialWorkspace 绑定；已有 enc: 密文保持原绑定不重加密（防破坏历史凭据）。
      // 与谁关联：gui/server.mjs::encryptApiKey、save-model 端点、runtime/model-config.mjs::decryptApiKey。
      const wsImport = WORKSPACE || HP.configFile;
      for (const m of cfg.models) {
        if (m.apiKey && !m.apiKey.startsWith('enc:')) {
          m.apiKey = encryptApiKey(m.apiKey, wsImport);
          m.credentialWorkspace = wsImport;
        }
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      config = resolveModelConfig({ cliName: cfg.activeModel || undefined });
      syncModelHealthMonitor();
      json(res, 200, { ok: true, added, updated, activeModel: cfg.activeModel });
      return;
    }

 // API: 会话实时状态（ 右侧状态面板）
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
        json(res, 200, { ...snap, stepBudget: config.maxSteps || 20 });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 导出会话（设置中心"会话导出"按钮）
 // 【NRF-WO-075 P0 修复】此前前端 exportSession() 请求 /api/sessions/:id/export，
 // 后端无专门路由 → 落入下方通用 GET 分支被当 session id='export' → 404 死按钮。
 // 最小接线：只读导出当前会话消息与最后任务状态，结构复用通用 GET 的 messages 口径；
 // 不新增存储层、不改会话数据、不导出任何 apiKey（会话事件本就不含凭据）。
    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/export') && req.method === 'GET') {
      const id = pathname.slice('/api/sessions/'.length, -'/export'.length);
      if (!id) { json(res, 400, { error: 'session id required' }); return; }
      try {
        const opened = store.open(id);
        if (!opened) { json(res, 404, { error: 'session not found' }); return; }
        // 【NRF-WO-115 P08】工具结构化字段与 session GET 保持一致透传，
        // 使导出的会话在重新导入后同样能重建历史工具折叠组。
        const messages = opened.messages.map((m) => ({
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          ...(m.intent ? { intent: m.intent } : {}),
          ...(m._source ? { source: m._source } : {}),
          ...(m.role === 'tool' ? {
            ...(m.tool_call_id ? { toolCallId: m.tool_call_id } : {}),
            ...(m._name ? { toolName: m._name } : {}),
            ...(m._outcome ? { outcome: m._outcome } : {}),
            ...(m._errorCode ? { errorCode: m._errorCode } : {}),
          } : {}),
        }));
        json(res, 200, {
          format: 'feather-session', version: 1, id: opened.id,
          exportedAt: new Date().toISOString(),
          messages,
          lastTask: opened.lastTask ? { id: opened.lastTask.id, state: opened.lastTask.state, stopReason: opened.lastTask.stopReason || '' } : null,
        });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 获取会话历史消息（ P0-4 修复：浏览器刷新后恢复聊天历史）
 // 注意：排除 /api/sessions/attachments（附件列表，在后面处理）
 // 【R2 P07】排除 /changes 后缀：该路径由下方专用变更端点处理。
 //   此前本通配 GET 路由抢先匹配 /api/sessions/:id/changes，把 id 误取为 "changes"
 //   → store.open("changes") 失败 → 变更面板永远显示 session not found，端点不可达。
    if (pathname.startsWith('/api/sessions/') && pathname !== '/api/sessions/attachments'
        && !pathname.endsWith('/changes') && req.method === 'GET') {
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
 // 附带 intent，让历史消息也能显示"问题/约束/改目标"徽章，
 // 而不是只在当前会话的实时交互里可见。
 // 【NRF-WO-115 P08】历史工具折叠组恢复：透传落盘已有的工具结构化字段，
 // 供前端 selectSession 把连续 tool 消息重建为默认折叠组。仅加字段，不改存储格式。
        const msgs = opened.messages.map((m) => ({
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          ...(m.intent ? { intent: m.intent } : {}),
          ...(m._source ? { source: m._source } : {}),
          ...(m.role === 'tool' ? {
            ...(m.tool_call_id ? { toolCallId: m.tool_call_id } : {}),
            ...(m._name ? { toolName: m._name } : {}),
            ...(m._outcome ? { outcome: m._outcome } : {}),
            ...(m._errorCode ? { errorCode: m._errorCode } : {}),
          } : {}),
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

 // 【R1 P08】文件变更查询：GET /api/sessions/:id/changes [?taskId=xxx]
    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/changes') && req.method === 'GET') {
      const id = pathname.split('/')[3];
      const url = new URL(req.url, 'http://localhost');
      const taskId = url.searchParams.get('taskId') || null;
      try {
        const { getChangeList, snapshotDirOf, listTaskSnapshots } = await import('../core/task-snapshot.mjs');
        const dataDir = HP.dataDir;
        let result;
        if (taskId) {
          const sessionDir = snapshotDirOf(dataDir, id, taskId);
          result = getChangeList({ sessionDir });
        } else {
          // 无 taskId：列出所有任务快照
          const tasks = listTaskSnapshots(dataDir, id);
          if (tasks.length === 0) {
            json(res, 200, { status: 'no_snapshot', files: [], total: 0, reverted: 0, tasks: [] });
            return;
          }
          const allTasks = tasks.map((t) => {
            const d = snapshotDirOf(dataDir, id, t);
            return { taskId: t, ...getChangeList({ sessionDir: d }) };
          });
          json(res, 200, { status: 'multiple_tasks', tasks: allTasks });
          return;
        }
        json(res, 200, result);
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // 【R1 P08】文件撤销：POST /api/sessions/:id/revert
    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/revert') && req.method === 'POST') {
      const id = pathname.split('/')[3];
      const body = await readBody(req);
      const { taskId, file } = body;
      try {
        const { revertFile, revertTask, snapshotDirOf, listTaskSnapshots } = await import('../core/task-snapshot.mjs');
        const dataDir = HP.dataDir;
        let sessionDir;
        if (taskId) {
          sessionDir = snapshotDirOf(dataDir, id, taskId);
        } else {
          const tasks = listTaskSnapshots(dataDir, id);
          if (tasks.length === 0) { json(res, 404, { error: 'no snapshot' }); return; }
          if (tasks.length > 1) { json(res, 400, { error: 'multiple_tasks', tasks }); return; }
          sessionDir = snapshotDirOf(dataDir, id, tasks[0]);
        }
        const manifest = (() => { try { return JSON.parse(fs.readFileSync(path.join(sessionDir, 'manifest.json'), 'utf8')); } catch { return null; } })();
        if (!manifest) { json(res, 404, { error: 'no snapshot found' }); return; }
        // 任务正在运行时拒绝撤销（防止覆盖正在进行的修改）
        const activeSession = sessions.get(id);
        if (activeSession?.lastTask && ['RUNNING', 'WAITING'].includes(activeSession.lastTask.state)) {
          json(res, 409, { error: 'task_in_progress', state: activeSession.lastTask.state });
          return;
        }
        const wsRoot = manifest.workspaceRoot;
        let revertResult;
        if (file) {
          revertResult = await revertFile({ sessionDir, workspaceRoot: wsRoot, relPath: file, dataDir });
        } else {
          revertResult = await revertTask({ sessionDir, workspaceRoot: wsRoot, dataDir });
        }
        // 【R2 P08】GUI 撤销不经过 loop，必须在此失效代码智能缓存，
        // 否则同一 GUI 进程后续 code_intel 查询会返回撤销前的陈旧符号。
        if (revertResult.ok) {
          try { invalidateCodeIntelCache(createWorkspaceGuard(wsRoot)); } catch { /* 缓存失效不影响撤销结果 */ }
        }
        json(res, revertResult.ok ? 200 : 409, revertResult);
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 删除会话
 // 【修复】此前只 sessions.delete(id) 删内存 Map，磁盘 data/sessions/<id> 未删，
 //   而 GET /api/sessions 走 store.list() 读磁盘 → 会话立即"复活"，表现为删不掉。
 // 现在：运行中任务 409 拒绝；store.remove() 删磁盘会话目录与 artifacts（Fail-Closed 校验 id）；
 //   不存在的会话返回 404；成功后才清内存 Map 并返回 200。
    if (pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
      const rawId = pathname.split('/').pop() || '';
      let id = rawId;
      try { id = decodeURIComponent(rawId); } catch { /* 非法编码按原文交给校验拒绝 */ }
      if (!id || id === '.' || id === '..' || /[\\/]/.test(id) || id.includes('..') || id.includes('\0')) {
        json(res, 400, { ok: false, error: 'invalid session id' });
        return;
      }
      if (runningTasks.has(id)) {
        json(res, 409, { ok: false, error: 'task running', message: 'session has a running task; cancel it before deleting' });
        return;
      }
      let result;
      try {
        result = store.remove(id);
      } catch (e) {
        json(res, 500, { ok: false, error: e?.message || 'delete failed' });
        return;
      }
      if (!result?.ok) {
        json(res, 400, { ok: false, error: result?.reason || 'invalid session id' });
        return;
      }
      sessions.delete(id);
      if (!result.removed) {
        json(res, 404, { ok: false, error: 'session not found' });
        return;
      }
      json(res, 200, { ok: true, removed: id });
      return;
    }

 // API: 模型配置
    if (pathname === '/api/config' && req.method === 'GET') {
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      // 【NRF-WO-072 P02】模型列表不回显任何 Key/密文；hasKey 直接看原始存储值是否非空。
      const rawBy = (sel) => (Array.isArray(cfg.models) ? cfg.models.find((m) => m?.name === sel || m?.modelId === sel || m?.model === sel) : null);
      const models = listConfiguredModels(cfg).map((m) => ({
        ...m,
        hasKey: Boolean(rawBy(m.name)?.apiKey || (m.name === 'default' ? cfg.apiKey : '')),
      }));
      // GET 返回全局设置（maxSteps 默认 20、language、persona），供设置中心回填。
      json(res, 200, {
        models,
        activeModel: cfg.activeModel || (models[0]?.name),
        contextWindow: config.contextWindow,
        maxOutputTokens: config.maxOutputTokens,
        maxSteps: cfg.maxSteps || 20,
        language: cfg.language || '',
        port: Number(cfg.port || 3000),
        persona: cfg.persona || '',
      });
      return;
    }

 // API: 保存配置（切换活动模型 / 全局设置 maxSteps / language）
 // activeModel 改为可选——只改 maxSteps/language 时不强制带 activeModel，
 // 三者读-改-写同一文件原子落盘，避免 GUI 显示新值但后台仍旧值的分叉。
    if (pathname === '/api/config' && req.method === 'PUT') {
      const body = await readBody(req);
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const models = listConfiguredModels(cfg);
      let modelChanged = false;

 // 1) 切换活动模型（可选；提供时校验已配置）
      if (body.activeModel != null) {
        if (!models.some((m) => m.name === body.activeModel)) {
          json(res, 400, { error: `model not configured: ${body.activeModel}` });
          return;
        }
        if (cfg.activeModel !== body.activeModel) { cfg.activeModel = body.activeModel; modelChanged = true; }
      }

 // 2) 全局 maxSteps（整数 1–200，默认 20）
      if (body.maxSteps != null) {
        const n = Number(body.maxSteps);
        if (!Number.isInteger(n) || n < 1 || n > 200) {
          json(res, 400, { error: 'maxSteps must be an integer in [1, 200]' });
          return;
        }
        cfg.maxSteps = n;
      }

 // 3) 全局 language（zh / en）
      if (body.language != null) {
        if (body.language !== 'zh' && body.language !== 'en') {
          json(res, 400, { error: 'language must be "zh" or "en"' });
          return;
        }
        cfg.language = body.language;
      }

 // 4) 用户个性化指令 persona（字符串，可为空表示清空）
      if (body.persona != null) {
        const p = String(body.persona);
        if (p.length > 4000) {
          json(res, 400, { error: 'persona must be within 4000 characters' });
          return;
        }
        cfg.persona = p;
      }

 // 5) 服务端口（整数 1–65535；改动需重启服务生效）
      if (body.port != null) {
        const n = Number(body.port);
        if (!Number.isInteger(n) || n < 1 || n > 65535) {
          json(res, 400, { error: 'port must be an integer in [1, 65535]' });
          return;
        }
        cfg.port = n;
      }

      if (modelChanged || body.maxSteps != null || body.language != null || body.port != null || body.persona != null) {
        fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      }
 // 刷新进程内 config（maxSteps/language/活动模型 全部从同一来源重新解析）
      const activeName = cfg.activeModel || models[0]?.name || '';
      config = resolveModelConfig({ cliName: activeName || undefined });
      if (modelChanged) syncModelHealthMonitor();
      json(res, 200, { ok: true, activeModel: cfg.activeModel, maxSteps: cfg.maxSteps, language: cfg.language });
      return;
    }

 // API: 保存/更新模型（ 模型 CRUD）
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
      // 加密 apiKey（防明文落盘）
      // 【NRF-WO-072 P01】只加密用户本次提交的明文 key；已有 enc: 值保持原绑定，
      // 不因进程工作区变化或重复保存而重新加密成无法恢复的密文。
      const ws = WORKSPACE || HP.configFile;
      for (const m of cfg.models) {
        if (m.apiKey && !m.apiKey.startsWith('enc:')) {
          m.apiKey = encryptApiKey(m.apiKey, ws);
          m.credentialWorkspace = ws;
        }
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
 // 刷新进程内 config
      config = resolveModelConfig({});
      syncModelHealthMonitor();
      json(res, 200, { ok: true });
      return;
    }

 // API: 删除模型（ 模型 CRUD）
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
      syncModelHealthMonitor();
      json(res, 200, { ok: true });
      return;
    }

 // API: 模型服务状态
    if (pathname === '/api/model-status' && req.method === 'GET') {
      const snap = healthMonitor?.snapshot() ?? { state: 'UNCONFIGURED' };
      json(res, 200, { ...snap, allMonitors: allMonitorsSnapshot() });
      return;
    }

 // API: 模型连接测试
    if (pathname === '/api/config/test' && req.method === 'POST') {
      const body = await readBody(req);
      // 【修复】用户只填 host:port（无 /v1）时自动补 /v1；此前拼 `${base}/models` 打到根路径
      // → vLLM/llama.cpp 返回 404 JSON，旧代码未检查 resp.ok、data 为空被当成功。
      const base = normalizeModelBaseURL(body.baseURL || config.baseURL);
      const model = body.modelId || config.model;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        const resp = await fetch(`${base}/models`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!resp.ok) { json(res, 200, { ok: false, base, model, error: `HTTP ${resp.status}` }); return; }
        const j = await resp.json();
        if (!Array.isArray(j?.data)) { json(res, 200, { ok: false, base, model, error: '模型列表响应缺少 data 字段' }); return; }
        const ids = j.data.map((m) => m.id);
        json(res, 200, { ok: true, base, model, ids, found: ids.includes(model) });
      } catch (e) {
        json(res, 200, { ok: false, base, model, error: e.message });
      }
      return;
    }

 // API: 运行期间追加指令（：分类 + 优先级处理）
 // 【为什么服务端再分类一次】前端传来的内容不可信；分类结果决定调度方式，
 // 必须在服务端权威判定：
 // cancel → 中止当前任务（control，不进入模型上下文）
 // pause → 如实返回"暂不支持暂停"，不假装已暂停
 // question → 写入会话并标记 intent，loop 会在下个 step 优先回答
 // 其他 → 写入会话，作为普通追加要求
    if (pathname === '/api/inject' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message } = body;
      if (!sessionId || !message) {
        json(res, 400, { error: 'sessionId and message required' });
        return;
      }
      const intent = classifyMessage(message);

 // 控制类：取消 —— 真实中止，不写入模型上下文（避免模型以为用户改主意要求它停）
      if (intent.kind === MessageKind.CANCEL) {
        const entry = runningTasks.get(sessionId);
        if (entry) {
          entry.controller.abort('user-cancel');
          broadcastModelEvent({ type: 'task.cancelling', data: { sessionId, reason: 'user asked to stop' } });
          json(res, 200, { ok: true, action: 'cancelling', intent });
        } else {
          json(res, 200, { ok: false, action: 'no-running-task', intent });
        }
        return;
      }

 // 控制类：暂停 —— ：真实暂停（安全边界暂停）
      if (intent.kind === MessageKind.PAUSE) {
        const entry = runningTasks.get(sessionId);
        // 【NRF-WO-073 P0 修复】必须同时具备 controller 与 session 才可能真实暂停：
        // 只有 session 上有 pauseRequested，drive 循环才会在 step 边界进入 PAUSED。
        // 缺任一条件都 Fail-Closed 返回 ok:false，绝不返回假成功让前端误显示"已暂停"。
        if (entry?.session) {
          // 设置暂停标志，drive 循环在下一个 step 边界检测到并进入 PAUSED
          entry.session.pauseRequested = true;
          broadcastModelEvent({ type: 'task.pausing', data: { sessionId, reason: 'user-pause' } });
          json(res, 200, { ok: true, action: 'pausing', intent });
        } else {
          json(res, 200, { ok: false, action: 'no-running-task', intent });
        }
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
 // 写入事件日志（持久化）+ 内存消息；intent 一并落盘，供 loop 判定"待回答问题"
      const userMsg = { role: 'user', content: message, intent };
      session.events.append('message', { message: userMsg });
      session.messages.push(userMsg);
 // 标记"注入后尚无 step 消费过它"：若任务在本 step 之后直接收尾，
 // loop 会据此补一轮回答，避免问题被静默吞掉（见 core/loop.mjs 收尾分支）。
      session.injectedSinceLastStep = true;
 // 广播给所有 SSE 客户端
      broadcastModelEvent({ type: 'message.injected', data: { sessionId, message, intent } });
      json(res, 200, { ok: true, action: 'appended', injected: message, intent });
      return;
    }

 // API: 聊天（SSE 流式）
    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message, attachmentIds, inspect } = body;
      if (!message && (!attachmentIds || attachmentIds.length === 0)) {
        json(res, 400, { error: 'message or attachments required' });
        return;
      }

      sseInit(res);
      let heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      let sessionRef = null; // finally 里清理控制器用（session 在 try 内声明，作用域不可达）

      try {
        // 【NRF-WO-073 P1 修复】activeModelObj 原在下方（vision 检测处）才用 const 声明，
        // 但新建 session 分支的 provider 赋值会先引用它 → ReferenceError(TDZ)：
        // 直接以不存在的 sessionId 调 /api/chat 必现 500。提到首次使用之前声明，
        // 下方 vision/reasoningEffort 检测复用同一对象（不重复推导）。
        const activeModelObj = (Array.isArray(config.models) &&
          config.models.find((m) => m.name === config.name)) || null;
        let session = sessions.get(sessionId);
        // 【NRF-WO-080 P02 修复】服务重启后旧会话不在内存 Map：此前直接 store.create 新建会话，
        // 用户选中旧会话发消息实际写到新会话（sessionId 变了、历史割裂，列表越积越多）。
        // 与 /api/inject 已有逻辑（"查找已有 session（内存或磁盘）"）同口径：先 store.open
        // 复用磁盘会话，再兜底新建；找不到才新建（保持原行为）。
        if (!session && sessionId) {
          try { session = store.open(sessionId); } catch { /* not found */ }
          if (session) sessions.set(session.id, session);
        }
        if (!session) {
          session = store.create({
            workspace: WORKSPACE,
            model: {
              baseURL: config.baseURL,
              model: config.model,
              // 【NRF-WO-071 P01 修复】补 provider：gateway 依据 session.meta.model.provider
              // 决定走 Ollama 原生 /api/chat 还是 OpenAI 兼容 /chat/completions。
              // 此前普通聊天 session 无 provider → 恒被当 OpenAI，Ollama 原生路由被绕过。
              provider: activeModelObj?.provider || config.provider || 'openai',
              contextWindow: config.contextWindow,
              maxOutputTokens: config.maxOutputTokens,
            },
          });
          session.artifactDir = store.artifactDirOf(session.id);
          sessions.set(session.id, session);
        }
        // 【NRF-WO-080 P01 修复】配置模型之前创建的会话，meta.model 固化为空（baseURL:'', model:''），
        // 之后用户配置好模型再用同一会话发消息 → /api/chat 复用旧 meta → gateway 恒报
        // CONFIG_INVALID「baseURL 未配置」，用户表现为"配置完毕模型后仍无法对话"。
        // 最小修复：仅当会话 model 为空且当前配置有有效模型时，用当前活动模型补齐
        // （内存 + meta.json 写回），使旧会话自愈；正常会话的模型固化语义不变。
        {
          const mm = session.meta?.model || {};
          if ((!mm.baseURL || !mm.model) && config.baseURL && config.model) {
            session.meta.model = {
              baseURL: config.baseURL,
              provider: activeModelObj?.provider || config.provider || 'openai',
              model: config.model,
              contextWindow: config.contextWindow,
              maxOutputTokens: config.maxOutputTokens,
            };
            try {
              if (session.dir) {
                fs.writeFileSync(
                  path.join(session.dir, 'meta.json'),
                  JSON.stringify(session.meta, null, 2), 'utf8',
                );
              }
            } catch { /* 写回失败不阻断本次对话（内存已补全） */ }
          }
        }
        sessionRef = session;

        const registry = createRegistry();
        sseSend(res, 'session', { id: session.id });

 // 为本次任务建立 AbortController，让"停止"真正中止服务端执行。
 // 此前 /api/chat 没有把 signal 传给 runTask，前端 abort 只断开了 SSE，
 // 服务端任务仍在继续跑（工具照常执行），停止按钮形同虚设。
        const controller = new AbortController();
        // 【NRF-WO-073 P0 修复】暂停分支（/api/inject）通过 entry.session.pauseRequested
        // 把标志写到 drive 循环消费的 session 对象上；此前 entry 无 session 字段 →
        // entry.session.pauseRequested=true 抛 TypeError 被吞成 500，暂停从未真正生效，
        // 前端却假显示"已暂停"。补上 session 引用即可打通真实暂停链（不改 loop 内核）。
        runningTasks.set(session.id, { controller, session, startedAt: Date.now(), message });

 // 解析附件：从事件日志中查找 attachmentIds 对应的附件元数据
 // 修复：
 // 1. 跨会话隔离：attachmentId 必须属于本 session（事件日志 sessionId 校验）
 // 2. 附件与消息关联：保存 attachment.messageId = task.id，刷新后可按消息定位
 // 3. 图片 base64 按需从磁盘读取（事件日志可能截断）
 // 4. 文档正文不再注入 goal（避免每轮重复注入）；改为在 goal 中给出附件引用提示，
 // 由模型通过 read_attachment 工具按需读取
        let attachments = [];
        if (Array.isArray(attachmentIds) && attachmentIds.length > 0) {
          const { events: allEvts } = session.events.readAll();
          const attMap = new Map();
          for (const ev of allEvts) {
            if (ev.type === 'attachment.add' && ev.data?.attachment) {
              // 跨会话隔离：只接受本 session 的附件
              if (ev.data.attachment.sessionId === session.id) {
                attMap.set(ev.data.attachment.id, ev.data.attachment);
              }
            }
          }
          for (const id of attachmentIds) {
            const att = attMap.get(id);
            if (att) {
              // 图片：从磁盘读取完整 base64（事件日志可能截断到 null）
              if (att.isImage && att.storedName && !att.base64) {
                const attachDir = path.join(DATA_DIR, 'sessions', session.id, 'attachments');
                const imgPath = path.join(attachDir, att.storedName);
                if (fs.existsSync(imgPath)) {
                  att.base64 = fs.readFileSync(imgPath).toString('base64');
                }
              }
              // 文档：不注入全文，只保留元数据（模型用 read_attachment 工具读取）
              att.textContent = null;
              attachments.push(att);
            }
          }
        }

 // 视觉能力检测：模型配置中是否声明了 vision 能力
 // 能力适配：activeModelObj 已在 try 块开头声明（NRF-WO-073 P1 TDZ 修复），此处直接复用。
        const visionEnabled = !!(activeModelObj?.capabilities?.vision === true ||
          activeModelObj?.vision === true);
        // 推理强度：从模型配置读取 reasoningEffort（仅 reasoning 模型有意义）
        const reasoningEffort = (activeModelObj?.capabilities?.reasoning === true &&
          activeModelObj?.reasoningEffort) ? activeModelObj.reasoningEffort : undefined;

        // 构造带附件上下文的目标消息
 // 注意力控制：
 // - 图片：不注入 base64 到 goal 文本；由 toOpenAIMessages 在 API 层展开为 image_url
 // - 文档：goal 中只写附件引用（文件名+大小+读取提示），正文由 read_attachment 工具按需返回
 // - 避免每轮重复注入完整文档正文
        let goal = message || '';
        if (attachments.length > 0) {
          const parts = [];
          for (const att of attachments) {
            if (att.isImage) {
              // 图片：提示模型有图片附件（实际图片通过 image_url 协议传递）
              parts.push(`[图片附件: ${att.filename} (${att.mime}, ${att.size} bytes) — 已通过视觉协议提供，请结合图片内容回答]`);
            } else {
              // 文档：只给引用，正文由 read_attachment 工具读取
              parts.push(`[文档附件: ${att.filename} (${att.size} bytes) — 使用 read_attachment 工具读取内容，参数 attachment_id="${att.id}" session_id="${session.id}"]`);
            }
          }
          goal = (goal ? goal + '\n\n' : '') + parts.join('\n\n');
        }

        const task = await runTask({
          session,
          goal,
          registry,
          signal: controller.signal,
          attachments,
          visionEnabled,
          reasoningEffort,
          capabilities: activeModelObj?.capabilities,
          // maxSteps 读全局配置（默认 20）、temperature 读活动模型配置，
          // 不再硬编码 12/0 —— 否则用户在设置中心改 maxSteps/推理温度后实际请求不生效。
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            // 【NRF-WO-071 P01 修复】普通聊天需带 apiKey：此前 config 字面量不含 apiKey，
            // loop.mjs 从 config.apiKey 取 Bearer → 云端模型在普通聊天中无认证头。
            // config.apiKey 已是 resolveModelConfig 解密后的值（明文），非 enc: 密文。
            apiKey: config.apiKey || '',
            workspace: createWorkspaceGuard(WORKSPACE),
            // 传 dataDir 使 GUI 真实聊天路径触发
            // 归档/索引/主动召回（drive 内这些能力依赖 config.dataDir）。
            dataDir: DATA_DIR,
            persona: config.persona || '',
            // 前端显式声明检查/分析类任务，跳过施工写入门禁（默认保持写入要求）。
            language: (body.language === 'zh' || body.language === 'en')
              ? body.language
              : ((config.language === 'zh' || config.language === 'en') ? config.language : undefined),
            taskIntent: inspect === true ? 'inspection' : undefined,
          },
          onEvent: (e) => {
            // tool.result 事件本身只带 outcome/duration，界面还需要真实工具输出。
            // 从同一 session 的 tool message 按 tool_call_id 取回 content，向后兼容地补进 SSE 数据。
            // 不改变工具执行协议，也不从文本推断执行是否成功。
            let data = e.data;
            if (e.type === 'tool.result' && e.data?.id) {
              let toolContent = '';
              for (let i = session.messages.length - 1; i >= 0; i -= 1) {
                const m = session.messages[i];
                if (m.role === 'tool' && m.tool_call_id === e.data.id) { toolContent = m.content || ''; break; }
              }
              if (!e.data.content && toolContent) data = { ...e.data, content: toolContent };
            }
            sseSend(res, e.type, data);
            if (e.type === 'model.delta' && e.data?.delta && e.data.type === 'text') {
              sseSend(res, 'delta', { text: e.data.delta });
            }
          },
        });
        runningTasks.delete(session.id);

        sseSend(res, 'done', {
          state: task.state,
          stopReason: task.stopReason || '',
          usage: task.usage || null,
        });
      } catch (e) {
        sseSend(res, 'error', { message: e.message });
      } finally {
 // 无论正常结束、异常还是被取消，都要清掉控制器，避免残留
        if (sessionRef) runningTasks.delete(sessionRef.id);
        clearInterval(heartbeat);
        res.end();
      }
      return;
    }

 // API: 恢复暂停的任务
    if (pathname === '/api/resume' && req.method === 'POST') {
      const body = await readBody(req);
      const sid = body.sessionId;
      if (!sid) { json(res, 400, { error: 'sessionId required' }); return; }

      // 从事件日志找到最后一个 PAUSED 任务
      let session = sessions.get(sid);
      if (!session) {
        try { session = store.open(sid); } catch { /* not found */ }
      }
      if (!session) { json(res, 404, { error: 'session not found' }); return; }

      // 从事件日志重建任务状态，找 PAUSED 任务
      const { events: allEvts } = session.events.readAll();
      let pausedTask = null;
      for (const ev of allEvts) {
        if (ev.type === 'task.created' && ev.data?.task) {
          pausedTask = { ...ev.data.task };
        } else if (ev.type === 'task.state' && pausedTask && ev.data?.taskId === pausedTask.id) {
          pausedTask.state = ev.data.to;
          pausedTask.stopReason = ev.data.reason ?? null;
          if (typeof ev.data.stepIndex === 'number') pausedTask.stepIndex = ev.data.stepIndex;
        }
      }
      if (!pausedTask || pausedTask.state !== 'PAUSED') {
        json(res, 200, { ok: false, action: 'no-paused-task', sessionId: sid });
        return;
      }

      // 创建新的 AbortController 并注册为运行中任务
      const ctrl = new AbortController();
      runningTasks.set(sid, { controller: ctrl, session, task: pausedTask });

      // 异步恢复（不阻塞当前 HTTP 响应）
      // 跨进程恢复：重建 session.meta.model + 能力声明
      (async () => {
        try {
          const cfg = resolveModelConfig({});
          const registry = createRegistry();
          // 重建 model meta（跨进程时 session.meta 可能不完整）
          if (!session.meta?.model) {
            session.meta = { model: { baseURL: cfg.baseURL, model: cfg.modelId || cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens } };
          }
          // 从配置读取能力声明（保持原任务模型能力）
          const activeModelObj = (Array.isArray(cfg.models) &&
            cfg.models.find((m) => m.name === cfg.name)) || null;
          const caps = activeModelObj?.capabilities;
          const visionEn = !!(caps?.vision === true || activeModelObj?.vision === true);
          const rEffort = (caps?.reasoning === true && activeModelObj?.reasoningEffort) ? activeModelObj.reasoningEffort : undefined;

          const task = await resumeTask({
            session,
            task: pausedTask,
            registry,
            signal: ctrl.signal,
            onEvent: (e) => broadcastModelEvent(e),
            capabilities: caps,
            visionEnabled: visionEn,
            reasoningEffort: rEffort,
            // maxSteps 读全局配置（默认 20）、temperature 读活动模型配置
            config: {
              maxSteps: cfg.maxSteps || 20,
              temperature: cfg.temperature ?? 0,
              maxOutputTokens: cfg.maxOutputTokens,
              contextWindow: cfg.contextWindow,
              timeoutMs: cfg.timeoutMs || 120000,
              workspace: createWorkspaceGuard(WORKSPACE),
              // resume 同样传 dataDir（保持一致）
              dataDir: DATA_DIR,
              apiKey: cfg.apiKey,
              persona: cfg.persona || '',
            },
          });
          runningTasks.delete(sid);
          broadcastModelEvent({ type: 'task.resumed', data: { taskId: task.id, sessionId: sid, finalState: task.state } });
        } catch (e) {
          runningTasks.delete(sid);
          broadcastModelEvent({ type: 'task.resume_failed', data: { taskId: pausedTask.id, sessionId: sid, error: e.message } });
        }
      })();

      json(res, 200, { ok: true, action: 'resuming', sessionId: sid, taskId: pausedTask.id });
      return;
    }

 // API: 立即停止任务
 // 真正中止服务端执行：abort 会让 loop 在下一个检查点退出、中断进行中的模型流、
 // 杀掉正在执行的工具子进程树（terminal 已接 signal）。
    if (pathname === '/api/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const sid = body.sessionId;
      const entry = sid ? runningTasks.get(sid) : undefined;
      if (!entry) {
 // 如实告知：没有正在运行的任务，而不是假装已停止
        json(res, 200, { ok: false, action: 'no-running-task', sessionId: sid ?? null });
        return;
      }
      entry.controller.abort('user-cancel');
 // 等一小段时间让 loop 收敛到 CANCELLED（不阻塞太久）
      const deadline = Date.now() + 2000;
      while (runningTasks.has(sid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const still = runningTasks.has(sid);
      json(res, 200, {
        ok: true,
        action: still ? 'abort-signalled' : 'cancelled',
        sessionId: sid,
        waitedMs: Math.min(2000, Date.now() - (deadline - 2000)),
      });
      return;
    }

    // HTML 预览独立文档：iframe 通过 src 加载而非 srcdoc。
    // 原因：宿主页 CSP（script-src 'self'）会被 srcdoc 文档继承，导致生成页面里的内联脚本、
    // importmap 与 CDN 模块全部被拦截（Three.js/WebGL 画面无法运行）。该路由以独立响应头
    // 提供“沙箱 + 可运行脚本”的预览 CSP：sandbox 指令强制不透明源（读不到宿主 API/localStorage），
    // 文件读取仍走同一 workspace 守卫；不修改宿主页自身 CSP。
    if (pathname === '/api/preview' && req.method === 'GET') {
      const filePath = url.searchParams.get('path');
      if (!filePath) {
        json(res, 400, { error: 'path required' });
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      if (ext !== '.html' && ext !== '.htm') {
        json(res, 415, { error: 'html preview only' });
        return;
      }
      const guard = createWorkspaceGuard(WORKSPACE);
      let abs;
      try {
        abs = guard.resolve(filePath);
      } catch (e) {
        json(res, 403, { error: e.message || 'path denied' });
        return;
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        json(res, 404, { error: 'file not found' });
        return;
      }
      const stat = fs.statSync(abs);
      if (stat.size > 8 * 1024 * 1024) {
        json(res, 413, { error: 'file too large' });
        return;
      }
      const html = fs.readFileSync(abs, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-popups allow-modals; default-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: http: blob: data:; style-src 'self' 'unsafe-inline' https: http:; img-src 'self' data: blob: https: http:; font-src 'self' data: https: http:; connect-src 'self' https: http: data: blob:; worker-src 'self' blob: data:; object-src 'none'; base-uri 'self'",
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    if (pathname === '/api/file' && req.method === 'GET') {
      const filePath = url.searchParams.get('path');
      if (!filePath) {
        json(res, 400, { error: 'path required' });
        return;
      }
      const guard = createWorkspaceGuard(WORKSPACE);
      let abs;
      try {
        abs = guard.resolve(filePath);
      } catch (e) {
        json(res, 403, { error: e.message || 'path denied' });
        return;
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        json(res, 404, { error: 'file not found' });
        return;
      }
      const stat = fs.statSync(abs);
      // 轻量存在性查询：供聊天区把真实存在的文件路径变成可点击链接并登记到活跃文件；
      // 只返回元数据，不读取/返回文件内容，仍走同一 workspace 守卫。
      if (url.searchParams.get('meta') === '1') {
        json(res, 200, {
          exists: true,
          path: guard.relative(abs),
          name: path.basename(abs),
          size: stat.size,
          mtime: stat.mtimeMs,
        });
        return;
      }
      const ext = path.extname(abs).toLowerCase();
 // 图片按二进制原样返回（?raw=1 或图片扩展名）：先前的 readFileSync(utf8)
 // 会把图片当文本解码成乱码，右栏无法预览。
 // 安全：仅图片 MIME 白名单走二进制；其他文件即使带 raw=1 也回落到 JSON 文本。
      const IMAGE_MIME = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.bmp': 'image/bmp',
        '.ico': 'image/x-icon',
        '.avif': 'image/avif',
      };
      const imageMime = IMAGE_MIME[ext] || (ext === '.svg' ? 'image/svg+xml' : null);
 // 下载模式：以附件形式原样返回（前端"下载"按钮用），不经过 utf8 解码
      if (url.searchParams.get('download') === '1') {
        if (stat.size > 12 * 1024 * 1024) {
          json(res, 413, { error: `file too large (${stat.size}B > 12MB)` });
          return;
        }
        const buf = fs.readFileSync(abs);
        const fname = encodeURIComponent(path.basename(abs));
        res.writeHead(200, {
          'Content-Type': imageMime || 'application/octet-stream',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${fname}`,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': `http://${HOST}:${PORT}`,
        });
        res.end(buf);
        return;
      }
      if (imageMime && (url.searchParams.get('raw') === '1' || !url.searchParams.has('json'))) {
        if (stat.size > 12 * 1024 * 1024) {
          json(res, 413, { error: `file too large (${stat.size}B > 12MB)` });
          return;
        }
        const buf = fs.readFileSync(abs);
        res.writeHead(200, {
          'Content-Type': imageMime,
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': `http://${HOST}:${PORT}`,
        });
        res.end(buf);
        return;
      }
      if (stat.size > 2 * 1024 * 1024) {
        json(res, 413, { error: `file too large (${stat.size}B > 2MB)` });
        return;
      }
      const content = fs.readFileSync(abs, 'utf8');
      json(res, 200, {
        path: guard.relative(abs),
        name: path.basename(abs),
        size: stat.size,
        mtime: stat.mtimeMs,
        content,
      });
      return;
    }

 // API: 工作空间目录列表（ 文件入口）
    if (pathname === '/api/directory' && req.method === 'GET') {
      const dirPath = url.searchParams.get('path') || '.';
      const guard = createWorkspaceGuard(WORKSPACE);
      let abs;
      try {
        abs = guard.resolve(dirPath);
      } catch (e) {
        json(res, 403, { error: e.message || 'path denied' });
        return;
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
        json(res, 404, { error: 'directory not found' });
        return;
      }
      const entries = fs.readdirSync(abs, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.'))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, 200)
        .map((e) => {
          const full = path.join(abs, e.name);
          let size = null;
          if (!e.isDirectory()) {
            try { size = fs.statSync(full).size; } catch { /* ignore */ }
          }
          return { name: e.name, isDir: e.isDirectory(), size };
        });
      json(res, 200, { path: guard.relative(abs), entries });
      return;
    }

 // API: 附件上传（ 多模态交互）
 // 安全：单文件 10MB、单消息最多 8 个、保存到 session 专属目录、
 // 文件名经 sanitize（防路径穿越）、图片类型白名单 + MIME 核验。
 // 安全修复：
 // 1. sessionId 必须真实存在或合法新建（拒绝路径穿越/非法 ID）
 // 2. 图片 MIME 用 magic bytes 验证，不信任前端声明
 // 3. 同会话同 hash 去重，避免重复存储
 // 4. 上传失败（磁盘写失败/事件写失败）清理临时文件，不留孤立文件
 // 5. textContent 不再写入事件日志（文档正文通过 read_attachment 工具按需读取）
 // 6. 返回完整元数据（含 base64），供 /api/chat 直接使用
    if (pathname === '/api/attachment' && req.method === 'POST') {
      try {
        const body = await readBodyRaw(req, 10 * 1024 * 1024); // 10MB
        if (!body || !body.sessionId) {
          json(res, 400, { error: 'sessionId required' });
          return;
        }
        // 会话 ID 合法性：必须是已存在的会话，或 'new'（自动创建）
        let sess = sessions.get(body.sessionId);
        let actualSessionId = body.sessionId;
        if (!sess && body.sessionId !== 'new') {
          // 必须是磁盘上真实存在的会话（store.open 会校验目录结构）
          sess = store.open(body.sessionId);
          if (!sess) {
            json(res, 400, { error: `session not found: ${body.sessionId}` });
            return;
          }
          sessions.set(body.sessionId, sess);
        } else if (!sess) {
          // 'new' 或内存中不存在但磁盘存在 → 创建新会话
          // 【NRF-WO-080 P01】与 /api/chat 对齐：传入真实 provider，避免默认 'openai-compatible'
          // 绕过 Ollama 原生路由（同 /api/sessions 创建修复）。
          const attModelObj = (Array.isArray(config.models) &&
            config.models.find((m) => m.name === config.name)) || null;
          sess = store.create({
            workspace: WORKSPACE,
            model: {
              baseURL: config.baseURL,
              model: config.model,
              provider: attModelObj?.provider || config.provider || 'openai',
              contextWindow: config.contextWindow,
              maxOutputTokens: config.maxOutputTokens,
            },
          });
          sess.artifactDir = store.artifactDirOf(sess.id);
          actualSessionId = sess.id;
          sessions.set(actualSessionId, sess);
        }
        // 后续操作使用实际会话 ID
        body.sessionId = actualSessionId;
        const fileId = crypto.randomUUID();
        const filename = sanitizeFilename(body.filename || 'attachment');
        const mime = String(body.mime || 'application/octet-stream');
        const base64 = body.data || '';
        if (!base64) { json(res, 400, { error: 'file data required' }); return; }

        const buf = Buffer.from(base64, 'base64');
        const MAX_FILE = 10 * 1024 * 1024;
        if (buf.length > MAX_FILE) { json(res, 413, { error: 'file too large (max 10MB)' }); return; }

        // 图片 magic bytes 验证（不信任前端 MIME 声明）
        const magic = detectImageMagic(buf);
        const declaredImage = isImageMime(mime) || /\.(png|jpe?g|webp|gif)$/i.test(filename);
        let isImage = false;
        if (declaredImage) {
          if (!magic) {
            // 声明为图片但 magic bytes 不匹配 → 拒绝
            json(res, 415, { error: 'MIME type does not match actual file content (magic bytes mismatch)' });
            return;
          }
          isImage = true;
        }

        // 保存到 session 附件目录
        const attachDir = path.join(DATA_DIR, 'sessions', body.sessionId, 'attachments');
        fs.mkdirSync(attachDir, { recursive: true });
        const storedName = `${fileId}_${filename}`;
        const storedPath = path.join(attachDir, storedName);

        // 同会话同 hash 去重
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        let dedup = false;
        let existingMeta = null;
        try {
          const { events: allEvts } = sess.events.readAll();
          for (const ev of allEvts) {
            if (ev.type === 'attachment.add' && ev.data?.attachment?.hash === hash) {
              existingMeta = ev.data.attachment;
              break;
            }
          }
        } catch { /* 读取失败不影响上传 */ }
        if (existingMeta && existingMeta.storedName) {
          // 去重：复用已存储文件，不写新文件
          dedup = true;
        } else {
          // 写文件；失败则不产生事件（不留孤立文件）
          try {
            fs.writeFileSync(storedPath, buf);
          } catch (wErr) {
            json(res, 500, { error: `failed to store attachment: ${wErr.message}` });
            return;
          }
        }

        // textContent 不再写入事件日志（文档正文通过 read_attachment 工具按需读取）
        // 事件只保存元数据 + 引用（storedName），正文不落盘到事件
        const meta = {
          id: fileId,
          sessionId: body.sessionId,
          filename,
          mime: isImage ? (magic?.mime || mime) : mime,
          size: buf.length,
          hash,
          storedName: dedup ? existingMeta.storedName : storedName,
          isImage,
          dedup,
          addedAt: Date.now(),
          // base64 保留在响应中（供 /api/chat 直接构造多模态请求）
          // 事件日志中 base64 截断到 200KB（仅图片，用于历史恢复时重新加载）
          base64: isImage ? base64 : null,
        };
        sess.events.append('attachment.add', { attachment: { ...meta, base64: isImage && base64.length > 200 * 1024 ? null : meta.base64 } });

        json(res, 200, {
          id: fileId,
          sessionId: body.sessionId,
          filename,
          mime: meta.mime,
          size: buf.length,
          isImage,
          hash,
          dedup,
          thumbnail: isImage ? `data:${meta.mime};base64,${base64.slice(0, 50000)}` : null,
          base64: isImage ? base64 : (buf.length < 50 * 1024 ? base64 : null),
          storedName: meta.storedName,
        });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 附件读取（ 历史恢复 + 跨会话隔离）
 // 安全修复：
 // - session 参数必须真实存在
 // - attachment id 必须是该 session 事件日志中登记的附件（不是任意文件名前缀匹配）
 // - 返回前校验 storedName 仍在该 session 的附件目录内（防符号链接逃逸）
    if (pathname.startsWith('/api/attachment/') && req.method === 'GET') {
      try {
        const id = decodeURIComponent(pathname.slice('/api/attachment/'.length));
        if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) {
          json(res, 400, { error: 'invalid attachment id' });
          return;
        }
        const query = url.searchParams.get('session');
        if (!query) { json(res, 400, { error: 'session param required' }); return; }
        // 会话必须真实存在
        const sess = sessions.get(query) || store.open(query);
        if (!sess) { json(res, 404, { error: 'session not found' }); return; }
        // 从事件日志找该附件的元数据（必须在该 session 的 attachment.add 事件中登记）
        const { events: allEvts } = sess.events.readAll();
        let found = null;
        for (const ev of allEvts) {
          if (ev.type === 'attachment.add' && ev.data?.attachment?.id === id) {
            found = ev.data.attachment;
            break;
          }
        }
        if (!found) { json(res, 404, { error: 'attachment not found in this session' }); return; }
        // 路径校验：storedName 必须是普通文件名（无路径分隔符）
        const storedName = found.storedName;
        if (!storedName || storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
          json(res, 400, { error: 'invalid stored name' }); return;
        }
        const attachDir = path.join(DATA_DIR, 'sessions', query, 'attachments');
        const filePath = path.join(attachDir, storedName);
        // realpath 校验：确保文件仍在 session 附件目录内
        if (!fs.existsSync(filePath)) { json(res, 404, { error: 'attachment file missing' }); return; }
        const realAttach = fs.realpathSync(attachDir);
        const realFile = fs.realpathSync(filePath);
        if (!realFile.startsWith(realAttach + path.sep)) {
          json(res, 403, { error: 'path escape detected' });
          return;
        }
        const buf = fs.readFileSync(filePath);
        const mime = found.mime || (path.extname(storedName).match(/\.(png|jpe?g|webp|gif)/i)
          ? 'image/' + (path.extname(storedName).slice(1) === 'jpg' ? 'jpeg' : path.extname(storedName).slice(1))
          : 'application/octet-stream');
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length });
        res.end(buf);
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // API: 会话附件列表（ 刷新后恢复历史附件卡片）
 // 修复：事件日志中的 attachment.add 可能因 base64 过大被截断，
 // 这里从事件读取元数据，base64 为 null 时由前端按需通过 /api/attachment/:id 重新加载。
    if (pathname === '/api/sessions/attachments' && req.method === 'GET') {
      try {
        const sid = url.searchParams.get('session');
        if (!sid) { json(res, 400, { error: 'session required' }); return; }
        const sess = store.open(sid);
        if (!sess) { json(res, 404, { error: 'session not found' }); return; }
        // 从事件日志提取所有 attachment.add 事件（去重：同 hash 只保留首次）
        const { events: all } = sess.events.readAll();
        const seen = new Set();
        const atts = [];
        for (const ev of all) {
          if (ev.type === 'attachment.add' && ev.data?.attachment) {
            const a = ev.data.attachment;
            const key = a.hash || a.id;
            if (seen.has(key)) continue;
            seen.add(key);
            atts.push(a);
          }
        }
        json(res, 200, { attachments: atts });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

 // 404
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

// 安全：请求体大小限制（1MB），超限断开防止内存耗尽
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

// 附件上传专用：更大的 body 限制（10MB），返回原始 JSON
function readBodyRaw(req, maxBytes) {
  return new Promise((resolve) => {
    let data = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        resolve(null);
        return;
      }
      data += c;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); }
      catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

// 文件名清洗：移除路径分隔符、..、控制字符，防路径穿越
function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/[/\\]/g, '_')
    .replace(/\.\./g, '_')
    .trim()
    .slice(0, 255) || 'attachment';
}

// 图片 MIME 判定（基于扩展名/声明类型，magic bytes 验证由 detectImageMagic 负责）
function isImageMime(mime) {
  return /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(mime || ''));
}

// 图片 magic bytes 验证（不信任前端 MIME 声明）
// 返回 { mime } 表示识别出的真实类型；null 表示不是已知图片格式
function detectImageMagic(buf) {
  if (!buf || buf.length < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return { mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return { mime: 'image/jpeg' };
  }
  // GIF: 47 49 46 38 (GIF8)
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { mime: 'image/gif' };
  }
  // WEBP: 52 49 46 46 .. 57 45 42 50 (RIFF....WEBP)
  if (buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return { mime: 'image/webp' };
  }
  return null;
}

//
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
/**
 * 模型配置变化后重建健康监测器：清掉旧监测器并立即探测当前配置，
 * 保证 /api/model-status 与界面连接状态同步（保存模型、切换模型、导入/删除模型后不再停留在 UNCONFIGURED）。
 */
function syncModelHealthMonitor() {
  healthMonitor?.stop();
  healthMonitor = null;
  if (!config.baseURL) return;
  healthMonitor = getHealthMonitor(config.baseURL, config.model, (evt) => {
    broadcastModelEvent(evt);
 // 服务恢复 → 自动继续 WAITING 任务
    if (evt.type === 'model.recovered') {
      autoResumeWaitingTasks();
    }
  }, config.apiKey || '');
}
syncModelHealthMonitor();

// 自动恢复所有 WAITING 状态的任务（模型服务恢复后触发）
// P0-2 修复：从 store 读取 lastTask（而非内存 Map 中的空数组），
// 确保进程重启后 WAITING 任务也能被自动恢复。
async function autoResumeWaitingTasks() {
  const list = store.list(100);
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    if (!session) continue; // 会话不存在，跳过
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
          // maxSteps 读全局配置（默认 20）、temperature 读活动模型配置
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
            // 自动恢复路径同样传 dataDir
            dataDir: DATA_DIR,
            persona: config.persona || '',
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
  if (WORKSPACE_IS_PRODUCT_ROOT) {
    // 显式指定的工作区仍允许是产品根（高级用法），但必须让用户看见风险。
    console.log('  ⚠ WARNING: workspace 指向产品源码根目录 —— Agent 的写入会直接修改灵羽自身源码。');
    console.log('            推荐用 --workspace <目录> 或 FEATHER_WORKSPACE 指定一个独立工作目录。');
  }
  console.log(`  data: ${DATA_DIR}`);
  if (healthMonitor) {
    console.log(`  model health: ${healthMonitor.state}`);
  }
 // P1：启动时扫描并恢复 WAITING 任务
 // 场景 A（正常退出→重启）：WAITING 任务保持 WAITING 状态
 // 场景 C/D/E（模型离线/恢复时重启）：根据模型当前状态决定恢复策略
 // 场景 F（用户取消）：CANCELLED 是终态，不受影响
  startupRecoverWaitingTasks();
});

/**
 * P1：启动时恢复 WAITING 任务。
 * 扫描所有会话的 lastTask，找到 WAITING(model_unavailable) 状态的任务，
 * 根据模型服务当前状态决定是否立即恢复：
 * - 模型可用 → 立即 resume
 * - 模型不可用 → 保持 WAITING（healthMonitor 恢复后会自动触发 autoResumeWaitingTasks）
 * 防重复：跳过已在 sessions Map 中活跃的任务。
 */
async function startupRecoverWaitingTasks() {
  const list = store.list(200);
  let recovered = 0;
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    if (!session) continue; // 会话不存在，跳过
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
          // maxSteps 读全局配置（默认 20）、temperature 读活动模型配置
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
            // 启动恢复路径同样传 dataDir
            dataDir: DATA_DIR,
            persona: config.persona || '',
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

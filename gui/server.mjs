// GUI HTTP server: serves the web UI, handles API routes (sessions, tasks, models, files, settings).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runTask, resumeTask } from '../core/loop.mjs';
import { runDualAgent, summarizeDualUsage } from '../core/task.mjs';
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
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { resolveModelConfig, listConfiguredModels, resolveModelByName, buildModelCapabilityProfile, probeModels } from '../runtime/model-config.mjs';
import { planTaskAssignment, decideReviewRisk, buildRunCostRecord, resolveAdaptiveExecution } from '../core/adaptive.mjs';
import { getHealthMonitor, allMonitorsSnapshot, ModelServiceState } from '../runtime/model-health.mjs';
import { classifyMessage, MessageKind, findPendingQuestion } from '../runtime/message-intent.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { homePaths, resolveHome } from '../runtime/appRoot.mjs';
import { loadProjectDoc } from '../runtime/project-doc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

let APP_VERSION = '0.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  APP_VERSION = pkg.version || '0.0.0';
} catch { /* fallback */ }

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
  if (!stored.startsWith('enc:')) return stored;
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

let config = resolveModelConfig({});
const HOME = resolveHome().home;
const HP = homePaths(HOME);
const DATA_DIR = HP.dataDir;
function parsePortArg(argv) {
  const i = argv.indexOf('--port');
  if (i !== -1 && argv[i + 1]) return Number(argv[i + 1]);
  return NaN;
}
const PORT = Number(parsePortArg(process.argv) || process.env.FEATHER_GUI_PORT || config.port || 3000);
const HOST = '127.0.0.1';

const store = createSessionStore(DATA_DIR);
const sessions = new Map();
const runningTasks = new Map();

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
  registry.setDataDir(DATA_DIR);
  registerFsTools(registry, createWorkspaceGuard(WORKSPACE));
  registerDocumentTools(registry);
  registerDocumentCreateTools(registry, createWorkspaceGuard(WORKSPACE));
  registerTerminalTools(registry, createWorkspaceGuard(WORKSPACE));
  registerMemoryTools(registry, { dataDir: DATA_DIR, workspace: createWorkspaceGuard(WORKSPACE) });
  return registry;
}

function checkOrigin(req) {
  const host = (req.headers.host || '').replace(/['"]/g, '');
  if (!host) return false;
  const allowedHosts = new Set([
    `127.0.0.1:${PORT}`,
    `localhost:${PORT}`,
    `[::1]:${PORT}`,
  ]);
  if (!allowedHosts.has(host.toLowerCase())) return false;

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
  sseClients.add(res);
  res.on('close', () => sseClients.delete(res));
}

function sseSend(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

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

    if (pathname === '/' || pathname === '/index.html') {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (pathname.startsWith('/static/')) {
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

    const defaultCompetitionId = () => `project-${path.basename(WORKSPACE)}`;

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
        json(res, 500, { error: 'ledger_corrupted', message: e.message, competitionId });
      }
      return;
    }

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

    if (pathname === '/api/champion/arbitrate' && req.method === 'POST') {
      const body = await readBody(req);
      const competitionId = body.competitionId || defaultCompetitionId();
      if (!body.reviewerClaim && !body.developerRebuttal) {
        json(res, 400, { error: 'need_material', message: 'reviewerClaim or developerRebuttal required' });
        return;
      }
      try {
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


        const physicalKey = (entry, fallbackModel) => {
          const model = (entry?.modelId || entry?.model || fallbackModel || '').toLowerCase();
          const base = (entry?.baseURL || config.baseURL || '').toLowerCase().replace(/\/+$/, '');
          return { model, base };
        };
        const resolved = (selector) => resolveModelByName(config, selector);
        const devSelector = compForModel?.dev?.model || '';
        const revSelector = compForModel?.rev?.model || '';
        const arbResolved = matched;
        const arbKey = physicalKey(arbResolved, wantModel);
        const devKey = physicalKey(resolved(devSelector), devSelector);
        const revKey = physicalKey(resolved(revSelector), revSelector);
        let independent;
        if (!arbKey.base || ((devSelector && !devKey.base) || (revSelector && !revKey.base))) {
          independent = 'unknown';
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
          settled: false,
          sessionId: arb.sessionId,
          usage: arb.usage,
          usageDisplay: toDisplayUsage(arb.usage),
          rawHead: (arb.raw || '').slice(0, 1200),
          competitionId,
          model: wantModel,
          independent,
          arbModelBase: arbModelCfg.baseURL || '',
        });
      } catch (e) {
        json(res, 200, {
          ok: false, verdict: null, settled: false, competitionId,
          error: 'arbitration_failed', message: e.message,
        });
      }
      return;
    }

    if (pathname === '/api/plan' && req.method === 'POST') {
      const body = await readBody(req);
      const goal = body.goal || body.message || '';
      if (!goal) { json(res, 400, { error: 'goal required' }); return; }
      const hints = {};
      if (['low', 'med', 'high'].includes(body.risk)) hints.risk = body.risk;
      if (['easy', 'hard'].includes(body.difficulty)) hints.difficulty = body.difficulty;
      if (Number.isFinite(Number(body.fileCount)) && Number(body.fileCount) > 0) hints.fileCount = Number(body.fileCount);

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
          if (adaptiveDecision.executorName) {
            devModel = adaptiveDecision.executorName;
            revModel = adaptiveDecision.reviewerName || adaptiveDecision.executorName;
          }
        }
      }

      if (body.validate === true) {
        const checkRole = async (mdl) => {
          const byName = resolveModelByName(config, mdl);
          const base = byName?.baseURL || config.baseURL;
          const modelId = byName?.modelId || mdl || config.model;
          if (!base) return { ok: false, role: mdl, base, modelId, error: 'no endpoint configured' };
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            const resp = await fetch(`${base.replace(/\/$/, '')}/models`, { signal: ctrl.signal });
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
        const usable = (c) => c.ok === true && c.found === true;
        json(res, 200, {
          ok: true, dev: devCheck, rev: revCheck,
          bothOk: devCheck.ok && revCheck.ok,
          bothUsable: usable(devCheck) && usable(revCheck),
        });
        return;
      }

      if (!goal) { json(res, 400, { error: 'goal required' }); return; }

      const dualSessionId = body.sessionId || body.conversationId || '';
      let dualSess = null;
      if (dualSessionId) { try { dualSess = store.open(dualSessionId); } catch { dualSess = null; } }
      if (dualSess) { try { dualSess.events.append('message', { message: { role: 'user', content: goal } }); } catch { /* 持久化失败不阻断 */ } }

      const dualController = new AbortController();
      const dualTaskKey = dualSessionId || `dual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      runningTasks.set(dualTaskKey, { controller: dualController, session: dualSess, startedAt: Date.now(), message: goal });
      let dualFinished = false;
      req.on('close', () => {
        if (!dualFinished && !dualController.signal.aborted) dualController.abort('client-closed');
      });

      sseInit(res);
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      sseSend(res, 'started', {
        goal, devModel, revModel, champion: useChampion, competitionId,
        adaptive: adaptiveDecision ? {
          mode: adaptiveDecision.mode, zone: adaptiveDecision.zone, risk: adaptiveDecision.risk,
          executorName: adaptiveDecision.executorName, reviewerName: adaptiveDecision.reviewerName,
          reasons: adaptiveDecision.reasons, escalation: adaptiveDecision.escalation,
        } : null,
      });
      try {
        const isLocalEndpoint = (baseURL) => {
          const host = (String(baseURL || '').replace(/^https?:\/\//, '').split('/')[0] || '').toLowerCase();
          const bare = host.split(':')[0];
          return bare === 'localhost' || bare === '127.0.0.1' || bare === '0.0.0.0' || bare === '::1';
        };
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
            reasoningEffort: m.reasoningEffort,
            language: requestLanguage || undefined,
            workspace: createWorkspaceGuard(WORKSPACE),
            dataDir: DATA_DIR,
            maxOutputChars: 8000,
          };
        };

        if (adaptiveDecision?.mode === 'single' && !useChampion) {
          const singleCfg = mkCfg(devModel);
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
          sseSend(res, 'final', {
            devFirst: { state: singleTask?.state, steps: singleTask?.stepIndex, result: singleText },
            revResult: { state: 'SKIPPED', steps: 0, result: '' },
            devSecond: { state: 'SKIPPED', steps: 0, result: '' },
            finalReport: singleText,
            verdict: '',
            remediationExecutor: 'none',
            emptyShellPass: false,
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
            devFeedback: competitionFeedback(comp, { role: 'developer' }),
            revFeedback: competitionFeedback(comp, { role: 'reviewer' }),
          };
          sseSend(res, 'champion', {
            competitionId, initialStars: comp.initialStars,
            dev: comp.dev.stars, rev: comp.rev.stars,
          });
        }

        const remediateExecutor = body.remediateExecutor === 'reviewer' ? 'reviewer' : 'developer';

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
          signal: dualController.signal,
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
          remediationExecutor: r.remediationExecutor,
          emptyShellPass: r.emptyShellPass === true,
          usage: summarizeDualUsage(r),
          costRecord: buildRunCostRecord(r, {
            devIsLocal: isLocalEndpoint(mkCfg(devModel).model?.baseURL),
            reviewerIsLocal: isLocalEndpoint(mkCfg(revModel).model?.baseURL),
            remediationExecutor: r.remediationExecutor,
          }),
          revDelta: r.revDelta,
          _diag: r._diag || null,
          protocol: r.protocol || '3.31-v3',
        });
        if (dualSess) { try { dualSess.events.append('message', { message: { role: 'assistant', content: String(r.finalReport || '') } }); } catch { /* 持久化失败不阻断 */ } }
        sseSend(res, 'done', { ok: true });
        }
      } catch (e) {
        sseSend(res, 'error', { message: e.message });
      } finally {
        dualFinished = true;
        runningTasks.delete(dualTaskKey);
        clearInterval(heartbeat);
        res.end();
      }
      return;
    }

    if (pathname === '/api/sessions' && req.method === 'GET') {
      const list = store.list ? store.list() : [];
      json(res, 200, { sessions: list });
      return;
    }

    if (pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readBody(req);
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

    if (pathname === '/api/env' && req.method === 'GET') {
      json(res, 200, {
        node: process.version,
        os: process.platform,
        arch: process.arch,
        dataDir: DATA_DIR,
        workspace: WORKSPACE,
        version: APP_VERSION,
      });
      return;
    }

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

    if (pathname === '/api/session-doc' && req.method === 'PUT') {
      const body = await readBody(req);
      const text = typeof body?.text === 'string' ? body.text : '';
      const file = path.join(WORKSPACE, 'AGENTS.md');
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

    if (pathname === '/api/config/import' && req.method === 'POST') {
      const body = await readBody(req);
      const data = body?.data;
      if (!data || typeof data !== 'object' || !Array.isArray(data.models)) {
        json(res, 400, { error: 'invalid config: models array required' });
        return;
      }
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
          byName.set(m.name, { ...byName.get(m.name), ...m, apiKey: byName.get(m.name).apiKey || m.apiKey || '' });
          updated++;
        } else {
          cfg.models.push(m);
          byName.set(m.name, m);
          added++;
        }
      }
      if (data.activeModel && byName.has(data.activeModel)) cfg.activeModel = data.activeModel;
      if (Number.isInteger(data.maxSteps) && data.maxSteps >= 1 && data.maxSteps <= 200) cfg.maxSteps = data.maxSteps;
      if (data.language === 'zh' || data.language === 'en') cfg.language = data.language;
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

    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/status') && req.method === 'GET') {
      const parts = pathname.split('/').filter(Boolean);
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
        json(res, 200, { ...snap, stepBudget: config.maxSteps || 20 });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
      return;
    }

    if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/export') && req.method === 'GET') {
      const id = pathname.slice('/api/sessions/'.length, -'/export'.length);
      if (!id) { json(res, 400, { error: 'session id required' }); return; }
      try {
        const opened = store.open(id);
        if (!opened) { json(res, 404, { error: 'session not found' }); return; }
        const messages = opened.messages.map((m) => ({
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          ...(m.intent ? { intent: m.intent } : {}),
          ...(m._source ? { source: m._source } : {}),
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

    if (pathname.startsWith('/api/sessions/') && pathname !== '/api/sessions/attachments' && req.method === 'GET') {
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
        const msgs = opened.messages.map((m) => ({
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          ...(m.intent ? { intent: m.intent } : {}),
          ...(m._source ? { source: m._source } : {}),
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

    if (pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
      const id = pathname.split('/').pop();
      sessions.delete(id);
      json(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const rawBy = (sel) => (Array.isArray(cfg.models) ? cfg.models.find((m) => m?.name === sel || m?.modelId === sel || m?.model === sel) : null);
      const models = listConfiguredModels(cfg).map((m) => ({
        ...m,
        hasKey: Boolean(rawBy(m.name)?.apiKey || (m.name === 'default' ? cfg.apiKey : '')),
      }));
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

    if (pathname === '/api/config' && req.method === 'PUT') {
      const body = await readBody(req);
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      const models = listConfiguredModels(cfg);
      let modelChanged = false;

      if (body.activeModel != null) {
        if (!models.some((m) => m.name === body.activeModel)) {
          json(res, 400, { error: `model not configured: ${body.activeModel}` });
          return;
        }
        if (cfg.activeModel !== body.activeModel) { cfg.activeModel = body.activeModel; modelChanged = true; }
      }

      if (body.maxSteps != null) {
        const n = Number(body.maxSteps);
        if (!Number.isInteger(n) || n < 1 || n > 200) {
          json(res, 400, { error: 'maxSteps must be an integer in [1, 200]' });
          return;
        }
        cfg.maxSteps = n;
      }

      if (body.language != null) {
        if (body.language !== 'zh' && body.language !== 'en') {
          json(res, 400, { error: 'language must be "zh" or "en"' });
          return;
        }
        cfg.language = body.language;
      }

      if (body.persona != null) {
        const p = String(body.persona);
        if (p.length > 4000) {
          json(res, 400, { error: 'persona must be within 4000 characters' });
          return;
        }
        cfg.persona = p;
      }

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
      const activeName = cfg.activeModel || models[0]?.name || '';
      config = resolveModelConfig({ cliName: activeName || undefined });
      if (modelChanged) syncModelHealthMonitor();
      json(res, 200, { ok: true, activeModel: cfg.activeModel, maxSteps: cfg.maxSteps, language: cfg.language });
      return;
    }

    if (pathname === '/api/config/save-model' && req.method === 'POST') {
      const body = await readBody(req);
      const { model, idx } = body;
      if (!model?.name || !model?.baseURL || !model?.modelId) {
        json(res, 400, { error: 'name, baseURL, modelId required' });
        return;
      }
      const cfg = JSON.parse(fs.readFileSync(HP.configFile, 'utf8') || '{}');
      if (!Array.isArray(cfg.models)) cfg.models = [];
      if (typeof idx === 'number' && idx >= 0 && idx < cfg.models.length) {
        if (!model.apiKey) model.apiKey = cfg.models[idx].apiKey || '';
        cfg.models[idx] = model;
      } else {
        cfg.models.push(model);
      }
      const ws = WORKSPACE || HP.configFile;
      for (const m of cfg.models) {
        if (m.apiKey && !m.apiKey.startsWith('enc:')) {
          m.apiKey = encryptApiKey(m.apiKey, ws);
          m.credentialWorkspace = ws;
        }
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      config = resolveModelConfig({});
      syncModelHealthMonitor();
      json(res, 200, { ok: true });
      return;
    }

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
      if (cfg.activeModel === body.name) {
        cfg.activeModel = cfg.models[0]?.name || '';
      }
      fs.writeFileSync(HP.configFile, JSON.stringify(cfg, null, 2));
      config = resolveModelConfig({});
      syncModelHealthMonitor();
      json(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/model-status' && req.method === 'GET') {
      const snap = healthMonitor?.snapshot() ?? { state: 'UNCONFIGURED' };
      json(res, 200, { ...snap, allMonitors: allMonitorsSnapshot() });
      return;
    }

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

    if (pathname === '/api/inject' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message } = body;
      if (!sessionId || !message) {
        json(res, 400, { error: 'sessionId and message required' });
        return;
      }
      const intent = classifyMessage(message);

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

      if (intent.kind === MessageKind.PAUSE) {
        const entry = runningTasks.get(sessionId);
        if (entry?.session) {
          entry.session.pauseRequested = true;
          broadcastModelEvent({ type: 'task.pausing', data: { sessionId, reason: 'user-pause' } });
          json(res, 200, { ok: true, action: 'pausing', intent });
        } else {
          json(res, 200, { ok: false, action: 'no-running-task', intent });
        }
        return;
      }

      let session = sessions.get(sessionId);
      if (!session) {
        try { session = store.open(sessionId); } catch { /* not found */ }
      }
      if (!session) {
        json(res, 404, { error: 'session not found' });
        return;
      }
      const userMsg = { role: 'user', content: message, intent };
      session.events.append('message', { message: userMsg });
      session.messages.push(userMsg);
      session.injectedSinceLastStep = true;
      broadcastModelEvent({ type: 'message.injected', data: { sessionId, message, intent } });
      json(res, 200, { ok: true, action: 'appended', injected: message, intent });
      return;
    }

    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const { sessionId, message, attachmentIds, inspect } = body;
      if (!message && (!attachmentIds || attachmentIds.length === 0)) {
        json(res, 400, { error: 'message or attachments required' });
        return;
      }

      sseInit(res);
      let heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      let sessionRef = null;

      try {
        const activeModelObj = (Array.isArray(config.models) &&
          config.models.find((m) => m.name === config.name)) || null;
        let session = sessions.get(sessionId);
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
              provider: activeModelObj?.provider || config.provider || 'openai',
              contextWindow: config.contextWindow,
              maxOutputTokens: config.maxOutputTokens,
            },
          });
          session.artifactDir = store.artifactDirOf(session.id);
          sessions.set(session.id, session);
        }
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

        const controller = new AbortController();
        runningTasks.set(session.id, { controller, session, startedAt: Date.now(), message });

        let attachments = [];
        if (Array.isArray(attachmentIds) && attachmentIds.length > 0) {
          const { events: allEvts } = session.events.readAll();
          const attMap = new Map();
          for (const ev of allEvts) {
            if (ev.type === 'attachment.add' && ev.data?.attachment) {
              if (ev.data.attachment.sessionId === session.id) {
                attMap.set(ev.data.attachment.id, ev.data.attachment);
              }
            }
          }
          for (const id of attachmentIds) {
            const att = attMap.get(id);
            if (att) {
              if (att.isImage && att.storedName && !att.base64) {
                const attachDir = path.join(DATA_DIR, 'sessions', session.id, 'attachments');
                const imgPath = path.join(attachDir, att.storedName);
                if (fs.existsSync(imgPath)) {
                  att.base64 = fs.readFileSync(imgPath).toString('base64');
                }
              }
              att.textContent = null;
              attachments.push(att);
            }
          }
        }

        const visionEnabled = !!(activeModelObj?.capabilities?.vision === true ||
          activeModelObj?.vision === true);
        const reasoningEffort = (activeModelObj?.capabilities?.reasoning === true &&
          activeModelObj?.reasoningEffort) ? activeModelObj.reasoningEffort : undefined;

        let goal = message || '';
        if (attachments.length > 0) {
          const parts = [];
          for (const att of attachments) {
            if (att.isImage) {
              parts.push(`[图片附件: ${att.filename} (${att.mime}, ${att.size} bytes) — 已通过视觉协议提供，请结合图片内容回答]`);
            } else {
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
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            apiKey: config.apiKey || '',
            workspace: createWorkspaceGuard(WORKSPACE),
            dataDir: DATA_DIR,
            persona: config.persona || '',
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
        if (sessionRef) runningTasks.delete(sessionRef.id);
        clearInterval(heartbeat);
        res.end();
      }
      return;
    }

    if (pathname === '/api/resume' && req.method === 'POST') {
      const body = await readBody(req);
      const sid = body.sessionId;
      if (!sid) { json(res, 400, { error: 'sessionId required' }); return; }

      let session = sessions.get(sid);
      if (!session) {
        try { session = store.open(sid); } catch { /* not found */ }
      }
      if (!session) { json(res, 404, { error: 'session not found' }); return; }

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

      const ctrl = new AbortController();
      runningTasks.set(sid, { controller: ctrl, session, task: pausedTask });

      (async () => {
        try {
          const cfg = resolveModelConfig({});
          const registry = createRegistry();
          if (!session.meta?.model) {
            session.meta = { model: { baseURL: cfg.baseURL, model: cfg.modelId || cfg.model, contextWindow: cfg.contextWindow, maxOutputTokens: cfg.maxOutputTokens } };
          }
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
            config: {
              maxSteps: cfg.maxSteps || 20,
              temperature: cfg.temperature ?? 0,
              maxOutputTokens: cfg.maxOutputTokens,
              contextWindow: cfg.contextWindow,
              timeoutMs: cfg.timeoutMs || 120000,
              workspace: createWorkspaceGuard(WORKSPACE),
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

    if (pathname === '/api/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const sid = body.sessionId;
      const entry = sid ? runningTasks.get(sid) : undefined;
      if (!entry) {
        json(res, 200, { ok: false, action: 'no-running-task', sessionId: sid ?? null });
        return;
      }
      entry.controller.abort('user-cancel');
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

    if (pathname === '/api/attachment' && req.method === 'POST') {
      try {
        const body = await readBodyRaw(req, 10 * 1024 * 1024);
        if (!body || !body.sessionId) {
          json(res, 400, { error: 'sessionId required' });
          return;
        }
        let sess = sessions.get(body.sessionId);
        let actualSessionId = body.sessionId;
        if (!sess && body.sessionId !== 'new') {
          sess = store.open(body.sessionId);
          if (!sess) {
            json(res, 400, { error: `session not found: ${body.sessionId}` });
            return;
          }
          sessions.set(body.sessionId, sess);
        } else if (!sess) {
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
        body.sessionId = actualSessionId;
        const fileId = crypto.randomUUID();
        const filename = sanitizeFilename(body.filename || 'attachment');
        const mime = String(body.mime || 'application/octet-stream');
        const base64 = body.data || '';
        if (!base64) { json(res, 400, { error: 'file data required' }); return; }

        const buf = Buffer.from(base64, 'base64');
        const MAX_FILE = 10 * 1024 * 1024;
        if (buf.length > MAX_FILE) { json(res, 413, { error: 'file too large (max 10MB)' }); return; }

        const magic = detectImageMagic(buf);
        const declaredImage = isImageMime(mime) || /\.(png|jpe?g|webp|gif)$/i.test(filename);
        let isImage = false;
        if (declaredImage) {
          if (!magic) {
            json(res, 415, { error: 'MIME type does not match actual file content (magic bytes mismatch)' });
            return;
          }
          isImage = true;
        }

        const attachDir = path.join(DATA_DIR, 'sessions', body.sessionId, 'attachments');
        fs.mkdirSync(attachDir, { recursive: true });
        const storedName = `${fileId}_${filename}`;
        const storedPath = path.join(attachDir, storedName);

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
          dedup = true;
        } else {
          try {
            fs.writeFileSync(storedPath, buf);
          } catch (wErr) {
            json(res, 500, { error: `failed to store attachment: ${wErr.message}` });
            return;
          }
        }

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

    if (pathname.startsWith('/api/attachment/') && req.method === 'GET') {
      try {
        const id = decodeURIComponent(pathname.slice('/api/attachment/'.length));
        if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) {
          json(res, 400, { error: 'invalid attachment id' });
          return;
        }
        const query = url.searchParams.get('session');
        if (!query) { json(res, 400, { error: 'session param required' }); return; }
        const sess = sessions.get(query) || store.open(query);
        if (!sess) { json(res, 404, { error: 'session not found' }); return; }
        const { events: allEvts } = sess.events.readAll();
        let found = null;
        for (const ev of allEvts) {
          if (ev.type === 'attachment.add' && ev.data?.attachment?.id === id) {
            found = ev.data.attachment;
            break;
          }
        }
        if (!found) { json(res, 404, { error: 'attachment not found in this session' }); return; }
        const storedName = found.storedName;
        if (!storedName || storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
          json(res, 400, { error: 'invalid stored name' }); return;
        }
        const attachDir = path.join(DATA_DIR, 'sessions', query, 'attachments');
        const filePath = path.join(attachDir, storedName);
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

    if (pathname === '/api/sessions/attachments' && req.method === 'GET') {
      try {
        const sid = url.searchParams.get('session');
        if (!sid) { json(res, 400, { error: 'session required' }); return; }
        const sess = store.open(sid);
        if (!sess) { json(res, 404, { error: 'session not found' }); return; }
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

    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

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

function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/[/\\]/g, '_')
    .replace(/\.\./g, '_')
    .trim()
    .slice(0, 255) || 'attachment';
}

function isImageMime(mime) {
  return /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(mime || ''));
}

function detectImageMagic(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return { mime: 'image/png' };
  }
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return { mime: 'image/jpeg' };
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { mime: 'image/gif' };
  }
  if (buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return { mime: 'image/webp' };
  }
  return null;
}

const sseClients = new Set();

function broadcastModelEvent(evt) {
  for (const res of sseClients) {
    try {
      sseSend(res, evt.type, evt.data);
    } catch { /* 客户端已断开 */ }
  }
}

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
    if (evt.type === 'model.recovered') {
      autoResumeWaitingTasks();
    }
  });
}
syncModelHealthMonitor();

async function autoResumeWaitingTasks() {
  const list = store.list(100);
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    if (!session) continue;
    const task = session.lastTask;
    if (!task) continue;
    if (task.state !== 'WAITING') continue;
    if (task.stopReason?.startsWith('user-cancel')) continue;
    if (!task.stopReason?.startsWith('model_unavailable')) continue;
    try {
      const registry = createRegistry();
      await resumeTask({
        session, task, registry,
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
            dataDir: DATA_DIR,
            persona: config.persona || '',
          },
        onEvent: (e) => broadcastModelEvent(e),
      });
      broadcastModelEvent({ type: 'task.resumed', data: { taskId: task.id, sessionId: meta.id } });
    } catch (e) {
      broadcastModelEvent({ type: 'task.resume_failed', data: { taskId: task.id, error: e.message } });
    }
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Feather GUI: http://${HOST}:${PORT}`);
  console.log(`  model: ${config.model} @ ${config.baseURL}`);
  console.log(`  workspace: ${WORKSPACE}`);
  if (WORKSPACE_IS_PRODUCT_ROOT) {
    console.log('  ⚠ WARNING: workspace 指向产品源码根目录 —— Agent 的写入会直接修改灵羽自身源码。');
    console.log('            推荐用 --workspace <目录> 或 FEATHER_WORKSPACE 指定一个独立工作目录。');
  }
  console.log(`  data: ${DATA_DIR}`);
  if (healthMonitor) {
    console.log(`  model health: ${healthMonitor.state}`);
  }
  startupRecoverWaitingTasks();
});

async function startupRecoverWaitingTasks() {
  const list = store.list(200);
  let recovered = 0;
  for (const meta of list) {
    let session;
    try { session = store.open(meta.id); } catch { continue; }
    if (!session) continue;
    const task = session.lastTask;
    if (!task || task.state !== 'WAITING') continue;
    if (!task.stopReason?.startsWith('model_unavailable')) continue;
    if (sessions.has(meta.id)) continue;
    sessions.set(meta.id, session);
    if (healthMonitor?.state === 'AVAILABLE' || config.baseURL === '') {
      try {
        const registry = createRegistry();
        await resumeTask({
          session, task, registry,
          config: {
            maxSteps: config.maxSteps || 20,
            temperature: config.temperature ?? 0,
            maxOutputTokens: config.maxOutputTokens,
            contextWindow: config.contextWindow,
            timeoutMs: config.timeoutMs || 120000,
            workspace: createWorkspaceGuard(WORKSPACE),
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

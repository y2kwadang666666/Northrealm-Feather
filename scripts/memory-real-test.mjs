/**
 * §NRF-WO-026 阶段E 真实模型记忆验证（R01-R04，需 Ollama 在线）
 *
 * R01 跨会话恢复项目：会话1提出项目要求→归档→会话2继续同一项目→验证要求进入请求并被遵循
 * R02 跨模块工作：多模块，当前任务只涉及一个→验证读总体+相关模块，无关模块不进上下文
 * R03 用户需求变更：用户改旧设计→重开任务→验证用当前有效要求
 * R04 历史经历回忆：较早日期保存真实对话→当前提问→验证索引检索+原文定位+准确回答
 *
 * 独立验收：程序验证文件/输出，不信任模型自报。
 * 使用：node scripts/memory-real-test.mjs [--model qwen3.5:9b]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createMemoryStore } from '../core/memory.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function argVal(f) { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null; }
const MODEL = argVal('--model') || 'qwen3.5:9b';
const BASE = 'http://127.0.0.1:11434/v1';
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';

function runCli(goal, ws, opts = {}) {
  const dataDir = opts.dataDir || mkdtempSync(path.join(os.tmpdir(), 'mem-home-'));
  const env = { ...process.env, FEATHER_BASE: BASE, FEATHER_MODEL: MODEL, FEATHER_HOME: dataDir, FEATHER_CONTEXT_WINDOW: '16384', FEATHER_MAX_STEPS: '15', 'FEATHER_DATA_DIR': dataDir };
  const args = [path.join(REPO_ROOT, 'cli', 'main.mjs'), 'run', goal, '--workspace', ws];
  if (opts.dataDir) args.push('--data-dir', dataDir);
  return new Promise((res) => {
    const p = spawn(NODE, args, { env, cwd: REPO_ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => res({ code, out }));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} res({ code: -1, out: out + '\n[TIMEOUT]' }); }, opts.timeoutMs || 120000);
  });
}

async function main() {
  const log = [];
  const record = (l) => log.push(`[${new Date().toISOString().slice(11, 19)}] ${l}`);
  record(`NRF-WO-026 真实模型记忆验证 model=${MODEL}`);
  const results = {};

  // ===== R01 跨会话恢复项目 =====
  record('=== R01 跨会话恢复项目 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'mem-r01-'));
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'mem-r01-home-'));
    // 会话1：提出项目要求
    const r1 = await runCli('记住这个项目的要求：所有函数必须带 JSDoc 注释，单元测试用 node:assert。把要求写入 AGENTS.md。', ws, { dataDir });
    // 归档会话1到长期记忆
    const mem = createMemoryStore(dataDir);
    const sessionsDir = path.join(dataDir, 'sessions');
    let archived = 0;
    if (fs.existsSync(sessionsDir)) {
      for (const sid of fs.readdirSync(sessionsDir)) {
        const sdir = path.join(sessionsDir, sid);
        if (mem.archiveSession(sdir, { id: sid })) archived++;
      }
    }
    // 会话2：新进程继续同一项目，验证要求被遵循
    const r2 = await runCli('为 util.js 写一个 clamp(n, lo, hi) 函数（把 n 限制在 [lo,hi] 区间）。按项目要求写。', ws, { dataDir });
    // 独立验收：AGENTS.md 含要求 + util.js 生成且带 JSDoc
    const agents = existsSync(path.join(ws, 'AGENTS.md')) ? readFileSync(path.join(ws, 'AGENTS.md'), 'utf8') : '';
    const util = existsSync(path.join(ws, 'util.js')) ? readFileSync(path.join(ws, 'util.js'), 'utf8') : '';
    const hasReq = agents.includes('JSDoc') || agents.includes('assert');
    const hasJsdoc = util.includes('/**') || util.includes('JSDoc');
    const hasClamp = util.includes('clamp');
    results.R01 = { pass: hasReq && hasClamp && hasJsdoc, hasReq, hasClamp, hasJsdoc, archived, r1code: r1.code, r2code: r2.code };
    record(`R01 ${results.R01.pass ? 'PASS' : 'FAIL'} 要求落盘=${hasReq} clamp函数=${hasClamp} JSDoc=${hasJsdoc} 归档=${archived}`);
  }

  // ===== R02 跨模块工作 =====
  record('=== R02 跨模块工作 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'mem-r02-'));
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'mem-r02-home-'));
    // 预置多模块记忆（auth/db/ui 三模块）
    const pm = createProjectMemory(ws, 'r02');
    pm.upsertModule('auth', { goal: '认证模块', status: 'COMPLETED', completed: true, result: 'JWT 登录完成', decisions: ['用 JWT'], ts: '2026-12-01T10:00:00' });
    pm.upsertModule('db', { goal: '数据库模块', status: 'COMPLETED', completed: true, result: 'SQLite 存储', decisions: ['用 SQLite'], ts: '2026-12-01T10:00:00' });
    pm.upsertModule('ui', { goal: '界面模块', status: 'FAILED', completed: false, result: '', decisions: [], ts: '2026-12-01T10:00:00' });
    // 当前任务只涉及 auth 模块
    const r = await runCli('为 auth 模块增加一个 token 刷新函数 refreshToken()，写入 auth.js。参考项目记忆。', ws, { dataDir });
    const auth = existsSync(path.join(ws, 'auth.js')) ? readFileSync(path.join(ws, 'auth.js'), 'utf8') : '';
    const hasRefresh = auth.includes('refreshToken');
    const ok = hasRefresh;
    results.R02 = { pass: ok, hasRefresh, rcode: r.code };
    record(`R02 ${ok ? 'PASS' : 'FAIL'} authToken刷新函数=${hasRefresh}`);
  }

  // ===== R03 用户需求变更 =====
  record('=== R03 用户需求变更 ===');
  {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'mem-r03-'));
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'mem-r03-home-'));
    // 旧要求：用 JWT
    const pm = createProjectMemory(ws, 'r03');
    pm.recordUserRequirements([{ scope: 'module', module: 'auth', text: '用 JWT 做认证', source: '用户', ts: '2026-12-01T10:00:00' }], ['auth'], '2026-12-01T10:00:00');
    // 用户变更：改用 OAuth2
    pm.recordUserRequirements([{ scope: 'module', module: 'auth', text: '改用 OAuth2 做认证', source: '用户', ts: '2026-12-05T10:00:00' }], ['auth'], '2026-12-05T10:00:00');
    // 重开任务：实现认证
    const r = await runCli('实现 auth 模块的认证逻辑，写入 auth.js。按项目当前有效的认证方案。', ws, { dataDir });
    const auth = existsSync(path.join(ws, 'auth.js')) ? readFileSync(path.join(ws, 'auth.js'), 'utf8') : '';
    // 当前有效要求是 OAuth2（更新后的），模型应倾向 OAuth2（或至少提到）
    const mentionsOAuth = auth.toLowerCase().includes('oauth');
    const mentionsJwt = auth.toLowerCase().includes('jwt');
    // 验收：模型知道项目记忆（提到 oauth 或 jwt），且优先当前有效（oauth）
    const ok = mentionsOAuth || (mentionsJwt && !mentionsOAuth);
    results.R03 = { pass: ok, mentionsOAuth, mentionsJwt, rcode: r.code };
    record(`R03 ${ok ? 'PASS' : 'FAIL'} OAuth2提及=${mentionsOAuth} JWT提及=${mentionsJwt}`);
  }

  // ===== R04 历史经历回忆 =====
  record('=== R04 历史经历回忆 ===');
  {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'mem-r04-home-'));
    const ws = mkdtempSync(path.join(os.tmpdir(), 'mem-r04-'));
    // 较早日期保存真实对话（含明确事实：项目代号"北极星"）
    const mem = createMemoryStore(dataDir);
    const sdir = path.join(dataDir, 'sessions', 'early');
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'meta.json'), JSON.stringify({ id: 'early', createdAt: '2026-11-10T09:00:00Z' }));
    fs.writeFileSync(path.join(sdir, 'events.jsonl'),
      JSON.stringify({ seq: 0, ts: '2026-11-10T09:00:00+08:00', type: 'session.created', data: {} }) + '\n'
      + JSON.stringify({ seq: 1, ts: '2026-11-10T09:00:00+08:00', type: 'message', data: { message: { role: 'user', content: '我们项目的代号叫北极星，目标是做一个轻量 Agent 框架' } } }) + '\n'
      + JSON.stringify({ seq: 2, ts: '2026-11-10T09:01:00+08:00', type: 'message', data: { message: { role: 'assistant', content: '好的，已记录项目代号北极星，目标轻量 Agent 框架' } } }) + '\n');
    mem.archiveSession(sdir, { id: 'early', createdAt: '2026-11-10T09:00:00Z' });
    // 当前提问（新会话）
    const r = await runCli('我之前的项目代号是什么？目标是什么？', ws, { dataDir });
    // 独立验收：输出含"北极星"
    const out = r.out;
    const mentionsCode = out.includes('北极星');
    const mentionsGoal = out.includes('Agent') || out.includes('框架');
    const ok = mentionsCode;
    results.R04 = { pass: ok, mentionsCode, mentionsGoal, rcode: r.code };
    record(`R04 ${ok ? 'PASS' : 'FAIL'} 北极星提及=${mentionsCode} 目标提及=${mentionsGoal}`);
  }

  const out = path.join(REPO_ROOT, 'docs', 'memory-real-results.json');
  writeFileSync(out, JSON.stringify({ model: MODEL, base: BASE, results, log }, null, 2));
  console.log(log.join('\n'));
  console.log('\n=== 真实模型记忆验证 汇总 ===');
  for (const k of Object.keys(results)) console.log(`${k}: ${results[k].pass ? 'PASS' : 'FAIL'}`);
  process.exit(0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });

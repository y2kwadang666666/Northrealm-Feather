/**
 * §NRF-WO-027 §19 五年模拟记忆性能基准（纯 CPU / 文件系统检索，不依赖模型）
 *
 * 构造 1月 / 1年 / 5年（可选10年）明确标记的模拟历史，测量：
 *  - 全局索引读取、月度索引搜索、原文回退、精确对话定位 耗时
 *  - 磁盘占用 / 索引占用 / 每会话开销
 *  - RSS / heapUsed
 *  - 召回候选受预算约束（验证"历史总量增长，单次召回大小受控"）
 *
 * 重点：随历史总量增长，单次检索耗时与进入模型的记忆大小受控（§19 核心）。
 * 全部为临时测试数据，跑完即删。
 *
 * 使用：node scripts/memory-five-year-bench.mjs [--years 5]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { createMemoryStore } from '../core/memory.mjs';

const YEARS = Number((process.argv.find((a, i) => process.argv[i - 1] === '--years') || '5'));

function makeSessionDir(dataDir, id, dateISO, seed) {
  const dir = path.join(dataDir, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, createdAt: dateISO, workspace: '/proj-' + (seed % 50), model: { model: 'sim' } }));
  const lines = [JSON.stringify({ seq: 0, ts: dateISO, type: 'session.created', data: {} })];
  const body = [
    '项目代号 Zebra-' + seed + ' 在 ' + dateISO.slice(0, 10) + ' 确定，登录方案 OAuth2，需求编号 REQ-' + seed + '。',
    '明白，Zebra-' + seed + ' 采用 OAuth2 + JWT，数据库 PostgreSQL，记录在案。',
    '补充：性能目标 QPS ' + (100 + (seed % 900)) + '，P99 延迟预算 ' + (seed % 50) + 'ms。',
  ];
  body.forEach((c, i) => {
    lines.push(JSON.stringify({ seq: i + 1, ts: dateISO, type: 'message', data: { message: { role: i % 2 ? 'assistant' : 'user', content: c, ts: dateISO } } }));
  });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n') + '\n');
}

function diskSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else total += st.size;
    }
  };
  walk(dir);
  return total;
}
const MB = (n) => (n / 1024 / 1024).toFixed(2);

function bench(label, fn) {
  const t0 = performance.now();
  const r = fn();
  return { label, ms: performance.now() - t0, r };
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-5y-'));
const mem = createMemoryStore(dataDir);

const months = YEARS * 12;
let seed = 0;
const start = new Date();
start.setMonth(start.getMonth() - months);
for (let mi = 0; mi < months; mi++) {
  const d = new Date(start.getFullYear(), start.getMonth() + mi, 1);
  const ymd = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  for (let k = 0; k < 8; k++) {
    const day = String(1 + (k % 28)).padStart(2, '0');
    const iso = ymd + '-' + day + 'T' + String(9 + k).padStart(2, '0') + ':00:00+08:00';
    makeSessionDir(dataDir, 's-' + seed, iso, seed);
    seed++;
  }
}
const totalSessions = seed;

const tArch0 = performance.now();
for (let i = 0; i < totalSessions; i++) {
  mem.archiveSession(path.join(dataDir, 'sessions', 's-' + i), { id: 's-' + i });
}
const archMs = performance.now() - tArch0;

const stats = mem.stats();
const memRootSize = diskSize(mem.root);
let idxSize = 0;
const walkIdx = (d) => {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkIdx(p);
    else if (f === 'INDEX.md') idxSize += st.size;
  }
};
walkIdx(mem.root);

const tGlobal = bench('globalIndex', () => mem.readGlobalIndex().length);
const tMonth = bench('monthSearch', () => mem.search('Zebra-100', { limit: 5 }));
const tRaw = bench('rawFallback', () => mem.search('QPS', { limit: 5 }));
const targetDay = mem.search('Zebra-100', { limit: 1 })[0];
let tLocate = { ms: 0 };
if (targetDay) {
  const parts = String(targetDay.date).split('-');
  const y = Number(parts[0]);
  const m = parts[1];
  const ymd8 = parts[0] + parts[1] + parts[2];
  tLocate = bench('locate', () => {
    const orig = mem.readConversation(y, m, ymd8, targetDay.session);
    return mem.locateInDay(orig, 'OAuth2').length;
  });
}
const tRecall = bench('recall', () => mem.recallCandidates({ query: 'OAuth2 登录 项目代号', budgetTokens: 500 }));

const memAfter = process.memoryUsage();
const out = {
  config: { years: YEARS, months: months, totalSessions: totalSessions },
  archive: { totalMs: Math.round(archMs), perSessionMs: Number((archMs / totalSessions).toFixed(2)) },
  stats: stats,
  disk: { memoryMB: MB(memRootSize), indexMB: MB(idxSize), perSessionKB: Number((memRootSize / totalSessions / 1024).toFixed(1)) },
  timing_ms: {
    globalIndex: Number(tGlobal.ms.toFixed(1)),
    monthSearch: Number(tMonth.ms.toFixed(1)),
    rawFallback: Number(tRaw.ms.toFixed(1)),
    locate: Number(tLocate.ms.toFixed(1)),
    recall: Number(tRecall.ms.toFixed(1)),
  },
  recall: { found: tRecall.r.found, hits: tRecall.r.hits, textChars: tRecall.r.text.length, tokens: tRecall.r.tokens },
  memory: { rssMB: MB(memAfter.rss), heapUsedMB: MB(memAfter.heapUsed) },
};
console.log(JSON.stringify(out, null, 2));
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }

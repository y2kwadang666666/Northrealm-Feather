/**
 * R6-P0 审计 — 六项不变量（不调模型，纯静态+已有证据核对）
 * 1) Developer 工具完整性 / Reviewer 只读性（含 handler 可执行性，不只看 schema）
 * 2) allowPriorWrites 语义反例预判
 * 3) 统计口径核对（maxSteps vs 实际步数 / 请求数）
 * 4) 游戏状态与项目记忆隔离
 */
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const out = { checks: [] };
const chk = (id, name, pass, detail) => {
  out.checks.push({ id, name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ── 1) 复现 buildRegistry 的两条路径（与 core/task.mjs 同构）──
function build(whiteSet) {
  const full = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ROOT, '.workbuddy/r6-art') });
  registerFsTools(full);
  registerTerminalTools(full);
  registerDocumentTools(full);
  registerDocumentCreateTools(full);
  if (!whiteSet) return full;
  const o = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(ROOT, '.workbuddy/r6-art') });
  for (const d of full.list()) {
    if (whiteSet.has(d.name)) o.register({ ...d });
  }
  return o;
}

const dev = build(null);
const revWhite = new Set(['read_file', 'list_directory', 'search_files', 'search_content']);
const rev = build(revWhite);

const devNames = dev.list().map((t) => t.name);
const revNames = rev.list().map((t) => t.name);
const WRITE_TOOLS = ['write_file', 'edit_file', 'delete_file', 'execute_command'];

chk('P0.1a', 'Developer 拥有写入/执行工具', WRITE_TOOLS.every((n) => devNames.includes(n)),
  `dev=${devNames.length} 个，含 ${WRITE_TOOLS.filter((n) => devNames.includes(n)).join(',')}`);
chk('P0.1b', 'Reviewer 不含任何写入/执行工具', WRITE_TOOLS.every((n) => !revNames.includes(n)),
  `rev=${revNames.length} 个：${revNames.join(',')}`);
chk('P0.1c', 'Reviewer 工具全部可执行（handler 为函数）',
  rev.list().every((t) => typeof t.handler === 'function'),
  `检查 ${rev.list().length} 个`);
chk('P0.1d', 'Developer 工具全部可执行（handler 为函数）',
  dev.list().every((t) => typeof t.handler === 'function'), `检查 ${dev.list().length} 个`);
chk('P0.1e', 'Reviewer 具备监督调查所需只读能力',
  ['read_file', 'list_directory', 'search_files'].every((n) => revNames.includes(n)),
  revNames.join(','));

out.devTools = devNames;
out.revTools = revNames;

// ── 3) 统计口径：核对 R5 A/B/C 组的 maxSteps 与真实步数/请求数 ──
const p1 = path.join(ROOT, '.workbuddy/r5-p1/p1-result.json');
if (fs.existsSync(p1)) {
  const d = JSON.parse(fs.readFileSync(p1, 'utf8'));
  const declared = d.budget?.maxSteps;
  for (const g of ['A', 'B', 'C']) {
    const x = d.groups?.[g];
    if (!x) continue;
    const steps = x.steps;
    const requests = x.usage?.requests;
    const stepLogLen = (x.stepLog || []).length;
    out[`group_${g}`] = { declaredMaxSteps: declared, steps, requests, stepLogLen };
    chk(`P0.3${g}`, `组 ${g} 口径一致（steps == 请求数 == stepLog 条数）`,
      steps === requests && steps === stepLogLen,
      `maxSteps=${declared} steps=${steps} requests=${requests} stepLog=${stepLogLen}`);
  }
  // maxSteps 是"每轮上限"，动态预算可扩展；步数超过声明值需能解释
  const a = d.groups?.A;
  if (a && a.steps > declared) {
    out.budgetExtensionVisible = (a.stepLog || []).some((s) => s.step > declared);
    chk('P0.3x', 'A 组超过声明 maxSteps 有逐步证据（动态预算扩展可见）',
      out.budgetExtensionVisible, `steps=${a.steps} > maxSteps=${declared}`);
  }
} else {
  chk('P0.3', 'R5 隔离实验结果存在', false, 'missing r5-p1/p1-result.json');
}

// ── 2) allowPriorWrites 语义：静态审计 ──
const loopSrc = fs.readFileSync(path.join(ROOT, 'core/loop.mjs'), 'utf8');
const hasPriorWrite = loopSrc.includes('allowPriorWrites');
const priorWriteCountsAsDone = /hasRealWrite \|\| priorWrite/.test(loopSrc);
out.priorWriteAudit = { hasPriorWrite, priorWriteCountsAsDone };
chk('P0.2a', 'allowPriorWrites 存在（Developer 连续性所需）', hasPriorWrite, '');
chk('P0.2b', '⚠ 首轮写入即视为第二轮完成证据（语义风险）', priorWriteCountsAsDone,
  priorWriteCountsAsDone
    ? 'priorWrite 与 hasRealWrite 同权 → 未修复也会 COMPLETED，需 R6 区分'
    : '已区分');

// ── 4) 游戏状态与项目记忆隔离 ──
const taskSrc = fs.readFileSync(path.join(ROOT, 'core/task.mjs'), 'utf8');
chk('P0.4a', 'champion 文本仅作为 goal 前置，不写入 session 项目记忆',
  taskSrc.includes('withChampion') && !/champion[\s\S]{0,200}recordTaskMemory/.test(taskSrc),
  'withChampion 只拼 goal');
const compSrc = fs.readFileSync(path.join(ROOT, 'core/competition.mjs'), 'utf8');
chk('P0.4b', '账本与项目记忆文件分离（competition/ 子目录）',
  compSrc.includes("'competition'") && !compSrc.includes('AGENTS.md'), '');
chk('P0.4c', '已存在比赛不会被重新初始化（不覆盖真实比分）',
  compSrc.includes('if (fs.existsSync(file)) return loadCompetition'), '');

const pass = out.checks.filter((c) => c.pass).length;
console.log(`\n=== ${pass}/${out.checks.length} PASS ===`);
fs.writeFileSync(path.join(ROOT, '.workbuddy/r6-p0-audit.json'), JSON.stringify(out, null, 2));

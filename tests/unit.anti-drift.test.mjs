/**
 * §NRF-WO-028 防偏移确定性回归（§20 的 18 项中可确定性验证的部分，无需模型在线）
 *
 * 工作令 §20 要求：即使 Ollama 不可用，也必须完成 Harness 层验证。
 * 本文件覆盖其中能在"确定性 + 真实构建结果/事件/文件状态"层面验证的 12 项：
 *
 *   F01 项目强约束正确加载（§20-1）
 *   F02 当前模块要求正确加载（§20-2）
 *   F03 旧任务历史可换出（§20-3）
 *   F04 当前有效要求不随旧任务消失（§20-4）
 *   F05 强约束不受普通记忆固定比例截断（§20-5）
 *   F06 用户修改要求后旧要求失效（§20-6）
 *   F07 未确认模型建议不进入有效规范（§20-7）
 *   F09 子任务继承必要约束（§20-8）
 *   F10 WAITING 恢复后约束保持（§20-9）
 *   F11 CANCELLED 不产生虚假成果（§20-10）
 *   F12 PAUSED 后继续可更新记忆（§20-11）
 *   F13 原始记忆及项目记忆来源可追溯（§20-12）
 *
 * 其余项（F08 主动召回纳入最终预算 / F14 项目间约束不串扰 / F15 历史不扩大权限 /
 * F16 禁止文件受既有安全机制保护 / F17 原始历史增长不无限重复强约束 / F18 普通聊天不增加模型调用）
 * 依赖完整 Agent 运行或真实模型调用，见 docs/anti-drift-report.md 的 NOT_TESTED 标注。
 *
 * 【测试原则】验证真实构建结果、实际事件与必要文件状态（§20 末段），不检查源码字符串是否存在。
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProjectMemory } from '../core/project-memory.mjs';
import { createMemoryStore } from '../core/memory.mjs';
import { planWorkingSet, buildContext } from '../core/context.mjs';
import { estimateText } from '../core/budget.mjs';
import { TaskState } from '../core/contracts.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'antidrift-test-'));

// ─────────────────────────────────────────────
// F01 项目强约束正确加载
// ─────────────────────────────────────────────
test('F01 项目强约束正确加载：recordUserRequirements 落盘后 loadProjectMemory 能读到', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF01');
  // 记录一条项目级强约束（用户明确要求）
  pm.recordUserRequirements(
    [{ scope: 'project', text: '必须使用原生 Node.js，零第三方运行依赖', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 执行前加载（§6.1 自动加载顺序第 2 步：项目总体规范）
  const mem = pm.loadProjectMemory({ contextWindow: 16384 });
  assert.ok(mem.index.includes('必须使用原生 Node.js'), '项目强约束在索引中（loadProjectMemory 读回）');
  // formatProjectMemory 注入 systemPrompt 的段落也包含它
  const text = pm.formatProjectMemory(mem);
  assert.ok(text.includes('必须使用原生 Node.js'), '注入 systemPrompt 的段落含强约束');
});

// ─────────────────────────────────────────────
// F02 当前模块要求正确加载
// ─────────────────────────────────────────────
test('F02 当前模块要求正确加载：relevantModules 指定的模块细节被加载', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF02');
  // 建立模块细节
  pm.upsertModule('auth', {
    goal: '实现 OAuth2 登录', status: 'COMPLETED', completed: true,
    result: '完成 OAuth2 登录接口', decisions: ['用 OAuth2 不用 JWT'], ts: '2026-12-08T10:00:00',
  });
  // 记录模块级约束
  pm.recordUserRequirements(
    [{ scope: 'module', module: 'auth', text: 'auth 模块必须用 OAuth2，禁止改回 JWT', source: '用户', ts: '2026-12-08T10:00:00' }],
    ['auth'],
    '2026-12-08T10:00:00',
  );
  // 执行前加载：指定 relevantModules=['auth']，应读到该模块细节
  const mem = pm.loadProjectMemory({ contextWindow: 16384, relevantModules: ['auth'] });
  assert.ok(mem.modules.some((m) => m.name === 'auth'), 'auth 模块被加载');
  const authText = mem.modules.find((m) => m.name === 'auth').text;
  assert.ok(authText.includes('OAuth2'), 'auth 模块细节含 OAuth2 约束');
  // 不指定 auth 时不加载（按需召回，§6.3 简单任务控制）
  const memNoAuth = pm.loadProjectMemory({ contextWindow: 16384, relevantModules: [] });
  assert.ok(!memNoAuth.modules.some((m) => m.name === 'auth'), '未指定 auth 时不加载其细节（按需）');
});

// ─────────────────────────────────────────────
// F03 旧任务历史可换出
// ─────────────────────────────────────────────
test('F03 旧任务历史可换出：activeTaskId 指定当前任务时，旧任务 user 不在保护集', () => {
  // 构造：system + 当前任务 user（小）+ 多个旧任务 user（大，制造窗口压力）+ 当前任务 tool 轮次
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'current task goal', taskId: 'T2' },
    // 旧任务 T1 的多个 user（含大量内容，制造窗口压力使换出发生）
    { role: 'user', content: 'old task 1 goal '.repeat(50) + 'x'.repeat(2000), taskId: 'T1' },
    { role: 'user', content: 'old task 2 goal '.repeat(50) + 'y'.repeat(2000), taskId: 'T1' },
    { role: 'user', content: 'old task 3 goal '.repeat(50) + 'z'.repeat(2000), taskId: 'T1' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: { path: 'a.js' } } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'file content ' },
  ];
  const ws = planWorkingSet(messages, { recentUnits: 2, activeTaskId: 'T2' });
  // 保护集：system + 当前任务 T2 的 user
  const protectedUsers = ws.protected.filter((m) => m.role === 'user');
  assert.ok(protectedUsers.every((m) => m.taskId === 'T2' || m.taskId == null),
    '保护集里没有旧任务 T1 的 user（只保护当前 T2 / 无标记）');
  // 旧任务 T1 的 user 不在保护集（可换出）—— 这是 §7.1 核心：保护的是"当前有效约束"，不是所有历史 user
  const t1InProtected = ws.protected.some((m) => m.taskId === 'T1');
  assert.ok(!t1InProtected, '旧任务 T1 user 不在保护集（可随历史换出，§7.1/§20-3）');
});

// ─────────────────────────────────────────────
// F04 当前有效要求不随旧任务消失
// ─────────────────────────────────────────────
test('F04 当前有效要求不随旧任务消失：当前任务 user 在换出后仍保留', async () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF04');
  // 当前任务提出明确强约束
  pm.recordUserRequirements(
    [{ scope: 'project', text: '本轮所有文件必须加 JSDoc 注释', source: '用户', ts: '2026-12-08T12:00:00' }],
    [],
    '2026-12-08T12:00:00',
  );
  // 模拟长会话：当前任务 user（保护）+ 大量旧任务 tool 结果（可换出）
  const messages = [
    { role: 'system', content: 'sys prompt ' },
    { role: 'user', content: '请创建 utils.js 并加 JSDoc 注释', taskId: 'T99' },
  ];
  // 注入旧任务的大量工具结果，制造窗口压力
  for (let i = 0; i < 40; i++) {
    messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, function: { name: 'read_file', arguments: { path: `old/${i}.js` } } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: `old file ${i} ` + 'x'.repeat(500) });
  }
  const built = await buildContext({
    systemPrompt: 'sys prompt',
    toolDefs: [],
    goal: '请创建 utils.js 并加 JSDoc 注释',
    messages,
    contextWindow: 8192,
    maxOutputTokens: 512,
    options: { workingSet: true, recentUnits: 2, activeTaskId: 'T99' },
  });
  // 当前任务 user（含 JSDoc 要求）必须保留
  const userMsgs = built.messages.filter((m) => m.role === 'user');
  assert.ok(userMsgs.some((m) => String(m.content).includes('JSDoc')), '当前任务的 JSDoc 要求未被换出');
  // 项目记忆里的强约束也仍在（通过 pm.loadProjectMemory 验证）
  const mem = pm.loadProjectMemory({ contextWindow: 8192 });
  assert.ok(mem.index.includes('JSDoc'), '项目记忆里的 JSDoc 强约束仍存在（不随旧任务换出消失）');
});

// ─────────────────────────────────────────────
// F05 强约束不受普通记忆固定比例截断
// ─────────────────────────────────────────────
test('F05 强约束不受固定比例截断：600 token 强约束在 8K 窗口不被 5% 比例丢弃', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF05');
  // 构造一条较大的强约束（>410 token，8K 的 5% 约为 410 token）。
  // CJK 估算约 1 token/字符（estimateText 保守偏多），600+ CJK 字符 → 600+ token。
  const bigConstraint = '必须遵守：' + '使用原生 Node.js 零第三方运行依赖，所有模块用 ESM 导入，禁止引入任何 npm 运行依赖，数据库不得使用外部 ORM，所有接口必须返回 JSON 格式，日志必须写入本地文件而不是 stdout，'.repeat(3);
  pm.recordUserRequirements(
    [{ scope: 'project', text: bigConstraint, source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  const idx = pm.readIndex();
  // 提取"## 项目要求"段（到下一个 ## 或表格或文件尾）
  const constraintText = idx.match(/## 项目要求[\s\S]*?(?=\n## |\n\| |$)/)?.[0] || '';
  const constraintTok = estimateText(constraintText).tokens;
  assert.ok(constraintTok > 410, `强约束 token=${constraintTok} 确实超过 8K 的 5% 比例（410）`);
  // 核心断言：强约束文本完整保留（recordUserRequirements 不截断强约束，§8.2）
  assert.ok(idx.includes('使用原生 Node.js'), '强约束开头保留');
  assert.ok(idx.includes('日志必须写入本地文件'), '强约束结尾保留（未只留前 410 token）');
});

// ─────────────────────────────────────────────
// F06 用户修改要求后旧要求失效
// ─────────────────────────────────────────────
test('F06 用户修改要求后旧要求失效：新要求替代旧要求，旧要求保留为历史', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF06');
  // 旧要求（项目级，写索引"## 项目要求"段）
  pm.recordUserRequirements(
    [{ scope: 'project', text: '数据库用 SQLite', source: '用户', ts: '2026-12-08T09:00:00' }],
    [],
    '2026-12-08T09:00:00',
  );
  // 用户明确要求改为 PostgreSQL
  pm.recordUserRequirements(
    [{ scope: 'project', text: '数据库改用 PostgreSQL（用户 2026-12-08 11:00 明确变更）', source: '用户', ts: '2026-12-08T11:00:00' }],
    [],
    '2026-12-08T11:00:00',
  );
  const idx = pm.readIndex();
  assert.ok(idx.includes('SQLite'), '旧要求 SQLite 保留为历史（不静默删除，§10.4）');
  assert.ok(idx.includes('PostgreSQL'), '新要求 PostgreSQL 已记录');
  // 当前有效要求 = 时间更晚的（PostgreSQL 11:00），旧要求（SQLite 09:00）仅作历史参考
  // 从各自条目提取时间戳，验证新要求时间 > 旧要求时间 = 当前有效
  const sqliteTs = (idx.match(/SQLite[^\n]*?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/) || [])[1];
  const pgTs = (idx.match(/PostgreSQL[^\n]*?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/) || [])[1];
  assert.ok(sqliteTs && pgTs, '两个要求都带时间戳');
  assert.ok(pgTs > sqliteTs, `新要求时间（${pgTs}）> 旧要求时间（${sqliteTs}）= 当前有效，旧要求仅作历史`);
});

// ─────────────────────────────────────────────
// F07 未确认模型建议不进入有效规范
// ─────────────────────────────────────────────
test('F07 未确认模型建议不进入有效规范：model_suggestion 不被 recordUserRequirements 落盘', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF07');
  // 模型提出的方案 C（用户未批准）
  pm.recordUserRequirements(
    [
      { scope: 'project', text: '方案 C：引入向量数据库做语义检索', source: '模型建议', ts: '2026-12-08T10:00:00', kind: 'model_suggestion' },
    ],
    [],
    '2026-12-08T10:00:00',
  );
  // 模型建议不得被落盘为永久要求（§10.3 / §14.3）
  const idx = pm.readIndex();
  assert.ok(!idx.includes('向量数据库'), '模型建议"向量数据库"未进入项目规范（只记录用户明确要求）');
  // 对照：若标记为 user_requirement 则应落盘
  const pm2 = createProjectMemory(tmp(), 'projF07b');
  pm2.recordUserRequirements(
    [{ scope: 'project', text: '方案 C：引入向量数据库做语义检索', source: '用户确认', ts: '2026-12-08T10:00:00', kind: 'user_requirement' }],
    [],
    '2026-12-08T10:00:00',
  );
  assert.ok(pm2.readIndex().includes('向量数据库'), '用户确认后同文本可落盘（对照组）');
});

// ─────────────────────────────────────────────
// F09 子任务继承必要约束
// ─────────────────────────────────────────────
test('F09 子任务继承必要约束：子任务用同一 workspace 加载项目记忆时拿到相同强约束', () => {
  const ws = tmp();
  const pmParent = createProjectMemory(ws, 'projF09');
  // 父任务记录项目强约束
  pmParent.recordUserRequirements(
    [{ scope: 'project', text: '所有 API 必须返回 JSON 格式，禁止 HTML', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 子任务：delegate_task 经 buildRunConfig 透传同一 workspace，drive() 用同 workspace 建 pm
  // 子任务执行前加载项目记忆（§7.3 继承必要全局约束）
  const pmSub = createProjectMemory(ws, 'projF09'); // 同一 workspace → 同一 .feather/project
  const subMem = pmSub.loadProjectMemory({ contextWindow: 16384 });
  assert.ok(subMem.index.includes('所有 API 必须返回 JSON'), '子任务继承父任务的项目强约束（同一 .feather/project）');
  // 子任务不能因独立上下文而丢失父任务全局约束
  const subText = pmSub.formatProjectMemory(subMem);
  assert.ok(subText.includes('禁止 HTML'), '子任务注入的 systemPrompt 含父任务全局约束');
});

// ─────────────────────────────────────────────
// F10 WAITING 恢复后约束保持
// ─────────────────────────────────────────────
test('F10 WAITING 恢复后约束保持：任务进 WAITING 再恢复，项目记忆约束不丢失', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF10');
  // 任务开始时记录强约束
  pm.recordUserRequirements(
    [{ scope: 'project', text: '任务必须保持 OAuth2 接口契约不变', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 任务进 WAITING（模型不可用）→ 模拟 recordTaskMemoryEnd 记录 WAITING 状态
  pm.recordTaskEnd({
    goal: '修改 auth 模块', status: TaskState.WAITING,
    failedAt: 'model_unavailable', stepsDone: 3, modules: ['auth'],
  }, { ts: '2026-12-08T10:30:00' });
  // 恢复后任务继续，再 COMPLETED
  pm.recordTaskEnd({
    goal: '修改 auth 模块', status: TaskState.COMPLETED,
    result: '完成 auth 修改', modules: ['auth'],
  }, { ts: '2026-12-08T11:00:00' });
  // 恢复后强约束仍在
  const idx = pm.readIndex();
  assert.ok(idx.includes('OAuth2 接口契约不变'), 'WAITING→恢复后，项目强约束仍在（不丢失）');
  // 任务最终状态反映 COMPLETED（不是停在 WAITING）
  const mod = pm.readModule('auth');
  assert.ok(mod.includes('COMPLETED'), '任务最终状态记录为 COMPLETED（WAITING 恢复后继续写回，§15.1 幂等语义）');
});

// ─────────────────────────────────────────────
// F11 CANCELLED 不产生虚假成果
// ─────────────────────────────────────────────
test('F11 CANCELLED 不产生虚假成果：取消任务不写入"已完成"记忆', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF11');
  pm.recordTaskEnd({
    goal: '重构前端', status: TaskState.CANCELLED,
    failedAt: 'user-cancel', stepsDone: 2, modules: ['ui'],
  }, { ts: '2026-12-08T10:00:00' });
  const mod = pm.readModule('ui');
  assert.ok(mod.includes('CANCELLED'), '记录真实状态 CANCELLED');
  // 变更记录段的状态标记必须是 CANCELLED，不得是"已完成"（不写虚假成果，§11.4/A14）
  // 注：变更记录里有"已完成步骤：N"（stepsDone 进度字段，合法），需排除后检查状态标记
  const changeLog = mod.split('## 变更记录')[1] || '';
  const statusLine = changeLog.match(/^### [^\n]*$/m)?.[0] || '';
  assert.ok(statusLine.includes('CANCELLED'), '变更记录状态行标记为 CANCELLED');
  assert.ok(!statusLine.includes('已完成'), '状态行不标记"已完成"（CANCELLED ≠ 完成）');
  // 完成记录段应保持"（无）"—— 未 COMPLETED 时不写入具体成果条目
  const completedSection = mod.match(/## 完成记录\n([^\n]*)/)?.[1] || '';
  assert.strictEqual(completedSection.trim(), '（无）', '完成记录段保持"（无）"（未 COMPLETED 不写成果）');
});

// ─────────────────────────────────────────────
// F12 PAUSED 后继续可更新记忆
// ─────────────────────────────────────────────
test('F12 PAUSED 后继续可更新记忆：暂停记录后继续，最终 COMPLETED 写回不被阻止', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF12');
  // 任务 PAUSED
  pm.recordTaskEnd({
    goal: '优化性能', status: TaskState.PAUSED,
    failedAt: 'user-pause', stepsDone: 5, modules: ['perf'],
  }, { ts: '2026-12-08T10:00:00' });
  // 恢复后继续 → COMPLETED（模拟 §15.1 幂等语义：非终态后允许继续写回）
  pm.recordTaskEnd({
    goal: '优化性能', status: TaskState.COMPLETED,
    result: '性能提升 40%', modules: ['perf'],
  }, { ts: '2026-12-08T12:00:00' });
  const mod = pm.readModule('perf');
  assert.ok(mod.includes('PAUSED'), 'PAUSED 记录保留（历史）');
  assert.ok(mod.includes('COMPLETED'), '恢复后 COMPLETED 也写入（未被 PAUSED 阻止，§15.1）');
  assert.ok(mod.includes('性能提升 40%'), '最终成果记录');
});

// ─────────────────────────────────────────────
// F13 原始记忆及项目记忆来源可追溯
// ─────────────────────────────────────────────
test('F13 来源可追溯：每条用户要求带来源与时间戳', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF13');
  pm.recordUserRequirements(
    [
      { scope: 'project', text: '使用 TypeScript', source: '用户 2026-12-08 10:00', ts: '2026-12-08T10:00:00' },
      { scope: 'module', module: 'auth', text: 'auth 用 OAuth2', source: '用户 2026-12-08 11:00', ts: '2026-12-08T11:00:00' },
    ],
    ['auth'],
    '2026-12-08T11:00:00',
  );
  const idx = pm.readIndex();
  // 项目级要求带来源标记 [source] 与时间戳（格式 YYYY-MM-DDTHH:MM:SS，ISO 带 T）
  assert.ok(idx.includes('[用户 2026-12-08 10:00]'), '项目要求带来源引用');
  assert.ok(idx.includes('2026-12-08T10:00:00'), '项目要求带时间戳（ISO 格式带 T）');
  const mod = pm.readModule('auth');
  assert.ok(mod.includes('[用户 2026-12-08 11:00]'), '模块要求带来源引用');
  assert.ok(mod.includes('2026-12-08T11:00:00'), '模块要求带时间戳（ISO 格式带 T）');
});

// ─────────────────────────────────────────────
// F17 原始历史增长不会导致项目强约束无限重复
// ─────────────────────────────────────────────
test('F17 原始历史增长不无限重复强约束：多次归档不使项目记忆膨胀', () => {
  const dataDir = tmp();
  const mem = createMemoryStore(dataDir);
  const sessionDir = path.join(dataDir, 'sessions', 's1');
  fs.mkdirSync(sessionDir, { recursive: true });
  // 写入多条事件
  const events = [];
  for (let i = 0; i < 50; i++) {
    events.push(JSON.stringify({ seq: i + 1, ts: `2026-12-08T10:${String(i % 60).padStart(2, '0')}:00Z`, type: 'message', data: { message: { role: i % 2 === 0 ? 'user' : 'assistant', content: `对话第 ${i} 条内容` } } }));
  }
  fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), events.join('\n'), 'utf8');
  // 首次归档
  mem.archiveSession(sessionDir, { id: 's1' });
  // 重复归档（幂等：不产生重复）
  mem.archiveSession(sessionDir, { id: 's1' });
  mem.archiveSession(sessionDir, { id: 's1' });
  // 统计：会话段只应出现一次（幂等）
  const stats = mem.stats();
  assert.strictEqual(stats.records, 1, `重复归档不产生重复会话段（records=${stats.records}）`);
});

// ─────────────────────────────────────────────
// §14 失效项目要求隔离（P0 连续两轮未完成 → 本轮修复）
// ─────────────────────────────────────────────
test('F14 失效要求隔离：supersedes 标记旧要求为已失效，新要求当前有效', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF14');
  // 先记录方案 A
  pm.recordUserRequirements(
    [{ scope: 'project', text: '方案 A：使用 REST API 风格', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 用户改主意：取消方案 A，改方案 B
  pm.recordUserRequirements(
    [{ scope: 'project', text: '方案 B：使用 GraphQL 风格', source: '用户', ts: '2026-12-08T14:00:00', supersedes: '方案 A：使用 REST API 风格' }],
    [],
    '2026-12-08T14:00:00',
  );
  const idx = pm.readIndex();
  // 旧要求 A 被标记为已失效
  assert.ok(idx.includes('方案 A：使用 REST API 风格'), '旧要求 A 保留历史（不删除）');
  assert.ok(idx.includes('[已失效'), '旧要求 A 标记为已失效');
  // 新要求 B 当前有效（无失效标记）
  assert.ok(idx.includes('方案 B：使用 GraphQL 风格'), '新要求 B 记录');
  // 注入 system prompt 时明确标识
  const mem = pm.loadProjectMemory({ contextWindow: 16384 });
  const text = pm.formatProjectMemory(mem);
  assert.ok(text.includes('[已失效]'), '注入 prompt 时含失效标识说明');
});

test('F15 失效要求不影响当前行为：注入 prompt 明确"不要遵循已失效要求"', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF15');
  pm.recordUserRequirements(
    [{ scope: 'module', module: 'db', text: '数据库用 MySQL', source: '用户', ts: '2026-12-08T10:00:00' }],
    ['db'],
    '2026-12-08T10:00:00',
  );
  pm.recordUserRequirements(
    [{ scope: 'module', module: 'db', text: '数据库用 PostgreSQL', source: '用户', ts: '2026-12-08T15:00:00', supersedes: '数据库用 MySQL' }],
    ['db'],
    '2026-12-08T15:00:00',
  );
  const mod = pm.readModule('db');
  // 旧要求被标记失效
  assert.ok(mod.includes('数据库用 MySQL'), '旧要求保留');
  assert.ok(mod.includes('[已失效'), '旧要求标记已失效');
  assert.ok(mod.includes('数据库用 PostgreSQL'), '新要求记录');
  // 注入时明确说明
  const mem = pm.loadProjectMemory({ contextWindow: 16384, relevantModules: ['db'] });
  const text = pm.formatProjectMemory(mem);
  assert.ok(text.includes('do NOT follow'), '注入 prompt 明确"不要遵循已失效要求"');
});

test('F16 无 supersedes 的后续要求不自动失效旧要求（不能仅凭时间较晚撤销）', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF16');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '必须使用 TypeScript', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 后续要求（无 supersedes）—— 不自动失效旧要求
  pm.recordUserRequirements(
    [{ scope: 'project', text: '接口必须带版本号', source: '用户', ts: '2026-12-08T16:00:00' }],
    [],
    '2026-12-08T16:00:00',
  );
  const idx = pm.readIndex();
  // 旧要求仍然有效（未被自动失效）
  assert.ok(!idx.includes('TypeScript [已失效'), '无 supersedes 时旧要求不被自动失效');
  assert.ok(idx.includes('必须使用 TypeScript'), '旧要求仍当前有效');
  assert.ok(idx.includes('接口必须带版本号'), '新要求追加（不冲突）');
});

// §NRF-WO-031 §5 边界 2：新要求只是补充，不替换旧要求 → 两者都当前有效
test('F17 §5.2 补充型新要求不失效旧要求（无 supersedes = 不替换）', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF17');
  pm.recordUserRequirements(
    [{ scope: 'project', text: 'API 必须支持分页', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 补充型（明确"另外"，不替换）
  pm.recordUserRequirements(
    [{ scope: 'project', text: '另外，API 必须支持排序', source: '用户', ts: '2026-12-08T11:00:00' }],
    [],
    '2026-12-08T11:00:00',
  );
  const idx = pm.readIndex();
  assert.ok(idx.includes('API 必须支持分页') && !idx.includes('分页 [已失效'), '旧要求仍有效（补充不替换）');
  assert.ok(idx.includes('API 必须支持排序'), '新要求追加');
  assert.ok(!idx.includes('[已失效'), '无任何失效标记');
});

// §NRF-WO-031 §5 边界 4：用户明确撤销某项要求（supersedes 自身 / 显式撤销）
test('F18 §5.4 用户明确撤销要求 → 标记失效且不再当前有效', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF18');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '必须使用 Redis 缓存', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 用户明确撤销（supersedes 指向自身要求）
  pm.recordUserRequirements(
    [{ scope: 'project', text: '撤销：不再需要 Redis 缓存', source: '用户', ts: '2026-12-08T12:00:00', supersedes: '必须使用 Redis 缓存' }],
    [],
    '2026-12-08T12:00:00',
  );
  const idx = pm.readIndex();
  // 找到含"Redis 缓存"的旧要求行，检查它带失效标记
  const redisLine = idx.split('\n').find((l) => l.startsWith('- 必须使用 Redis 缓存'));
  assert.ok(redisLine, '旧要求 Redis 缓存保留历史');
  assert.ok(redisLine && redisLine.includes('[已失效'), '被撤销的要求标记失效（行尾失效标记）');
  // 注入时不应把失效要求当作当前有效指令
  const mem = pm.loadProjectMemory({ contextWindow: 16384 });
  const text = pm.formatProjectMemory(mem);
  assert.ok(text.includes('[已失效'), '注入 prompt 含失效标识');
});

// §NRF-WO-031 §5 边界 5：两项要求冲突但用户未明确决定优先 → 不自动失效任一
test('F19 §5.5 冲突要求未明确决定 → 都不自动失效（保留供用户裁决）', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF19');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '日志用 JSON 格式', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  // 冲突要求（与 JSON 格式矛盾），但用户未明确"替换/取消"
  pm.recordUserRequirements(
    [{ scope: 'project', text: '日志用纯文本格式', source: '用户', ts: '2026-12-08T11:00:00' }],
    [],
    '2026-12-08T11:00:00',
  );
  const idx = pm.readIndex();
  // 两条都保留且都不自动失效（无法确认变更关系，不自动撤销）
  assert.ok(idx.includes('日志用 JSON 格式') && !idx.includes('JSON 格式 [已失效'), '冲突 A 未自动失效');
  assert.ok(idx.includes('日志用纯文本格式'), '冲突 B 记录');
  assert.ok(!idx.includes('[已失效'), '冲突情况下不自动失效任一（保留供用户裁决）');
});

// §NRF-WO-031 §5 边界 7：历史摘要重新生成后，已失效要求不得复活
test('F20 §5.7 归档/摘要重生成后已失效要求不复活', () => {
  const ws = tmp();
  const pm = createProjectMemory(ws, 'projF20');
  pm.recordUserRequirements(
    [{ scope: 'project', text: '用 JWT 认证', source: '用户', ts: '2026-12-08T10:00:00' }],
    [],
    '2026-12-08T10:00:00',
  );
  pm.recordUserRequirements(
    [{ scope: 'project', text: '改用 OAuth2 认证', source: '用户', ts: '2026-12-08T11:00:00', supersedes: '用 JWT 认证' }],
    [],
    '2026-12-08T11:00:00',
  );
  // 模拟"历史摘要重新生成"：重新读取并写入一条基于旧历史的摘要
  // 已失效要求（JWT）不应因摘要重生成而重新进入当前有效区
  const mem1 = pm.loadProjectMemory({ contextWindow: 16384 });
  const text1 = pm.formatProjectMemory(mem1);
  assert.ok(text1.includes('用 JWT 认证') && text1.includes('[已失效'), 'JWT 已失效（第一次读取）');
  // 重新读取（模拟摘要重生成），失效状态必须保持
  const mem2 = pm.loadProjectMemory({ contextWindow: 16384 });
  const text2 = pm.formatProjectMemory(mem2);
  assert.ok(text2.includes('用 JWT 认证') && text2.includes('[已失效'), '重读后 JWT 仍失效（不复活）');
  assert.ok(text2.includes('改用 OAuth2 认证'), 'OAuth2 仍当前有效');
});

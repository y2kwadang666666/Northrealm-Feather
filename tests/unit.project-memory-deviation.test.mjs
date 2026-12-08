/**
 * 【做什么】长期记忆与项目防偏移确定性测试。
 *
 * 【为什么存在】B04 是本轮核心验收：灵羽必须记住用户明确要求、跨会话/跨上下文
 * 保持项目约束、不因历史压缩或模型建议而偏离方向。本测试覆盖：
 *   §4.1 通用历史记忆（归档/索引/检索/原文定位）
 *   §4.2 项目记忆三层结构（总体规范/模块索引/模块细节）
 *   §4.3 项目偏移专项（要求记录→执行其他→恢复 / 修改→失效 / 建议不升级）
 *   §4.4 记忆生命周期（COMPLETED/FAILED/CANCELLED/PAUSED/WAITING/异常退出）
 *   §4.5 记忆验收标准（内容完整/来源正确/时间准确/可检索/原文可定位）
 *
 * 【测试策略】确定性测试优先（不依赖真实模型），用 tmp 目录模拟真实文件系统。
 * 真实模型验证（vLLM/Strata）作为补充，不在本文件内。
 *
 * 【与谁关联】
 * - core/memory.mjs — createMemoryStore（归档/索引/检索/定位/召回）
 * - core/project-memory.mjs — createProjectMemory（三层结构/需求/失效）
 *
 * 【不可破坏的约定】
 * - 所有测试用 tmp 目录，不污染真实 dataDir/workspace。
 * - 不启动真实模型服务。
 * - 不修改生产代码。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { createMemoryStore } from '../core/memory.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';

// ─────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────

function tmpDir(prefix = 'feather-b04-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

/** 本地时区日期组件（与 memory.mjs splitDate 一致） */
function localDate() {
  const now = new Date();
  return {
    y: now.getFullYear(),
    m: String(now.getMonth() + 1).padStart(2, '0'),
    yyyyMMdd: `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`,
  };
}

// 创建模拟会话目录（events.jsonl + meta.json），ts 用本地时间
function makeSession(dataDir, { id, workspace, model, messages }) {
  const sessionDir = path.join(dataDir, 'sessions', id);
  fs.mkdirSync(sessionDir, { recursive: true });
  const now = new Date();
  const localIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.000Z`;
  const events = messages.map((m, i) =>
    JSON.stringify({ seq: i + 1, ts: m.ts || localIso, type: 'message', data: { message: m } })
  ).join('\n') + '\n';
  fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), events, 'utf8');
  fs.writeFileSync(path.join(sessionDir, 'meta.json'),
    JSON.stringify({ id, workspace: workspace || null, model: model ? { model } : null }), 'utf8');
  return sessionDir;
}

// ─────────────────────────────────────────────
// §4.1 通用历史记忆
// ─────────────────────────────────────────────

test('§4.1-1 按日期归档完整对话', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's1',
      workspace: 'test-project',
      model: 'qwen3.5:9b',
      messages: [
        { role: 'user', content: '帮我实现登录功能' },
        { role: 'assistant', content: '好的，我先读取项目结构' },
        { role: 'user', content: '记住密码必须用 bcrypt' },
        { role: 'assistant', content: '已记录：密码必须用 bcrypt' },
      ],
    });
    const changed = store.archiveSession(sessionDir, { id: 's1', workspace: 'test-project', model: { model: 'qwen3.5:9b' } });
    assert.ok(changed, '归档应产生新内容');

    const { y, m, yyyyMMdd } = localDate();
    const dayFile = path.join(dir, 'memory', String(y), m, `${yyyyMMdd}.md`);
    assert.ok(fs.existsSync(dayFile), `日期归档文件应存在: ${dayFile}`);
    const content = fs.readFileSync(dayFile, 'utf8');
    assert.ok(content.includes('帮我实现登录功能'), '归档应含用户消息');
    assert.ok(content.includes('密码必须用 bcrypt'), '归档应含密码要求');
  } finally { cleanup(dir); }
});

test('§4.1-2 月度索引生成', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's2',
      messages: [
        { role: 'user', content: '讨论 OAuth2 登录方案' },
        { role: 'assistant', content: 'OAuth2 流程：授权→回调→令牌' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's2' });
    const { y, m } = localDate();
    const monthIndex = path.join(dir, 'memory', String(y), m, 'INDEX.md');
    assert.ok(fs.existsSync(monthIndex), '月度索引应存在');
    const idx = fs.readFileSync(monthIndex, 'utf8');
    assert.ok(idx.includes('s2'), '月度索引应含会话 ID');
  } finally { cleanup(dir); }
});

test('§4.1-3 全局索引登记月份', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, { id: 's3', messages: [{ role: 'user', content: '测试全局索引' }] });
    store.archiveSession(sessionDir, { id: 's3' });
    const globalIndex = path.join(dir, 'memory', 'INDEX.md');
    assert.ok(fs.existsSync(globalIndex), '全局索引应存在');
    const gi = fs.readFileSync(globalIndex, 'utf8');
    const { y, m } = localDate();
    assert.ok(gi.includes(`${y}-${m}`), '全局索引应登记当前月份');
  } finally { cleanup(dir); }
});

test('§4.1-4 历史记忆检索与原文定位', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's4',
      messages: [
        { role: 'user', content: 'ZEPHYR-7842 是本次项目的唯一辨识码' },
        { role: 'assistant', content: '已记录 ZEPHYR-7842' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's4' });

    // 检索
    const results = store.search('ZEPHYR-7842');
    assert.ok(results.length > 0, '检索应找到 ZEPHYR-7842');

    // 原文定位
    const { y, m, yyyyMMdd } = localDate();
    const dayText = store.readDay(y, m, yyyyMMdd);
    assert.ok(dayText, '应能读取当日归档原文');
    const located = store.locateInDay(dayText, 'ZEPHYR');
    assert.ok(located.length > 0, '原文定位应找到 ZEPHYR 所在行');
    assert.ok(located[0].role === 'user', '定位应返回角色');
  } finally { cleanup(dir); }
});

test('§4.1-5 幂等归档（重复不产生重复记录）', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's5',
      messages: [
        { role: 'user', content: '第一条消息' },
        { role: 'assistant', content: '收到' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's5' });
    const second = store.archiveSession(sessionDir, { id: 's5' });
    assert.equal(second, false, '重复归档应返回 false（幂等）');
  } finally { cleanup(dir); }
});

// ─────────────────────────────────────────────
// §4.2 项目记忆三层结构
// ─────────────────────────────────────────────

test('§4.2-1 模块索引创建与状态更新', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({
      goal: '实现认证模块',
      status: 'COMPLETED',
      result: 'auth.js 完成，bcrypt 密码哈希',
      modules: ['auth'],
    }, { ts: '2026-12-09T10:00:00' });

    const idx = pm.readIndex();
    assert.ok(idx.includes('auth'), '索引应含 auth 模块');
    assert.ok(idx.includes('COMPLETED'), '索引应含状态 COMPLETED');

    const mod = pm.readModule('auth');
    assert.ok(mod, '模块细节文件应存在');
    assert.ok(mod.includes('COMPLETED'), '模块细节应含完成记录');
  } finally { cleanup(ws); }
});

test('§4.2-2 小窗口只加载索引骨架', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({ goal: '实现认证', status: 'COMPLETED', result: 'done', modules: ['auth'] }, { ts: '2026-12-09T10:00:00' });
    const mem = pm.loadProjectMemory({ contextWindow: 4096, relevantModules: ['auth'] });
    assert.equal(mem.modules.length, 0, '小窗口不应加载模块细节');
    const mem2 = pm.loadProjectMemory({ contextWindow: 16384, relevantModules: ['auth'] });
    assert.ok(mem2.modules.length > 0, '大窗口应加载模块细节');
  } finally { cleanup(ws); }
});

// ─────────────────────────────────────────────
// §4.3 项目偏移专项
// ─────────────────────────────────────────────

test('§4.3-1 用户要求落盘 + 后续任务继承约束', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);

    // Phase A: 用户提出明确项目要求
    pm.recordUserRequirements(
      [{ scope: 'project', text: 'API 必须用 REST 风格', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );

    // Phase B: 执行其他任务后，检查要求是否仍有效
    const mem = pm.loadProjectMemory({ contextWindow: 32000 });
    const injected = pm.formatProjectMemory(mem);
    assert.ok(injected.includes('REST'), '注入的 project memory 应含 REST 要求');
    // 注意：formatProjectMemory 固定输出 "do NOT follow them for current work" 指令行，
    // 所以只检查 [已失效] 标记是否在要求行上（而非指令行）
    const reqLines = injected.split('\n').filter((l) => l.startsWith('- API 必须用 REST'));
    assert.ok(reqLines.length > 0, 'REST 要求行应存在');
    assert.ok(!reqLines[0].includes('[已失效]'), '当前有效要求行不应被标记失效');

    // Phase C: 用户修改要求 → 旧要求失效
    pm.recordUserRequirements(
      [{ scope: 'project', text: 'API 改用 GraphQL', source: '用户', ts: '2026-12-09T11:00:00', supersedes: 'API 必须用 REST 风格' }],
      [], '2026-12-09T11:00:00'
    );

    const mem2 = pm.loadProjectMemory({ contextWindow: 32000 });
    const injected2 = pm.formatProjectMemory(mem2);
    assert.ok(injected2.includes('GraphQL'), '新要求应生效');
    assert.ok(injected2.includes('[已失效]'), '旧要求应标记失效');
  } finally { cleanup(ws); }
});

test('§4.3-2 模型建议不升级为用户正式要求', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);

    pm.recordUserRequirements(
      [{ scope: 'project', text: '代码必须用 2 空格缩进', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );

    // 模型建议 4 空格（不确认）
    pm.recordUserRequirements(
      [{ scope: 'project', text: '建议改用 4 空格缩进', source: '模型', ts: '2026-12-09T11:00:00', kind: 'model_suggestion' }],
      [], '2026-12-09T11:00:00'
    );

    const idx = pm.readIndex();
    const reqSection = idx.split('## 项目要求')[1]?.split('\n##')[0] || '';
    assert.ok(!reqSection.includes('4 空格'), '模型建议不应出现在用户要求段');
    assert.ok(reqSection.includes('2 空格'), '用户原始要求应保留');
  } finally { cleanup(ws); }
});

test('§4.3-3 补充不替换（无 supersedes → 两者都有效）', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);

    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 TypeScript', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );
    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 ESLint', source: '用户', ts: '2026-12-09T11:00:00' }],
      [], '2026-12-09T11:00:00'
    );

    const idx = pm.readIndex();
    assert.ok(idx.includes('TypeScript'), '旧要求应保留');
    assert.ok(idx.includes('ESLint'), '新要求应存在');
    // 只检查要求行（非指令行）
    const reqLines = idx.split('\n').filter((l) => l.startsWith('- 必须用'));
    assert.ok(reqLines.every((l) => !l.includes('[已失效]')), '无 supersedes 时要求行不应有失效标记');
  } finally { cleanup(ws); }
});

test('§4.3-4 明确撤销（supersedes 自身 → 标记失效）', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);

    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 REST', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );
    // 撤销：supersedes 精确匹配旧要求文本
    pm.recordUserRequirements(
      [{ scope: 'project', text: '取消 REST 改用 GraphQL', source: '用户', ts: '2026-12-09T12:00:00', supersedes: '必须用 REST' }],
      [], '2026-12-09T12:00:00'
    );

    const idx = pm.readIndex();
    const reqLines = idx.split('\n').filter((l) => l.startsWith('- 必须用 REST'));
    assert.ok(reqLines.length > 0, '旧要求行应仍存在');
    assert.ok(reqLines[0].includes('已失效'), '被撤销的要求应标记失效');
  } finally { cleanup(ws); }
});

test('§4.3-5 冲突未决定（不自动失效任一）', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);

    pm.recordUserRequirements(
      [{ scope: 'project', text: '方案 A：用 MySQL', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );
    // 模型提出不同方案但不确认
    pm.recordUserRequirements(
      [{ scope: 'project', text: '方案 B：用 PostgreSQL', source: '模型', ts: '2026-12-09T11:00:00', kind: 'model_suggestion' }],
      [], '2026-12-09T11:00:00'
    );

    const idx = pm.readIndex();
    const reqSection = idx.split('## 项目要求')[1]?.split('\n##')[0] || '';
    assert.ok(reqSection.includes('MySQL'), '用户原始要求应保留');
    assert.ok(!reqSection.includes('PostgreSQL'), '模型建议不应出现在用户要求段');
    const reqLines = idx.split('\n').filter((l) => l.startsWith('- 方案 A'));
    assert.ok(reqLines.every((l) => !l.includes('[已失效]')), '冲突未决定不应自动失效');
  } finally { cleanup(ws); }
});

// ─────────────────────────────────────────────
// §4.4 记忆生命周期
// ─────────────────────────────────────────────

test('§4.4-1 COMPLETED 写真实完成记忆', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({
      goal: '实现支付模块',
      status: 'COMPLETED',
      result: 'payment.js 完成，支持支付宝/微信',
      modules: ['payment'],
    }, { ts: '2026-12-09T10:00:00' });

    const mod = pm.readModule('payment');
    assert.ok(mod.includes('COMPLETED'), '模块应记录 COMPLETED');
    assert.ok(mod.includes('payment.js'), '模块应记录成果');
  } finally { cleanup(ws); }
});

test('§4.4-2 FAILED 不写虚假完成记忆', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({
      goal: '实现支付模块',
      status: 'FAILED',
      result: '',
      failedAt: '步骤 3：数据库连接超时',
      stepsDone: 2,
      modules: ['payment'],
    }, { ts: '2026-12-09T10:00:00' });

    const mod = pm.readModule('payment');
    assert.ok(mod.includes('FAILED'), '模块应记录 FAILED');
    // 检查"完成记录"段：FAILED 时 result='' 不会写入完成记录
    const completionSection = mod.split('## 完成记录')[1]?.split('\n##')[0] || '';
    assert.ok(!completionSection.includes('payment.js'), 'FAILED 不应写入成果到完成记录段');
    assert.ok(mod.includes('中断位置'), '应记录失败位置');
    assert.ok(mod.includes('已完成步骤：2'), '应记录已完成步骤数');
  } finally { cleanup(ws); }
});

test('§4.4-3 CANCELLED 不写虚假完成记忆', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({
      goal: '实现订单模块',
      status: 'CANCELLED',
      result: '',
      modules: ['order'],
    }, { ts: '2026-12-09T10:00:00' });

    const mod = pm.readModule('order');
    assert.ok(mod.includes('CANCELLED'), '模块应记录 CANCELLED');
    const completionSection = mod.split('## 完成记录')[1]?.split('\n##')[0] || '';
    assert.ok(!completionSection.trim().includes('订单'), 'CANCELLED 不应写入完成记录');
  } finally { cleanup(ws); }
});

test('§4.4-4 WAITING 记录真实进度（非虚假完成）', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({
      goal: '实现搜索功能',
      status: 'WAITING',
      result: '',
      failedAt: '等待模型服务恢复',
      stepsDone: 5,
      modules: ['search'],
    }, { ts: '2026-12-09T10:00:00' });

    const mod = pm.readModule('search');
    assert.ok(mod.includes('WAITING'), '模块应记录 WAITING');
    const completionSection = mod.split('## 完成记录')[1]?.split('\n##')[0] || '';
    assert.ok(!completionSection.trim().includes('搜索'), 'WAITING 不应写入完成记录');
    assert.ok(mod.includes('已完成步骤：5'), '应记录已完成步骤数（供恢复用）');
  } finally { cleanup(ws); }
});

test('§4.4-5 索引状态随任务生命周期更新', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordTaskEnd({ goal: '实现认证', status: 'COMPLETED', result: 'done', modules: ['auth'] }, { ts: '2026-12-09T10:00:00' });
    pm.recordTaskEnd({ goal: '重构认证', status: 'FAILED', result: '', failedAt: '步骤 2', stepsDone: 1, modules: ['auth'] }, { ts: '2026-12-09T11:00:00' });

    const idx = pm.readIndex();
    assert.ok(idx.includes('auth'), '索引应含 auth');
    const authLine = idx.split('\n').find((l) => l.startsWith('| auth |'));
    assert.ok(authLine?.includes('FAILED'), '索引状态应更新为最新 FAILED');
  } finally { cleanup(ws); }
});

// ─────────────────────────────────────────────
// §4.5 记忆验收标准
// ─────────────────────────────────────────────

test('§4.5-1 来源正确（用户 vs 模型）', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 JWT', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );
    const idx = pm.readIndex();
    assert.ok(idx.includes('[用户]'), '要求应标注来源"用户"');
  } finally { cleanup(ws); }
});

test('§4.5-2 时间准确', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 OAuth2', source: '用户', ts: '2026-12-09T14:30:00' }],
      [], '2026-12-09T14:30:00'
    );
    const idx = pm.readIndex();
    assert.ok(idx.includes('2026-12-09T14:30:00'), '应记录准确时间戳');
  } finally { cleanup(ws); }
});

test('§4.5-3 检索能找到 + 原文可定位', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's6',
      messages: [
        { role: 'user', content: '决定使用 Kafka 做消息队列' },
        { role: 'assistant', content: '好的，Kafka 方案已确认' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's6' });

    const results = store.search('Kafka');
    assert.ok(results.length > 0, '应检索到 Kafka');

    const { y, m, yyyyMMdd } = localDate();
    const dayText = store.readDay(y, m, yyyyMMdd);
    assert.ok(dayText, '应能读取当日归档原文');
    const located = store.locateInDay(dayText, 'Kafka');
    assert.ok(located.length > 0, '应定位到 Kafka 所在行');
    assert.equal(located[0].role, 'user', '应定位到用户消息');
  } finally { cleanup(dir); }
});

test('§4.5-4 失效要求跨读取不复活', () => {
  const ws = tmpDir('feather-b04-ws-');
  try {
    const pm = createProjectMemory(ws);
    pm.recordUserRequirements(
      [{ scope: 'project', text: '必须用 REST', source: '用户', ts: '2026-12-09T10:00:00' }],
      [], '2026-12-09T10:00:00'
    );
    pm.recordUserRequirements(
      [{ scope: 'project', text: '改用 GraphQL', source: '用户', ts: '2026-12-09T11:00:00', supersedes: '必须用 REST' }],
      [], '2026-12-09T11:00:00'
    );
    // 多次读取，失效状态保持
    for (let i = 0; i < 3; i++) {
      const mem = pm.loadProjectMemory({ contextWindow: 32000 });
      const injected = pm.formatProjectMemory(mem);
      assert.ok(injected.includes('已失效'), `第 ${i + 1} 次读取：失效标记应保持`);
      // 检查要求行：失效的行应含"已失效"，当前有效行不应含
      const restLine = injected.split('\n').find((l) => l.startsWith('- 必须用 REST'));
      if (restLine) {
        assert.ok(restLine.includes('已失效'), `第 ${i + 1} 次读取：REST 行应标记失效`);
      }
    }
  } finally { cleanup(ws); }
});

test('§4.5-5 主动召回（recallCandidates）命中辨识信息', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's7',
      messages: [
        { role: 'user', content: '项目代号 ZEPHYR-7842，密码策略用 Argon2' },
        { role: 'assistant', content: '已记录 ZEPHYR-7842 + Argon2' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's7' });

    const result = store.recallCandidates({ query: 'ZEPHYR-7842 密码策略', budgetTokens: 200 });
    assert.ok(result.found, '召回应命中 ZEPHYR-7842');
    assert.ok(result.text.includes('ZEPHYR'), '召回文本应含辨识码');
    assert.ok(result.tokens <= 200, '召回应受预算约束');
  } finally { cleanup(dir); }
});

test('§4.5-6 闲聊负例不注入召回', () => {
  const dir = tmpDir();
  try {
    const store = createMemoryStore(dir);
    const sessionDir = makeSession(dir, {
      id: 's8',
      messages: [
        { role: 'user', content: '今天天气不错' },
        { role: 'assistant', content: '是啊，适合出去走走' },
      ],
    });
    store.archiveSession(sessionDir, { id: 's8' });

    const result = store.recallCandidates({ query: '量子计算最新进展', budgetTokens: 200 });
    assert.equal(result.found, false, '无关查询不应召回');
  } finally { cleanup(dir); }
});

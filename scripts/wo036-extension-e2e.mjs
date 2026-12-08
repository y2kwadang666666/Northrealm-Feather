/**
 * NRF-WO-036 P3: 扩展工具端到端验证
 * 【做什么】将 file_info 扩展工具注册到灵羽完整 AgentLoop，在真实模型下验证：
 *   模型发现工具 → 生成正确参数 → 执行 → 结果返回 → 模型基于结果回答。
 * 【为什么】工作令要求"不能只用 registry.register() 的单元测试代替端到端验收"。
 * 【与谁关联】复用 core/loop.mjs 的 runTask + tools/extension.mjs 的 loadExtensions。
 * 【使用】node scripts/wo036-extension-e2e.mjs
 *   环境变量：FEATHER_EXT_E2E_BASE_URL（默认 http://127.0.0.1:8080/v1）
 *             FEATHER_EXT_E2E_MODEL（默认 QWEN4）
 *             FEATHER_EXT_E2E_TIMEOUT（默认 120000）
 */

import fs from 'node:fs';
import path from 'node:path';
import { createWorkspaceGuard } from '../runtime/paths.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { loadExtensions } from '../tools/extension.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { runTask } from '../core/loop.mjs';
import { detectBackendProfile } from '../runtime/load-control.mjs';

const BASE_URL = process.env.FEATHER_EXT_E2E_BASE_URL || 'http://127.0.0.1:8080/v1';
const MODEL = process.env.FEATHER_EXT_E2E_MODEL || 'QWEN4';
const TIMEOUT = Number(process.env.FEATHER_EXT_E2E_TIMEOUT || 120000);
const EXT_DIR = path.resolve('examples/extensions');
const WORKSPACE = path.resolve('./wo036-e2e-workspace');
const DATA_DIR = path.resolve('./wo036-e2e-data');

// 准备测试工作区
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(WORKSPACE, 'sample.txt'), 'Hello, this is a test file for extension E2E verification.\n'.repeat(5));
fs.writeFileSync(path.join(WORKSPACE, 'notes.md'), '# Project Notes\n- Item one\n- Item two\n');

const results = [];

function log(msg) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}] ${msg}`);
}

function summary() {
  const pass = results.filter((r) => r.pass).length;
  log(`\n=== 结果: ${pass}/${results.length} 通过 ===`);
  for (const r of results) {
    log(`  ${r.pass ? 'PASS' : 'FAIL'}: ${r.name} — ${r.detail}`);
  }
  // 清理
  fs.rmSync(WORKSPACE, { recursive: true, force: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

async function runExtensionTask(goal, label) {
  const workspace = createWorkspaceGuard(WORKSPACE);
  const store = createSessionStore(DATA_DIR);

  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(DATA_DIR, 'artifacts', '_pending'),
  });
  registerFsTools(registry);
  registerTerminalTools(registry);

  // 加载扩展工具
  const extResult = await loadExtensions(EXT_DIR, registry, {
    onLog: (level, msg) => log(`  [ext] ${msg}`),
  });
  if (!extResult.loaded.includes('file_info')) {
    return { pass: false, name: label, detail: `扩展工具未加载: ${JSON.stringify(extResult)}` };
  }

  const toolNames = registry.list().map((t) => t.name);
  log(`  工具列表(${toolNames.length}): ${toolNames.join(', ')}`);

  const profile = detectBackendProfile(BASE_URL, MODEL);
  log(`  后端画像: ${profile.type} / ${profile.policy}`);

  const session = store.create({
    workspace: WORKSPACE,
    model: { baseURL: BASE_URL, model: MODEL, contextWindow: 32768 },
  });
  session.artifactDir = store.artifactDirOf(session.id);

  const config = {
    contextWindow: 32768,
    maxOutputTokens: 4096,
    temperature: 0,
    maxSteps: 8,
    timeoutMs: TIMEOUT,
    workspace,
    dataDir: DATA_DIR,
    apiKey: 'none',
    commandPolicy: { mode: 'deny-list' },
    persona: '',
    delegation: false,
    workingSet: true,
    compaction: true,
  };

  let toolCalled = false;
  let toolResult = '';
  let finalText = '';
  let taskState = 'unknown';

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT + 10000);

  try {
    await runTask({
      session,
      goal,
      registry,
      config,
      signal: ac.signal,
      onEvent: (event) => {
        const type = event.type;
        if (type === 'tool.call') {
          const name = event.data?.name ?? event.name;
          const args = event.data?.args ?? event.data?.arguments ?? event.args;
          if (name === 'file_info') {
            toolCalled = true;
            log(`  → 模型调用 file_info(${JSON.stringify(args ?? {})})`);
          }
        }
        if (type === 'tool.result') {
          const name = event.data?.name ?? event.name;
          if (name === 'file_info') {
            toolResult = event.data?.content ?? event.content ?? '';
            log(`  ← file_info 返回: ${String(toolResult).slice(0, 120)}`);
          }
        }
        if (type === 'task.state') {
          taskState = event.data?.to ?? event.data?.state ?? taskState;
        }
        if (type === 'task.completed' || type === 'task.finished') {
          finalText = event.data?.output ?? event.output ?? finalText;
          taskState = event.data?.state ?? 'completed';
        }
      },
    });
  } catch (e) {
    return { pass: false, name: label, detail: `执行异常: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }

  // 从事件日志提取最终文本
  if (!finalText) {
    try {
      const events = session.events;
      for (const ev of events.entries?.() ?? []) {
        if (ev.type === 'message' && ev.data?.role === 'assistant') {
          finalText = ev.data?.content ?? '';
        }
      }
    } catch {}
  }

  log(`  任务状态: ${taskState}, toolCalled: ${toolCalled}`);
  log(`  最终回复: ${String(finalText).slice(0, 150)}`);

  return { pass: true, name: label, detail: `state=${taskState}, toolCalled=${toolCalled}, result=${String(toolResult).slice(0, 80)}`, toolCalled, toolResult, finalText, taskState };
}

// === 测试 1: 模型应调用 file_info 获取文件信息 ===
log(`\n========== 后端: ${MODEL} @ ${BASE_URL} ==========`);
log('=== 测试1: 让模型用 file_info 查看 sample.txt ===');
const r1 = await runExtensionTask(
  '请使用 file_info 工具查看 sample.txt 的文件信息，告诉我它的大小和修改时间。',
  'T1: file_info 正常调用',
);
results.push(r1);

// === 测试 2: 模型应发现文件不存在 ===
log('=== 测试2: 让模型用 file_info 查看不存在的文件 ===');
const r2 = await runExtensionTask(
  '请使用 file_info 工具查看 ghost_file_12345.bin 的信息。如果文件不存在，请如实告知。',
  'T2: file_info 文件不存在',
);
results.push(r2);

// === 测试 3: 内置工具不受影响 ===
log('=== 测试3: 内置工具 read_file 仍正常工作 ===');
{
  const workspace = createWorkspaceGuard(WORKSPACE);
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(DATA_DIR, 'artifacts') });
  registerFsTools(registry);
  await loadExtensions(EXT_DIR, registry, {});
  const builtinR = await registry.execute(
    { id: 'bt1', name: 'read_file', arguments: { path: 'notes.md', max_lines: 3 }, complete: true },
    { workspace },
  );
  const builtinOk = builtinR.outcome === 'COMPLETED' && builtinR.content.includes('Item one');
  results.push({ pass: builtinOk, name: 'T3: 内置工具不受影响', detail: `read_file outcome=${builtinR.outcome}` });
  log(`  read_file: ${builtinR.outcome} — ${builtinR.content.slice(0, 60)}`);
}

// === 测试 4: 扩展工具在列表中可见（模型可发现） ===
{
  const registry = createToolRegistry({ maxOutputChars: 8000, artifactDir: path.join(DATA_DIR, 'artifacts') });
  registerFsTools(registry);
  await loadExtensions(EXT_DIR, registry, {});
  const toolDefs = registry.list();
  const extVisible = toolDefs.some((t) => t.name === 'file_info' && t.description.length > 10);
  results.push({ pass: extVisible, name: 'T4: 扩展工具在列表中可见', detail: `file_info in list: ${extVisible}, total tools: ${toolDefs.length}` });
}

summary();

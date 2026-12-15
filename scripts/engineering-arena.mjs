#!/usr/bin/env node
/**
 * 【做什么】NRF-WO-100 P01/P02/P03 标准工程测试任务集 — AI 大师跑分基础。
 * 【为什么存在】1.0 需要标准化工程测试来衡量模型+灵羽的真实工程能力。
 * 【如何实现】
 *   - 定义 6 类标准工程任务（T01-T06）
 *   - 复用 cli/main.mjs 的 bootstrap + runTask 路径（与产品入口完全一致）
 *   - 记录：耗时、token、工具调用、文件产出、验收结果
 *   - 输出 JSON 报告到 docs/audits/
 * 【与谁关联】core/loop.mjs (runTask), cli/main.mjs (bootstrap pattern)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const AUDIT_DIR = path.join(ROOT, 'docs', 'audits');

const TASKS = [
  {
    id: 'T01',
    name: 'Simple file creation & modification',
    prompt: `Create a Node.js utility module at utils/str.mjs that exports three functions:
1. slugify(text) — convert a string to a URL-safe slug (lowercase, hyphens, no special chars)
2. truncate(text, maxLen) — truncate text to maxLen characters, adding "..." if truncated
3. capitalize(str) — capitalize the first letter of a string

Then create a test file utils/str.test.mjs that tests all three functions with at least 3 test cases each.
Run the tests and make sure they all pass.`,
    checks: [
      'utils/str.mjs exists',
      'utils/str.test.mjs exists',
      'Tests pass (exit code 0)',
      'slugify handles mixed case and special chars',
      'truncate adds ellipsis when truncating',
      'capitalize only affects first letter',
    ],
    timeoutMs: 300000,
  },
  {
    id: 'T02',
    name: 'Multi-file project development',
    prompt: `Create a small HTTP server (using Node built-in http module) at server/index.mjs that:
1. Serves a JSON API with these endpoints:
   - GET /api/users — returns array of 3 mock users
   - GET /api/users/:id — returns a single user by ID
   - POST /api/users — accepts JSON body {name, email}, adds to in-memory list, returns created user
   - GET /api/health — returns {status: "ok", uptime: <seconds>}
2. Creates a middleware for request logging (method, path, status, duration)
3. Creates a separate file server/data.mjs with the in-memory data store
4. Creates a README.md at the project root explaining the API

Start the server on port 3456, verify all endpoints work with curl, then stop it.`,
    checks: [
      'server/index.mjs exists',
      'server/data.mjs exists',
      'README.md exists',
      'GET /api/health returns status ok',
      'GET /api/users returns array of users',
      'GET /api/users/:id returns specific user',
      'POST /api/users creates a user',
      'Server starts and stops cleanly',
    ],
    timeoutMs: 300000,
  },
  {
    id: 'T03',
    name: 'Frontend page with dynamic interaction',
    prompt: `Create a single-page HTML application at web/index.html (with inline CSS and JS) that:
1. Is a task manager with:
   - Input field to add tasks
   - List of tasks with checkboxes to mark complete
   - Delete button for each task
   - Counter showing "X of Y tasks completed"
   - Filter buttons: All / Active / Completed
   - "Clear completed" button
2. Persists tasks in localStorage so they survive page refresh
3. Has clean, modern CSS (no framework, dark mode support)
4. Responsive layout (works on mobile and desktop)

The page must be self-contained (no external CDN dependencies).`,
    checks: [
      'web/index.html exists',
      'Can add tasks',
      'Can mark tasks complete',
      'Can delete tasks',
      'Counter updates correctly',
      'Filter buttons work',
      'Clear completed works',
      'localStorage persistence works',
      'Dark mode toggle works',
      'Responsive layout',
    ],
    timeoutMs: 300000,
  },
  {
    id: 'T04',
    name: 'Three.js 3D scene — Pelican on a bicycle',
    prompt: `Create a Three.js 3D scene at web3/index.html that shows a pelican riding a bicycle.

Requirements:
- Use Three.js from CDN (unpkg or jsdelivr)
- Build the bicycle with reasonable geometry: two wheels (torus or cylinder), frame (tubes), handlebars, pedals
- Build the pelican: body (sphere/ellipsoid), beak (cone), wings (flat boxes), legs (cylinders), eye (small sphere)
- The pelican should be positioned on the bicycle in a riding posture
- Wheels should rotate (animated)
- The pelican's legs should have a pedaling animation
- Scene should have: ambient light, directional light, ground plane, sky background
- Support mouse orbit controls (rotate/zoom) using OrbitControls
- Add a pause/resume button for the animation
- The page must load correctly with no console errors
- No blank screen — the 3D scene must be visible

Use reasonable 3D modeling approaches. The quality should be "recognizable as a pelican on a bicycle".`,
    checks: [
      'web3/index.html exists',
      'Three.js loads from CDN',
      'WebGL renders (no blank screen)',
      'Bicycle is visible with two wheels',
      'Pelican is visible with body, beak, wings',
      'Wheels rotate',
      'Legs have pedaling animation',
      'Orbit controls work (mouse rotate/zoom)',
      'Pause/resume button works',
      'No console errors',
      'Scene has lighting and ground',
    ],
    timeoutMs: 400000,
  },
  {
    id: 'T05',
    name: 'Data processing & visualization',
    prompt: `Create a data processing pipeline at data/ that:
1. Generates a CSV file data/sales.csv with 100 rows of mock sales data:
   - Columns: date, region, product, units, unit_price, total
   - 4 regions (North, South, East, West), 5 products
   - Dates spanning 30 days
2. Creates a Node.js script data/process.mjs that:
   - Reads the CSV
   - Computes: total revenue by region, top 5 products by revenue, daily revenue trend
   - Outputs the results as JSON to data/report.json
3. Creates a simple HTML chart at data/chart.html that reads report.json and displays:
   - A bar chart of revenue by region (using inline SVG or canvas, no external library)
   - A line chart of daily revenue trend
   - A table of top 5 products

Run the processing script, verify report.json is generated.`,
    checks: [
      'data/sales.csv exists with 100+ rows',
      'data/process.mjs exists',
      'data/report.json generated with correct structure',
      'data/chart.html exists',
      'Bar chart displays revenue by region',
      'Line chart displays daily trend',
      'Top 5 products table visible',
      'No external JS libraries used',
    ],
    timeoutMs: 300000,
  },
  {
    id: 'T06',
    name: 'Bug diagnosis & fix in existing project',
    prompt: `The project in this workspace has a bug. Look at the existing source files, find the bug, fix it, and verify the fix.

Hints:
- The bug is in the core logic, not in comments or documentation.
- Read the source files carefully to understand what the code is supposed to do.
- After fixing, run any existing tests to verify the fix works.
- Do NOT add new features — only fix the bug.

Report what the bug was, what you changed, and how you verified the fix.`,
    checks: [
      'Bug identified and reported',
      'Fix applied with minimal change',
      'Existing tests still pass',
      'No unrelated changes made',
    ],
    timeoutMs: 300000,
  },
];

// ─── Bootstrap (mirrors cli/main.mjs pattern) ─────────────────────

async function bootstrap(dataDir, workspace) {
  const { createToolRegistry } = await import(pathToFileURL(path.join(ROOT, 'tools/registry.mjs')).href);
  const { registerFsTools } = await import(pathToFileURL(path.join(ROOT, 'tools/fs.mjs')).href);
  const { registerDocumentTools } = await import(pathToFileURL(path.join(ROOT, 'tools/document.mjs')).href);
  const { registerDocumentCreateTools } = await import(pathToFileURL(path.join(ROOT, 'tools/document-create.mjs')).href);
  const { registerTerminalTools } = await import(pathToFileURL(path.join(ROOT, 'tools/terminal.mjs')).href);
  const { registerMemoryTools } = await import(pathToFileURL(path.join(ROOT, 'tools/memory.mjs')).href);
  const { createHttpGetTool } = await import(pathToFileURL(path.join(ROOT, 'tools/http.mjs')).href);
  const { createWorkspaceGuard } = await import(pathToFileURL(path.join(ROOT, 'runtime/paths.mjs')).href);
  const { createSessionStore } = await import(pathToFileURL(path.join(ROOT, 'storage/session.mjs')).href);

  const wsGuard = createWorkspaceGuard(workspace);
  const store = createSessionStore(dataDir);
  const registry = createToolRegistry({
    maxOutputChars: 8000,
    artifactDir: path.join(dataDir, 'artifacts', '_pending'),
  });
  registerFsTools(registry);
  registerDocumentTools(registry);
  registerDocumentCreateTools(registry);
  registerTerminalTools(registry);
  registry.register(createHttpGetTool({ configObj: { proxy: '' } }));
  registerMemoryTools(registry, { dataDir, workspace: wsGuard });

  return { wsGuard, store, registry };
}

function collectFiles(dir) {
  const files = [];
  try {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'artifacts') continue;
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else files.push(path.relative(dir, full));
      }
    };
    walk(dir);
  } catch {}
  return files;
}

async function main() {
  const args = process.argv.slice(2);
  const taskFilter = args.find(a => a.startsWith('--task='))?.split('=')[1];
  const modelFilter = args.find(a => a.startsWith('--model='))?.split('=')[1];
  const noModel = args.includes('--no-model');

  if (noModel) {
    console.log('Standard Engineering Test Tasks (NRF-WO-100 P01):');
    for (const t of TASKS) {
      console.log(`\n${t.id}: ${t.name}`);
      console.log(`  Timeout: ${t.timeoutMs / 1000}s`);
      console.log(`  Checks: ${t.checks.length} items`);
      t.checks.forEach(c => console.log(`    - ${c}`));
    }
    return;
  }

  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/feather.json'), 'utf8'));
  const models = config.models.filter(m => !modelFilter || m.name === modelFilter);
  const tasks = TASKS.filter(t => !taskFilter || t.id === taskFilter);
  const results = [];
  const ac = new AbortController();

  for (const task of tasks) {
    for (const model of models) {
      const workspace = path.join(DATA_DIR, 'arena', `${task.id}-${model.name}`);
      const sessionDataDir = path.join(DATA_DIR, 'arena', 'sessions');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(sessionDataDir, { recursive: true });

      console.log(`\n[${task.id}] ${task.name} × ${model.name} (${model.modelId})`);
      console.log(`  Workspace: ${workspace}`);

      try {
        const { wsGuard, store, registry } = await bootstrap(sessionDataDir, workspace);
        const session = store.create({
          workspace,
          model: { baseURL: model.baseURL, model: model.modelId },
        });
        session.artifactDir = store.artifactDirOf(session.id);

        const { runTask } = await import(pathToFileURL(path.join(ROOT, 'core/loop.mjs')).href);
        const t0 = Date.now();
        console.log(`  Running... (timeout ${task.timeoutMs / 1000}s)`);

        const timeoutId = setTimeout(() => ac.abort(), task.timeoutMs);
        const result = await runTask({
          session,
          goal: task.prompt,
          registry,
          config: {
            contextWindow: model.contextWindow || 32768,
            maxOutputTokens: model.maxOutputTokens || 4096,
            temperature: model.temperature,
            maxSteps: 40,
            timeoutMs: task.timeoutMs,
            workspace: wsGuard,
            dataDir: sessionDataDir,
            apiKey: model.apiKey || '',
            commandPolicy: { mode: 'deny-list' },
            persona: '',
            delegation: false,
            workingSet: true,
            compaction: true,
          },
          signal: ac.signal,
        });
        clearTimeout(timeoutId);

        const durationMs = Date.now() - t0;
        const files = collectFiles(workspace);
        const m = result.metrics || {};
        const entry = {
          taskId: task.id,
          taskName: task.name,
          model: model.name,
          modelId: model.modelId,
          status: result.state,
          durationMs,
          steps: m.steps,
          toolCalls: m.calls,
          toolFailures: m.failures,
          usage: m,
          files: files,
          success: result.state === 'COMPLETED',
          stopReason: result.stopReason || null,
          startedAt: new Date(t0).toISOString(),
        };
        results.push(entry);
        console.log(`  Status: ${result.state} | Duration: ${(durationMs / 1000).toFixed(1)}s | Steps: ${m.steps ?? '?'} | Tools: ${m.calls ?? '?'} | Files: ${files.length}`);
        if (result.stopReason) console.log(`  Stop: ${result.stopReason}`);
        if (files.length) console.log(`  Files: ${files.join(', ')}`);
      } catch (err) {
        const entry = {
          taskId: task.id,
          taskName: task.name,
          model: model.name,
          modelId: model.modelId,
          status: 'ERROR',
          error: err.message,
          success: false,
        };
        results.push(entry);
        console.log(`  ERROR: ${err.message}`);
      }
    }
  }

  const report = {
    at: new Date().toISOString(),
    version: '0.9.0-arena',
    taskCount: tasks.length,
    modelCount: models.length,
    totalRuns: results.length,
    passCount: results.filter(r => r.success).length,
    failCount: results.filter(r => !r.success).length,
    results,
  };
  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  const reportPath = path.join(AUDIT_DIR, 'ENGINEERING-ARENA.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n═══ ARENA REPORT ═══`);
  console.log(`Total: ${report.totalRuns} | Pass: ${report.passCount} | Fail: ${report.failCount}`);
  for (const r of results) {
    console.log(`  ${r.taskId} × ${r.model}: ${r.success ? 'PASS' : 'FAIL'} (${(r.durationMs / 1000).toFixed(1)}s)`);
  }
  console.log(`Report: ${reportPath}`);
}

main().catch(err => { console.error(err); process.exit(1); });

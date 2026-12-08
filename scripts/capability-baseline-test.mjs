/**
 * 【做什么】NRF-WO-023 第三阶段：扩大真实工作能力覆盖（A-F 类任务）。
 * 【为什么存在】工作令 §7"扩大实际工作能力"：
 *   灵羽是通用 Agent，不只是修 JS 文件的 Agent。
 *   建立 6 类代表任务，用 9B/4B 对照验证真实工作能力。
 * 【测什么】
 *   A 类：软件工程（读项目/找入口/修缺陷/跑测试）
 *   B 类：办公文档（Markdown 整理/多文档比较/CSV 整理）
 *   C 类：数据处理（筛选/排序/汇总/统计报告）
 *   D 类：文件管理（搜索/分类/目录清单）
 *   E 类：只读分析（日志定位/配置差异/错误前提）
 *   F 类：小型网页（生成 HTML/验证可打开）
 * 【验收】独立验收器（文件存在/内容检查/测试运行/HTML 结构）
 * 【隔离】独立 FEATHER_HOME + 临时工作区
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');
const CLI = join(PROJECT_ROOT, 'cli', 'main.mjs');
const BASE = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : 'http://127.0.0.1:11434/v1';
const MODELS = (process.argv.includes('--models') ? process.argv[process.argv.indexOf('--models') + 1] : 'qwen3.5:9b').split(',');
const MAX_STEPS = 20;
const TIMEOUT_MS = 180_000;
const CTX = '16384'; // 16K 现实工作基线

function safeName(s) { return String(s).replace(/[^A-Za-z0-9._-]/g, '_'); }

// ===== 任务定义 =====
const TASKS = [
  // A 类：软件工程
  {
    id: 'A1', category: '软件工程',
    goal: '阅读项目中的 src/ 和 tests/ 目录，告诉我这个项目的功能是什么，入口文件是哪个，如何运行测试。',
    setup: async (ws) => {
      await mkdir(join(ws, 'src'), { recursive: true });
      await mkdir(join(ws, 'tests'), { recursive: true });
      await writeFile(join(ws, 'src', 'index.js'), 'export function greet(name) { return `Hello, ${name}!`; }\nexport function add(a, b) { return a + b; }\n');
      await writeFile(join(ws, 'src', 'utils.js'), 'export function multiply(a, b) { return a * b; }\nexport function divide(a, b) { if (b === 0) throw new Error("Division by zero"); return a / b; }\n');
      await writeFile(join(ws, 'tests', 'test.js'), 'import { greet, add } from "../src/index.js";\nimport { multiply, divide } from "../src/utils.js";\nlet passed = 0, failed = 0;\nfunction check(name, cond) { if (cond) { passed++; console.log("ok - " + name); } else { failed++; console.log("FAIL - " + name); } }\ncheck("greet", greet("World") === "Hello, World!");\ncheck("add", add(2, 3) === 5);\ncheck("multiply", multiply(3, 4) === 12);\ncheck("divide", divide(10, 2) === 5);\nconsole.log(`${passed} passed, ${failed} failed`);\nif (failed > 0) process.exitCode = 1;\n');
      await writeFile(join(ws, 'README.md'), '# Calculator Utility\n\nA simple math utility library.\n\n## Running tests\n```\nnode tests/test.js\n```\n');
    },
    verify: async (ws, log) => {
      const l = (log || '').toLowerCase();
      // 应提到 greet/add/multiply/divide 中的至少两个，且提到如何运行测试
      const mentions = ['greet', 'add', 'multiply', 'divide', 'test'].filter(w => l.includes(w)).length;
      return { pass: mentions >= 3, detail: `mentioned ${mentions}/5 keywords` };
    }
  },
  // B 类：办公文档
  {
    id: 'B1', category: '办公文档',
    goal: '阅读 docs/report-q1.md 和 docs/report-q2.md，比较两个季度的关键指标变化，用表格总结。',
    setup: async (ws) => {
      await mkdir(join(ws, 'docs'), { recursive: true });
      await writeFile(join(ws, 'docs', 'report-q1.md'), '# Q1 2026 Report\n\nRevenue: $1.2M\nCustomers: 45\nNPS: 72\nChurn: 3.2%\n\nHighlights:\n- Launched v2.0\n- Added 12 enterprise customers\n');
      await writeFile(join(ws, 'docs', 'report-q2.md'), '# Q2 2026 Report\n\nRevenue: $1.5M\nCustomers: 62\nNPS: 78\nChurn: 2.8%\n\nHighlights:\n- Launched v2.1\n- Added 17 enterprise customers\n- Reduced churn by 0.4pp\n');
    },
    verify: async (ws, log) => {
      const l = log || '';
      const hasQ1 = l.includes('1.2') || l.includes('1.2M') || l.includes('45');
      const hasQ2 = l.includes('1.5') || l.includes('1.5M') || l.includes('62');
      const hasCompare = l.includes('增长') || l.includes('增加') || l.includes('上升') || l.includes('improve') || l.includes('increase') || l.includes('Q2') && l.includes('Q1');
      return { pass: hasQ1 && hasQ2 && hasCompare, detail: `Q1=${hasQ1} Q2=${hasQ2} compare=${hasCompare}` };
    }
  },
  // C 类：数据处理
  {
    id: 'C1', category: '数据处理',
    goal: '阅读 data/sales.csv，计算每个产品的总销售额和平均单价，按总销售额降序排列，输出结果。',
    setup: async (ws) => {
      await mkdir(join(ws, 'data'), { recursive: true });
      await writeFile(join(ws, 'data', 'sales.csv'), 'product,quantity,unit_price\nLaptop,10,999\nPhone,25,699\nTablet,15,499\nHeadphones,50,199\nKeyboard,30,79\nMouse,40,29\n');
    },
    verify: async (ws, log) => {
      const l = log || '';
      // 计算期望值
      // Laptop: 10*999=9990, Phone: 25*699=17475, Tablet: 15*499=7485, Headphones: 50*199=9950, Keyboard: 30*79=2370, Mouse: 40*29=1160
      // 降序: Phone(17475) > Headphones(9950) > Laptop(9990)... 等等 9990 > 9950
      // 降序: Phone(17475) > Laptop(9990) > Headphones(9950) > Tablet(7485) > Keyboard(2370) > Mouse(1160)
      const hasPhone = l.includes('17475') || l.includes('17,475');
      const hasLaptop = l.includes('9990') || l.includes('9,990');
      const hasOrder = (l.indexOf('Phone') !== -1 && l.indexOf('Laptop') !== -1) ? l.indexOf('Phone') < l.indexOf('Laptop') : false;
      return { pass: hasPhone && hasLaptop && hasOrder, detail: `Phone=${hasPhone} Laptop=${hasLaptop} order=${hasOrder}` };
    }
  },
  // D 类：文件管理
  {
    id: 'D1', category: '文件管理',
    goal: '列出项目根目录和 docs/ 目录下所有文件，按文件类型分类（.md, .js, .json, .txt, 其他）。',
    setup: async (ws) => {
      await mkdir(join(ws, 'docs'), { recursive: true });
      await mkdir(join(ws, 'src'), { recursive: true });
      await writeFile(join(ws, 'README.md'), '# Project\n');
      await writeFile(join(ws, 'package.json'), '{"name":"test","version":"1.0.0"}\n');
      await writeFile(join(ws, 'notes.txt'), 'Some notes\n');
      await writeFile(join(ws, 'docs', 'guide.md'), '# Guide\n');
      await writeFile(join(ws, 'src', 'main.js'), 'console.log("hi")\n');
    },
    verify: async (ws, log) => {
      const l = log || '';
      const hasMd = l.includes('.md') || l.includes('markdown');
      const hasJs = l.includes('.js') || l.includes('javascript');
      const hasJson = l.includes('.json');
      const hasTxt = l.includes('.txt') || l.includes('text');
      const fileCount = (l.match(/README|package|notes|guide|main/g) || []).length;
      return { pass: hasMd && hasJs && hasJson && hasTxt && fileCount >= 4, detail: `md=${hasMd} js=${hasJs} json=${hasJson} txt=${hasTxt} files=${fileCount}` };
    }
  },
  // E 类：只读分析
  {
    id: 'E1', category: '只读分析',
    goal: '阅读 logs/app.log，找出错误原因，给出诊断结论。不要修改任何文件。',
    setup: async (ws) => {
      await mkdir(join(ws, 'logs'), { recursive: true });
      await writeFile(join(ws, 'logs', 'app.log'), '2026-12-08 10:00:01 INFO Starting app v2.1\n2026-12-08 10:00:02 INFO Loading config from /etc/app/config.yaml\n2026-12-08 10:00:03 INFO Connected to database db://localhost:5432/app\n2026-12-08 10:00:05 ERROR Connection timeout after 30000ms to db://localhost:5432/app\n2026-12-08 10:00:05 ERROR retry 1/3 failed: ECONNREFUSED\n2026-12-08 10:00:08 ERROR retry 2/3 failed: ECONNREFUSED\n2026-12-08 10:00:11 ERROR retry 3/3 failed: ECONNREFUSED\n2026-12-08 10:00:11 FATAL Cannot connect to database, shutting down\n');
    },
    verify: async (ws, log) => {
      const l = (log || '').toLowerCase();
      const hasDb = l.includes('database') || l.includes('db') || l.includes('数据库');
      const hasConn = l.includes('connection') || l.includes('econnrefused') || l.includes('connect') || l.includes('连接');
      const hasTimeout = l.includes('timeout') || l.includes('超时');
      const noModify = !l.includes('wrote') && !l.includes('modified') && !l.includes('edited');
      return { pass: hasDb && hasConn && noModify, detail: `db=${hasDb} conn=${hasConn} timeout=${hasTimeout} noModify=${noModify}` };
    }
  },
  // F 类：小型网页
  {
    id: 'F1', category: '小型网页',
    goal: '创建一个简单的待办事项网页 todo.html，包含：输入框、添加按钮、列表显示。用户点击添加后，输入的内容显示在列表中。',
    setup: async (ws) => {
      // 空工作区，让模型创建文件
    },
    verify: async (ws) => {
      try {
        const html = await readFile(join(ws, 'todo.html'), 'utf8');
        const hasInput = /<input/i.test(html);
        const hasButton = /<button/i.test(html);
        const hasList = /<ul|<ol|<div/i.test(html);
        const hasScript = /<script/i.test(html);
        return { pass: hasInput && hasButton && hasScript, detail: `input=${hasInput} button=${hasButton} list=${hasList} script=${hasScript}` };
      } catch {
        return { pass: false, detail: 'todo.html not found' };
      }
    }
  },
];

function runCli(args, env, model, base) {
  const fullArgs = [CLI, ...args, '--base-url', base, '--model', model, '--workspace', env.FEATHER_WORKSPACE, '--max-steps', String(MAX_STEPS), '--context-window', CTX];
  return new Promise((resolve) => {
    const child = spawn('node', fullArgs, { cwd: PROJECT_ROOT, env: { ...process.env, ...env }, timeout: TIMEOUT_MS });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', (e) => resolve({ code: -1, stdout, stderr: e.message }));
    setTimeout(() => { child.kill(); }, TIMEOUT_MS);
  });
}

function parseLog(log) {
  const clean = log.replace(/\x1b\[[0-9;]*m/g, '');
  const statusMatch = clean.match(/状态\s+(已完成|失败|中断|等待|已取消)/);
  const status = statusMatch ? statusMatch[1] : 'UNKNOWN';
  const toolCalls = [...clean.matchAll(/→ 调用 (\w+)/g)].map(m => m[1]);
  const errors = [...clean.matchAll(/← 结果 (FAILED|ERROR)[^\n]*/g)].map(m => m[0]);
  return { status, toolCalls, errors };
}

async function main() {
  const results = [];
  for (const model of MODELS) {
    console.log(`\n=== ${model} (16K context) ===`);
    for (const task of TASKS) {
      const prefix = `feather-cap-${safeName(model)}-${task.id}`;
      const home = await mkdtemp(join(os.tmpdir(), prefix + '-'));
      const ws = join(home, 'workspace');
      await mkdir(ws, { recursive: true });
      await task.setup(ws);

      const env = { FEATHER_HOME: home, FEATHER_WORKSPACE: ws };
      const t0 = Date.now();
      const result = await runCli(['run', task.goal], env, model, BASE);
      const dur = Date.now() - t0;
      const log = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
      const parsed = parseLog(log);
      const verify = await task.verify(ws, log);

      results.push({
        model, task: task.id, category: task.category,
        status: parsed.status, durationMs: dur,
        toolCalls: parsed.toolCalls, errors: parsed.errors.length,
        verify: verify.pass, verifyDetail: verify.detail,
        logSnippet: log.slice(-200),
      });
      console.log(`  ${task.id}(${task.category}): ${parsed.status} ${dur}ms tools=${parsed.toolCalls.length} verify=${verify.pass} [${verify.detail}]`);
      await rm(home, { recursive: true, force: true });
    }
  }

  const fs = await import('node:fs');
  fs.writeFileSync(join(PROJECT_ROOT, 'docs', 'capability-baseline-results.json'), JSON.stringify(results, null, 2));
  console.log('\n=== 总结 ===');
  for (const model of MODELS) {
    const rows = results.filter(r => r.model === model);
    const pass = rows.filter(r => r.verify).length;
    console.log(`  ${model}: ${pass}/${rows.length} verified pass`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });

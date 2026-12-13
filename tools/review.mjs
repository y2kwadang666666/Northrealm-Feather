/**
 * Review 受限验证工具（NRF-WO-055-R1 §2）
 *
 * 【做什么】为 Reviewer 提供结构化、参数化的验证能力：
 *   - verify_syntax：对指定文件做语法检查（node --check）
 *   - run_test：运行工作区内已存在的测试脚本（node <path>）
 *
 * 【为什么存在】WO-055 曾给 Reviewer 注册通用 execute_command。R1 §2.1 实测证明：
 *   shell 重定向 `echo X > src/official.js` 可以修改正式源码（哈希实测变化）。
 *   字符串白名单 / cwd 约束不构成文件系统隔离。R1 §2.2 要求：不能提供可靠隔离时，
 *   禁止开放任意命令执行，仅保留能安全实现的验证操作。
 *
 * 【如何实现】
 *   - 不使用 shell（spawn shell:false），argv 数组直传 → 无重定向/管道/&& 注入面。
 *   - 目标路径必须经 workspaceGuard.resolve 校验（越界/符号链接逃逸即拒绝）。
 *   - 只调用 node 可执行文件，子命令固定为 --check 或直接执行脚本文件。
 *   - 不接受 -e / -p / --eval 等可内联任意代码的参数。
 *   - 每个工具返回真实 exitCode / stdout / stderr，供 Reviewer 引用证据。
 *
 * 【安全边界声明（如实）】
 *   这是**应用层参数化约束**，不是操作系统级沙箱。被执行的测试脚本自身若有写文件副作用，
 *   本工具无法阻止。因此 run_test 仅允许运行"工作区内已存在的 .mjs/.js 测试文件"，
 *   且 Harness 在审核前后对比源码哈希（见 task.mjs 的 review 前后 fingerprint）。
 *   一旦检测到正式源码在 Reviewer 阶段被修改，裁决标记 reviewSourceIntegrityViolation。
 *
 * 【与谁关联】core/task.mjs 的 buildRegistry 在 role=reviewer 时注册这两个工具，
 *   替代原先的通用 execute_command。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const NODE_BIN = process.execPath;
const MAX_CAPTURE = 256 * 1024;

function runNode(argv, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', settled = false;
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    const child = spawn(NODE_BIN, argv, { cwd, shell: false, windowsHide: true });
    const abort = () => { try { child.kill(); } catch {} };
    if (signal?.aborted) abort();
    else signal?.addEventListener?.('abort', abort, { once: true });
    child.stdout?.on('data', (d) => { stdout = (stdout + d.toString()).slice(-MAX_CAPTURE); });
    child.stderr?.on('data', (d) => { stderr = (stderr + d.toString()).slice(-MAX_CAPTURE); });
    child.on('error', (e) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ exitCode: -2, stdout, stderr: stderr + '\n[SPAWN_ERROR] ' + e.message });
    });
    child.on('close', (code) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

/** 校验目标文件：必须是工作区内的已存在 .mjs/.js 文件 */
function resolveTarget(args, ctx) {
  const rel = String(args.path ?? args.file ?? '').trim();
  if (!rel) throw new Error('参数错误：path 不能为空');
  if (/(^|[\s;|&`$])node\s+(-e|-p|--eval)/i.test(rel)) throw new Error('禁止内联代码参数');
  const abs = ctx.workspace.resolve(rel);
  const ext = path.extname(abs).toLowerCase();
  if (ext !== '.mjs' && ext !== '.js' && ext !== '.cjs') {
    throw new Error('仅允许检查 .mjs / .js / .cjs 文件');
  }
  if (!fs.existsSync(abs)) throw new Error('文件不存在：' + rel);
  return abs;
}

/** 源码哈希（审核前后对比用） */
export function hashWorkspaceSources(root) {
  const exts = new Set(['.mjs', '.js', '.cjs', '.ts', '.json']);
  const dirs = ['src', 'lib', 'app', 'test', 'tests', 'core'];
  const acc = [];
  for (const d of dirs) {
    const full = path.join(root, d);
    if (!fs.existsSync(full)) continue;
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
        else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) {
          acc.push(path.relative(root, p).split(path.sep).join('/') + ':' + crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex'));
        }
      }
    };
    walk(full);
  }
  return crypto.createHash('md5').update(acc.sort().join('\n')).digest('hex');
}

/**
 * registerReviewTools — 注册 Reviewer 专用受限验证工具（替代通用 execute_command）
 *
 * 【WO-056 P8 收口】实测：run_test 执行的脚本能写正式源码、读/写工作区外文件
 *   （argv 直传无 shell ≠ 代码隔离；事后哈希只能发现部分修改，不能保证未发生）。
 *   当前平台无法提供可靠脚本执行隔离 → 默认只注册安全的 verify_syntax（node --check 不执行代码）。
 *   run_test 需显式 opt-in（allowScriptExecution:true），且仅用于用户明确授权的可信测试环境。
 *
 * @param {object} registry createToolRegistry 实例
 * @param {{allowScriptExecution?:boolean}} opts 是否启用 run_test（默认 false）
 */
export function registerReviewTools(registry, opts = {}) {
  const allowScriptExecution = opts.allowScriptExecution === true;
  registry.register({
    name: 'verify_syntax',
    description: '对指定 .mjs/.js 文件做语法检查（node --check）。参数化、不经 shell、只读，返回真实退出码与 stderr。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对工作区的源码文件路径' } },
      required: ['path'],
    },
    sideEffect: false,
    timeoutMs: 30000,
    handler: async (args, ctx) => {
      let abs;
      try { abs = resolveTarget(args, ctx); }
      catch (e) { return { denied: true, content: e.message }; }
      const r = await runNode(['--check', abs], ctx.workspace.root, 30000, ctx.signal);
      const verdict = r.exitCode === 0 ? 'SYNTAX_OK' : 'SYNTAX_ERROR';
      return {
        verdict, exitCode: r.exitCode,
        content: `[${verdict}] ${args.path}\n` +
          (r.stderr ? '--- stderr ---\n' + r.stderr : '') +
          (r.stdout ? '--- stdout ---\n' + r.stdout : ''),
      };
    },
  });

  // 【WO-056 P8】run_test 默认不注册：它执行任意项目脚本，实测可写源码/读写工作区外，
  // 当前平台无可靠隔离。仅当用户显式 allowScriptExecution:true（可信隔离环境）时才开放。
  if (allowScriptExecution) {
    registry.register({
      name: 'run_test',
      description: '运行工作区内已存在的测试脚本（node <path>）。注意：脚本可执行任意代码，仅在用户显式授权的可信环境启用。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作区的测试脚本路径' },
          args: { type: 'array', items: { type: 'string' }, description: '可选的脚本参数' },
        },
        required: ['path'],
      },
      sideEffect: true,
      timeoutMs: 120000,
      handler: async (args, ctx) => {
        let abs;
        try { abs = resolveTarget(args, ctx); }
        catch (e) { return { denied: true, content: e.message }; }
        const extra = Array.isArray(args.args) ? args.args.map(String) : [];
        const r = await runNode([abs, ...extra], ctx.workspace.root, 120000, ctx.signal);
        return {
          exitCode: r.exitCode,
          content: `[test] ${args.path} exit=${r.exitCode}\n` +
            '--- stdout ---\n' + r.stdout + '\n--- stderr ---\n' + r.stderr,
        };
      },
    });
  }
}

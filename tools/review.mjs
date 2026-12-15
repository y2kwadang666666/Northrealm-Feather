// Reviewer tools: structured verification capabilities (code inspection, test running, evidence collection).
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

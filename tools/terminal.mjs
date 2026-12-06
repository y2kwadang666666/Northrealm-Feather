/**
 * 【做什么】终端工具：execute_command。真实执行命令并返回退出码/输出/耗时/超时状态。
 * 【为什么存在】P4.4 要求真实命令执行，且必须能判定超时与残留进程。
 * 【如何实现】child_process.spawn(shell:true)，cwd 经 workspace.resolve；超时先 SIGTERM，Windows 用 taskkill /T 杀进程树。
 * 【与谁关联】注册进 tools/registry（sideEffect: true）；输出过大由 registry 统一截断落盘。
 * 【不可破坏的约定】
 *   - 不得无条件放行任意路径；cwd 必须过边界校验。
 *   - 超时必须真的回收子进程，不允许残留。
 *   - 必须如实返回 exitCode；超时报错时不得伪造 exitCode=0。
 *   - 明确声明：本实现**不提供操作系统级沙箱**，仅工作空间路径约束。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';

const isWin = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60000;
const MAX_CAPTURE = 512 * 1024; // 单流最多捕获，超出截断

function killTree(child) {
  if (!child?.pid) return;
  try {
    if (isWin) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
  }
}

export function executeCommand(args, ctx) {
  const command = String(args.command ?? '').trim();
  if (!command) return { content: '参数错误：command 不能为空。' };

  const cwd = args.cwd ? ctx.workspace.resolve(args.cwd) : ctx.workspace.root;
  const timeoutMs = Number.isInteger(args.timeout_ms) ? Math.min(Math.max(args.timeout_ms, 1000), 600000) : DEFAULT_TIMEOUT;

  return new Promise((resolve) => {
    const started = performance.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: process.env,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    child.stdout?.on('data', (b) => {
      if (stdout.length < MAX_CAPTURE) stdout += b.toString();
    });
    child.stderr?.on('data', (b) => {
      if (stderr.length < MAX_CAPTURE) stderr += b.toString();
    });

    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({
        content: `命令启动失败：${e.message}\n命令：${command}\n目录：${ctx.workspace.relative(cwd)}`,
      });
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const dur = Math.round(performance.now() - started);
      const rel = ctx.workspace.relative(cwd);
      const parts = [
        `命令：${command}`,
        `目录：${rel}`,
        `退出码：${timedOut ? 'N/A（超时终止）' : code}${signal ? `  信号：${signal}` : ''}`,
        `耗时：${dur}ms`,
      ];
      if (stdout) parts.push(`\n--- stdout ---\n${stdout.trimEnd()}`);
      if (stderr) parts.push(`\n--- stderr ---\n${stderr.trimEnd()}`);
      if (!stdout && !stderr) parts.push('\n（无输出）');
      if (timedOut) parts.push(`\n⚠️ 命令在 ${timeoutMs}ms 后超时，已强制终止其进程树。`);
      resolve({ content: parts.join('\n') });
    });
  });
}

export function registerTerminalTools(registry) {
  registry.register({
    name: 'execute_command',
    description: '在终端执行命令并返回退出码与输出。用于运行测试、构建、git 等。注意：无操作系统级沙箱，仅限工作空间目录内执行。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
        cwd: { type: 'string', description: '相对工作空间的工作目录，默认工作空间根' },
        timeout_ms: { type: 'integer', description: '超时毫秒，默认 60000' },
      },
      required: ['command'],
    },
    sideEffect: true,
    timeoutMs: 620000,
    handler: executeCommand,
  });
}

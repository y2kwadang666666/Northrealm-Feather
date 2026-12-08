/**
 * 【做什么】终端工具：execute_command。真实执行命令并返回退出码/输出/耗时/超时/取消状态。
 * 【为什么存在】P4.4 要求真实命令执行，且必须能判定超时、取消与残留进程。
 * 【如何实现】
 * - child_process.spawn(shell:true)，cwd 经 workspace.resolve（越界即 PATH_DENIED）。
 * - 超时：先 SIGTERM，Windows 用 taskkill /T /F 杀**进程树**（只 kill 父进程会留下孤儿）。
 * - 取消：监听 ctx.signal；一旦 abort，立刻同样杀进程树，并在结果里如实标记"已取消"。
 * （缺陷 D1：旧版完全没接 signal，取消后子进程照跑 —— 这是本轮修复的重点。）
 * - 输出分 stdout/stderr 各自限流，超限只保留头部；完整输出由 registry 统一落 artifact。
 * 【与谁关联】注册进 tools/registry（sideEffect: true）；registry 负责超时兜底与 OUTCOME_UNKNOWN 判定。
 * 【不可破坏的约定】
 * - 不得无条件放行任意路径；cwd 必须过边界校验。
 * - 超时/取消必须真的回收进程树，不允许残留。
 * - 必须如实返回 exitCode；被终止时不得伪造 exitCode=0。
 * - 明确声明：本实现**不提供操作系统级沙箱**，仅工作空间路径约束。
 * - 返回对象里的 cancelled/timedOut 标记是 registry 判定结果语义的依据，不得删除。
 */

import { spawn } from 'node:child_process';
import { checkCommand } from '../runtime/policy.mjs';

const isWin = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60000;
const MAX_CAPTURE = 512 * 1024; // 单流最多捕获，超出截断

/**
 * 杀掉整棵进程树。
 * 【为什么不能只用 child.kill】Windows 上 shell:true 会多一层 cmd.exe，
 * 杀 cmd 不会带走它启动的真正命令，必须 taskkill /T 递归。
 */
function killTree(child) {
  if (!child?.pid) return { attempted: false };
  try {
    if (isWin) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL'); // 负号 = 整个进程组
    }
    return { attempted: true, mode: isWin ? 'taskkill /T /F' : 'SIGKILL(-pgid)' };
  } catch {
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    return { attempted: true, mode: 'child.kill(SIGKILL)' };
  }
}

export function executeCommand(args, ctx) {
  const command = String(args.command ?? '').trim();
  if (!command) return { content: '参数错误：command 不能为空。' };

 // 权限策略：Fail-Closed，命中拒绝就绝不 spawn（不是沙箱，是最小拦截）
  const verdict = checkCommand(command, ctx?.commandPolicy ?? {});
  if (!verdict.allowed) {
    return {
      denied: true,
      content:
        `命令被权限策略拒绝（规则 ${verdict.ruleId}）：${verdict.reason}。\n` +
        `命令：${command}\n` +
        `说明：这是程序侧的策略拦截，不是命令语法错误。请换一种不破坏宿主系统的做法；` +
        `如果确实需要执行，请让用户在配置里显式放行。`,
    };
  }

  const cwd = args.cwd ? ctx.workspace.resolve(args.cwd) : ctx.workspace.root;
  const timeoutMs = Number.isInteger(args.timeout_ms)
    ? Math.min(Math.max(args.timeout_ms, 1000), 600000)
    : DEFAULT_TIMEOUT;

  return new Promise((resolve) => {
    const started = performance.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: process.env,
    });

    const pid = child.pid;

    const cleanup = () => {
      clearTimeout(timer);
      ctx.signal?.removeEventListener?.('abort', onAbort);
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...payload, pid, cancelled, timedOut: timedOut || payload.timedOut === true });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

 /** 取消：与超时走同一套回收逻辑，但语义不同（用户主动 vs 系统超时） */
    const onAbort = () => {
      cancelled = true;
      killTree(child);
    };
    if (ctx.signal) {
      if (ctx.signal.aborted) {
        cancelled = true;
 // 还没启动就已取消：直接收尾，避免 spawn 后立刻泄漏
        killTree(child);
      } else {
        ctx.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (b) => {
      if (stdout.length < MAX_CAPTURE) stdout += b.toString();
    });
    child.stderr?.on('data', (b) => {
      if (stderr.length < MAX_CAPTURE) stderr += b.toString();
    });

    child.on('error', (e) => {
      finish({
        content: `命令启动失败：${e.message}\n命令：${command}\n目录：${ctx.workspace.relative(cwd)}`,
      });
    });

    child.on('close', (code, signal) => {
      const dur = Math.round(performance.now() - started);
 // 防御：回调里绝不能抛裸异常（抛了会变成未捕获异常，直接打死整个进程）
      let rel = '.';
      try { rel = ctx.workspace.relative(cwd); } catch { rel = String(cwd); }
      const parts = [
        `命令：${command}`,
        `目录：${rel}`,
        `进程号：${pid ?? '未知'}`,
        `退出码：${timedOut || cancelled ? 'N/A（被终止）' : code}${signal ? `  信号：${signal}` : ''}`,
        `耗时：${dur}ms`,
      ];
      if (stdout) parts.push(`\n--- stdout ---\n${stdout.trimEnd()}`);
      if (stderr) parts.push(`\n--- stderr ---\n${stderr.trimEnd()}`);
      if (!stdout && !stderr) parts.push('\n（无输出）');
      if (timedOut) parts.push(`\n⚠️ 命令在 ${timeoutMs}ms 后超时，已强制终止其进程树。`);
      if (cancelled) {
        parts.push('\n⚠️ 命令因取消被终止。该命令可能已产生部分副作用，结果未知；请先核验真实状态再决定是否重试。');
      }
      finish({ content: parts.join('\n') });
    });
  });
}

export function registerTerminalTools(registry) {
  registry.register({
    name: 'execute_command',
    description:
      '执行任意终端命令并返回退出码与输出。可用于运行测试、构建、git，以及运行 node/python 等脚本进行计算、数据处理、文件转换（如 node -e "..." 执行表达式或脚本文件）。无操作系统级沙箱，仅限工作空间目录内执行。',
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

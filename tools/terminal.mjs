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
import { moveToTrash } from '../core/trash.mjs';
import path from 'node:path';

const isWin = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60000;
const MAX_CAPTURE = 512 * 1024; // 单流最多捕获，超出截断

/**
 * 【做什么】检测命令是否为工作区内的文件删除操作，返回引导提示。
 * 【设计】不硬拦截（Fail-Open），而是在命令前附加提示，引导模型使用 delete_file（回收站）。
 * 【原因】终端删除命令是正常开发工具的一部分（rm 临时文件、git clean 等），
 *   硬拦截会破坏正常开发流。但需要让模型意识到"工作区删除应该优先走回收站"。
 * 【匹配规则】
 * - git clean（清理未跟踪文件）
 * - git rm（从 Git 索引移除）
 * - rm / del / Remove-Item 指向工作区内路径
 * 【不匹配】系统级删除（盘根/系统目录）——那些已被 policy.mjs 黑名单拦截。
 *
 * @param {string} command
 * @param {string} workspaceRoot - 工作空间根目录
 * @returns {{ isDelete: boolean, hint?: string }}
 */
function detectWorkspaceDelete(command, workspaceRoot) {
  const cmd = String(command || '').trim().toLowerCase();

  // git clean
  if (/\bgit\s+clean\b/.test(cmd)) {
    return {
      isDelete: true,
      hint: '提示：git clean 会永久删除未跟踪文件。如需安全删除，建议先用 delete_file 工具移入回收站，再执行 git clean。',
    };
  }

  // git rm
  if (/\bgit\s+rm\b/.test(cmd)) {
    return {
      isDelete: true,
      hint: '提示：git rm 会从 Git 索引移除文件。如需保留文件内容，建议先用 delete_file 工具移入回收站。',
    };
  }

  // rm / del / Remove-Item 指向工作区内路径
  // 只检测明显的文件删除模式，不拦截所有 rm（如 rm 变量、rm -f /tmp/* 等）
  const rmPatterns = [
    /\brm\s+(-[a-z]+\s+)*[^\s|;&]+/,          // rm [opts] <path>
    /\bdel\s+(-[a-z]+\s+)*[^\s|;&]+/,           // del [opts] <path> (Windows CMD)
    /\bremove-item\b\s+(-[a-z]+\s+)*[^\s|;&]+/, // Remove-Item [opts] <path> (PowerShell)
  ];
  for (const re of rmPatterns) {
    if (re.test(cmd)) {
      // 提取路径部分，检查是否在工作区内
      const match = cmd.match(re);
      if (match) {
        // 粗略判断：如果命令中包含工作区相对路径特征（src/、tests/、.mjs 等）
        const hasWorkspacePath = /(src|tests?|docs|data|config|scripts|node_modules|\.mjs|\.js|\.json|\.md|\.ts)\//.test(match[0]);
        if (hasWorkspacePath) {
          return {
            isDelete: true,
            hint: '提示：检测到工作区文件删除命令。如需安全删除（可恢复），建议使用 delete_file 工具移入回收站。',
          };
        }
      }
    }
  }

  return { isDelete: false };
}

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

  // ── §NRF-WO-038 Git 代理注入 ──
  // 【做什么】检测 git 命令 + 代理配置存在时，注入 GIT_HTTP_PROXY/GIT_HTTPS_PROXY 环境变量。
  // 【原理】Git 原生支持 HTTP_PROXY / HTTPS_PROXY 环境变量（GIT_HTTP_PROXY 优先于 HTTP_PROXY）。
  //   通过 spawn env 注入，不修改用户全局 Git 配置，不影响 Credential Manager 和 SSH Agent。
  // 【SOCKS5】Git 原生不支持 SOCKS5 代理。如果配置的是 SOCKS5，不注入（Git 保持直连行为）。
  //   用户需自行配置 git config http.proxy 或使用 socks5http 等桥接工具。
  const proxyStr = process.env.FEATHER_PROXY || ctx.configObj?.proxy || '';
  let proxyEnv = {};
  if (proxyStr) {
    let parsed;
    try { parsed = new URL(String(proxyStr).trim()); } catch { parsed = null; }
    const scheme = parsed?.protocol?.replace(':', '').toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      // HTTP/HTTPS 代理：Git 原生支持
      proxyEnv = {
        GIT_HTTP_PROXY: String(proxyStr).trim(),
        GIT_HTTPS_PROXY: String(proxyStr).trim(),
      };
    }
    // SOCKS5：不注入（Git 不支持），保持原有行为
  }

  // 合并环境变量：代理 > process.env（代理覆盖系统级 HTTP_PROXY）
  const env = { ...process.env, ...proxyEnv };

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
      env,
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

      // §NRF-WO-038 删除命令引导：检测到工作区删除操作时附加回收站提示
      const delCheck = detectWorkspaceDelete(command, ctx.workspace.root);
      if (delCheck.isDelete && delCheck.hint && !timedOut && !cancelled) {
        parts.push(`\n💡 ${delCheck.hint}`);
      }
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

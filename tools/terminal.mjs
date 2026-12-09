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
import fs from 'node:fs';

const isWin = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60000;
const MAX_CAPTURE = 512 * 1024; // 单流最多捕获，超出截断

/**
 * §NRF-WO-038-R1 【做什么】执行前拦截工作区文件删除命令。
 * 【设计】对常见直接删除命令，在执行前阻止并返回结构化引导，
 *   引导模型使用 delete_file 工具（移入回收站，可恢复）。
 * 【允许通过（不拦截）】
 * - git clean -n：只读预览，不实际删除
 * - git rm --cached：仅从索引移除，不删除工作区文件
 * - 系统级删除（盘根/系统目录）：已被 policy.mjs 黑名单拦截
 * - 非文件删除命令（如 rm 环境变量、git checkout 等）
 * 【拦截规则】
 * | 命令 | 处理 |
 * | rm / rm -rf (工作区路径) | 阻止 |
 * | rmdir / rd /s (工作区路径) | 阻止 |
 * | del / erase (工作区路径) | 阻止 |
 * | PowerShell Remove-Item (工作区路径) | 阻止 |
 * | git clean -f (强制清理) | 阻止 |
 * | git clean -n (只读预览) | 允许 |
 * | git rm (实际删除) | 阻止 |
 * | git rm --cached (仅索引) | 允许 |
 * 【安全边界声明】这是字符串层的最小拦截，不是 OS 级沙箱。
 *   脚本内部 fs.unlink()/shutil.rmtree() 等属于当前执行环境接受的有限安全边界。
 *
 * @param {string} command
 * @param {string} workspaceRoot - 工作空间根目录
 * @returns {{ blocked: boolean, reason?: string, affectedPaths?: string[], hint?: string, allow?: boolean }}
 */
function interceptWorkspaceDelete(command, workspaceRoot) {
  const cmd = String(command || '').trim();
  const lower = cmd.toLowerCase();

  // ── git clean ──
  if (/\bgit\s+clean\b/.test(lower)) {
    // git clean -n：只读预览，允许
    if (/\bgit\s+clean\s+.*-n\b/.test(lower) || /\bgit\s+clean\s+.*--dry-run\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    // git clean -f / -d / -x / -fd 等：强制清理，阻止
    if (/\bgit\s+clean\s+.*(-[a-z]*f|-[a-z]*d|-[a-z]*x|-[a-z]*fd|-[a-z]*fx|-[a-z]*dfx|-[a-z]*fdx)\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git clean 会永久删除未跟踪文件和/或目录，不可恢复。',
        hint: '如需安全删除未跟踪文件，请逐文件使用 delete_file 工具（移入回收站，可恢复），再执行 git status 确认。' +
              '如需预览将被删除的文件，可用 git clean -n（只读，不删除）。',
        affectedPaths: ['(git clean 影响的文件取决于 .gitignore 和工作区状态)'],
      };
    }
    // 普通 git clean（无 -f）：Git 不会实际删除，只提示
    return { blocked: false, allow: true };
  }

  // ── git rm ──
  if (/\bgit\s+rm\b/.test(lower)) {
    // git rm --cached：仅从索引移除，不删除工作区文件
    if (/--cached\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    // git rm（实际删除）：阻止
    const pathMatch = cmd.match(/\bgit\s+rm\s+([^\n|;&]+)/);
    return {
      blocked: true,
      reason: 'git rm 会从 Git 索引移除文件并删除工作区文件，不可恢复。',
      hint: '如需安全删除文件，请逐文件使用 delete_file 工具（移入回收站，可恢复），再执行 git add + git commit。' +
            '如需仅从索引移除但保留工作区文件，可用 git rm --cached（不删除文件）。',
      affectedPaths: pathMatch ? [pathMatch[1].trim()] : ['(git rm 影响的文件)'],
    };
  }

  // ── rm / rmdir / del / rd / Remove-Item ──
  // 只拦截指向工作区相对路径的删除命令
  // 不拦截：rm 环境变量、rm -f /tmp/* 等系统路径、管道中的 rm
  const deletePatterns = [
    // rm [opts] <path>
    { re: /\brm\s+((-[a-z]+\s+)*)(\S+)/, cmd: 'rm' },
    // rmdir [opts] <path>
    { re: /\brmdir\s+((-[a-z]+\s+)*)(\S+)/, cmd: 'rmdir' },
    // rd /s <path> (Windows)
    { re: /\brd\s+\/s\s+(\S+)/, cmd: 'rd /s' },
    // del [opts] <path> (Windows CMD)
    { re: /\bdel\s+((-[a-z]+\s+)*)(\S+)/, cmd: 'del' },
    // erase [opts] <path> (Windows CMD, del 的别名)
    { re: /\berase\s+((-[a-z]+\s+)*)(\S+)/, cmd: 'erase' },
    // PowerShell Remove-Item [opts] <path>
    { re: /\bRemove-Item\s+((-[a-zA-Z]+\s+)*)(\S+)/, cmd: 'Remove-Item' },
  ];

  for (const { re, cmd: cmdName } of deletePatterns) {
    const match = cmd.match(re);
    if (!match) continue;
    const targetPath = match[match.length - 1]; // 最后一个捕获组是路径

    // 跳过：环境变量（rm VARNAME）——环境变量名通常是大写+下划线（如 PATH、NODE_ENV）
    // 不用 /i 标志，避免误判 "tempdir"、"file.txt" 等普通文件名为环境变量
    if (/^[A-Z][A-Z_0-9]*$/.test(targetPath) && !targetPath.includes('/') && !targetPath.includes('\\')) continue;
    if (targetPath.startsWith('>') || targetPath.startsWith('|') || targetPath.startsWith('<')) continue;
    // 跳过系统路径（C:\, /usr/, /etc/, /tmp/ 等）——那些应由 policy.mjs 或用户自行判断
    if (/^([a-z]:[\\\/]|\/(usr|etc|boot|proc|sys|dev|var|home)\/)/i.test(targetPath)) continue;
    // 通配符 * 不拦截（可能是清理临时文件）
    if (targetPath.includes('*')) continue;

    // 解析为绝对路径，检查是否在工作区内
    let absTarget;
    try {
      absTarget = path.resolve(workspaceRoot, targetPath);
    } catch { continue; }

    const realRoot = fs.realpathSync(workspaceRoot);
    if (!absTarget.startsWith(realRoot + path.sep) && absTarget !== realRoot) continue;

    // 确认目标存在
    if (!fs.existsSync(absTarget)) continue;

    return {
      blocked: true,
      reason: `检测到 ${cmdName} 命令将删除工作区文件：${targetPath}`,
      hint: `如需安全删除（可恢复），请使用 delete_file 工具：delete_file(path="${targetPath}")。` +
            '这会将文件移入 .feather-trash/ 回收站，随时可用 restore_file 恢复。',
      affectedPaths: [targetPath],
    };
  }

  return { blocked: false, allow: true };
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

  // ── §NRF-WO-038-R1 执行前删除拦截 ──
  // 对常见工作区文件删除命令，在执行前阻止并引导使用 delete_file（回收站）。
  // 不硬拦截系统级命令（policy.mjs 已处理），只拦截工作区内的直接删除。
  const delIntercept = interceptWorkspaceDelete(command, ctx.workspace.root);
  if (delIntercept.blocked) {
    return {
      denied: true,
      content:
        `⛔ 命令被拦截（工作区文件删除保护）：\n` +
        `原因：${delIntercept.reason}\n` +
        `受影响：${delIntercept.affectedPaths?.join(', ') || '未知'}\n` +
        `命令：${command}\n\n` +
        `💡 ${delIntercept.hint}\n` +
        `此命令未被执行，文件未被删除。`,
    };
  }

  const cwd = args.cwd ? ctx.workspace.resolve(args.cwd) : ctx.workspace.root;
  const timeoutMs = Number.isInteger(args.timeout_ms)
    ? Math.min(Math.max(args.timeout_ms, 1000), 600000)
    : DEFAULT_TIMEOUT;

  // ── §NRF-WO-038-R1 Git 代理注入（修正） ──
  // 【验证结论】GIT_HTTP_PROXY / GIT_HTTPS_PROXY 不被 Git 2.55 识别（实测超时，0 请求）。
  //   Git 识别标准环境变量 http_proxy / HTTPS_PROXY（实测 "Proxy CONNECT aborted" 证明经过代理）。
  // 【修正】改用标准 http_proxy / HTTPS_PROXY 环境变量注入。
  //   只注入 git 命令，不影响其他命令和模型服务。
  // 【SOCKS5】Git/libcurl 支持 socks5h:// 协议（代理端 DNS 解析）。
  //   注入 socks5h://host:port 到 http_proxy/HTTPS_PROXY。
  // 【模型/代理分离】模型调用（core/loop.mjs → models/）只用 baseURL 直连本地，
  //   不读 proxy 配置。只有 git 命令和 http_get 工具读 proxy。
  const proxyStr = process.env.FEATHER_PROXY || ctx.configObj?.proxy || '';
  let proxyEnv = {};
  if (proxyStr) {
    const proxyTrimmed = String(proxyStr).trim();
    let parsed;
    try { parsed = new URL(proxyTrimmed); } catch { parsed = null; }
    if (parsed) {
      const scheme = parsed.protocol.replace(':', '').toLowerCase();
      if (scheme === 'http' || scheme === 'https') {
        // 只有 git 命令注入代理
        if (/\bgit\b/.test(command.toLowerCase())) {
          proxyEnv = {
            http_proxy: proxyTrimmed,
            HTTPS_PROXY: proxyTrimmed,
          };
        }
      } else if (scheme === 'socks5') {
        // Git/libcurl 支持 socks5h://（代理端 DNS 解析）
        // 构造 socks5h URL：socks5h://[user:pass@]host:port
        const auth = parsed.username ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@` : '';
        const socks5hUrl = `socks5h://${auth}${parsed.hostname}:${parsed.port}`;
        if (/\bgit\b/.test(command.toLowerCase())) {
          proxyEnv = {
            http_proxy: socks5hUrl,
            HTTPS_PROXY: socks5hUrl,
          };
        }
      }
    }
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

      // §NRF-WO-038-R1：删除命令已在执行前拦截（interceptWorkspaceDelete），
      //   不再需要在执行后追加提示。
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

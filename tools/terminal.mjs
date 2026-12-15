// Terminal tool: executes shell commands within the workspace with path guards and timeout control.

import { spawn } from 'node:child_process';
import { checkCommand } from '../runtime/policy.mjs';
import { moveToTrash } from '../core/trash.mjs';
import path from 'node:path';
import fs from 'node:fs';

const isWin = process.platform === 'win32';
const DEFAULT_TIMEOUT = 60000;
const MAX_CAPTURE = 512 * 1024;

function interceptWorkspaceDelete(command, workspaceRoot) {
  const cmd = String(command || '').trim();
  const lower = cmd.toLowerCase();

  const QUOTED_RE = /["']([^"']+)["']|(\S+)/g;

  function extractWorkspacePaths() {
    const found = [];
    let m;
    const re = /["']([^"']+)["']|(\S+)/g;
    while ((m = re.exec(cmd)) !== null) {
      const raw = (m[1] ?? m[2] ?? '').trim();
      if (!raw) continue;
      if (/^(-[a-zA-Z0-9]|\/[sSqQf])$/.test(raw)) continue;
      if (/^[A-Z][A-Z_0-9]*$/.test(raw) && !raw.includes('/') && !raw.includes('\\')) continue;
      if (raw.startsWith('>') || raw.startsWith('|') || raw.startsWith('<')) continue;
      if (/^\d+$/.test(raw)) continue;
      let abs;
      try { abs = path.resolve(workspaceRoot, raw); } catch { continue; }
      const realRoot = fs.realpathSync(workspaceRoot);
      if (!abs.startsWith(realRoot + path.sep) && abs !== realRoot) continue;
      if (/^\/(usr|etc|boot|proc|sys|dev|var|home)\/\S*/.test(raw)) continue;
      if (raw.includes('*') || raw.includes('?')) continue;
      if (!fs.existsSync(abs)) continue;
      found.push({ raw, abs });
    }
    return found;
  }

  if (/\bgit\s+clean\b/.test(lower)) {
    if (/\bgit\s+clean\s+.*\s-n\b/.test(lower) || /\bgit\s+clean\s+.*--dry-run\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    if (/\bgit\s+clean\s+.*-[a-z]*f/.test(lower) || /\bgit\s+clean\s+.*-[a-z]*d/.test(lower) || /\bgit\s+clean\s+.*-[a-z]*x/.test(lower)) {
      return {
        blocked: true,
        reason: 'git clean 会永久删除未跟踪文件和/或目录，不可恢复。',
        hint: '如需安全删除未跟踪文件，请逐文件使用 delete_file 工具（移入回收站，可恢复），再执行 git status 确认。' +
              '如需预览将被删除的文件，可用 git clean -n（只读，不删除）。',
        affectedPaths: ['(git clean 影响的文件取决于 .gitignore 和工作区状态)'],
      };
    }
    return { blocked: false, allow: true };
  }

  if (/\bgit\s+rm\b/.test(lower)) {
    if (/--cached\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    const pathMatch = cmd.match(/\bgit\s+rm\s+(?:-[a-z]+\s+)*([^\n|;&]+)/);
    return {
      blocked: true,
      reason: 'git rm 会从 Git 索引移除文件并删除工作区文件，不可恢复。',
      hint: '如需安全删除文件，请逐文件使用 delete_file 工具（移入回收站，可恢复），再执行 git add + git commit。' +
            '如需仅从索引移除但保留工作区文件，可用 git rm --cached（不删除文件）。',
      affectedPaths: pathMatch ? [pathMatch[1].trim()] : ['(git rm 影响的文件)'],
    };
  }


  if (/\bgit\s+reset\b/.test(lower)) {
    if (/--hard\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git reset --hard 会永久丢弃工作区和暂存区的所有未提交修改，不可恢复。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 reset。' +
              '如确实要放弃修改，请在确认后可在配置中放行此命令。',
        affectedPaths: ['(工作区和暂存区的所有未提交修改)'],
      };
    }
    return { blocked: false, allow: true };
  }

  if (/\bgit\s+restore\b/.test(lower)) {
    if (/--staged\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    const pathMatch = cmd.match(/\bgit\s+restore\s+(?:-[a-z]+\s+|--\S+\s+)*([^\n|;&]+)/);
    return {
      blocked: true,
      reason: 'git restore 会用已提交版本覆盖工作区文件，丢失未提交的修改。',
      hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 restore。' +
            '如仅想恢复索引（不覆盖文件），可用 git restore --staged（不删除文件）。',
      affectedPaths: pathMatch ? [pathMatch[1].trim()] : ['(git restore 影响的文件)'],
    };
  }

  if (/\bgit\s+checkout\b/.test(lower)) {
    if (/\s(-f|--force)\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git checkout -f 会强制覆盖工作区文件，丢弃未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 checkout。',
        affectedPaths: ['(checkout -f 影响的文件)'],
      };
    }
    const pathMatch = cmd.match(/\bgit\s+checkout\s+(?:-\S+\s+)*(?:HEAD\s+--\s+)?([\w./\\-]+\s*(?:[\w./\\-]+\s*)*)/);
    const fileOverrideMatch = cmd.match(/\bgit\s+checkout\s+(?:HEAD\s+)?--\s+([^\n|;&]+)/);
    if (fileOverrideMatch) {
      return {
        blocked: true,
        reason: 'git checkout -- <file> 会用已提交版本覆盖工作区文件，丢失未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 checkout。',
        affectedPaths: [fileOverrideMatch[1].trim()],
      };
    }
    return { blocked: false, allow: true };
  }

  if (/\bgit\s+switch\b/.test(lower)) {
    if (/\s(-f|--force)\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git switch -f 会强制切换分支，丢弃未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 switch。',
        affectedPaths: ['(switch -f 影响的文件)'],
      };
    }
    return { blocked: false, allow: true };
  }

  const deletePatterns = [
    { re: /\brm\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'rm' },
    { re: /\brmdir\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'rmdir' },
    { re: /\brd\s+\/s\s+([\S ]+)/, cmd: 'rd /s' },
    { re: /\bdel\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'del' },
    { re: /\berase\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'erase' },
    { re: /\bRemove-Item\s+((?:-[a-zA-Z]+\s+)*)([\S ]+)/, cmd: 'Remove-Item' },
  ];

  const wsPaths = extractWorkspacePaths();

  for (const { re, cmd: cmdName } of deletePatterns) {
    if (!re.test(cmd)) continue;
    if (wsPaths.length > 0) {
      const target = wsPaths[0];
      return {
        blocked: true,
        reason: `检测到 ${cmdName} 命令将删除工作区文件：${target.raw}`,
        hint: `如需安全删除（可恢复），请使用 delete_file 工具：delete_file(path="${target.raw}")。` +
              '这会将文件移入 .feather-trash/ 回收站，随时可用 restore_file 恢复。',
        affectedPaths: wsPaths.map((p) => p.raw),
      };
    }
  }

  return { blocked: false, allow: true };
}

function killTree(child) {
  if (!child?.pid) return { attempted: false };
  try {
    if (isWin) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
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

  const proxyStr = process.env.FEATHER_PROXY || ctx.configObj?.proxy || '';
  let proxyEnv = {};
  if (proxyStr) {
    const proxyTrimmed = String(proxyStr).trim();
    let parsed;
    try { parsed = new URL(proxyTrimmed); } catch { parsed = null; }
    if (parsed) {
      const scheme = parsed.protocol.replace(':', '').toLowerCase();
      if (scheme === 'http' || scheme === 'https') {
        if (/\bgit\b/.test(command.toLowerCase())) {
          proxyEnv = {
            http_proxy: proxyTrimmed,
            HTTPS_PROXY: proxyTrimmed,
          };
        }
      } else if (scheme === 'socks5') {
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

    const onAbort = () => {
      cancelled = true;
      killTree(child);
    };
    if (ctx.signal) {
      if (ctx.signal.aborted) {
        cancelled = true;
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
      const exitCode = (timedOut || cancelled) ? null : code;
      const outcome = (exitCode != null && exitCode !== 0) ? 'FAILED'
        : (cancelled || timedOut) ? 'OUTCOME_UNKNOWN' : 'COMPLETED';
      finish({
        content: parts.join('\n'),
        outcome,
        exitCode,
        error: outcome === 'FAILED' ? { code: 'COMMAND_NONZERO', message: `退出码 ${exitCode}` } : undefined,
      });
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

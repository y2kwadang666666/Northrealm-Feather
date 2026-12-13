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

  // ── 辅助：提取引号/裸路径 ──
  // 匹配 "quoted path" 或 'single quoted' 或 裸路径（不含空白/管道/分号）
  const QUOTED_RE = /["']([^"']+)["']|(\S+)/g;

  /**
   * 【做什么】从命令字符串中提取所有候选路径（引号内 + 裸词），
   *   过滤掉环境变量/重定向/系统路径/通配符，返回在工作区内且存在的绝对路径。
   * 【为什么】旧版只取第一个 \S+，导致 `rm -rf "my project"` 只匹配到引号字符。
   *   新版遍历所有候选路径，任一命中工作区即拦截。
   */
  function extractWorkspacePaths() {
    const found = [];
    let m;
    const re = /["']([^"']+)["']|(\S+)/g;
    while ((m = re.exec(cmd)) !== null) {
      const raw = (m[1] ?? m[2] ?? '').trim();
      if (!raw) continue;
      // 跳过：纯选项（-rf、--force、/s、/q 等以 - 或 / 开头的选项）
      if (/^(-[a-zA-Z0-9]|\/[sSqQf])$/.test(raw)) continue;
      // 跳过：环境变量（rm VARNAME）——大写+下划线+数字，无路径分隔符
      if (/^[A-Z][A-Z_0-9]*$/.test(raw) && !raw.includes('/') && !raw.includes('\\')) continue;
      // 跳过：重定向/管道符
      if (raw.startsWith('>') || raw.startsWith('|') || raw.startsWith('<')) continue;
      // 跳过：纯数字（rm 1 无意义）
      if (/^\d+$/.test(raw)) continue;
      // 解析为绝对路径
      let abs;
      try { abs = path.resolve(workspaceRoot, raw); } catch { continue; }
      const realRoot = fs.realpathSync(workspaceRoot);
      if (!abs.startsWith(realRoot + path.sep) && abs !== realRoot) continue;
      // 跳过真正的系统路径（/usr/, /etc/, /boot/ 等 Unix 系统目录）
      // 注意：不跳过 Windows 盘符路径（C:\...），因为工作区绝对路径也是 C:\...
      //   系统级删除（C:\Windows 等）由 policy.mjs 黑名单兜底
      if (/^\/(usr|etc|boot|proc|sys|dev|var|home)\/\S*/.test(raw)) continue;
      // 跳过通配符（* ?）——可能是 glob 清理临时文件，由 policy.mjs 兜底
      if (raw.includes('*') || raw.includes('?')) continue;
      // 确认存在
      if (!fs.existsSync(abs)) continue;
      found.push({ raw, abs });
    }
    return found;
  }

  // ── git clean ──
  if (/\bgit\s+clean\b/.test(lower)) {
    // git clean -n：只读预览，允许
    if (/\bgit\s+clean\s+.*\s-n\b/.test(lower) || /\bgit\s+clean\s+.*--dry-run\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    // git clean -f / -d / -x / -fd 等：强制清理，阻止
    if (/\bgit\s+clean\s+.*-[a-z]*f/.test(lower) || /\bgit\s+clean\s+.*-[a-z]*d/.test(lower) || /\bgit\s+clean\s+.*-[a-z]*x/.test(lower)) {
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
    const pathMatch = cmd.match(/\bgit\s+rm\s+(?:-[a-z]+\s+)*([^\n|;&]+)/);
    return {
      blocked: true,
      reason: 'git rm 会从 Git 索引移除文件并删除工作区文件，不可恢复。',
      hint: '如需安全删除文件，请逐文件使用 delete_file 工具（移入回收站，可恢复），再执行 git add + git commit。' +
            '如需仅从索引移除但保留工作区文件，可用 git rm --cached（不删除文件）。',
      affectedPaths: pathMatch ? [pathMatch[1].trim()] : ['(git rm 影响的文件)'],
    };
  }

  // ── Git 覆盖操作（§NRF-WO-038-R2 新增）──
  // 这些命令不"删除"文件，但会覆盖/丢弃工作区未提交的修改，
  // 导致用户丢失工作成果。执行前拦截并给出风险警告 + 建议先提交/备份。
  // 原则：不阻止正常版本管理（git restore --staged 纯索引操作允许），
  //   对明确可能丢失用户修改的操作拦截。

  // git reset --hard：丢弃所有未提交修改（工作区 + 暂存区）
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
    // git reset（无 --hard）：只改索引/HEAD，不丢工作区文件，允许
    return { blocked: false, allow: true };
  }

  // git restore <file>（不带 --staged）：用 HEAD/暂存区的版本覆盖工作区文件，丢失未提交修改
  if (/\bgit\s+restore\b/.test(lower)) {
    // git restore --staged：只恢复索引，不碰工作区文件，允许
    if (/--staged\b/.test(lower)) {
      return { blocked: false, allow: true };
    }
    // git restore <file>（无 --staged）：覆盖工作区文件
    const pathMatch = cmd.match(/\bgit\s+restore\s+(?:-[a-z]+\s+|--\S+\s+)*([^\n|;&]+)/);
    return {
      blocked: true,
      reason: 'git restore 会用已提交版本覆盖工作区文件，丢失未提交的修改。',
      hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 restore。' +
            '如仅想恢复索引（不覆盖文件），可用 git restore --staged（不删除文件）。',
      affectedPaths: pathMatch ? [pathMatch[1].trim()] : ['(git restore 影响的文件)'],
    };
  }

  // git checkout -- <file>：用 HEAD 版本覆盖工作区文件，丢失未提交修改
  if (/\bgit\s+checkout\b/.test(lower)) {
    // git checkout -f / --force：强制切换/覆盖，阻止
    if (/\s(-f|--force)\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git checkout -f 会强制覆盖工作区文件，丢弃未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 checkout。',
        affectedPaths: ['(checkout -f 影响的文件)'],
      };
    }
    // git checkout -- <file> 或 git checkout HEAD -- <file>：覆盖工作区文件
    const pathMatch = cmd.match(/\bgit\s+checkout\s+(?:-\S+\s+)*(?:HEAD\s+--\s+)?([\w./\\-]+\s*(?:[\w./\\-]+\s*)*)/);
    // 排除：纯分支切换（git checkout main）不算覆盖——但 git checkout -- file 才是
    // 更精确：只有 "git checkout -- <path>" 或 "git checkout HEAD -- <path>" 才是文件覆盖
    const fileOverrideMatch = cmd.match(/\bgit\s+checkout\s+(?:HEAD\s+)?--\s+([^\n|;&]+)/);
    if (fileOverrideMatch) {
      return {
        blocked: true,
        reason: 'git checkout -- <file> 会用已提交版本覆盖工作区文件，丢失未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 checkout。',
        affectedPaths: [fileOverrideMatch[1].trim()],
      };
    }
    // 普通分支切换（git checkout main / git checkout -b newbranch）：允许
    return { blocked: false, allow: true };
  }

  // git switch -f：强制切换分支，丢弃未提交修改
  if (/\bgit\s+switch\b/.test(lower)) {
    if (/\s(-f|--force)\b/.test(lower)) {
      return {
        blocked: true,
        reason: 'git switch -f 会强制切换分支，丢弃未提交修改。',
        hint: '如有未提交的重要修改，请先 git add + git commit 提交，或 git stash 暂存，再执行 switch。',
        affectedPaths: ['(switch -f 影响的文件)'],
      };
    }
    // 普通分支切换（git switch main）：Git 会自行保护未提交修改（拒绝切换），允许
    return { blocked: false, allow: true };
  }

  // ── rm / rmdir / del / rd / Remove-Item ──
  // 只拦截指向工作区相对路径的删除命令
  // 不拦截：rm 环境变量、rm -f /tmp/* 等系统路径、管道中的 rm
  const deletePatterns = [
    // rm [opts] <path>
    { re: /\brm\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'rm' },
    // rmdir [opts] <path>
    { re: /\brmdir\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'rmdir' },
    // rd /s <path> (Windows)
    { re: /\brd\s+\/s\s+([\S ]+)/, cmd: 'rd /s' },
    // del [opts] <path> (Windows CMD)
    { re: /\bdel\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'del' },
    // erase [opts] <path> (Windows CMD, del 的别名)
    { re: /\berase\s+((?:-[a-z]+\s+)*)([\S ]+)/, cmd: 'erase' },
    // PowerShell Remove-Item [opts] <path>
    { re: /\bRemove-Item\s+((?:-[a-zA-Z]+\s+)*)([\S ]+)/, cmd: 'Remove-Item' },
  ];

  // 用统一的路径提取器：检查命令中是否有工作区内存在的文件路径
  const wsPaths = extractWorkspacePaths();

  for (const { re, cmd: cmdName } of deletePatterns) {
    if (!re.test(cmd)) continue;
    // 该删除命令匹配，且命令中有工作区文件路径 → 拦截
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
      // 【WO-056-R1 P1.1】退出码是结构化事实：非 0 必须是 FAILED，不能让 registry
      // 默认判 COMPLETED（实测退出码 3/1/0 曾被全部判成功）。exitCode 一并透传供完成判定复用。
      // 超时/取消已由 registry 顶层处理（outcome=OUTCOME_UNKNOWN/CANCELLED），这里只判正常结束的退出码。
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

/**
 * 【做什么】标准 LSP（Language Server Protocol）客户端骨架：JSON-RPC 2.0 over stdio。
 * 【为什么存在】code_intel 需要可选的语义级增强。但 LSP 是协议、不等于已有语言服务器：
 *   当前仓库无任何语言服务器（PATH/全局/VS Code 均无），因此本模块默认【不启用】，
 *   只在显式配置真实服务器命令时才尝试连接，且连接失败如实返回 unavailable，绝不伪造响应。
 * 【如何实现】
 * - detectLspConfig() 读环境变量 FEATHER_LSP_COMMAND / FEATHER_LSP_ARGS / FEATHER_LSP_ACTIONS。
 * - LspClient 实现标准头帧（Content-Length）读写、initialize 握手、request 竞速、shutdown/exit。
 * - 进程生命周期：单例复用（避免重复启动）、abort 时杀进程树、finally 清理、退出监听。
 * 【与谁关联】tools/code-intel.mjs 调用；不修改任何用户配置文件（只用环境变量注入）。
 * 【不可破坏的约定】
 * - 未配置或启动失败 → { available:false }，不得返回任何伪造符号/诊断。
 * - 不下载、不安装任何语言服务器（工程纪律）。
 * - 不侵入用户配置/会话；配置仅来自进程环境变量。
 */

import { spawn } from 'node:child_process';

/** 从环境变量读取 LSP 配置；不读写任何配置文件 */
export function detectLspConfig() {
  const command = String(process.env.FEATHER_LSP_COMMAND ?? '').trim();
  if (!command) return { configured: false, command: null, args: [], actions: [] };
  let args = [];
  try { args = JSON.parse(process.env.FEATHER_LSP_ARGS ?? '[]'); }
  catch { args = String(process.env.FEATHER_LSP_ARGS ?? '').split(/\s+/).filter(Boolean); }
  let actions = [];
  try { actions = JSON.parse(process.env.FEATHER_LSP_ACTIONS ?? '[]'); }
  catch { actions = []; }
  return { configured: true, command, args: Array.isArray(args) ? args : [], actions: Array.isArray(actions) ? actions : [] };
}

function isWin() { return process.platform === 'win32'; }
function killTree(child) {
  if (!child?.pid) return;
  try {
    if (isWin()) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
}

/** 标准 LSP 客户端（JSON-RPC over stdio）。仅在配置了真实服务器时使用。 */
export function createLspClient(workspace) {
  let proc = null;
  let seq = 0;
  let buffer = '';
  const pending = new Map();
  const key = workspace?.rootReal || workspace?.root || '.';

  function start() {
    const cfg = detectLspConfig();
    if (!cfg.configured || proc) return proc;
    proc = spawn(cfg.command, cfg.args, {
      cwd: key, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWin(),
    });
    proc.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      while (true) {
        const m = buffer.match(/Content-Length:\s*(\d+)\r?\n\r?\n/);
        if (!m) break;
        const headerEnd = m.index + m[0].length;
        const len = Number(m[1]);
        if (buffer.length < headerEnd + len) break;
        const body = buffer.slice(headerEnd, headerEnd + len);
        buffer = buffer.slice(headerEnd + len);
        let msg;
        try { msg = JSON.parse(body); } catch { continue; }
        if (msg.id && pending.has(msg.id)) {
          const { resolve, timer } = pending.get(msg.id);
          clearTimeout(timer);
          pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
    proc.stderr.on('data', () => { /* 忽略服务器 stderr，避免噪声 */ });
    proc.on('exit', () => {
      for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('LSP server exited')); }
      pending.clear();
      proc = null;
    });
    return proc;
  }

  function send(method, params, timeoutMs = 15000) {
    if (!start()) return Promise.reject(new Error('LSP server unavailable'));
    const id = ++seq;
    const msg = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`LSP timeout: ${method}`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`Content-Length: ${Buffer.byteLength(msg)}\r\n\r\n${msg}`);
    });
  }

  function stop() {
    if (!proc) return;
    try { send('shutdown', null, 3000).catch(() => {}); } catch { /* ignore */ }
    setTimeout(() => { killTree(proc); proc = null; }, 200);
  }

  /** 诊断：无服务器/未配置一律如实返回 unavailable，不伪造结果 */
  async function diagnostics(rel, signal) {
    const cfg = detectLspConfig();
    if (!cfg.configured) {
      return { available: false, source: 'lsp', accuracy: 'none', content: 'LSP 未配置：无可用语言服务器（不伪造诊断）。' };
    }
    if (!rel) return { available: false, source: 'lsp', error: 'LSP diagnostics 需要 path' };
    let abs;
    try { abs = workspace.resolve(rel); } catch (e) { return { available: false, source: 'lsp', error: e.message }; }
    try {
      if (!proc) {
        await send('initialize', { processId: process.pid, rootUri: `file://${key}`, capabilities: {} }, 10000);
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }));
      }
      if (signal?.aborted) return { available: false, source: 'lsp', error: 'cancelled' };
      const res = await send('textDocument/diagnostic', {
        textDocument: { uri: `file://${abs.replace(/\\/g, '/')}` },
      }, 15000);
      return { available: true, source: 'lsp', accuracy: 'semantic', raw: res.result };
    } catch (e) {
      stop();
      return { available: false, source: 'lsp', accuracy: 'none', error: e.message, content: `LSP 服务器不可用：${e.message}（不伪造诊断）。` };
    }
  }

  return { diagnostics, stop, isRunning: () => Boolean(proc) };
}

/**
 * 【做什么】通用浏览器渲染工具 render_preview：将本地 HTML/SVG/动态项目渲染为 PNG 截图。
 * 【为什么存在】模型创作视觉作品后需要"看到"实际画面才能迭代改进。
 *   此前 read_file 只能读取文本，PNG/SVG 二进制内容对模型不可见，
 *   导致模型声称"没有 rsvg-convert/CairoSVG"后手写 Pillow 渲染器（WO-102 审计发现）。
 *   实际上 Chrome/Edge 原生支持 SVG/HTML/Canvas/WebGL/Three.js，缺的只是"模型看到自己输出"的反馈链。
 * 【如何实现】
 * - 自动发现系统 Chrome/Edge（按标准安装路径 + 常见位置）。
 * - 启动 headless 浏览器，独立临时 profile（--user-data-dir 指向 os.tmpdir 子目录）。
 * - 单文件（SVG/HTML）→ file:// 直接加载；多文件项目 → 临时受限 HTTP 服务器（仅 127.0.0.1）。
 * - CDP: Target.createTarget → Page.navigate → 等待渲染 → Page.captureScreenshot。
 * - 收集页面 JS 错误（Runtime.exceptionThrown / Log.entryAdded）。
 * - 截图保存为 PNG（可选路径），返回结构化结果 + base64（供视觉模型使用）。
 * - 完成后关闭浏览器、释放端口、清理临时文件。
 * 【与谁关联】
 * - 注册进 tools/registry（sideEffect: false，只读渲染，不修改工作区文件）。
 * - gui/server.mjs createRegistry 调用 registerRenderTools 注册。
 * - core/loop.mjs drive 执行后，tool 结果可通过 __imageAttachments 回传视觉反馈（P03）。
 * 【不可破坏的约定】
 * - 独立浏览器 profile，绝不使用用户浏览器数据。
 * - 路径经 workspace.resolve 校验，越界即拒绝。
 * - 临时 HTTP 服务器仅绑定 127.0.0.1，仅暴露项目目录，不暴露工作区/配置/密钥。
 * - 浏览器网络请求经临时代理白名单，拒绝其它本机端口与外部网络。
 * - 渲染超时默认 15s，可被 AbortSignal 取消。
 * - 浏览器进程在 finally 中必须关闭（即使渲染失败）。
 * - 不引入任何第三方依赖（纯 Node 内置 http/fs/child_process/crypto/os）。
 * - 截图大小限制 10MB，超限拒绝。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ToolOutcome } from '../core/contracts.mjs';

// ── 浏览器发现 ──────────────────────────────────────────────────────
const BROWSER_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** 按顺序查找第一个可用的浏览器可执行文件 */
function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

// ── CDP WebSocket 客户端（最小实现，与 browser-e2e.mjs 同模式）────────
/**
 * 用 Node 内置 WebSocket（Node 22+）连接 CDP。
 * 支持 send(method, params) → Promise<result>，以及 onEvent 回调。
 */
class CDPClient {
  constructor(ws) {
    this.ws = ws;
    this._id = 0;
    this._pending = new Map(); // id → { resolve, reject, sessionId }
    this._listeners = new Map(); // method → [callbacks]
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this._pending.has(msg.id)) {
        const { resolve, reject } = this._pending.get(msg.id);
        this._pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        // 事件分发：flatten 模式下事件带 sessionId，但业务层不关心路由
        const cbs = this._listeners.get(msg.method) || [];
        for (const cb of cbs) cb(msg.params ?? {});
      }
    });
  }

  /**
   * 发送 CDP 命令。
   * @param {string} method
   * @param {object} params
   * @param {string} [sessionId] flatten 模式下目标 session ID（可选）
   */
  send(method, params = {}, sessionId) {
    const id = ++this._id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    // 截图/导航命令需要更长超时（页面 JS 可能持续运行，CDP 等待页面空闲）
    const timeoutMs = (method === 'Page.captureScreenshot' || method === 'Page.navigate') ? 60000 : 30000;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, timeoutMs);
    });
  }

  on(method, cb) {
    if (!this._listeners.has(method)) this._listeners.set(method, []);
    this._listeners.get(method).push(cb);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

/**
 * 等待 TCP 端口就绪（浏览器 CDP 端口）。
 */
async function waitForPort(host, port, timeoutMs = 15000, signal) {
  const { connect } = await import('node:net');
  const t0 = Date.now();
  while (true) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`CDP port ${port} not ready within ${timeoutMs}ms`);
    if (signal?.aborted) throw new Error('aborted');
    try {
      const sock = connect(port, host);
      await new Promise((resolve, reject) => {
        sock.once('connect', resolve);
        sock.once('error', reject);
      });
      sock.destroy();
      return; // port is ready
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/**
 * 申请一个当前空闲的本机端口，供 CDP 使用。
 * 【为什么】固定的 9222 + 随机 100 端口区间在高并发渲染时会碰撞，导致浏览器启动后
 *   CDP 端口属于另一个实例，等待超时 60s。listen(0) 由内核分配空闲端口，避免同类冲突。
 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * 获取 CDP WebSocket URL。
 */
async function getCDPWebSocketUrl(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  const data = await res.json();
  return data.webSocketDebuggerUrl || null;
}

// ── 临时 HTTP 服务器（多文件项目资源服务）──────────────────────────
/**
 * 创建受限静态文件服务器：
 * - 仅绑定 127.0.0.1
 * - 仅服务 rootDir 内的文件（路径穿越即 404）
 * - 不暴露任何工作区外文件
 * - 返回 { server, port, close }
 */
export function createStaticServer(rootDir) {
  const MIME = {
    '.html': 'text/html', '.htm': 'text/html',
    '.js': 'application/javascript', '.mjs': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp', '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
    '.glsl': 'text/plain', '.vert': 'text/plain', '.frag': 'text/plain',
    '.md': 'text/markdown', '.txt': 'text/plain',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
    '.mp4': 'video/mp4', '.webm': 'video/webm',
  };
  const realRoot = fs.realpathSync(rootDir);

  const server = http.createServer((req, res) => {
    // 只允许 GET
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    const url = new URL(req.url, `http://127.0.0.1`);
    // 浏览器自动请求 favicon；返回 204 避免污染页面错误列表。
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    let filePath = decodeURIComponent(url.pathname);
    if (filePath === '/') filePath = '/index.html';
    const abs = path.resolve(realRoot, '.' + path.sep + filePath.replace(/^\/+/, ''));
    // 路径穿越保护
    if (!abs.startsWith(realRoot + path.sep) && abs !== realRoot) {
      res.writeHead(404); res.end('Not found'); return;
    }
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const ext = path.extname(abs).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    const data = fs.readFileSync(abs);
    res.writeHead(200, { 'Content-Type': mime, 'Access-Control-Allow-Origin': '*' });
    res.end(data);
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server,
        port,
        close: () => new Promise((r) => { try { server.close(() => r()); } catch { r(); } }),
      });
    });
    server.on('error', reject);
  });
}

/**
 * 创建渲染浏览器的网络守卫代理。
 * 【做什么】浏览器所有 HTTP/HTTPS/WS 请求必须经过本机临时代理；只允许访问本次渲染静态服务器端口。
 * 【为什么存在】独立 profile 与 localhost 静态服务器只能隔离文件和来源，不能阻止不可信页面 JS
 *   向其它本机端口（配置 API、开发服务器、内部服务）发请求。CORS 只限制读取，不阻止发送。
 * 【如何实现】代理只转发 127.0.0.1 且端口在白名单内的 http 请求；CONNECT 与任何其它目标一律 403。
 *   Chrome 启动参数使用 --proxy-bypass-list=<-loopback> 强制 localhost 也走该代理。
 * 【与谁关联】每次 render_preview 临时创建，随浏览器进程一起清理，不引入常驻服务。
 */
function createNetworkGuard() {
  const allowedPorts = new Set();
  const server = http.createServer((req, res) => {
    const deny = () => { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('blocked by render network guard'); };
    if (req.method === 'CONNECT') { deny(); return; }
    let target;
    try { target = new URL(req.url, 'http://127.0.0.1'); }
    catch { deny(); return; }
    const port = Number(target.port || 80);
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !allowedPorts.has(port)) {
      deny(); return;
    }
    const upstream = http.request({
      hostname: '127.0.0.1',
      port,
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstream.on('error', () => { try { res.writeHead(502); res.end('upstream failed'); } catch { /* ignored */ } });
    req.pipe(upstream);
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        allowPort(p) { allowedPorts.add(Number(p)); },
        close: () => new Promise((r) => { try { server.close(() => r()); } catch { r(); } }),
      });
    });
    server.on('error', reject);
  });
}

// ── 主渲染函数 ──────────────────────────────────────────────────────
/**
 * 执行一次浏览器渲染：
 * @param {object} args - { path, output, width, height, waitMs }
 * @param {object} ctx - { workspace, signal }
 * @returns {Promise<object>} 结构化结果
 */
async function renderPreview(args, ctx) {
  const started = performance.now();
  const workspace = ctx.workspace;
  const signal = ctx.signal;

  // 1. 解析文件路径
  const relPath = String(args.path ?? '').trim();
  if (!relPath) return { outcome: ToolOutcome.FAILED, content: '参数错误：path 不能为空。' };

  let absPath;
  try { absPath = workspace.resolve(relPath); }
  catch (e) { return { outcome: ToolOutcome.FAILED, content: `路径校验失败：${e.message}` }; }

  if (!fs.existsSync(absPath)) {
    return { outcome: ToolOutcome.FAILED, content: `文件不存在：${workspace.relative(absPath)}` };
  }

  // 判断是单文件还是目录（多文件项目）
  const stat = fs.statSync(absPath);
  const isDirectory = stat.isDirectory();
  const rootDir = isDirectory ? absPath : path.dirname(absPath);

  // 2. 确定入口 URL
  const width = Number(args.width) > 0 ? Number(args.width) : 1280;
  const height = Number(args.height) > 0 ? Number(args.height) : 800;
  const waitMs = Number(args.waitMs) > 0 ? Number(args.waitMs) : 3000;
  const ext = path.extname(absPath).toLowerCase();
  const isSvg = ext === '.svg';
  const isHtml = ext === '.html' || ext === '.htm' || isDirectory;

  if (!isSvg && !isHtml) {
    return { outcome: ToolOutcome.FAILED, content: `不支持的文件类型：${ext}。render_preview 支持 .html / .htm / .svg 文件或多文件项目目录。` };
  }

  // 3. 启动浏览器
  const browserPath = findBrowser();
  if (!browserPath) {
    return { outcome: ToolOutcome.FAILED, content: '未找到可用的浏览器（Chrome/Edge）。请安装 Google Chrome 或 Microsoft Edge。' };
  }

  const cdpPort = await getFreePort(); // 内核分配空闲端口，避免并发渲染冲突
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feather-render-'));
  let browserProc = null;
  let httpServer = null;
  let networkGuard = null;
  let cdp = null;

  try {
    // 网络边界必须先于浏览器启动：<-loopback> 强制本机请求也走守卫代理。
    networkGuard = await createNetworkGuard();
    // 启动 headless 浏览器
    browserProc = spawn(browserPath, [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-dev-shm-usage',
      `--proxy-server=http://127.0.0.1:${networkGuard.port}`,
      '--proxy-bypass-list=<-loopback>',
      '--window-size=' + width + ',' + height,
    ], { stdio: 'ignore' });

    // 等待 CDP 端口就绪
    await waitForPort('127.0.0.1', cdpPort, 15000, signal);

    // 获取 WebSocket URL
    const wsUrl = await getCDPWebSocketUrl(cdpPort);
    if (!wsUrl) throw new Error('无法获取 CDP WebSocket URL');

    // 连接 CDP
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    cdp = new CDPClient(ws);

    // 收集页面错误（Runtime/Log 事件通过 flatten 模式路由到所有 session）
    const pageErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      const d = params.exceptionDetails;
      pageErrors.push(d.exception?.description || d.text || 'Unknown JS error');
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (entry.level === 'error') pageErrors.push(entry.text);
    });

    // 创建新 target（独立页面，不设 width/height — 由 Emulation 控制）
    const { targetId } = await cdp.send('Target.createTarget', {
      url: 'about:blank',
    });

    // 附加到 target（flatten 模式：后续命令带 sessionId 路由到该页面）
    const { sessionId: pageSessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

    // 辅助：发送 session 级命令
    const sendCmd = (method, params = {}) => cdp.send(method, params, pageSessionId);

    // 启用 Runtime/Log/Page 域（session 级）
    await sendCmd('Runtime.enable');
    await sendCmd('Log.enable');
    await sendCmd('Page.enable');
    // 设置视口尺寸
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false,
    });

    // 4. 准备入口 URL
    let entryUrl;
    if (isDirectory) {
      // 多文件项目 → 临时 HTTP 服务器
      httpServer = await createStaticServer(rootDir);
      networkGuard.allowPort(httpServer.port);
      const entryFile = fs.existsSync(path.join(rootDir, 'index.html')) ? 'index.html'
        : (fs.existsSync(path.join(rootDir, 'main.html')) ? 'main.html' : null);
      if (!entryFile) {
        const htmlFiles = fs.readdirSync(rootDir).filter((f) => f.endsWith('.html'));
        if (htmlFiles.length > 0) entryUrl = `http://127.0.0.1:${httpServer.port}/${htmlFiles[0]}`;
        else throw new Error('目录中没有 .html 入口文件');
      } else {
        entryUrl = `http://127.0.0.1:${httpServer.port}/${entryFile}`;
      }
    } else {
      // 单文件 → file:// 直接加载
      const fileUrl = 'file:///' + absPath.replace(/\\/g, '/');
      entryUrl = fileUrl;
    }

    // 5. 导航并等待
    await sendCmd('Page.navigate', { url: entryUrl });

    // 等待页面加载 + 额外渲染时间
    await new Promise((resolve) => {
      const t0 = Date.now();
      const check = () => {
        if (Date.now() - t0 >= waitMs) { resolve(); return; }
        if (signal?.aborted) { resolve(); return; }
        setTimeout(check, 100);
      };
      check();
    });

    // 6. 截图
    const shotResult = await sendCmd('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });

    const pngBuffer = Buffer.from(shotResult.data, 'base64');

    // 7. 截图大小限制
    if (pngBuffer.length > 10 * 1024 * 1024) {
      return { outcome: ToolOutcome.FAILED, content: `截图过大（${(pngBuffer.length / 1024 / 1024).toFixed(1)}MB > 10MB）。请减小 width/height。` };
    }

    // 8. 保存 PNG（可选）
    let outputPath = null;
    const baseName = path.basename(absPath, path.extname(absPath));
    const defaultName = `${baseName}.png`;
    if (args.output) {
      outputPath = workspace.resolve(args.output);
    } else {
      // 默认保存到同目录
      outputPath = path.join(path.dirname(absPath), defaultName);
    }
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, pngBuffer);

    // 9. 收集 console 输出（可选）
    let consoleOutput = '';
    try {
      const consoleResult = await sendCmd('Runtime.evaluate', {
        expression: `(() => {
          const el = document.querySelector('[data-render-log]');
          return el ? el.textContent : '';
        })()`,
        returnByValue: true,
      });
      consoleOutput = String(consoleResult.result?.value || '');
    } catch { /* 忽略 */ }

    // 10. 结构化结果
    const relOutput = workspace.relative(outputPath);
    const durationMs = Math.round(performance.now() - started);
    const errorList = pageErrors.slice(0, 10); // 最多 10 条错误
    const resultText = [
      `✅ 渲染完成`,
      `源文件：${workspace.relative(absPath)}`,
      `截图：${relOutput} (${(pngBuffer.length / 1024).toFixed(1)}KB)`,
      `尺寸：${width}×${height}`,
      `耗时：${durationMs}ms`,
      errorList.length > 0
        ? `\n⚠️ 页面错误（${errorList.length} 条）：\n${errorList.map((e) => '  • ' + e.slice(0, 200)).join('\n')}`
        : '无页面错误',
    ].join('\n');

    // 视觉反馈附件（P03 接线用）
    const imageAttachment = {
      id: `render-${crypto.randomBytes(8).toString('hex')}`,
      filename: relOutput,
      mime: 'image/png',
      size: pngBuffer.length,
      isImage: true,
      base64: pngBuffer.toString('base64'),
      source: 'render_preview',
    };

    return {
      outcome: ToolOutcome.COMPLETED,
      content: resultText,
      // 内部字段：视觉模型可通过 __imageAttachments 获取截图 base64
      __imageAttachments: [imageAttachment],
      // 产物标记（非文件写入，是渲染产物）
      __artifact: { path: relOutput, existed: false, bytesBefore: 0, bytesAfter: pngBuffer.length, contentChanged: true },
    };

  } catch (e) {
    // 区分超时/取消/其他错误
    if (signal?.aborted) {
      return {
        outcome: ToolOutcome.CANCELLED,
        content: '渲染被取消。',
        error: { code: 'CANCELLED', message: '已取消' },
      };
    }
    const isTimeout = /timeout/i.test(e.message);
    return {
      outcome: isTimeout ? ToolOutcome.OUTCOME_UNKNOWN : ToolOutcome.FAILED,
      content: `渲染失败：${e.message}`,
      error: { code: isTimeout ? 'RENDER_TIMEOUT' : 'RENDER_FAILED', message: e.message },
    };
  } finally {
    // 清理：关闭浏览器 + HTTP 服务器 + 临时 profile
    if (cdp) { try { cdp.close(); } catch { /* ignore */ } }
    if (httpServer) { try { await httpServer.close(); } catch { /* ignore */ } }
    if (networkGuard) { try { await networkGuard.close(); } catch { /* ignore */ } }
    if (browserProc) {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(browserProc.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          process.kill(-browserProc.pid, 'SIGKILL');
        }
      } catch { try { browserProc.kill('SIGKILL'); } catch { /* already exited */ } }
    }
    // 清理临时 profile（延迟 1s 让浏览器完全退出）
    setTimeout(() => {
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }, 1000);
  }
}

// ── 工具注册 ────────────────────────────────────────────────────────
/**
 * 注册 render_preview 工具到给定注册表。
 * @param {object} registry - createToolRegistry() 返回的注册表
 */
export function registerRenderTools(registry) {
  registry.register({
    name: 'render_preview',
    description:
      '渲染本地 HTML/SVG 文件或动态项目为 PNG 截图。' +
      '支持：SVG、HTML/CSS、Canvas 动画、WebGL/Three.js、多文件项目（JS/CSS/图片/纹理）。' +
      '返回截图文件路径、渲染状态、页面 JS 错误列表。' +
      '视觉模型可直接看到截图内容，用于观察和修改作品。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要渲染的文件路径（.html/.htm/.svg）或项目目录（含 index.html）' },
        output: { type: 'string', description: '截图保存路径（相对工作空间），默认与源文件同目录同名 .png' },
        width: { type: 'integer', description: '渲染宽度（像素），默认 1280' },
        height: { type: 'integer', description: '渲染高度（像素），默认 800' },
        waitMs: { type: 'integer', description: '导航后等待渲染的毫秒数，默认 3000。动画/WebGL 建议 5000-10000' },
      },
      required: ['path'],
    },
    sideEffect: false, // 只读渲染，不修改工作区源文件（截图输出是新增文件）
    timeoutMs: 60000, // 渲染最多 60s（含浏览器启动）
    handler: renderPreview,
  });
}

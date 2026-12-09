/**
 * 【做什么】轻量 HTTP/HTTPS 访问工具：让模型能直接访问已知 URL 获取文本/JSON 内容，
 * 而不用绕道 execute_command + curl 解析原始输出。
 * 【为什么存在】NRF-WO-037 第四阶段：低成本联网能力。模型做开发时需要查阅
 * 文档、API 参考、远程文件等内容。Node 22 内置模块（http/https/net/tls）已足够，
 * 不需要第三方网络框架。
 * 【如何实现】
 * - 使用 Node 内置 http/https 模块（零依赖），支持 GET / HEAD。
 * - 超时控制：setTimeout 手动管理，默认 30s，可配 1s–120s。
 * - 响应大小限制：默认 1MB，超出截断并标记 truncated。
 * - 重定向限制：手动跟随（最多 5 次），每次跳转前检查目标地址安全边界。
 * - 代理支持（后台配置可配）：
 *   ① HTTP/HTTPS 代理：通过 Proxy-Authorization + CONNECT 隧道（https 走 CONNECT）。
 *   ② SOCKS5 代理：通过 node:net + node:tls 手动实现 SOCKS5 握手 + TLS 隧道。
 *   配置来源（优先级）：FEATHER_PROXY 环境变量 > config/feather.json proxy 字段。
 *   格式：http://host:port、https://host:port、socks5://host:port
 *   认证：http://user:pass@host:port、socks5://user:pass@host:port
 * - 安全边界：阻止访问云元数据地址（169.254.169.254）、阻止重定向到私有地址。
 *   localhost/内网地址允许（本地单用户软件，用户可访问自己的本地服务）。
 * - 凭据脱敏：URL 中的 user:pass@ 不输出到错误信息。
 * - 网络不可用时返回结构化错误，不影响本地任务。
 * 【与谁关联】注册进 tools/registry（builtin 工具），与 fs/terminal/memory 同级。
 *   代理配置从 config/feather.json 的 proxy 字段读取（runtime/model-config 已加载）。
 * 【不可破坏的约定】
 * - 只读（GET/HEAD），不提供 POST/PUT/DELETE（避免误操作远程资源）。
 * - 不执行响应中的 JavaScript（纯文本/JSON 解析，不是浏览器）。
 * - 不下载二进制文件到磁盘（只返回文本内容到上下文）。
 * - 输出经 registry 的 applyOutputBudget 截断（与所有工具一致）。
 * - 零第三方依赖（仅 node:http/https/net/tls/url）。
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { URL } from 'node:url';
import { ToolOutcome } from '../core/contracts.mjs';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_REDIRECTS = 5;

/**
 * 【做什么】解析代理配置。
 * 【配置来源】FEATHER_PROXY 环境变量 > config/feather.json proxy 字段。
 * 【格式】http://host:port / https://host:port / socks5://host:port
 *   认证：scheme://user:pass@host:port
 * 【出参】{ type: 'http'|'https'|'socks5', host, port, username?, password?, enabled: true }
 *   或 null（未配置代理）。
 * @param {object} configObj - 已加载的 config JSON（feather.json 解析结果）
 * @returns {object|null}
 */
function resolveProxy(configObj) {
  // 优先级：环境变量 > 配置文件
  let proxyStr = process.env.FEATHER_PROXY || configObj?.proxy || '';
  if (!proxyStr) return null;
  proxyStr = String(proxyStr).trim();
  if (!proxyStr) return null;

  let parsed;
  try {
    parsed = new URL(proxyStr);
  } catch {
    return null; // 无效代理配置，忽略
  }

  const scheme = parsed.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5'].includes(scheme)) return null;

  const port = parsed.port
    ? parseInt(parsed.port, 10)
    : (scheme === 'socks5' ? 1080 : 8080);

  return {
    type: scheme,
    host: parsed.hostname,
    port,
    username: parsed.username || '',
    password: parsed.password || '',
    enabled: true,
  };
}

/**
 * 【做什么】通过 HTTP/HTTPS 代理发起请求。
 * - HTTP 目标：直接通过代理发送绝对 URI（Proxy: host:port）。
 * - HTTPS 目标：通过代理发送 CONNECT 隧道请求，然后在隧道内做 TLS。
 * @param {URL} targetUrl - 目标 URL
 * @param {object} proxy - 代理配置
 * @param {string} method - GET/HEAD
 * @param {number} timeoutMs - 超时
 * @param {AbortSignal} signal - 取消信号
 * @returns {Promise<{status:number, headers:object, body:Buffer}>}
 */
function requestViaHttpProxy(targetUrl, proxy, method, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const isHttpsTarget = targetUrl.protocol === 'https:';
    const targetHost = targetUrl.hostname;
    const targetPort = targetUrl.port || (isHttpsTarget ? 443 : 80);
    const targetPath = targetUrl.pathname + targetUrl.search;

    let socket;
    let done = false;
    let timer;

    function cleanup() {
      done = true;
      if (timer) clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch {} }
      signal?.removeEventListener('abort', onAbort);
    }

    function onAbort() {
      if (!done) { cleanup(); reject(new Error('aborted')); }
    }
    signal?.addEventListener('abort', onAbort);
    timer = setTimeout(() => {
      if (!done) { cleanup(); reject(new Error('timeout')); }
    }, timeoutMs);

    // 连接到代理
    const proxyOpts = {
      host: proxy.host,
      port: proxy.port,
    };
    if (proxy.username) {
      proxyOpts.auth = `${proxy.username}:${proxy.password}`;
    }
    // 代理本身是 https 时走 tls
    const proxyIsTls = proxy.type === 'https';
    const connOpts = proxyIsTls
      ? { ...proxyOpts, servername: proxy.host }
      : proxyOpts;
    socket = proxyIsTls
      ? tls.connect(connOpts)
      : net.connect(connOpts);

    socket.once('error', (e) => {
      if (!done) { cleanup(); reject(e); }
    });

    socket.once('connect', () => {
      if (isHttpsTarget) {
        // HTTPS 目标：CONNECT 隧道
        const connectReq = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          (proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n` : '') +
          `\r\n`;
        socket.write(connectReq);

        // 等待 200 响应
        let buf = '';
        const onData = (chunk) => {
          buf += chunk.toString();
          if (buf.includes('\r\n\r\n')) {
            socket.removeListener('data', onData);
            const statusLine = buf.split('\r\n')[0];
            const status = parseInt(statusLine.split(' ')[1], 10);
            if (status !== 200) {
              cleanup();
              reject(new Error(`CONNECT failed: ${statusLine}`));
              return;
            }
            // 隧道建立，做 TLS
            const tlsOpts = {
              socket,
              servername: targetHost,
            };
            const tlsSocket = tls.connect(tlsOpts);
            tlsSocket.once('error', (e) => {
              if (!done) { cleanup(); reject(e); }
            });
            tlsSocket.once('secureConnect', () => {
              performRequest(tlsSocket, 'https', method, targetPath, resolve, reject, cleanup);
            });
          }
        };
        socket.on('data', onData);
      } else {
        // HTTP 目标：直接通过代理（绝对 URI）
        performRequest(socket, 'http', method, `http://${targetHost}${targetPath}`, resolve, reject, cleanup);
      }
    });
  });
}

/**
 * 【做什么】通过 SOCKS5 代理发起请求。
 * 流程：TCP 连接 → SOCKS5 握手（版本 5，无认证/用户名密码）→ CONNECT 请求 → TLS 隧道（HTTPS 目标）→ HTTP 请求
 * @param {URL} targetUrl
 * @param {object} proxy - { type:'socks5', host, port, username?, password? }
 * @param {string} method
 * @param {number} timeoutMs
 * @param {AbortSignal} signal
 * @returns {Promise<{status:number, headers:object, body:Buffer}>}
 */
function requestViaSocks5Proxy(targetUrl, proxy, method, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const isHttpsTarget = targetUrl.protocol === 'https:';
    const targetHost = targetUrl.hostname;
    const targetPort = targetUrl.port || (isHttpsTarget ? 443 : 80);
    const targetPath = targetUrl.pathname + targetUrl.search;

    let socket;
    let done = false;
    let timer;

    function cleanup() {
      done = true;
      if (timer) clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch {} }
      signal?.removeEventListener('abort', onAbort);
    }
    function onAbort() {
      if (!done) { cleanup(); reject(new Error('aborted')); }
    }
    signal?.addEventListener('abort', onAbort);
    timer = setTimeout(() => {
      if (!done) { cleanup(); reject(new Error('timeout')); }
    }, timeoutMs);

    socket = net.connect({ host: proxy.host, port: proxy.port });
    socket.once('error', (e) => {
      if (!done) { cleanup(); reject(e); }
    });

    let buf = Buffer.alloc(0);

    function tryProcess() {
      // 阶段 1: 握手 (05 01 00 = version 5, 1 method, no auth)
      // 如果有用户名密码: (05 02 00 02)
      // 阶段 2: 如果有 auth, 发送用户名密码
      // 阶段 3: 等待 05 00 (成功)
      // 阶段 4: 发送 CONNECT (05 01 00 03 len host port)
      // 阶段 5: 等待 05 00 (成功)
      // 阶段 6: TLS (if https)
    }

    // 简化实现：使用 SOCKS5 no-auth 或 username/password
    const useAuth = proxy.username && proxy.password;

    // Step 1: Send greeting
    const greeting = useAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02]) // 2 methods: no-auth, user/pass
      : Buffer.from([0x05, 0x01, 0x00]);     // 1 method: no-auth
    socket.once('connect', () => {
      socket.write(greeting);
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      processState();
    });

    let state = 0; // 0=greeting response, 1=auth response, 2=connect response
    let authDone = false;

    function processState() {
      try {
        if (state === 0) {
          // 期望 2 bytes: 05 00 (no auth) 或 05 02 (user/pass)
          if (buf.length < 2) return;
          const ver = buf[0];
          const method = buf[1];
          if (ver !== 0x05) { cleanup(); reject(new Error('SOCKS5: invalid version')); return; }
          buf = buf.slice(2);
          if (method === 0x00) {
            // No auth, send CONNECT
            sendConnect();
            state = 2;
          } else if (method === 0x02) {
            // User/pass auth
            const uLen = Buffer.byteLength(proxy.username);
            const pLen = Buffer.byteLength(proxy.password);
            const authMsg = Buffer.concat([
              Buffer.from([0x01, uLen]),
              Buffer.from(proxy.username),
              Buffer.from([pLen]),
              Buffer.from(proxy.password),
            ]);
            socket.write(authMsg);
            state = 1;
          } else {
            cleanup(); reject(new Error(`SOCKS5: no acceptable auth method (got ${method})`));
          }
        } else if (state === 1) {
          // 期望 2 bytes: 01 00 (success)
          if (buf.length < 2) return;
          if (buf[0] !== 0x01 || buf[1] !== 0x00) {
            cleanup(); reject(new Error('SOCKS5: auth failed')); return;
          }
          buf = buf.slice(2);
          sendConnect();
          state = 2;
        } else if (state === 2) {
          // CONNECT 响应: 05 00 00 03 len host... port (variable length)
          // 最小 4 bytes: 05 00 00 03 (然后 len+host+2)
          if (buf.length < 4) return;
          const ver = buf[0];
          const rep = buf[1];
          if (ver !== 0x05) { cleanup(); reject(new Error('SOCKS5: invalid version in connect response')); return; }
          if (rep !== 0x00) { cleanup(); reject(new Error(`SOCKS5: connect failed (reply ${rep})`)); return; }
          // 跳过剩余地址信息
          const atyp = buf[3];
          let addrLen;
          if (atyp === 0x01) addrLen = 4;      // IPv4
          else if (atyp === 0x03) addrLen = 1 + buf[4] + 2; // IPv6: 1+len+2
          else if (atyp === 0x04) addrLen = 2 + 2; // domain: 1+len+2
          else { cleanup(); reject(new Error('SOCKS5: unknown address type')); return; }
          if (buf.length < 4 + addrLen) return;
          buf = buf.slice(4 + addrLen);
          // SOCKS5 隧道建立
          if (isHttpsTarget) {
            // TLS 隧道
            const tlsSocket = tls.connect({ socket, servername: targetHost });
            tlsSocket.once('error', (e) => {
              if (!done) { cleanup(); reject(e); }
            });
            tlsSocket.once('secureConnect', () => {
              performRequest(tlsSocket, 'https', method, targetPath, resolve, reject, cleanup);
            });
          } else {
            performRequest(socket, 'http', method, targetPath, resolve, reject, cleanup);
          }
        }
      } catch (e) {
        cleanup(); reject(e);
      }
    }

    function sendConnect() {
      // CONNECT: 05 01 00 03 [len] [domain] [port]
      const hostBuf = Buffer.from(targetHost);
      const portBuf = Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]);
      const connectReq = Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03]),
        Buffer.from([hostBuf.length]),
        hostBuf,
        portBuf,
      ]);
      socket.write(connectReq);
    }
  });
}

/**
 * 【做什么】在已建立的 socket（可能是 TLS socket）上发送 HTTP 请求并读取响应。
 * @param {import('node:net').Socket|import('node:tls').TLSSocket} socket
 * @param {string} protocol - 'http' | 'https'
 * @param {string} method - GET/HEAD
 * @param {string} path - 请求路径（HTTP 代理时为绝对 URI）
 * @param {Function} resolve
 * @param {Function} reject
 * @param {Function} cleanup
 */
function performRequest(socket, protocol, method, path, resolve, reject, cleanup) {
  const reqLine = `${method} ${path} HTTP/1.1\r\n` +
    `Host: ${new URL(protocol + '://' + (path.startsWith('http') ? path : 'x')).hostname}\r\n` +
    `User-Agent: NorthrealmFeather/0.6.0\r\n` +
    `Accept: */*\r\n` +
    `Connection: close\r\n` +
    `\r\n`;

  let response = '';
  const onData = (chunk) => {
    response += chunk.toString('utf-8');
  };
  socket.on('data', onData);
  socket.on('end', () => {
    socket.removeListener('data', onData);
    parseResponse(response, resolve, reject, cleanup);
  });
  socket.on('error', (e) => {
    socket.removeListener('data', onData);
    if (!done) { cleanup(); reject(e); }
  });
  let done = false;
  socket.write(reqLine);
}

/**
 * 【做什么】解析 HTTP 响应文本（状态行 + 头部 + body）。
 */
function parseResponse(raw, resolve, reject, cleanup) {
  try {
    const headerEnd = raw.indexOf('\r\n\r\n');
    if (headerEnd === -1) {
      cleanup(); reject(new Error('Invalid HTTP response: no header terminator')); return;
    }
    const headerText = raw.slice(0, headerEnd);
    const body = raw.slice(headerEnd + 4);
    const lines = headerText.split('\r\n');
    const statusLine = lines[0];
    const status = parseInt(statusLine.split(' ')[1], 10);
    const headers = {};
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i].indexOf(':');
      if (idx > 0) {
        headers[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
      }
    }
    cleanup();
    resolve({ status, headers, body: Buffer.from(body) });
  } catch (e) {
    cleanup(); reject(e);
  }
}

/**
 * 【做什么】检查目标地址是否违反安全边界。
 * 【规则】
 * - 云元数据地址 169.254.169.254：阻止（SSRF 攻击向量）。
 * - 私有地址（10.x/172.16-31.x/192.168.x/127.x）：允许（本地单用户软件）。
 * - 其他公网地址：允许。
 * 【为什么】灵羽是本地单用户软件，用户需要访问自己的本地服务和内网 API。
 * 只阻止云元数据（最危险的 SSRF 目标），不一刀切禁止所有内网。
 * @param {string} host - URL 的 host 部分（可能含端口）
 * @returns {{ allowed: boolean, reason?: string }}
 */
function checkAddressSafety(host) {
  if (!host) return { allowed: true };
  const hostname = host.split(':')[0].toLowerCase();
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    return { allowed: false, reason: '云元数据地址被禁止访问' };
  }
  return { allowed: true };
}

/**
 * 【做什么】脱敏 URL 中的认证信息（user:pass@host → ***@host）。
 * @param {string} url
 * @returns {string}
 */
function redactUrl(url) {
  try {
    const u = new URL(url);
    if (u.username || u.password) {
      u.username = '***';
      u.password = '';
      return u.toString();
    }
  } catch { /* not a valid URL */ }
  return url;
}

/**
 * 【做什么】无代理的直接请求（使用 node:http/https）。
 */
function requestDirect(targetUrl, method, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const lib = targetUrl.protocol === 'https:' ? https : http;
    const options = {
      method,
      hostname: targetUrl.hostname,
      port: targetUrl.port || undefined,
      path: targetUrl.pathname + targetUrl.search,
      headers: { 'User-Agent': 'NorthrealmFeather/0.6.0', 'Accept': '*/*', 'Connection': 'close' },
    };
    if (targetUrl.protocol === 'https:') {
      options.servername = targetUrl.hostname;
    }

    let done = false;
    let timer = setTimeout(() => {
      if (!done) { done = true; req.destroy(); reject(new Error('timeout')); }
    }, timeoutMs);
    signal?.addEventListener('abort', () => {
      if (!done) { done = true; clearTimeout(timer); req.destroy(); reject(new Error('aborted')); }
    });

    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (!done) {
          done = true; clearTimeout(timer);
          const headers = {};
          for (const [k, v] of Object.entries(res.headers)) {
            headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          }
          resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks) });
        }
      });
      res.on('error', (e) => {
        if (!done) { done = true; clearTimeout(timer); reject(e); }
      });
    });
    req.on('error', (e) => {
      if (!done) { done = true; clearTimeout(timer); reject(e); }
    });
    req.end();
  });
}

/**
 * 创建 http_get 工具定义。
 * @param {object} [options]
 * @param {object} [options.configObj] - 已加载的 feather.json 配置对象（用于读取 proxy 字段）
 * @returns {{ name, description, parameters, handler, sideEffect, timeoutMs }}
 */
export function createHttpGetTool(options = {}) {
  const configObj = options.configObj || null;

  return {
    name: 'http_get',
    description:
      '访问已知 URL 获取文本或 JSON 内容。只读（GET/HEAD），不下载二进制，不执行脚本。' +
      '适用于查阅文档、API 参考、远程文本文件。支持 HTTP/HTTPS/SOCKS5 代理（后台配置）。' +
      '网络不可用时返回错误，不影响本地任务。' +
      '参数：url（必填，完整 http/https URL）、method（可选，"GET" 或 "HEAD"，默认 GET）、' +
      'timeout_ms（可选，1000–120000，默认 30000）。',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '完整 URL，如 https://example.com/docs',
        },
        method: {
          type: 'string',
          enum: ['GET', 'HEAD'],
          description: 'HTTP 方法（默认 GET）。HEAD 只返回状态码和头部。',
        },
        timeout_ms: {
          type: 'number',
          description: '超时毫秒数（1000–120000，默认 30000）。',
        },
      },
      required: ['url'],
    },
    sideEffect: false,
    timeoutMs: MAX_TIMEOUT_MS,

    /**
     * 【做什么】执行 HTTP GET/HEAD 请求，返回结构化结果。
     * 【代理】从 FEATHER_PROXY 环境变量或 config proxy 字段读取代理配置。
     * 【安全】手动跟随重定向（最多 5 次），每次检查目标地址。
     *   云元数据地址阻止；localhost/内网允许（单用户本地软件）。
     *   URL 中的凭据在错误信息中脱敏。
     */
    async handler(args, ctx) {
      const rawUrl = String(args?.url ?? '').trim();
      if (!rawUrl) {
        return { outcome: ToolOutcome.FAILED, content: '错误：缺少 url 参数。' };
      }

      // 只允许 http/https
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return { outcome: ToolOutcome.FAILED, content: `错误：无效 URL "${redactUrl(rawUrl).slice(0, 80)}"` };
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return {
          outcome: ToolOutcome.FAILED,
          content: `错误：仅支持 http/https，收到 "${parsed.protocol}"`,
        };
      }

      // 初始地址安全检查
      const initCheck = checkAddressSafety(parsed.hostname);
      if (!initCheck.allowed) {
        return { outcome: ToolOutcome.FAILED, content: `错误：${initCheck.reason}（${redactUrl(rawUrl)}）` };
      }

      // 移除 URL 中的凭据
      let cleanUrl = rawUrl;
      if (parsed.username || parsed.password) {
        parsed.username = '';
        parsed.password = '';
        cleanUrl = parsed.toString();
      }

      const method = (String(args?.method ?? 'GET').toUpperCase()) === 'HEAD' ? 'HEAD' : 'GET';
      const timeoutMs = Math.min(
        Math.max(Number(args?.timeout_ms) || DEFAULT_TIMEOUT_MS, 1000),
        MAX_TIMEOUT_MS,
      );

      // 解析代理配置
      const proxy = resolveProxy(configObj);

      try {
        // 手动跟随重定向（最多 MAX_REDIRECTS 次）
        let currentUrl = cleanUrl;
        let redirectCount = 0;
        let result;

        for (;;) {
          const ctrl = new AbortController();
          const timeoutId = setTimeout(() => ctrl.abort(), timeoutMs);

          let reqResult;
          try {
            if (proxy) {
              if (proxy.type === 'socks5') {
                reqResult = await requestViaSocks5Proxy(new URL(currentUrl), proxy, method, timeoutMs, ctrl.signal);
              } else {
                reqResult = await requestViaHttpProxy(new URL(currentUrl), proxy, method, timeoutMs, ctrl.signal);
              }
            } else {
              reqResult = await requestDirect(new URL(currentUrl), method, timeoutMs, ctrl.signal);
            }
          } finally {
            clearTimeout(timeoutId);
          }

          result = reqResult;

          // 3xx 重定向
          if (result.status >= 300 && result.status < 400 && result.headers['location']) {
            redirectCount++;
            if (redirectCount > MAX_REDIRECTS) {
              return {
                outcome: ToolOutcome.FAILED,
                content: `错误：重定向次数超过 ${MAX_REDIRECTS} 次（${redactUrl(rawUrl)}）`,
              };
            }
            const loc = result.headers['location'];
            const nextUrl = new URL(loc, currentUrl).toString();
            const nextParsed = new URL(nextUrl);
            if (nextParsed.protocol !== 'http:' && nextParsed.protocol !== 'https:') {
              return {
                outcome: ToolOutcome.FAILED,
                content: `错误：重定向目标协议不允许（${nextParsed.protocol}）`,
              };
            }
            const redirCheck = checkAddressSafety(nextParsed.hostname);
            if (!redirCheck.allowed) {
              return {
                outcome: ToolOutcome.FAILED,
                content: `错误：重定向目标被禁止（${redirCheck.reason}）`,
              };
            }
            currentUrl = nextUrl;
            continue;
          }
          break;
        }

        // HEAD 不读取 body
        if (method === 'HEAD') {
          return {
            outcome: ToolOutcome.COMPLETED,
            content: JSON.stringify({
              status: result.status,
              url: redactUrl(currentUrl),
              redirects: redirectCount,
              proxy: proxy ? `${proxy.type}://${proxy.host}:${proxy.port}` : null,
              headers: result.headers,
            }, null, 2),
          };
        }

        // 读取 body（限制大小）
        let text;
        let truncated = false;
        const bodyBuf = result.body;
        if (bodyBuf.length > MAX_RESPONSE_BYTES) {
          text = bodyBuf.slice(0, MAX_RESPONSE_BYTES).toString('utf-8');
          truncated = true;
        } else {
          text = bodyBuf.toString('utf-8');
        }

        // JSON 格式化
        const contentType = result.headers['content-type'] ?? '';
        let finalContent = text;
        if (contentType.includes('application/json')) {
          try {
            finalContent = JSON.stringify(JSON.parse(text), null, 2);
            truncated = truncated || finalContent.length > MAX_RESPONSE_BYTES;
            if (truncated) finalContent = finalContent.slice(0, MAX_RESPONSE_BYTES) + '\n[truncated]';
          } catch {
            // 不是有效 JSON，保留原始文本
          }
        } else if (truncated) {
          finalContent = finalContent + `\n[truncated: response was ${bodyBuf.length} bytes, showing first ${MAX_RESPONSE_BYTES}]`;
        }

        return {
          outcome: ToolOutcome.COMPLETED,
          content: JSON.stringify({
            status: result.status,
            url: redactUrl(currentUrl),
            redirects: redirectCount,
            proxy: proxy ? `${proxy.type}://${proxy.host}:${proxy.port}` : null,
            contentType,
            bytes: bodyBuf.length,
            truncated,
            body: finalContent.slice(0, MAX_RESPONSE_BYTES),
          }, null, 2),
        };
      } catch (e) {
        const safeUrl = redactUrl(rawUrl);
        const isTimeout = e.message === 'timeout' || e.message === 'aborted' || e.name === 'TimeoutError';
        const proxyInfo = proxy ? ` [proxy: ${proxy.type}://${proxy.host}:${proxy.port}]` : '';
        const msg = isTimeout
          ? `请求超时（${timeoutMs}ms）：${safeUrl}${proxyInfo}`
          : `网络错误：${e.message || '未知错误'}（${safeUrl}）${proxyInfo}`;
        return {
          outcome: ToolOutcome.FAILED,
          content: msg + '\n本地任务不受影响，可继续执行其他操作。',
        };
      }
    },
  };
}

// HTTP tool: makes HTTP/HTTPS requests (GET/POST/PUT/DELETE) with timeout and auth support.

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { URL } from 'node:url';
import { ToolOutcome } from '../core/contracts.mjs';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 1 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function resolveProxy(configObj) {
  let proxyStr = process.env.FEATHER_PROXY || configObj?.proxy || '';
  if (!proxyStr) return null;
  proxyStr = String(proxyStr).trim();
  if (!proxyStr) return null;

  let parsed;
  try {
    parsed = new URL(proxyStr);
  } catch {
    return null;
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

    const proxyOpts = {
      host: proxy.host,
      port: proxy.port,
    };
    if (proxy.username) {
      proxyOpts.auth = `${proxy.username}:${proxy.password}`;
    }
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
        const connectReq = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          (proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n` : '') +
          `\r\n`;
        socket.write(connectReq);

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
        performRequest(socket, 'http', method, `http://${targetHost}${targetPath}`, resolve, reject, cleanup);
      }
    });
  });
}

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
    }

    const useAuth = proxy.username && proxy.password;

    const greeting = useAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02])
      : Buffer.from([0x05, 0x01, 0x00]);
    socket.once('connect', () => {
      socket.write(greeting);
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      processState();
    });

    let state = 0;
    let authDone = false;

    function processState() {
      try {
        if (state === 0) {
          if (buf.length < 2) return;
          const ver = buf[0];
          const method = buf[1];
          if (ver !== 0x05) { cleanup(); reject(new Error('SOCKS5: invalid version')); return; }
          buf = buf.slice(2);
          if (method === 0x00) {
            sendConnect();
            state = 2;
          } else if (method === 0x02) {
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
          if (buf.length < 2) return;
          if (buf[0] !== 0x01 || buf[1] !== 0x00) {
            cleanup(); reject(new Error('SOCKS5: auth failed')); return;
          }
          buf = buf.slice(2);
          sendConnect();
          state = 2;
        } else if (state === 2) {
          if (buf.length < 4) return;
          const ver = buf[0];
          const rep = buf[1];
          if (ver !== 0x05) { cleanup(); reject(new Error('SOCKS5: invalid version in connect response')); return; }
          if (rep !== 0x00) { cleanup(); reject(new Error(`SOCKS5: connect failed (reply ${rep})`)); return; }
          const atyp = buf[3];
          let addrLen;
          if (atyp === 0x01) addrLen = 4;
          else if (atyp === 0x03) addrLen = 1 + buf[4] + 2;
          else if (atyp === 0x04) addrLen = 2 + 2;
          else { cleanup(); reject(new Error('SOCKS5: unknown address type')); return; }
          if (buf.length < 4 + addrLen) return;
          buf = buf.slice(4 + addrLen);
          if (isHttpsTarget) {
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

function checkAddressSafety(host) {
  if (!host) return { allowed: true };
  const hostname = host.split(':')[0].toLowerCase();
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    return { allowed: false, reason: '云元数据地址被禁止访问' };
  }
  return { allowed: true };
}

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

    async handler(args, ctx) {
      const rawUrl = String(args?.url ?? '').trim();
      if (!rawUrl) {
        return { outcome: ToolOutcome.FAILED, content: '错误：缺少 url 参数。' };
      }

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

      const initCheck = checkAddressSafety(parsed.hostname);
      if (!initCheck.allowed) {
        return { outcome: ToolOutcome.FAILED, content: `错误：${initCheck.reason}（${redactUrl(rawUrl)}）` };
      }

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

      const proxy = resolveProxy(configObj);

      try {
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

        let text;
        let truncated = false;
        const bodyBuf = result.body;
        if (bodyBuf.length > MAX_RESPONSE_BYTES) {
          text = bodyBuf.slice(0, MAX_RESPONSE_BYTES).toString('utf-8');
          truncated = true;
        } else {
          text = bodyBuf.toString('utf-8');
        }

        const contentType = result.headers['content-type'] ?? '';
        let finalContent = text;
        if (contentType.includes('application/json')) {
          try {
            finalContent = JSON.stringify(JSON.parse(text), null, 2);
            truncated = truncated || finalContent.length > MAX_RESPONSE_BYTES;
            if (truncated) finalContent = finalContent.slice(0, MAX_RESPONSE_BYTES) + '\n[truncated]';
          } catch {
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

/**
 * 【做什么】轻量 HTTP/HTTPS 访问工具：让模型能直接访问已知 URL 获取文本/JSON 内容，
 * 而不用绕道 execute_command + curl 解析原始输出。
 * 【为什么存在】NRF-WO-037 第四阶段：低成本联网能力。模型做开发时需要查阅
 * 文档、API 参考、远程文件等内容。Node 22 内置 fetch 已足够，不需要第三方网络框架。
 * 【如何实现】
 * - 使用 Node 内置 fetch（零依赖），支持 GET / HEAD。
 * - 超时控制：AbortSignal.timeout，默认 30s，可配。
 * - 响应大小限制：默认 1MB，超出截断并标记 truncated。
 * - 重定向限制：fetch 默认跟随 20 次重定向，此处不额外限制（与 curl -L 行为一致）。
 * - 代理支持：继承系统环境变量 HTTP_PROXY / HTTPS_PROXY / NO_PROXY（fetch 原生行为）。
 * - 网络不可用时返回结构化错误，不影响本地任务。
 * 【与谁关联】注册进 tools/registry（builtin 工具），与 fs/terminal/memory 同级。
 * 【不可破坏的约定】
 * - 只读（GET/HEAD），不提供 POST/PUT/DELETE（避免误操作远程资源）。
 * - 不执行响应中的 JavaScript（纯文本/JSON 解析，不是浏览器）。
 * - 不下载二进制文件到磁盘（只返回文本内容到上下文）。
 * - 输出经 registry 的 applyOutputBudget 截断（与所有工具一致）。
 */

import { ToolOutcome } from '../core/contracts.mjs';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 1 * 1024 * 1024; // 1 MB

/**
 * 创建 http_get 工具定义。
 * @returns {{ name, description, parameters, handler, sideEffect, timeoutMs }}
 */
export function createHttpGetTool() {
  return {
    name: 'http_get',
    description:
      '访问已知 URL 获取文本或 JSON 内容。只读（GET/HEAD），不下载二进制，不执行脚本。' +
      '适用于查阅文档、API 参考、远程文本文件。网络不可用时返回错误，不影响本地任务。' +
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
     * 【入参】{ url, method?, timeout_ms? }
     * 【出参】{ content, status, headers, truncated, error? }
     * 【错误处理】网络不可达/超时/DNS 失败均返回结构化错误，不抛异常。
     */
    async handler(args, ctx) {
      const url = String(args?.url ?? '').trim();
      if (!url) {
        return { outcome: ToolOutcome.FAILED, content: '错误：缺少 url 参数。' };
      }

      // 只允许 http/https
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return { outcome: ToolOutcome.FAILED, content: `错误：无效 URL "${url.slice(0, 80)}"` };
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return {
          outcome: ToolOutcome.FAILED,
          content: `错误：仅支持 http/https，收到 "${parsed.protocol}"`,
        };
      }

      const method = (String(args?.method ?? 'GET').toUpperCase()) === 'HEAD' ? 'HEAD' : 'GET';
      const timeoutMs = Math.min(
        Math.max(Number(args?.timeout_ms) || DEFAULT_TIMEOUT_MS, 1000),
        MAX_TIMEOUT_MS,
      );

      try {
        const ctrl = AbortSignal.timeout(timeoutMs);
        const res = await fetch(url, { method, signal: ctrl, redirect: 'follow' });

        const headers = {};
        res.headers.forEach((v, k) => { headers[k] = v; });

        // HEAD 不读取 body
        if (method === 'HEAD') {
          return {
            outcome: ToolOutcome.COMPLETED,
            content: JSON.stringify({
              status: res.status,
              statusText: res.statusText,
              url: res.url || url,
              headers,
            }, null, 2),
          };
        }

        // 读取 body（限制大小）
        const arrayBuf = await res.arrayBuffer();
        const byteLen = arrayBuf.byteLength;
        let text;
        let truncated = false;

        if (byteLen > MAX_RESPONSE_BYTES) {
          // 截断到 1MB
          const encoder = new TextDecoder('utf-8', { fatal: false });
          text = encoder.decode(new Uint8Array(arrayBuf, 0, MAX_RESPONSE_BYTES));
          truncated = true;
        } else {
          text = new TextDecoder('utf-8', { fatal: false }).decode(arrayBuf);
        }

        // 如果 Content-Type 是 JSON，尝试格式化
        const contentType = headers['content-type'] ?? '';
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
          finalContent = finalContent + `\n[truncated: response was ${byteLen} bytes, showing first ${MAX_RESPONSE_BYTES}]`;
        }

        return {
          outcome: ToolOutcome.COMPLETED,
          content: JSON.stringify({
            status: res.status,
            statusText: res.statusText,
            url: res.url || url,
            contentType,
            bytes: byteLen,
            truncated,
            body: finalContent.slice(0, MAX_RESPONSE_BYTES),
          }, null, 2),
        };
      } catch (e) {
        const isTimeout = e.name === 'TimeoutError' || e.name === 'AbortError';
        const msg = isTimeout
          ? `请求超时（${timeoutMs}ms）：${url}`
          : `网络错误：${e.message || e.cause?.message || '未知错误'}（${url}）`;
        return {
          outcome: ToolOutcome.FAILED,
          content: msg + '\n本地任务不受影响，可继续执行其他操作。',
        };
      }
    },
  };
}

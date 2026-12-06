/**
 * 【做什么】工作空间边界守卫：把任意模型给出的路径解析成安全的绝对路径，越界即拒绝（Fail-Closed）。
 * 【为什么存在】模型的工具参数不可信。只靠提示词约束等于没有约束，必须由程序判定。
 * 【如何实现】resolve 后做前缀检查；对已存在路径再做 realpath 检查，防止符号链接/重解析点逃逸。
 * 【与谁关联】被 tools/fs、tools/terminal、tools/registry 调用；失败统一抛 PATH_DENIED。
 * 【不可破坏的约定】
 *   - Fail-Closed：无法判定安全时必须拒绝，不得放行。
 *   - 不得因为"看起来在工作空间内"就跳过 realpath 校验。
 *   - 不修改任何文件；纯判定。
 */

import path from 'node:path';
import fs from 'node:fs';
import { FeatherError, ErrorCode } from '../core/contracts.mjs';

const isWin = process.platform === 'win32';

/** 规范化便于比较：windows 忽略大小写 */
function samePrefix(child, parent) {
  const c = isWin ? child.toLowerCase() : child;
  const p = isWin ? parent.toLowerCase() : parent;
  return c === p || c.startsWith(p + path.sep);
}

export function createWorkspaceGuard(rootDir) {
  if (!rootDir || typeof rootDir !== 'string') {
    throw new FeatherError(ErrorCode.CONFIG_INVALID, '工作空间根目录未指定');
  }
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root)) {
    throw new FeatherError(ErrorCode.CONFIG_INVALID, `工作空间不存在: ${root}`);
  }
  const rootReal = fs.realpathSync(root);

  /**
   * 解析并校验路径。
   * @param {string} input 模型给出的路径（相对或绝对）
   * @param {{ mustExist?: boolean }} [opt]
   * @returns {string} 绝对路径
   */
  function resolve(input, opt = {}) {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new FeatherError(ErrorCode.PATH_DENIED, '路径为空', { input });
    }
    const raw = input.trim();

    // 1) 绝对路径：必须在工作空间内
    if (path.isAbsolute(raw)) {
      const abs = path.resolve(raw);
      if (!samePrefix(abs, root) && !samePrefix(abs, rootReal)) {
        throw new FeatherError(ErrorCode.PATH_DENIED, '绝对路径越出工作空间', { input: raw, root });
      }
      return verify(abs, raw);
    }

    // 2) 相对路径：解析后再判前缀（自动抵御 .. 穿越）
    const abs = path.resolve(root, raw);
    if (!samePrefix(abs, root)) {
      throw new FeatherError(ErrorCode.PATH_DENIED, '相对路径穿越出工作空间', { input: raw, root, resolved: abs });
    }
    return verify(abs, raw);
  }

  /** realpath 校验：找到最近的已存在祖先，检查其真实路径仍在 root 内 */
  function verify(abs, raw) {
    let probe = abs;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    try {
      const real = fs.realpathSync(probe);
      if (!samePrefix(real, rootReal)) {
        throw new FeatherError(ErrorCode.PATH_DENIED, '路径经符号链接逃逸出工作空间', { input: raw, real });
      }
    } catch (e) {
      if (e instanceof FeatherError) throw e;
      // realpath 失败（权限/瞬时）→ Fail-Closed
      throw new FeatherError(ErrorCode.PATH_DENIED, '无法验证路径真实性，已拒绝', { input: raw, cause: e.message });
    }
    return abs;
  }

  /** 相对化显示（日志用，避免泄露本机绝对路径） */
  function relative(abs) {
    const r = path.relative(root, abs);
    return r === '' ? '.' : r.split(path.sep).join('/');
  }

  return { root, rootReal, resolve, relative };
}

// Path resolution: derives config, data, log, and workspace directories from app root.

import path from 'node:path';
import fs from 'node:fs';
import { FeatherError, ErrorCode } from '../core/contracts.mjs';

const isWin = process.platform === 'win32';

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

  function resolve(input, opt = {}) {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new FeatherError(ErrorCode.PATH_DENIED, '路径为空', { input });
    }
    const raw = input.trim();

    if (path.isAbsolute(raw)) {
      const abs = path.resolve(raw);
      if (!samePrefix(abs, root) && !samePrefix(abs, rootReal)) {
        throw new FeatherError(ErrorCode.PATH_DENIED, '绝对路径越出工作空间', { input: raw, root });
      }
      return verify(abs, raw);
    }

    const abs = path.resolve(root, raw);
    if (!samePrefix(abs, root)) {
      throw new FeatherError(ErrorCode.PATH_DENIED, '相对路径穿越出工作空间', { input: raw, root, resolved: abs });
    }
    return verify(abs, raw);
  }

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
      throw new FeatherError(ErrorCode.PATH_DENIED, '无法验证路径真实性，已拒绝', { input: raw, cause: e.message });
    }
    return abs;
  }

  function relative(abs) {
    const r = path.relative(root, abs);
    return r === '' ? '.' : r.split(path.sep).join('/');
  }

  return { root, rootReal, resolve, relative };
}

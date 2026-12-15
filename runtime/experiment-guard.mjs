// Experiment guard: isolates experimental features behind explicit opt-in flags.

import fs from 'node:fs';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';

function norm(p) {
  const r = path.resolve(p);
  return IS_WIN ? r.toLowerCase() : r;
}

export function realPathOf(target) {
  const abs = path.resolve(target);
  let cur = abs;
  const tail = [];
  for (let i = 0; i < 32; i++) {
    try {
      const real = fs.realpathSync.native(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return abs;
}

export function isInsideProductRoot(workspace, productRoot) {
  if (!workspace || !productRoot) return { unsafe: true, reason: 'workspace 或 productRoot 缺失（无法判定即不安全）' };
  const ws = norm(realPathOf(workspace));
  const root = norm(realPathOf(productRoot));
  if (ws === root) return { unsafe: true, reason: 'workspace 等于产品源码根目录', resolved: ws, root };
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (ws.startsWith(prefix)) return { unsafe: true, reason: 'workspace 位于产品源码目录内部', resolved: ws, root };
  return { unsafe: false, resolved: ws, root };
}

export function assertExperimentWorkspace(workspace, opt = {}) {
  const productRoot = opt.productRoot ?? findProductRoot();
  const r = isInsideProductRoot(workspace, productRoot);
  if (r.unsafe) {
    const label = opt.label ? `[${opt.label}] ` : '';
    throw new Error(
      `${label}实验工作区不安全：${r.reason}\n` +
      `  workspace  : ${r.resolved ?? workspace}\n` +
      `  产品源码根 : ${r.root ?? productRoot}\n` +
      `  实验必须使用独立目录（推荐 os.tmpdir() 下的子目录）。`,
    );
  }
  return r.resolved;
}

export function findProductRoot() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  return path.resolve(here, '..');
}


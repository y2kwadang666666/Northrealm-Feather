/**
 * 实验工作区守卫（NRF-WO-059 P01）
 *
 * 【做什么】判定一个目录能否作为"被测 Agent 的施工目录"。
 *   实验/验收脚本必须使用独立工作区，绝不能把正式产品源码目录交给 Agent 去写。
 * 【为什么存在】上一轮 README 被覆盖成"Web 项目-基础函数库"、`src/` 脚手架落进产品目录，
 *   根因是 GUI 默认工作区指向产品根；同一类风险存在于任何"继承当前目录"的实验入口。
 *   产品入口（CLI/GUI）由用户显式选择目录，属正常研发；实验入口必须确定性地隔离。
 * 【如何实现】
 *   - 解析真实路径：处理 `..`、符号链接、junction（realpath），Windows 下忽略大小写。
 *   - 拒绝：等于产品根；位于产品根之下（会把文件写进产品目录）。
 *   - 路径不存在时，对最近的已存在祖先做 realpath，再拼回剩余部分，避免"路径不存在就绕过检查"。
 * 【与谁关联】tests/acceptance/*、.workbuddy 实验脚本、scripts/bench-*。
 * 【不可破坏的约定】
 *   - 只读判定，不创建/不修改目录。
 *   - 无法判定时按不安全处理（Fail-Closed）。
 *   - 不得用于限制用户主动指定的正式产品开发目录（那是产品入口的合法用法）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';

/** Windows 下大小写不敏感，路径比较前统一小写。 */
function norm(p) {
  const r = path.resolve(p);
  return IS_WIN ? r.toLowerCase() : r;
}

/**
 * 取真实路径。路径不存在时，向上找到最近的已存在祖先做 realpath 再拼回。
 * 【为什么】只对存在的路径 realpath 会抛错；而"路径还不存在"恰恰是实验脚本的常见状态，
 *   不能因此跳过符号链接检查。
 */
export function realPathOf(target) {
  const abs = path.resolve(target);
  let cur = abs;
  const tail = [];
  // 最多上溯 32 层，防止异常输入死循环
  for (let i = 0; i < 32; i++) {
    try {
      const real = fs.realpathSync.native(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs; // 到根仍不可解析：退回字面量
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return abs;
}

/**
 * 判定 workspace 是否落在产品源码目录内（含相等）。
 * @param {string} workspace 待判定目录
 * @param {string} productRoot 产品源码根
 * @returns {{unsafe:boolean, reason?:string, resolved?:string, root?:string}}
 */
export function isInsideProductRoot(workspace, productRoot) {
  if (!workspace || !productRoot) return { unsafe: true, reason: 'workspace 或 productRoot 缺失（无法判定即不安全）' };
  const ws = norm(realPathOf(workspace));
  const root = norm(realPathOf(productRoot));
  if (ws === root) return { unsafe: true, reason: 'workspace 等于产品源码根目录', resolved: ws, root };
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (ws.startsWith(prefix)) return { unsafe: true, reason: 'workspace 位于产品源码目录内部', resolved: ws, root };
  return { unsafe: false, resolved: ws, root };
}

/**
 * 断言实验工作区安全。不安全直接抛错（Fail-Closed）。
 * @param {string} workspace
 * @param {{productRoot?:string, label?:string}} [opt]
 * @throws {Error} 当 workspace 位于产品源码目录内
 */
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

/** 从本模块位置推导产品根（runtime/ 的上一级）。 */
export function findProductRoot() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  return path.resolve(here, '..');
}

/**
 * 断言并自动创建实验工作区（便捷入口）。
 * @param {string} name 实验名（用于生成目录）
 * @param {{baseDir?:string}} [opt] baseDir 默认 os.tmpdir()
 * @returns {string} 实际工作区绝对路径
 */
export function makeExperimentWorkspace(name, opt = {}) {
  const base = opt.baseDir ?? os.tmpdir();
  const safeName = String(name).replace(/[^\w.-]/g, '_').slice(0, 60) || 'exp';
  const dir = path.join(base, `nrf-exp-${safeName}-${Date.now().toString(36)}`);
  assertExperimentWorkspace(dir, { label: safeName });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}


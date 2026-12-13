/**
 * 【做什么】对工作区内的受管源码文件做内容哈希，返回可比较的稳定摘要。
 * 【为什么存在】"工程是否真的推进了"必须由客观文件变化回答，不能靠工具返回文本推测。
 *   此前有两套实现各自演进：
 *     - core/loop.mjs snapshotWorkspace：8 个源码目录、8 种扩展名，且"没有约定源码目录时"
 *       直接返回空串 —— 在这类工作区里任意写入都不会被观察到，hasExecOk 恒为 false。
 *     - core/task.mjs fingerprintWorkspace：10 个目录、11 种扩展名、支持扫根层，
 *       但注释声称跳过 data/.workbuddy/dist/logs/sessions，实现只跳了 node_modules/.git，
 *       导致运行时数据（session json）被计入指纹，"代码是否变更"失真。
 *   两套规则不一致会让同一个任务在两个判定点得出相反结论，因此统一到本模块。
 * 【如何实现】
 *   - 先确定存在哪些受管源码目录；存在则逐个下钻（深度上限 3）。
 *   - 一个都不存在时，只扫根层文件（不下钻，避免把运行时目录算进来）。
 *   - 跳过运行时目录：node_modules/.git/data/.workbuddy/dist/logs/sessions/artifacts/tmp。
 *   - 文件数上限 400，超出置 truncated=true 并停止。
 *   - 摘要 = 排序后 "相对路径:md5" 逐行拼接再取 md5。
 * 【与谁关联】core/loop.mjs（完成判定的 hasExecOk / hasRealWrite）、core/task.mjs（双 Agent 修复指纹）。
 * 【不可破坏的约定】
 *   - 只读，不修改任何文件。
 *   - 规则只此一份；两个调用方不得各自维护目录表/扩展名表。
 *   - 不得把 data/.workbuddy/sessions 等运行时目录计入（每次运行都会变，会让指纹失去意义）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 受管源码目录（取历史两套实现的并集，避免任一方覆盖范围缩小）。 */
export const SRC_DIRS = ['src', 'lib', 'test', 'tests', 'app', 'pkg', 'cmd', 'core', 'public', 'tools'];

/** 参与指纹的扩展名。 */
export const SRC_EXTS = new Set([
  '.mjs', '.js', '.cjs', '.ts', '.json', '.md',
  '.txt', '.html', '.css', '.yml', '.yaml',
]);

/** 运行时目录：内容随任务运行变化，不得计入指纹。 */
export const RUNTIME_DIRS = new Set([
  'node_modules', '.git', 'data', '.workbuddy', 'dist', 'logs', 'sessions', 'artifacts', 'tmp',
]);

const MAX_DEPTH = 3;
const MAX_FILES = 400;

/**
 * 计算工作区源码指纹。
 * @param {string|{root?:string}} ws 工作区根目录，或带 root 字段的对象
 * @param {object} [opt]
 * @param {number} [opt.maxFiles] 文件数上限
 * @param {number} [opt.maxDepth] 目录深度上限
 * @returns {{hash:string, files:number, truncated:boolean, dirs:string[]}}
 */
export function workspaceFingerprint(ws, opt = {}) {
  const root = ws?.root ?? ws;
  if (!root || typeof root !== 'string') return { hash: '', files: 0, truncated: false, dirs: [] };
  if (!fs.existsSync(root)) return { hash: '', files: 0, truncated: false, dirs: [] };

  const maxFiles = Number.isFinite(opt.maxFiles) ? opt.maxFiles : MAX_FILES;
  const maxDepth = Number.isFinite(opt.maxDepth) ? opt.maxDepth : MAX_DEPTH;

  const acc = [];
  let files = 0;
  let truncated = false;

  const collect = (dir, depth) => {
    if (truncated || depth > maxDepth) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (truncated) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (RUNTIME_DIRS.has(e.name)) continue;
        collect(full, depth + 1);
      } else if (e.isFile()) {
        if (!SRC_EXTS.has(path.extname(e.name).toLowerCase())) continue;
        if (files >= maxFiles) { truncated = true; return; }
        try {
          const buf = fs.readFileSync(full);
          acc.push(path.relative(root, full).split(path.sep).join('/')
            + ':' + crypto.createHash('md5').update(buf).digest('hex'));
          files += 1;
        } catch { /* 不可读跳过（权限/占用），不因单文件失败中断整体指纹 */ }
      }
    }
  };

  const present = SRC_DIRS.filter((d) => {
    try { return fs.statSync(path.join(root, d)).isDirectory(); } catch { return false; }
  });

  if (present.length > 0) {
    for (const d of present) collect(path.join(root, d), 0);
  } else {
    // 没有约定源码目录：只扫根层文件，不下钻（避免把运行时目录或大目录算进来）
    let ents = [];
    try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { /* ignore */ }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isFile() || !SRC_EXTS.has(path.extname(e.name).toLowerCase())) continue;
      if (files >= maxFiles) { truncated = true; break; }
      try {
        const buf = fs.readFileSync(path.join(root, e.name));
        acc.push(e.name + ':' + crypto.createHash('md5').update(buf).digest('hex'));
        files += 1;
      } catch { /* ignore */ }
    }
  }

  const hash = crypto.createHash('md5').update(acc.join('\n')).digest('hex');
  return { hash, files, truncated, dirs: present };
}

/**
 * 只要哈希字符串的便捷包装（供完成判定直接做相等比较）。
 * @param {string|{root?:string}} ws
 * @returns {string}
 */
export function workspaceFingerprintHash(ws) {
  return workspaceFingerprint(ws).hash;
}

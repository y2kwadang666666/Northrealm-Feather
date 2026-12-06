/**
 * 【做什么】构建工具用的最小文件系统助手：递归复制目录、统计体积。
 * 【为什么存在】本机 Node 22.22.2 上 `fs.cpSync` 会让进程**静默消失**（exit 127，无栈无输出）。
 *   已实测：单目录 cpSync 即复现；改为 readdir + copyFileSync 后正常。
 *   为避免"构建脚本神秘退出"，构建链路统一走这里，不直接调用 cpSync。
 * 【如何实现】readdir(withFileTypes) 递归 + copyFileSync；不保留符号链接（发行包不需要）。
 * 【与谁关联】scripts/build-release.mjs、scripts/acceptance.mjs。
 * 【不可破坏的约定】
 *   - 只复制普通文件与目录；遇到符号链接按普通文件处理，不跟随到目录外。
 *   - 目标目录必须由调用方保证位于安全位置（本模块不做路径越界校验）。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 递归复制目录（src 必须存在） */
export function copyDir(src, dst) {
  const st = fs.statSync(src);
  if (!st.isDirectory()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return;
  }
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/** 统计目录内文件数与总字节 */
export function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        files += 1;
        bytes += fs.statSync(p).size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

/**
 * 【做什么】程序根（Home）解析：把"这段代码装在哪"变成"配置、数据、日志该放哪"。
 * 【为什么存在】WO-002 P1.4 明令禁止硬编码盘符/用户目录，也禁止依赖当前工作目录（cwd）。
 *   如果把 dataDir 写成 path.resolve('.feather')，用户"从别的目录启动"就会看到一套空数据，
 *   而历史会话其实躺在另一个目录里 —— 这是 D2 缺陷的根因。
 * 【如何实现】三级推导，全部基于"代码自身位置"与"显式环境变量"，不猜测、不硬编码：
 *   1. 环境变量 FEATHER_HOME（启动脚本会设为发行包根）—— 最高优先级，用户可覆盖
 *   2. 便携包标记文件 <codeRoot>/../Northrealm-Feather.portable 存在 → 发行包根
 *   3. 否则 codeRoot 本身（开发态：仓库根）
 * 【与谁关联】被 cli/main.mjs 调用，决定 config/ data/ logs/ 的位置；
 *   被 scripts/build-release.mjs 生成的标记文件与启动脚本共同保证一致性。
 * 【不可破坏的约定】
 *   - 绝不使用 process.cwd() 推导程序根（cwd 是"用户任务目录"，不是"程序安装目录"）。
 *   - 返回的 home 必须真实存在；不存在时由调用方决定创建还是报错，本模块不静默创建业务目录。
 *   - 只读判定，不写任何文件。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hereDir = path.dirname(fileURLToPath(import.meta.url)); // <codeRoot>/runtime
/** 代码根：开发态是仓库根；发行态是 <pkg>/app */
export const codeRoot = path.dirname(hereDir);

/** 便携包标记文件名（发行构建时写入包根） */
export const PORTABLE_MARKER = 'Northrealm-Feather.portable';

/**
 * 解析程序根。
 * @returns {{ home: string, source: 'env'|'portable-marker'|'code-root', codeRoot: string }}
 */
export function resolveHome() {
  const envHome = process.env.FEATHER_HOME;
  if (envHome && envHome.trim()) {
    const abs = path.resolve(envHome.trim());
    if (fs.existsSync(abs)) return { home: abs, source: 'env', codeRoot };
  }

  const parent = path.dirname(codeRoot);
  try {
    if (fs.existsSync(path.join(parent, PORTABLE_MARKER))) {
      return { home: parent, source: 'portable-marker', codeRoot };
    }
  } catch {
    /* 权限异常 → 继续往下走，走 code-root 兜底 */
  }

  return { home: codeRoot, source: 'code-root', codeRoot };
}

/** 程序根下的标准子路径（集中定义，避免各处拼字符串） */
export function homePaths(home = resolveHome().home) {
  return {
    home,
    configDir: path.join(home, 'config'),
    configFile: path.join(home, 'config', 'feather.json'),
    dataDir: path.join(home, 'data'),
    logsDir: path.join(home, 'logs'),
    licensesDir: path.join(home, 'licenses'),
    runtimeDir: path.join(home, 'runtime'),
  };
}

/**
 * 确保可写目录存在（data / logs）。
 * 只在真正要写数据时调用；config 缺失属于正常情况（用默认值），不强制创建。
 */
export function ensureWritableDirs(home = resolveHome().home) {
  const p = homePaths(home);
  for (const d of [p.dataDir, p.logsDir]) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch (e) {
      throw new Error(`无法创建目录 ${d}: ${e.message}（请确认程序目录可写，或不要把灵羽放在只读位置）`);
    }
  }
  return p;
}

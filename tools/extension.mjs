/**
 * 【做什么】通用工具扩展接口：扫描扩展目录，加载外部 ES Module 工具并注册到 Tool Registry。
 * 【为什么存在】让开发者无需修改灵羽核心代码即可注册自定义工具。
 *   灵羽核心保持纯净，扩展由开发者自主完成（NRF-WO-036 P1）。
 * 【如何实现】
 * - loadExtensions(dir, registry, { onLog })：
 *   1. 扫描 dir 下所有 .mjs 文件（不递归），按文件名排序（确定性加载顺序）。
 *   2. 逐个 dynamic import()，校验 export default 结构（name/description/parameters/handler）。
 *   3. 名称冲突检查：已存在的工具名（内置或其他扩展）→ 跳过并警告，不覆盖。
 *   4. 调用 registry.register() 完成注册。
 *   5. 单个模块加载/校验/注册失败 → 记录警告并跳过，不中断其他模块。
 * - 外部工具注册后走与内置工具完全相同的执行链路：
 *   JSON Schema 参数校验 → 超时/取消竞速 → 输出预算 → 结果回填。
 * 【与谁关联】
 * - 被 cli/main.mjs bootstrap() 在内置工具注册之后调用。
 * - 依赖 tools/registry 的 register()/get() 接口；不修改 core/loop。
 * - 扩展模块的 handler 签名与内置工具一致：(args, ctx) => { content } 或 { denied }。
 * 【不可破坏的约定】
 * - 不修改 AgentLoop、不修改 registry 内部实现。
 * - 不引入第三方依赖（仅 node:fs / node:path / node:url）。
 * - 已注册的内置工具不可被外部模块覆盖（Fail-Closed：冲突即拒绝）。
 * - 加载失败不影响灵羽启动（扩展是可选增强，不是启动依赖）。
 * 【安全边界】
 * - 面向单用户本地开发者。外部模块属于用户主动安装/编写的可信代码。
 * - 不宣称插件沙箱能力。保留工作区路径约束（ctx.workspace）和工具执行约束。
 * - 无热更新、无后台常驻监控、无递归扫描。修改扩展后重启灵羽生效。
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 加载外部工具扩展。
 *
 * @param {string} dir 扩展目录（绝对路径）。目录不存在时静默返回空数组。
 * @param {object} registry Tool Registry 实例（createToolRegistry 返回值）。
 * @param {{ onLog?: (level: string, msg: string) => void }} [opts]
 * @returns {Promise<{ loaded: string[], skipped: string[], errors: string[] }>}
 *   loaded: 成功注册的工具名；skipped: 因冲突/校验失败跳过的文件名；errors: 加载异常。
 */
export async function loadExtensions(dir, registry, opts = {}) {
  const log = opts.onLog ?? ((level, msg) => console.error(`[extension] ${level}: ${msg}`));

  // 目录不存在 → 无扩展可加载，正常返回
  if (!dir || !fs.existsSync(dir)) {
    return { loaded: [], skipped: [], errors: [] };
  }

  // 扫描 .mjs 文件（不递归），按文件名排序保证确定性
  let files;
  try {
    files = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.mjs'))
      .sort();
  } catch (e) {
    log('warn', `扩展目录读取失败: ${e.message}`);
    return { loaded: [], skipped: [], errors: [e.message] };
  }

  const result = { loaded: [], skipped: [], errors: [] };

  for (const file of files) {
    const fullPath = path.join(dir, file);
    try {
      const mod = await import(pathToFileURL(fullPath).href);

      // 校验 export default 结构
      const def = mod.default;
      if (!def || typeof def !== 'object') {
        log('warn', `${file}: 缺少 export default 对象，跳过`);
        result.skipped.push(file);
        continue;
      }

      // 必填字段校验
      const missing = [];
      if (!def.name || typeof def.name !== 'string') missing.push('name');
      if (!def.description || typeof def.description !== 'string') missing.push('description');
      if (!def.parameters || typeof def.parameters !== 'object') missing.push('parameters');
      if (typeof def.handler !== 'function') missing.push('handler');
      if (missing.length) {
        log('warn', `${file}: 缺少必填字段 [${missing.join(', ')}]，跳过`);
        result.skipped.push(file);
        continue;
      }

      // 名称冲突检查（Fail-Closed：不覆盖已有工具）
      if (registry.get(def.name)) {
        log('warn', `${file}: 工具名 "${def.name}" 与已有工具冲突，跳过（不覆盖内置工具）`);
        result.skipped.push(file);
        continue;
      }

      // 包装 handler：兼容两种返回格式
      // 标准: return { content: '...' } — 与内置工具一致
      // 简化: return '...' (string) — 开发者常见写法，自动包装
      // 不修改原始 handler 定义，仅在注册时包一层，保证 registry.execute() 契约不变。
      const originalHandler = def.handler;
      const wrappedHandler = async (args, ctx) => {
        const ret = await originalHandler(args, ctx);
        // 如果返回的是字符串（非对象），包装为 { content: ret }
        if (typeof ret === 'string') return { content: ret };
        if (ret && typeof ret === 'object' && 'content' in ret) return ret;
        // 其他情况（null/number/对象无 content）→ 转字符串
        return { content: ret != null ? String(ret) : '' };
      };

      // 注册到 registry（走与内置工具完全相同的注册契约）
      registry.register({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        sideEffect: Boolean(def.sideEffect),
        timeoutMs: def.timeoutMs ?? 30000,
        handler: wrappedHandler,
      });

      log('info', `${file}: 工具 "${def.name}" 注册成功`);
      result.loaded.push(def.name);

    } catch (e) {
      log('error', `${file}: 加载失败 — ${e.message}`);
      result.errors.push(`${file}: ${e.message}`);
      // 不中断：继续加载下一个
    }
  }

  return result;
}

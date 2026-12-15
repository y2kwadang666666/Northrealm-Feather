// Extension loader: scans the extensions directory and registers external tools into the registry.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadExtensions(dir, registry, opts = {}) {
  const log = opts.onLog ?? ((level, msg) => console.error(`[extension] ${level}: ${msg}`));

  if (!dir || !fs.existsSync(dir)) {
    return { loaded: [], skipped: [], errors: [] };
  }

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

      const def = mod.default;
      if (!def || typeof def !== 'object') {
        log('warn', `${file}: 缺少 export default 对象，跳过`);
        result.skipped.push(file);
        continue;
      }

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

      if (registry.get(def.name)) {
        log('warn', `${file}: 工具名 "${def.name}" 与已有工具冲突，跳过（不覆盖内置工具）`);
        result.skipped.push(file);
        continue;
      }

      const originalHandler = def.handler;
      const wrappedHandler = async (args, ctx) => {
        const ret = await originalHandler(args, ctx);
        if (typeof ret === 'string') return { content: ret };
        if (ret && typeof ret === 'object' && 'content' in ret) return ret;
        return { content: ret != null ? String(ret) : '' };
      };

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
    }
  }

  return result;
}

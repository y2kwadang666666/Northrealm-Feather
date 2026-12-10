/**
 * tools/blueprint-check.mjs
 * 【干什么】提供 check_blueprint 工具，对 PROJECT_BLUEPRINT.md 进行确定性外部检查
 * 【有什么用】低精度模型自我审视容易漏检/误判，此工具用确定性逻辑（正则/文件存在/import 分析）
 *             独立验证蓝图与代码一致性，不依赖模型判断
 * 【如何实现】扫描工作区代码文件，搜索占位符/检查文件存在/检查函数声明/检查 import 关系
 * 【关联】被 cli/main.mjs 注册到工具注册表；纯 fs 操作，无外部依赖
 */

import fs from 'node:fs';
import path from 'node:path';

export function registerBlueprintCheckTools(registry, opts) {
  const { workspace } = opts;
  
  registry.register({
    name: 'check_blueprint',
    description: 'Check PROJECT_BLUEPRINT.md against actual code. Use this after completing modules to verify: (1) no unimplemented placeholders remain (2) all planned files exist (3) all declared interfaces are implemented (4) no orphaned modules. Returns structured report.',
    parameters: {
      type: 'object',
      properties: {
        focus: {
          type: 'string',
          enum: ['all', 'placeholders', 'files', 'interfaces', 'orphans'],
          description: 'What to check. Default: all'
        },
        module: {
          type: 'string',
          description: 'Check a specific module (e.g. "parser" or "router"). Limits the scan to files whose name contains this keyword. Use for segmented checks when context is limited.'
        }
      },
      additionalProperties: false
    },
    async execute(args, ctx) {
      const focus = args.focus ?? 'all';
      const moduleFilter = args.module || '';
      const results = {};

      // 1. 收集代码文件（可选按模块过滤，R4 分段检查）
      const files = [];
      const walk = (dir) => {
        try {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue;
            const p = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(p);
            else if (p.endsWith('.mjs') || p.endsWith('.js')) files.push(p);
          }
        } catch {}
      };
      walk(workspace);
      const filteredFiles = moduleFilter
        ? files.filter(f => path.basename(f).includes(moduleFilter))
        : files;

      // 2. 读取代码内容（按模块过滤后）
      const contents = filteredFiles.map(f => {
        try { return { file: path.relative(workspace, f), content: fs.readFileSync(f, 'utf8') }; }
        catch { return { file: path.relative(workspace, f), content: '' }; }
      });
      if (moduleFilter) results.scope = { module: moduleFilter, filesScanned: contents.length };
      
      // 3. 检查占位符
      if (focus === 'all' || focus === 'placeholders') {
        const issues = [];
        for (const { file, content } of contents) {
          content.split('\n').forEach((line, i) => {
            if (/NOT_IMPLEMENTED|not_implemented|TODO|FIXME/.test(line)) {
              issues.push(`${file}:${i + 1}: ${line.trim()}`);
            }
            // 空函数体
            if (/^\s*(export\s+)?function\s+\w+\s*\(.*\)\s*\{\s*\}\s*$/.test(line)) {
              issues.push(`${file}:${i + 1}: [EMPTY FUNCTION] ${line.trim()}`);
            }
          });
        }
        results.placeholders = {
          count: issues.length,
          items: issues.slice(0, 15),
          status: issues.length === 0 ? 'PASS' : 'WARN'
        };
      }
      
      // 4. 检查蓝图中的计划文件
      if (focus === 'all' || focus === 'files') {
        const blueprintPath = path.join(workspace, 'PROJECT_BLUEPRINT.md');
        if (fs.existsSync(blueprintPath)) {
          const bp = fs.readFileSync(blueprintPath, 'utf8');
          // 提取文件规划表中的文件名（简化：匹配 | xxx.mjs | 或 **xxx.mjs** 格式）
          const planned = new Set();
          for (const m of bp.matchAll(/\b(\w+\.mjs)\b/g)) planned.add(m[1]);
          const actual = new Set(contents.map(c => c.file));
          const missing = [...planned].filter(f => !actual.has(f));
          const unplanned = [...actual].filter(f => !planned.has(f) && !f.includes('test') && !f.includes('main'));
          results.files = {
            plannedCount: planned.size,
            actualCount: actual.size,
            missing: missing,
            unplanned: unplanned.slice(0, 10),
            status: (missing.length === 0 && unplanned.length === 0) ? 'PASS' : 'WARN'
          };
        } else {
          results.files = { status: 'WARN', note: 'PROJECT_BLUEPRINT.md not found' };
        }
      }
      
      // 5. 检查接口实现（简化：检查函数声明）
      if (focus === 'all' || focus === 'interfaces') {
        const blueprintPath = path.join(workspace, 'PROJECT_BLUEPRINT.md');
        if (fs.existsSync(blueprintPath)) {
          const bp = fs.readFileSync(blueprintPath, 'utf8');
          const allCode = contents.map(c => c.content).join('\n');
          const declared = new Set();
          for (const m of bp.matchAll(/`(\w+)`/g)) declared.add(m[1]);
          for (const m of bp.matchAll(/\bfunction\s+(\w+)/g)) declared.add(m[1]);
          const notImpl = [...declared].filter(fn => !new RegExp(`function\\s+${fn}\\b|const\\s+${fn}\\s*=`).test(allCode));
          results.interfaces = {
            declaredCount: declared.size,
            notImplemented: notImpl.slice(0, 10),
            status: notImpl.length === 0 ? 'PASS' : 'WARN'
          };
        }
      }
      
      // 6. 检查孤立模块（无 import 指向的文件）
      if (focus === 'all' || focus === 'orphans') {
        const imported = new Set();
        for (const { content } of contents) {
          for (const m of content.matchAll(/import\s+.*?from\s+['"](\.[^'"]+)['"]/g)) {
            imported.add(path.normalize(m[1]));
          }
        }
        const orphans = contents.filter(c => {
          if (c.file.includes('test') || c.file.includes('main')) return false;
          // 检查是否被任何文件 import
          const base = path.basename(c.file);
          return !contents.some(other => other.content.includes(`from '${base}'`) || other.content.includes(`from "./${base}"`));
        }).map(c => c.file);
        results.orphans = {
          count: orphans.length,
          items: orphans,
          status: orphans.length === 0 ? 'PASS' : 'WARN'
        };
      }
      
      // 汇总
      const allChecks = Object.values(results);
      const warnCount = allChecks.filter(c => c.status === 'WARN').length;
      return {
        success: true,
        data: {
          ...results,
          summary: {
            totalChecks: allChecks.length,
            pass: allChecks.length - warnCount,
            warn: warnCount,
            overall: warnCount === 0 ? 'ALL PASS' : `${warnCount} CHECK(S) NEED ATTENTION`
          }
        }
      };
    }
  });
}

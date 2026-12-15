// Blueprint verification: checks that all referenced files and modules exist and are importable.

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

      const contents = filteredFiles.map(f => {
        try { return { file: path.relative(workspace, f), content: fs.readFileSync(f, 'utf8') }; }
        catch { return { file: path.relative(workspace, f), content: '' }; }
      });
      if (moduleFilter) results.scope = { module: moduleFilter, filesScanned: contents.length };

      if (focus === 'all' || focus === 'placeholders') {
        const issues = [];
        for (const { file, content } of contents) {
          content.split('\n').forEach((line, i) => {
            if (/NOT_IMPLEMENTED|not_implemented|TODO|FIXME/.test(line)) {
              issues.push(`${file}:${i + 1}: ${line.trim()}`);
            }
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

      if (focus === 'all' || focus === 'files') {
        const blueprintPath = path.join(workspace, 'PROJECT_BLUEPRINT.md');
        if (fs.existsSync(blueprintPath)) {
          const bp = fs.readFileSync(blueprintPath, 'utf8');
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

      if (focus === 'all' || focus === 'orphans') {
        const imported = new Set();
        for (const { content } of contents) {
          for (const m of content.matchAll(/import\s+.*?from\s+['"](\.[^'"]+)['"]/g)) {
            imported.add(path.normalize(m[1]));
          }
        }
        const orphans = contents.filter(c => {
          if (c.file.includes('test') || c.file.includes('main')) return false;
          const base = path.basename(c.file);
          return !contents.some(other => other.content.includes(`from '${base}'`) || other.content.includes(`from "./${base}"`));
        }).map(c => c.file);
        results.orphans = {
          count: orphans.length,
          items: orphans,
          status: orphans.length === 0 ? 'PASS' : 'WARN'
        };
      }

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

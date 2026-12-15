// Lines-of-code audit across the codebase.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const CATEGORIES = {
  core: [
    'core/loop.mjs',
    'core/context.mjs',
    'core/budget.mjs',
    'core/state.mjs',
    'core/contracts.mjs',
    'core/events.mjs',
    'models/gateway.mjs',
    'tools/registry.mjs',
    'storage/session.mjs',
    'runtime/appRoot.mjs',
    'runtime/paths.mjs',
    'runtime/policy.mjs',
    'runtime/model-config.mjs',
    'runtime/model-health.mjs',
  ],
  tool: ['tools/fs.mjs', 'tools/terminal.mjs'],
  cli: ['cli/main.mjs'],
  gui: ['gui/server.mjs', 'gui/public/static/app.js'],
  i18n: ['core/i18n.mjs'],
  script: ['scripts/build-release.mjs', 'scripts/lib/fsx.mjs', 'scripts/acceptance.mjs', 'scripts/probe-model.mjs'],
  test: ['tests/unit.core.test.mjs', 'tests/unit.tools.test.mjs', 'tests/unit.reliability.test.mjs',
         'tests/integration.cli.test.mjs', 'tests/integration.gateway.test.mjs'],
};

function classifyFile(file) {
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let phys = lines.length;
  let effective = 0;
  let comment = 0;
  let blank = 0;
  let inBlock = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (inBlock) {
      if (line.includes('*/')) { inBlock = false; comment += 1; }
      else { comment += 1; }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '') { blank += 1; continue; }
    if (trimmed.startsWith('//')) { comment += 1; continue; }
    if (trimmed.startsWith('/*')) {
      if (trimmed.includes('*/')) { comment += 1; }
      else { inBlock = true; comment += 1; }
      continue;
    }
    if (trimmed.startsWith('*')) { comment += 1; continue; }
    effective += 1;
  }
  return { phys, effective, comment, blank };
}

function sumCat(cat) {
  let phys = 0, effective = 0, comment = 0, blank = 0, files = 0;
  for (const rel of CATEGORIES[cat]) {
    const c = classifyFile(path.join(root, rel));
    if (!c) continue;
    files += 1; phys += c.phys; effective += c.effective; comment += c.comment; blank += c.blank;
  }
  return { cat, files, phys, effective, comment, blank };
}

function main() {
  console.log('=== Feather Core 代码规模审计（长期治理工具）===\n');
  const order = ['core', 'tool', 'cli', 'gui', 'i18n', 'script', 'test'];
  const rows = order.map(sumCat);
  for (const r of rows) {
    console.log(`[${r.cat.padEnd(6)}] files=${r.files}  phys=${r.phys}  effective=${r.effective}  comment=${r.comment}  blank=${r.blank}`);
  }

  const core = rows[0];
  console.log('\n=== 汇总 ===');
  console.log(`Core Physical LOC     = ${core.phys}`);
  console.log(`Core Effective LOC    = ${core.effective}`);
  console.log(`Core Comment LOC      = ${core.comment}`);
  console.log(`Core Blank LOC        = ${core.blank}`);
  console.log(`Built-in Tool LOC     = ${rows[1].effective}`);
  console.log(`CLI LOC               = ${rows[2].effective}`);
  console.log(`GUI LOC               = ${rows[3].effective}`);
  console.log(`i18n Dictionary LOC   = ${rows[4].effective}`);
  console.log(`Release Script LOC    = ${rows[5].effective}`);
  console.log(`Test LOC              = ${rows[6].effective}`);
  const totalProd = core.effective + rows[1].effective + rows[2].effective + rows[3].effective + rows[4].effective;
  const totalAll = totalProd + rows[5].effective + rows[6].effective;
  console.log(`Total Production LOC  = ${totalProd}  (core+tool+cli+gui+i18n 有效行)`);
  console.log(`Total Repo Source LOC = ${totalAll}  (+script+test 有效行)`);

  console.log('\n=== 说明 ===');
  console.log(`核心有效 ${core.effective} 行。无固定行数上限；本轮须报告相对上一轮的规模变化与新增复杂度的实际价值。`);
}

main();

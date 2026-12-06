#!/usr/bin/env node
/**
 * 【做什么】代码规模可重复审计：按"实际职责"（不是文件目录）统计核心/外围/独立范围的物理行与有效行。
 * 【为什么存在】NRF-WO-003 §2.4 要求"建立可重复执行的代码规模审计脚本"，禁止靠手工 grep 报数。
 * 【如何实现】对每个源文件按行分类：空行 / 纯注释行 / 有效代码行。文件归属由下方 CATEGORIES 显式声明，
 *   分类依据是"该文件承担的实际职责"，不是它躺在哪个目录（§2.2 明令）。
 * 【与谁关联】被 NRF-WO-003 审计引用；不依赖任何第三方包。
 * 【不可破坏的约定】
 *   - 有效行 = 非空且非"纯注释行"。注释块内的空行算空行；块注释的起始/结束/内容行算注释行。
 *   - 禁止把核心逻辑移进本脚本不统计的文件来"藏"复杂度（§2.4 明令）。
 *   - 统计范围以真实存在且被生产 import 链引用的文件为准，dist/、release/、tests/ 不进入核心。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * 分类声明（依据实际职责）：
 *  core   —— 承担 Agent 核心运行职责：循环/上下文/预算/状态/契约/事件/模型网关/工具调度/持久化/守卫/策略/程序根。
 *  tool   —— 基础文件/终端工具的外围实现（单独列行，§2.3）。
 *  cli    —— CLI 交互与展示（单独列行）。
 *  i18n   —— 纯国际化文案字典（独立统计，§2.3）。
 *  script —— 发行构建/自检/探测脚本（独立统计，§2.3）。
 *  test   —— 自动化测试（独立统计，§2.3）。
 */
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

/** 单文件行分类。返回 { phys, effective, comment, blank } */
function classifyFile(file) {
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let phys = lines.length;
  let effective = 0;
  let comment = 0;
  let blank = 0;
  let inBlock = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, ''); // 去掉行尾空白便于判定
    // 块注释内部
    if (inBlock) {
      if (line.includes('*/')) { inBlock = false; comment += 1; }
      else { comment += 1; }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '') { blank += 1; continue; }
    // 纯行注释
    if (trimmed.startsWith('//')) { comment += 1; continue; }
    // 块注释
    if (trimmed.startsWith('/*')) {
      if (trimmed.includes('*/')) { comment += 1; } // 单行块注释 /* ... */
      else { inBlock = true; comment += 1; }
      continue;
    }
    if (trimmed.startsWith('*')) { comment += 1; continue; }
    // 其余 = 有效代码行（含行尾 // 注释的行仍算有效，因为主体是代码）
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

  // NRF-WO-004：固定行数上限已废止。本脚本只报告规模事实，不做 pass/fail 判定。
  // 复杂度治理由每轮报告"新增代码实际价值 + 规模变化"承担（见 docs/internal/AGENTS.md §1.2）。
  console.log('\n=== 说明 ===');
  console.log(`核心有效 ${core.effective} 行。无固定行数上限；本轮须报告相对上一轮的规模变化与新增复杂度的实际价值。`);
}

main();

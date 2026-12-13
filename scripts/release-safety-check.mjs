/**
 * 【做什么】发布前安全检查：判断"当前代码是否可以安全地公开/打包"。
 * 【为什么存在】build-release.mjs 的注释里写着"绝不把内部目录打进发行包、绝不写 apiKey"，
 *   但那只是约定。上一轮审计已经证实：约定没有检查就会失守（docs/WO/ 目录规则从未匹配到文件，
 *   39 份内部工作令因此长期被 Git 跟踪）。本脚本把那些约定变成可执行判定。
 * 【如何实现】四类检查，任一不通过即退出码 1：
 *   1) 索引检查   —— 暂存区/HEAD 是否含禁止公开的内部资产
 *   2) 历史检查   —— origin/main..HEAD 的待推送提交是否涉及内部资产
 *   3) 发行包检查 —— 指定目录（发行包解压结果）是否含用户数据/内部文档/凭据
 *   4) 凭据扫描   —— 文本文件里是否出现真实密钥特征（sk-/ghp_/PRIVATE KEY/apiKey=实值）
 * 【与谁关联】scripts/build-release.mjs（构建前调用 checkWorkspace）、发布前的 GitHub 推送判断。
 * 【不可破坏的约定】
 *   - 只读：不修改任何文件、不执行 git 写操作。
 *   - 报告只输出路径与类别，绝不输出密钥明文（脱敏）。
 *   - 退出码语义：0=安全，1=不安全，2=环境错误（无法判断时按不安全处理，Fail-Closed）。
 *   - 检查项失败原因必须具体到路径，禁止只给"检查失败"。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 禁止公开的路径前缀（相对仓库根）。 */
export const FORBIDDEN_PATHS = [
  '.workbuddy/',
  'docs/WO-',
  'docs/FEATURES.md',
  'docs/audits/',
  'docs/internal/',
  'docs/wo/',
  'config/feather.json',
  'data/',
  'logs/',
  'tmp/',
  'dist/',
  '工作用/',
  'research/',
];

/** 发行包里允许出现的配置模板（空模版，非用户真实配置）。 */
const ALLOWED_CONFIG_IN_PKG = new Set(['config.feather.json', 'feather.json.template']);

/** 真实密钥特征。命中即视为凭据泄露（报告时脱敏）。 */
const SECRET_PATTERNS = [
  { name: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private-key-block', re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'bearer-literal', re: /Bearer\s+[A-Za-z0-9._-]{30,}/ },
  { name: 'api-key-assignment', re: /api[_-]?key\s*[:=]\s*["'][A-Za-z0-9._-]{20,}["']/i },
];

function git(args, cwd = REPO) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, out: '', err: String(r.error.message) };
  return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '', status: r.status };
}

/** 脱敏：只保留前 4 位与长度，绝不输出完整密钥。 */
export function maskSecret(s) {
  const str = String(s);
  if (str.length <= 8) return '***';
  return `${str.slice(0, 4)}…(${str.length})`;
}

/**
 * 检查一批路径是否属于禁止公开的资产。
 * @param {string[]} paths 相对仓库根的路径
 * @returns {string[]} 违规路径
 */
export function findForbiddenPaths(paths) {
  return paths.filter((p) => {
    const norm = String(p).replace(/\\/g, '/');
    return FORBIDDEN_PATHS.some((f) => norm === f || norm.startsWith(f));
  });
}

/**
 * 检查 1：索引（暂存区 + HEAD 树）是否含禁止公开资产。
 * 【为什么查 HEAD 而不只查工作树】工作树干净不代表提交内容干净。
 */
export function checkIndex(cwd = REPO) {
  const violations = [];
  const staged = git(['diff', '--cached', '--name-only'], cwd);
  if (!staged.ok) return { ok: false, reason: `git diff --cached 失败: ${staged.err}` };
  violations.push(...findForbiddenPaths(staged.out.split('\n').filter(Boolean)).map((p) => `staged: ${p}`));

  const head = git(['ls-tree', '-r', '--name-only', 'HEAD'], cwd);
  if (!head.ok) return { ok: false, reason: `git ls-tree HEAD 失败: ${head.err}` };
  violations.push(...findForbiddenPaths(head.out.split('\n').filter(Boolean)).map((p) => `HEAD: ${p}`));

  return { ok: violations.length === 0, violations };
}

/**
 * 检查 2：待推送历史（origin/main..HEAD）涉及的文件是否含禁止公开资产。
 * 【为什么必须查历史】删除提交只能让后续提交不含该文件；历史提交里内容依然存在，
 * push 时会被一并上传。这是上一轮 P04 的核心结论。
 */
export function checkUnpushedHistory(cwd = REPO) {
  const hasRemote = git(['rev-parse', '--verify', 'origin/main'], cwd).ok;
  if (!hasRemote) return { ok: true, skipped: 'no origin/main (nothing would be pushed)' };

  const range = git(['log', 'origin/main..HEAD', '--name-only', '--format='], cwd);
  if (!range.ok) return { ok: false, reason: `git log 失败: ${range.err}` };
  const files = [...new Set(range.out.split('\n').filter(Boolean))];
  const violations = findForbiddenPaths(files).map((p) => `history: ${p}`);
  const ahead = git(['rev-list', '--count', 'origin/main..HEAD'], cwd);
  return {
    ok: violations.length === 0,
    violations,
    aheadCount: Number(ahead.out.trim() || 0),
  };
}

/**
 * 检查 3：发行包（解压后的目录）内容。
 * @param {string} pkgDir 发行包根目录
 */
export function checkPackage(pkgDir) {
  if (!pkgDir || !fs.existsSync(pkgDir) || !fs.statSync(pkgDir).isDirectory()) {
    return { ok: false, reason: `发行包目录不存在: ${pkgDir}` };
  }
  const violations = [];

  /** 递归收集目录下所有文件（用于判断运行期目录是否真的带数据）。 */
  const collectFiles = (dir, acc = []) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) collectFiles(full, acc);
      else if (e.isFile()) acc.push(full);
    }
    return acc;
  };

  const walk = (dir, rel = '') => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // 【WO-059 P11.2】依赖目录内部不检查：node_modules 里出现 data/、tmp/ 命名的
        // 子目录（如 exceljs/lib/doc/data、依赖包 tmp）是库的正常结构，不是用户数据。
        if (e.name === 'node_modules') continue;
        if (['.workbuddy', '.git'].includes(e.name)) {
          violations.push(`pkg-dir: ${r}/`);
          continue;
        }
        // 运行期目录：空目录/空子目录占位合法；含实际文件才判为数据泄露。
        if (['data', 'logs'].includes(e.name)) {
          const files = collectFiles(path.join(dir, e.name));
          if (files.length > 0) {
            violations.push(`pkg-user-data: ${r}/ (${files.length} files, e.g. ${path.basename(files[0])})`);
          }
          continue;
        }
        walk(path.join(dir, e.name), r);
        continue;
      }
      if (e.isFile()) {
        // 任意层级命中：发行包内可能被嵌在 app/docs/ 之下
        if (/(^|\/)docs\/WO-/.test(r)) violations.push(`pkg-internal-doc: ${r}`);
        if (/(^|\/)docs\/FEATURES\.md$/.test(r)) violations.push(`pkg-internal-doc: ${r}`);
        if (/(^|\/)docs\/(audits|internal|wo)\//.test(r)) violations.push(`pkg-internal-doc: ${r}`);
        if (/(^|\/)docs\/[^/]*-results\.json$/.test(r)) violations.push(`pkg-internal-data: ${r}`);

        // 配置：只允许"空模板"（无模型、无 apiKey 字段）。真实用户配置必须拦下。
        if (/(^|\/)(config\/feather\.json|config\.feather\.json)$/.test(r)) {
          let parsed = null;
          try { parsed = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8')); }
          catch { violations.push(`pkg-user-config-unparsable: ${r}`); continue; }
          const hasModels = Array.isArray(parsed?.models) && parsed.models.length > 0;
          const hasKey = JSON.stringify(parsed ?? {}).includes('"apiKey"');
          if (hasModels || hasKey) violations.push(`pkg-user-config: ${r}`);
          continue;
        }
        if (/(^|\/)\.env(\.|$)/.test(r)) violations.push(`pkg-dotenv: ${r}`);
      }
    }
  };
  walk(pkgDir);
  return { ok: violations.length === 0, violations };
}

/**
 * 检查 4：文本文件凭据扫描。
 * @param {string[]} files 绝对路径
 */
export function scanSecrets(files) {
  const hits = [];
  for (const f of files) {
    let text = '';
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue; // 跳过超大/非文件
      text = fs.readFileSync(f, 'utf8');
    } catch { continue; }
    if (text.includes('\u0000')) continue; // 二进制跳过
    for (const { name, re } of SECRET_PATTERNS) {
      const m = text.match(re);
      if (m) hits.push({ file: f, kind: name, sample: maskSecret(m[0]) });
    }
  }
  return { ok: hits.length === 0, hits };
}

/** 收集目录下的候选文本文件（限制数量，避免全盘扫描）。 */
export function collectTextFiles(root, limit = 3000) {
  const out = [];
  const walk = (dir) => {
    if (out.length >= limit) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= limit) return;
      if (['.git', 'node_modules', '.workbuddy', 'dist', 'tmp'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(full);
    }
  };
  walk(root);
  return out;
}

/**
 * 工作区综合检查（供 build-release 与推送前判断调用）。
 * @param {object} [opt]
 * @param {boolean} [opt.includeHistory=true] 是否检查待推送历史。
 *   构建内部验证包时传 false：包内容由工作树决定，与历史是否含内部文件无关；
 *   判断"能否推送"时必须为 true。
 * @returns {{ok:boolean, checks:object[], violations:string[]}}
 */
export function checkWorkspace({ cwd = REPO, pkgDir = null, scanSource = true, includeHistory = true } = {}) {
  const checks = [];
  const violations = [];

  const idx = checkIndex(cwd);
  checks.push({ name: 'index', ok: idx.ok, info: idx });
  if (!idx.ok) violations.push(...(idx.violations ?? [idx.reason]));

  if (includeHistory) {
    const hist = checkUnpushedHistory(cwd);
    checks.push({ name: 'unpushed-history', ok: hist.ok, info: hist });
    if (!hist.ok) violations.push(...(hist.violations ?? [hist.reason]));
  }

  if (pkgDir) {
    const pkg = checkPackage(pkgDir);
    checks.push({ name: 'package', ok: pkg.ok, info: pkg });
    if (!pkg.ok) violations.push(...(pkg.violations ?? [pkg.reason]));
  }

  if (scanSource) {
    const sec = scanSecrets(collectTextFiles(cwd));
    checks.push({ name: 'secrets', ok: sec.ok, info: sec });
    if (!sec.ok) violations.push(...sec.hits.map((h) => `secret(${h.kind}): ${path.relative(cwd, h.file)} ${h.sample}`));
  }

  return { ok: violations.length === 0, checks, violations };
}

// ── CLI ──
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const pkgIdx = args.indexOf('--pkg');
  const pkgDir = pkgIdx >= 0 ? path.resolve(args[pkgIdx + 1] ?? '') : null;
  const noSource = args.includes('--no-source-scan');
  const noHistory = args.includes('--no-history');

  const result = checkWorkspace({ pkgDir, scanSource: !noSource, includeHistory: !noHistory });
  for (const c of result.checks) {
    process.stdout.write(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}\n`);
    if (!c.ok) {
      const v = c.info.violations ?? c.info.hits ?? [];
      for (const item of (Array.isArray(v) ? v : [c.info.reason])) {
        process.stdout.write(`        ${typeof item === 'string' ? item : JSON.stringify(item)}\n`);
      }
    }
  }
  process.stdout.write(result.ok ? '\nRESULT: SAFE\n' : '\nRESULT: UNSAFE\n');
  process.exit(result.ok ? 0 : 1);
}

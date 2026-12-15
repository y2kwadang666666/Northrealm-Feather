// Pre-release safety check: verifies no internal files leak into the public tree.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const ALLOWED_CONFIG_IN_PKG = new Set(['config.feather.json', 'feather.json.template']);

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

export function maskSecret(s) {
  const str = String(s);
  if (str.length <= 8) return '***';
  return `${str.slice(0, 4)}…(${str.length})`;
}

export function findForbiddenPaths(paths) {
  return paths.filter((p) => {
    const norm = String(p).replace(/\\/g, '/');
    return FORBIDDEN_PATHS.some((f) => norm === f || norm.startsWith(f));
  });
}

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

export function checkPackage(pkgDir) {
  if (!pkgDir || !fs.existsSync(pkgDir) || !fs.statSync(pkgDir).isDirectory()) {
    return { ok: false, reason: `发行包目录不存在: ${pkgDir}` };
  }
  const violations = [];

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
        if (e.name === 'node_modules') continue;
        if (['.workbuddy', '.git'].includes(e.name)) {
          violations.push(`pkg-dir: ${r}/`);
          continue;
        }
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
        if (/(^|\/)docs\/WO-/.test(r)) violations.push(`pkg-internal-doc: ${r}`);
        if (/(^|\/)docs\/FEATURES\.md$/.test(r)) violations.push(`pkg-internal-doc: ${r}`);
        if (/(^|\/)docs\/(audits|internal|wo)\
        if (/(^|\/)docs\/[^/]*-results\.json$/.test(r)) violations.push(`pkg-internal-data: ${r}`);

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

export function scanSecrets(files) {
  const hits = [];
  for (const f of files) {
    let text = '';
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
      text = fs.readFileSync(f, 'utf8');
    } catch { continue; }
    if (text.includes('\u0000')) continue;
    for (const { name, re } of SECRET_PATTERNS) {
      const m = text.match(re);
      if (m) hits.push({ file: f, kind: name, sample: maskSecret(m[0]) });
    }
  }
  return { ok: hits.length === 0, hits };
}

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

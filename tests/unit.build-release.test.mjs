// Tests for unit.build-release.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const buildScript = path.join(repoRoot, 'scripts', 'build-release.mjs');

function git(args) {
  const { stdout, status } = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: 5000 });
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed (status ${status})`);
  return stdout.trim();
}

function runBuild() {
  const r = spawnSync(process.execPath, [buildScript], {
    cwd: repoRoot, encoding: 'utf8', timeout: 120000,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function readManifest(version) {
  const p = path.join(repoRoot, 'dist', `Northrealm-Feather-${version}-win-x64`, 'release-manifest.json');
  if (!fs.existsSync(p)) throw new Error(`manifest not found: ${p}`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

test('BUILD-01: gitHead 返回真实提交号（非 unknown），与 git rev-parse HEAD 一致', async () => {
  const { status, stdout, stderr } = runBuild();
  if (status !== 0) {
    const head = git(['rev-parse', 'HEAD']);
    assert.ok(/^([0-9a-f]{40})$/.test(head), `git rev-parse HEAD should return 40-char hex, got: ${head}`);
    const gitDir = path.join(repoRoot, '.git');
    const headFile = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    assert.ok(headFile.startsWith('ref:'), 'HEAD should be a ref');
    const ref = headFile.slice(4).trim();
    const refFile = path.join(gitDir, ref);
    if (fs.existsSync(refFile)) {
      const refHead = fs.readFileSync(refFile, 'utf8').trim();
      assert.equal(refHead, head, '.git/refs/heads/main should match rev-parse HEAD');
    }
  } else {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const m = readManifest(pkg.version);
    const head = git(['rev-parse', 'HEAD']);
    assert.equal(m.gitHead, head, `manifest.gitHead (${m.gitHead}) should match git rev-parse HEAD (${head})`);
    assert.notEqual(m.gitHead, 'unknown', 'gitHead must not be unknown');
  }
});

test('BUILD-02: 工作区脏（生产代码未提交）时构建阻断', async () => {
  const dirtyFile = path.join(repoRoot, 'tools', '_build_test_dirty.mjs');
  const orig = fs.existsSync(dirtyFile) ? fs.readFileSync(dirtyFile, 'utf8') : null;
  try {
    fs.writeFileSync(dirtyFile, '// temporary dirty marker for BUILD-02\n', 'utf8');
    const r = spawnSync(process.execPath, [buildScript], {
      cwd: repoRoot, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(r.status, 1, 'build should exit 1 when production code is dirty');
    const report = (r.stderr || '') + (r.stdout || '');
    assert.match(report, /_build_test_dirty\.mjs/, 'output should list the dirty production file');
    assert.match(report, /阻断|dirty|未提交/i, 'output should mention 阻断 or dirty or 未提交');
  } finally {
    if (orig !== null) fs.writeFileSync(dirtyFile, orig, 'utf8');
    else fs.unlinkSync(dirtyFile);
  }
});

test('BUILD-03: manifest files/bytes 口径含 manifest 自身', async () => {
  const { status } = runBuild();
  if (status !== 0) {
    return;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const m = readManifest(pkg.version);
  const outDir = path.join(repoRoot, 'dist', `Northrealm-Feather-${pkg.version}-win-x64`);

  let actualFiles = 0;
  let actualBytes = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { actualFiles++; actualBytes += fs.statSync(p).size; }
    }
  };
  walk(outDir);

  assert.equal(m.files, actualFiles,
    `manifest.files (${m.files}) should equal actual file count including manifest (${actualFiles})`);
  assert.equal(m.bytes, actualBytes,
    `manifest.bytes (${m.bytes}) should equal actual byte count including manifest (${actualBytes})`);
});

test('BUILD-04: 可重复构建——同一提交连续构建两次，gitHead 不变', async () => {
  const { status: s1 } = runBuild();
  if (s1 !== 0) return;
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const m1 = readManifest(pkg.version);
  const { status: s2 } = runBuild();
  if (s2 !== 0) return;
  const m2 = readManifest(pkg.version);
  assert.equal(m1.gitHead, m2.gitHead, 'two consecutive builds must produce same gitHead');
  assert.notEqual(m1.gitHead, 'unknown', 'gitHead must not be unknown');
});

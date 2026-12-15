// Tests for unit.release-safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  checkIndex, checkUnpushedHistory, checkPackage, scanSecrets,
  findForbiddenPaths, maskSecret, collectTextFiles,
} from '../scripts/release-safety-check.mjs';

function tmpRepo(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `safety-${tag}-`));
  const g = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.invalid');
  g('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  g('add', 'README.md');
  g('commit', '-q', '-m', 'init');
  return { dir, g };
}


test('S01: 暂存区出现 .workbuddy 数据 → 索引检查失败', () => {
  const { dir, g } = tmpRepo('s01');
  fs.mkdirSync(path.join(dir, '.workbuddy', 'memory'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.workbuddy', 'memory', 'note.md'), 'internal');
  g('add', '-f', '.workbuddy/memory/note.md');
  const r = checkIndex(dir);
  assert.equal(r.ok, false, '内部工作数据进入索引必须判失败');
  assert.ok(r.violations.some((v) => v.includes('.workbuddy')), `违规项应含 .workbuddy，实际 ${JSON.stringify(r.violations)}`);
});

  const { dir, g } = tmpRepo('s02');
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'WO-050-PLAN.md'), '# internal order');
  g('add', '-f', 'docs/WO-050-PLAN.md');
  const r = checkIndex(dir);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('docs/WO-')));
});

test('S03: 干净仓库 → 索引检查通过（防误杀）', () => {
  const { dir } = tmpRepo('s03');
  const r = checkIndex(dir);
  assert.equal(r.ok, true, `干净仓库不应报错，实际 ${JSON.stringify(r.violations ?? r.reason)}`);
});


test('S04: HEAD 干净、历史含内部文件 → 历史检查失败（核心场景）', () => {
  const { dir, g } = tmpRepo('s04');
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-remote-'));
  spawnSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
  g('remote', 'add', 'origin', remote);
  g('push', '-q', '-u', 'origin', 'main');
  g('fetch', '-q', 'origin');

  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'WO-099-SECRET.md'), '# internal');
  g('add', '-f', 'docs/WO-099-SECRET.md');
  g('commit', '-q', '-m', 'add internal doc');
  g('rm', '-q', '--cached', 'docs/WO-099-SECRET.md');
  fs.rmSync(path.join(dir, 'docs', 'WO-099-SECRET.md'));
  g('commit', '-q', '-m', 'remove internal doc');

  const idx = checkIndex(dir);
  assert.equal(idx.ok, true, 'HEAD 已不含内部文件');

  const hist = checkUnpushedHistory(dir);
  assert.equal(hist.ok, false, '待推送历史含内部文件必须判失败');
  assert.ok(hist.violations.some((v) => v.includes('docs/WO-099-SECRET.md')),
    `应指出具体文件，实际 ${JSON.stringify(hist.violations)}`);
});

test('S05: 本地与远端一致（无可推送内容）→ 历史检查通过', () => {
  const { dir, g } = tmpRepo('s05');
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-remote2-'));
  spawnSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
  g('remote', 'add', 'origin', remote);
  g('push', '-q', '-u', 'origin', 'main');
  g('fetch', '-q', 'origin');
  const hist = checkUnpushedHistory(dir);
  assert.equal(hist.ok, true, '没有待推送提交时不应报错');
  assert.equal(hist.aheadCount, 0);
});


test('S06: 源码中出现虚构 OpenAI 密钥 → 扫描命中，且报告不含完整密钥', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s06-'));
  const FAKE = 'sk-' + 'A'.repeat(32);
  fs.writeFileSync(path.join(dir, 'leak.mjs'), `const k = '${FAKE}';\n`);
  const r = scanSecrets(collectTextFiles(dir));
  assert.equal(r.ok, false, '虚构密钥必须被检出');
  assert.equal(r.hits[0].kind, 'openai-style-key');
  const sample = r.hits[0].sample;
  assert.ok(!sample.includes(FAKE), '报告不得包含完整密钥');
  assert.ok(sample.includes('…'), '报告应为脱敏形式');
});

test('S07: 虚构私钥块 → 命中 private-key-block', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s07-'));
  const FAKE_BLOCK = '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIB\n';
  fs.writeFileSync(path.join(dir, 'id.txt'), FAKE_BLOCK);
  const r = scanSecrets(collectTextFiles(dir));
  assert.equal(r.ok, false);
  assert.ok(r.hits.some((h) => h.kind === 'private-key-block'));
});

test('S08: 干净的配置模板 → 扫描通过（防误杀）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s08-'));
  fs.writeFileSync(path.join(dir, 'config.feather.json'), JSON.stringify({ activeModel: '', models: [] }));
  fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const x = 1;\n');
  const r = scanSecrets(collectTextFiles(dir));
  assert.equal(r.ok, true, `空模板不应被误判为密钥，实际 ${JSON.stringify(r.hits)}`);
});

test('S09: maskSecret 不泄露原文', () => {
  const s = 'sk-' + 'Z'.repeat(40);
  const m = maskSecret(s);
  assert.ok(!m.includes(s));
  assert.ok(m.length < 20);
});


test('S10: 发行包含 data/ 目录 → 失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s10-'));
  fs.mkdirSync(path.join(dir, 'app', 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'data', 'session.json'), '{}');
  const r = checkPackage(dir);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('data')));
});

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s11-'));
  fs.mkdirSync(path.join(dir, 'app', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'docs', 'WO-040-FINAL.md'), '# internal');
  const r = checkPackage(dir);
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.includes('WO-040')));
});

test('S12: 干净的发行包（含空配置模板）→ 通过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-s12-'));
  fs.mkdirSync(path.join(dir, 'app', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'cli', 'main.mjs'), 'export const x=1;\n');
  fs.writeFileSync(path.join(dir, 'app', 'config.feather.json'), '{"activeModel":""}');
  fs.writeFileSync(path.join(dir, 'README.txt'), 'portable build');
  const r = checkPackage(dir);
  assert.equal(r.ok, true, `干净包不应报错，实际 ${JSON.stringify(r.violations)}`);
});


test('S13: findForbiddenPaths 精确匹配内部资产，不放行常见产品路径', () => {
  const bad = findForbiddenPaths([
    '.workbuddy/x', 'docs/WO-050.md', 'docs/FEATURES.md', 'config/feather.json',
    'data/s.json', 'tmp/a', '工作用/b',
  ]);
  assert.equal(bad.length, 7);
  const good = findForbiddenPaths([
    'core/loop.mjs', 'docs/ARCHITECTURE.md', 'docs/RELEASE.md',
    'release/config.feather.json', 'tests/unit.core.test.mjs', 'scripts/build-release.mjs',
  ]);
  assert.deepEqual(good, [], `产品文件不应被判违规，实际 ${JSON.stringify(good)}`);
});

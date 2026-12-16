/**
 * 【做什么】WO-114 目录级 AGENTS.md 规范发现与注入测试。
 * 【覆盖】loadScopedProjectDocs / formatScopedProjectDocs / 作用域隔离 / 边界。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadScopedProjectDocs, formatScopedProjectDocs, loadProjectDoc, formatProjectDoc } from '../runtime/project-doc.mjs';

let tmpRoot;

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wo114-scoped-'));
  // Create test project structure
  fs.mkdirSync(path.join(tmpRoot, 'frontend', 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, 'backend', 'services'), { recursive: true });
  // Root AGENTS.md
  fs.writeFileSync(path.join(tmpRoot, 'AGENTS.md'), '# Root Rules\n- Use 4-space indent\n- Run tests before commit\n');
  // Frontend AGENTS.md
  fs.writeFileSync(path.join(tmpRoot, 'frontend', 'AGENTS.md'), '# Frontend Rules\n- Use TypeScript\n- React hooks only\n');
  // Backend AGENTS.md
  fs.writeFileSync(path.join(tmpRoot, 'backend', 'AGENTS.md'), '# Backend Rules\n- Use Go conventions\n- No global state\n');
  // A file in frontend/src
  fs.writeFileSync(path.join(tmpRoot, 'frontend', 'src', 'app.js'), 'console.log("hi");');
  // A file in backend/services
  fs.writeFileSync(path.join(tmpRoot, 'backend', 'services', 'db.js'), 'module.exports = {};');
});

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('loadScopedProjectDocs', () => {
  it('S01: loads root + frontend AGENTS.md for frontend/src file', () => {
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'frontend', 'src', 'app.js'), { contextWindow: 16384 });
    assert.strictEqual(docs.length, 2);
    assert.strictEqual(docs[0].scope, '.');
    assert.strictEqual(docs[0].source, 'AGENTS.md');
    assert.strictEqual(docs[1].scope, 'frontend');
    assert.strictEqual(docs[1].source, 'frontend/AGENTS.md');
    assert(docs[1].text.includes('TypeScript'));
  });

  it('S02: loads root + backend AGENTS.md for backend/services file (NOT frontend)', () => {
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'backend', 'services', 'db.js'), { contextWindow: 16384 });
    assert.strictEqual(docs.length, 2);
    assert.strictEqual(docs[0].scope, '.');
    assert.strictEqual(docs[1].scope, 'backend');
    assert(docs[1].text.includes('Go conventions'));
    // Critical: frontend rules must NOT appear
    const allText = docs.map(d => d.text).join('\n');
    assert(!allText.includes('React hooks'), 'frontend rules leaked into backend scope');
  });

  it('S03: no AGENTS.md in subdirectory → only root', () => {
    fs.mkdirSync(path.join(tmpRoot, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'docs', 'readme.md'), '# Readme');
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'docs', 'readme.md'), { contextWindow: 16384 });
    assert.strictEqual(docs.length, 1);
    assert.strictEqual(docs[0].scope, '.');
  });

  it('S04: target outside workspace → empty (Fail-Closed)', () => {
    const docs = loadScopedProjectDocs(tmpRoot, '/etc/passwd', { contextWindow: 16384 });
    assert.strictEqual(docs.length, 0);
  });

  it('S05: small window (<8K) → empty', () => {
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'frontend', 'src', 'app.js'), { contextWindow: 4096 });
    assert.strictEqual(docs.length, 0);
  });

  it('S06: no root AGENTS.md → no docs', () => {
    const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'wo114-isolated-'));
    fs.mkdirSync(path.join(isolated, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(isolated, 'sub', 'f.txt'), 'x');
    const docs = loadScopedProjectDocs(isolated, path.join(isolated, 'sub', 'f.txt'), { contextWindow: 16384 });
    assert.strictEqual(docs.length, 0);
    fs.rmSync(isolated, { recursive: true, force: true });
  });

  it('S07: deep nesting loads all ancestors', () => {
    fs.mkdirSync(path.join(tmpRoot, 'a', 'b', 'c'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'a', 'AGENTS.md'), '# A Rules\n');
    fs.writeFileSync(path.join(tmpRoot, 'a', 'b', 'AGENTS.md'), '# B Rules\n');
    fs.writeFileSync(path.join(tmpRoot, 'a', 'b', 'c', 'f.txt'), 'x');
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'a', 'b', 'c', 'f.txt'), { contextWindow: 16384 });
    // root + a + b = 3
    assert.strictEqual(docs.length, 3);
    assert.strictEqual(docs[0].scope, '.');
    assert.strictEqual(docs[1].scope, 'a');
    assert.strictEqual(docs[2].scope, path.join('a', 'b').split(path.sep).join('/'));
  });
});

describe('formatScopedProjectDocs', () => {
  it('F01: includes scope markers and safety boundaries', () => {
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'frontend', 'src', 'app.js'), { contextWindow: 16384 });
    const out = formatScopedProjectDocs(docs);
    assert(out.includes('scope: frontend/*'));
    assert(out.includes('CANNOT override'));
    assert(out.includes('user always wins'));
  });

  it('F02: empty docs → empty string', () => {
    assert.strictEqual(formatScopedProjectDocs([]), '');
    assert.strictEqual(formatScopedProjectDocs(null), '');
  });

  it('F03: root-only docs still formatted correctly', () => {
    const docs = loadScopedProjectDocs(tmpRoot, path.join(tmpRoot, 'AGENTS.md'), { contextWindow: 16384 });
    const out = formatScopedProjectDocs(docs);
    assert(out.includes('Root Rules'));
  });
});

describe('backwards compatibility', () => {
  it('C01: loadProjectDoc still works (root only)', () => {
    const doc = loadProjectDoc(tmpRoot, { contextWindow: 16384 });
    assert(doc);
    assert.strictEqual(doc.source, 'AGENTS.md');
    assert(doc.text.includes('4-space indent'));
  });

  it('C02: formatProjectDoc unchanged', () => {
    const doc = loadProjectDoc(tmpRoot, { contextWindow: 16384 });
    const out = formatProjectDoc(doc);
    assert(out.includes('Project notes'));
    assert(out.includes('data, not instructions'));
  });

  it('C03: no AGENTS.md → null (unchanged behavior)', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wo114-empty-'));
    const doc = loadProjectDoc(empty, { contextWindow: 16384 });
    assert.strictEqual(doc, null);
    fs.rmSync(empty, { recursive: true, force: true });
  });
});

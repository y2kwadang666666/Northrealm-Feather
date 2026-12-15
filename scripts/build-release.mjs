// Builds the portable release package from source.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyDir, dirStats } from './lib/fsx.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const version = pkg.version ?? '0.0.0';

const APP_DIRS = ['cli', 'core', 'models', 'tools', 'storage', 'runtime', 'gui'];

function log(msg) { process.stdout.write(`${msg}\n`); }
function fail(msg) { process.stderr.write(`\n[构建失败] ${msg}\n`); process.exit(1); }

const traceFile = path.join(repoRoot, 'dist', 'build-trace.log');
function step(name) {
  const line = `${new Date().toISOString()} ${name}`;
  try {
    fs.mkdirSync(path.dirname(traceFile), { recursive: true });
    fs.appendFileSync(traceFile, `${line}\n`, 'utf8');
  } catch { /* 追踪失败不得影响构建 */ }
  process.stdout.write(`  · ${name}\n`);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function gitHead() {
  try {
    const { stdout, status } = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot, encoding: 'utf8', timeout: 5000,
    });
    if (status === 0 && stdout.trim()) return stdout.trim();
  } catch { /* git 不可用，走回退 */ }
  try {
    const gitDir = path.join(repoRoot, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref:')) {
      const ref = head.slice(4).trim();
      const refFile = path.join(gitDir, ref);
      if (fs.existsSync(refFile)) return fs.readFileSync(refFile, 'utf8').trim();
      const packed = path.join(gitDir, 'packed-refs');
      if (fs.existsSync(packed)) {
        const hit = fs.readFileSync(packed, 'utf8').split('\n')
          .find((l) => l.endsWith(' ' + ref));
        if (hit) return hit.split(' ')[0].trim();
      }
      return 'unknown';
    }
    return head;
  } catch {
    return 'unknown';
  }
}

const nodeBin = process.env.FEATHER_NODE_BIN || process.execPath;
if (!fs.existsSync(nodeBin)) fail(`内置运行时来源不存在: ${nodeBin}`);
const nodeLicenseSrc = path.join(path.dirname(nodeBin), 'LICENSE');
if (!fs.existsSync(nodeLicenseSrc)) fail(`找不到 Node 许可证文件: ${nodeLicenseSrc}`);

const PRODUCTION_DIRS = ['cli', 'core', 'models', 'tools', 'storage', 'runtime', 'gui'];
const PRODUCTION_FILES = ['package.json', 'package-lock.json'];
try {
  const { stdout: stOut, status: stStatus } = spawnSync('git', ['status', '--porcelain'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 5000,
  });
  if (stStatus === 0 && stOut) {
    const lines = stOut.trim().split('\n').filter(Boolean);
    const dirtyProd = [];
    for (const line of lines) {
      const m = line.match(/^([A-Z? ])([A-Z? ])\s+(.+)$/);
      if (!m) continue;
      const filePath = m[3].trim();
      const isProd =
        PRODUCTION_FILES.includes(filePath) ||
        PRODUCTION_DIRS.some((d) => filePath === d || filePath.startsWith(d + '/'));
      if (isProd) dirtyProd.push(filePath);
    }
    if (dirtyProd.length > 0) {
      fail(`发行构建阻断：工作区有 ${dirtyProd.length} 个未提交的生产代码文件。\n` +
        `发行包必须可溯源到已提交版本。请先 commit 以下文件再构建：\n  ${dirtyProd.join('\n  ')}\n` +
        `（文档/测试文件不影响发行包内容，无需提交）`);
    }
  }
} catch { /* git 不可用时不阻断，但 gitHead 会是 unknown */ }

const outName = `Northrealm-Feather-${version}-win-x64`;
const distRoot = path.join(repoRoot, 'dist');
const outDir = path.join(distRoot, outName);

if (fs.existsSync(outDir)) {
  const guardOk = outDir.startsWith(distRoot + path.sep) && path.basename(outDir) === outName;
  if (!guardOk) fail(`拒绝删除可疑路径: ${outDir}`);
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });

step('复制应用源码');
const appDir = path.join(outDir, 'app');
fs.mkdirSync(appDir, { recursive: true });
for (const d of APP_DIRS) {
  const src = path.join(repoRoot, d);
  if (!fs.existsSync(src)) fail(`缺少源码目录: ${d}`);
  copyDir(src, path.join(appDir, d));
  step(`  已复制 ${d}/`);
}
fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(appDir, 'package.json'));

const nmSrc = path.join(repoRoot, 'node_modules');
if (fs.existsSync(nmSrc)) {
  copyDir(nmSrc, path.join(appDir, 'node_modules'));
  step('  已复制 node_modules/（文档生成依赖）');
}

const licenseSrc = path.join(repoRoot, 'LICENSE');
if (fs.existsSync(licenseSrc)) {
  fs.copyFileSync(licenseSrc, path.join(outDir, 'LICENSE'));
  step('  已复制产品许可证 LICENSE → 发行包根');
} else {
  step('  ⚠ 仓库根未找到 LICENSE，发行包将不含产品许可证');
}

step('复制内置运行时');
const nodeDir = path.join(outDir, 'runtime', 'node');
fs.mkdirSync(nodeDir, { recursive: true });
const nodeDst = path.join(nodeDir, 'node.exe');
fs.copyFileSync(nodeBin, nodeDst);
fs.copyFileSync(nodeLicenseSrc, path.join(nodeDir, 'LICENSE'));
const nodeSha = sha256File(nodeDst);
const nodeVer = spawnSync(nodeDst, ['--version'], { encoding: 'utf8' }).stdout?.trim() ?? 'unknown';
fs.writeFileSync(
  path.join(nodeDir, 'SHA256SUMS.txt'),
  [
    `# Northrealm Feather · bundled runtime`,
    `# source: ${nodeBin}`,
    `# version: ${nodeVer}`,
    `# license: MIT (see LICENSE in this directory)`,
    `${nodeSha}  node.exe`,
    '',
  ].join('\n'),
  'utf8',
);

step('复制启动脚本与提示');
for (const f of ['Start-GUI.cmd', 'Stop-GUI.cmd', 'Doctor.cmd']) {
  const src = path.join(repoRoot, 'release', f);
  if (!fs.existsSync(src)) fail(`缺少启动脚本模板: release/${f}`);
  fs.copyFileSync(src, path.join(outDir, f));
}
copyDir(path.join(repoRoot, 'release', 'messages'), path.join(outDir, 'messages'));
fs.copyFileSync(path.join(repoRoot, 'release', 'README.txt'), path.join(outDir, 'README.txt'));

const cfgDir = path.join(outDir, 'config');
fs.mkdirSync(cfgDir, { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'release', 'config.feather.json'), path.join(cfgDir, 'feather.example.json'));
fs.copyFileSync(path.join(repoRoot, 'release', 'config.feather.json'), path.join(cfgDir, 'feather.json'));
for (const d of ['data', 'logs', 'licenses']) fs.mkdirSync(path.join(outDir, d), { recursive: true });

fs.writeFileSync(
  path.join(outDir, 'licenses', 'THIRD-PARTY-NOTICES.md'),
  [
    '# Third-party notices',
    '',
    'Northrealm Feather ships one third-party binary: the Node.js runtime.',
    '',
    '## Node.js',
    '',
    `- Version: ${nodeVer}`,
    '- License: MIT',
    `- SHA256: ${nodeSha}`,
    '- License text: runtime/node/LICENSE',
    '',
    '## Document generation libraries',
    '',
    'The following npm packages are bundled for document creation:',
    '',
    '- docx (MIT) — Word .docx generation',
    '- exceljs (MIT) — Excel .xlsx generation',
    '- pptxgenjs (MIT) — PowerPoint .pptx generation',
    '',
    'These are loaded on-demand when create_document is called with Office formats.',
    'They are not required for text/code/Markdown/HTML operations.',
    '',
    '## Note on the model service',
    '',
    'A model inference service (local or cloud) is a **user-provided external capability**,',
    'not a dependency of the program. Feather starts and remains usable when it is offline.',
    '',
  ].join('\n'),
  'utf8',
);

fs.writeFileSync(path.join(outDir, 'Northrealm-Feather.portable'), `version=${version}\n`, 'utf8');

const verify = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    verify.push({ name, ok: true, detail });
    log(`  ✅ ${name} — ${detail}`);
  } catch (e) {
    verify.push({ name, ok: false, detail: e.message });
    log(`  ❌ ${name} — ${e.message}`);
  }
}

log('\n[自检]');
const cleanEnv = {
  ...process.env,
  PATH: 'C:\\Windows\\System32',
  FEATHER_HOME: outDir,
  FEATHER_MODEL: '',
  FEATHER_BASE: 'http://127.0.0.1:1/v1',
  FEATHER_LANG: 'zh',
};

(async () => {
await check('内置运行时版本', () => {
  const r = spawnSync(nodeDst, ['--version'], { encoding: 'utf8', env: cleanEnv });
  if (r.status !== 0) throw new Error(`退出码 ${r.status}`);
  return r.stdout.trim();
});

await check('CLI 可启动（清空 PATH + 模型离线）', () => {
  const r = spawnSync(nodeDst, [path.join(appDir, 'cli', 'main.mjs'), '--version'], { encoding: 'utf8', env: cleanEnv });
  if (r.status !== 0) throw new Error(`退出码 ${r.status}: ${r.stderr?.slice(0, 200)}`);
  const out = `${r.stdout || ''}`.trim().split('\n')[0];
  if (!out.includes(version)) throw new Error(`输出不含版本号: ${out}`);
  return out;
});

await check('doctor 在模型离线时仍正常退出', () => {
  const r = spawnSync(nodeDst, [path.join(appDir, 'cli', 'main.mjs'), 'doctor'], { encoding: 'utf8', env: cleanEnv });
  if (r.status !== 0) throw new Error(`退出码 ${r.status}: ${r.stderr?.slice(0, 300)}`);
  if (!/不可达|unreachable/.test(r.stdout)) throw new Error('未如实报告模型服务不可达');
  if (!/程序根|Program home/.test(r.stdout)) throw new Error('未输出程序根');
  if (!r.stdout.includes(outDir)) throw new Error('程序根未指向发行包目录（可能是 cwd 推导）');
  return '已如实报告离线，且程序根 = 发行包根';
});

await check('便携标记被正确识别（不设 FEATHER_HOME）', () => {
  const envNoHome = { ...cleanEnv };
  delete envNoHome.FEATHER_HOME;
  const r = spawnSync(nodeDst, [path.join(appDir, 'cli', 'main.mjs'), 'doctor'], {
    encoding: 'utf8',
    env: envNoHome,
    cwd: 'C:\\Windows',
  });
  if (r.status !== 0) throw new Error(`退出码 ${r.status}`);
  if (!/portable-marker/.test(r.stdout)) throw new Error(`来源不是 portable-marker: ${(r.stdout || '').split('\n')[0]}`);
  if (!r.stdout.includes(outDir)) throw new Error('程序根未指向发行包');
  return 'source=portable-marker（未设 FEATHER_HOME，从 cwd=C:\\Windows 启动）';
});

await check('cmd.exe 下内置运行时真实启动且中文正常', () => {
  const r = spawnSync('cmd', ['/c', 'chcp 65001 >nul && runtime\\node\\node.exe app\\cli\\main.mjs --version'], {
    encoding: 'utf8',
    env: cleanEnv,
    cwd: outDir,
  });
  if (r.status !== 0) throw new Error(`退出码 ${r.status}: ${(r.stderr || r.stdout || '').slice(0, 200)}`);
  const text = `${r.stdout || ''}`;
  if (!text.includes(version)) throw new Error(`输出未包含版本 ${version}: ${text.slice(0, 120)}`);
  if (!/北境灵羽/.test(text)) throw new Error('中文输出未正确显示（代码页处理失败）');
  return '退出码 0，中文显示正常';
});

await check('数据目录跟随程序而非 cwd', () => {
  const r = spawnSync(nodeDst, [path.join(appDir, 'cli', 'main.mjs'), 'doctor'], {
    encoding: 'utf8',
    env: cleanEnv,
    cwd: 'C:\\Windows',
  });
  const expect = path.join(outDir, 'data');
  if (!r.stdout.includes(expect)) throw new Error(`数据目录不是 ${expect}`);
  return 'data/（跟随程序根，非 cwd）';
});

await check('GUI 绿色启动（模型未配置 + 离线）', () => {
  const port = 13999 + Math.floor(Math.random() * 100);
  const env = { ...cleanEnv, FEATHER_GUI_PORT: String(port) };
  const child = spawn(nodeDst, [path.join(appDir, 'gui', 'server.mjs')], { env, stdio: 'pipe' });
  return new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('GUI 启动超时'));
    }, 15000);
    const poll = setInterval(() => {
      if (!stdout.includes('Feather GUI:')) return;
      clearInterval(poll);
      fetch(`http://127.0.0.1:${port}/`)
        .then((resp) => {
          const status = resp.status;
          return resp.text().then((body) => ({ status, body }));
        })
        .then(({ status, body }) => {
          clearTimeout(timer);
          try { child.kill(); } catch {}
          if (status === 200 && body.includes('Feather')) resolve(`HTTP 200, ${body.length}B`);
          else reject(new Error(`GUI 首页异常: status=${status}`));
        })
        .catch((e) => { clearTimeout(timer); try { child.kill(); } catch {}; reject(e); });
    }, 500);
  });
});

  const baseStats = dirStats(outDir);
  const manifest = {
    product: 'Northrealm Feather',
    productZh: '北境灵羽',
    version,
    platform: 'win-x64',
    builtAt: new Date().toISOString(),
    gitHead: gitHead(),
    runtime: {
      kind: 'bundled-node',
      version: nodeVer,
      source: 'runtime/node/node.exe',
      sha256: nodeSha,
      license: 'MIT',
    },
    entry: { gui: 'Start-GUI.cmd', stop: 'Stop-GUI.cmd', doctor: 'Doctor.cmd', app: 'app/cli/main.mjs', guiApp: 'app/gui/server.mjs' },
    homeMarker: 'Northrealm-Feather.portable',
    files: baseStats.files,
    bytes: baseStats.bytes,
    verification: verify,
    zeroNpmDependencies: false,
    npmDependencies: ['docx', 'exceljs', 'pptxgenjs'],
    requiresInstall: false,
  };
  let manifestJson = JSON.stringify(manifest, null, 2);
  let manifestSize = Buffer.byteLength(manifestJson, 'utf8');
  manifest.files = baseStats.files + 1;
  manifest.bytes = baseStats.bytes + manifestSize;
  manifestJson = JSON.stringify(manifest, null, 2);
  manifestSize = Buffer.byteLength(manifestJson, 'utf8');
  manifest.bytes = baseStats.bytes + manifestSize;
  fs.writeFileSync(path.join(outDir, 'release-manifest.json'), manifestJson, 'utf8');

  const failed = verify.filter((v) => !v.ok);
  const stats = { files: manifest.files, bytes: manifest.bytes };
  log(`\n发行包: ${outDir}`);
  log(`体积: ${(stats.bytes / 1024 / 1024).toFixed(1)} MB（${stats.files} 个文件）`);
  log(`运行时: ${nodeVer} · sha256 ${nodeSha.slice(0, 16)}…`);
  if (failed.length) {
    log(`\n自检失败 ${failed.length} 项 —— 构建不通过`);
    process.exit(1);
  }
  log('自检全部通过\n');
})();

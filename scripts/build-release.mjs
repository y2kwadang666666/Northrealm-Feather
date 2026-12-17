/**
 * 【做什么】绿色发行构建：把仓库源码 + 内置 Node 运行时 + 启动脚本组装成一个"解压即用"的发行包，
 * 并在构建结束时**自检**（用内置运行时、清空 PATH、模型离线的情况下启动一次）。
 * 【为什么存在】 /要求产品以绿色方式发行，且运行时必须固定版本、记录来源、校验 SHA256。
 * 没有可重复的构建脚本，"绿色发行"就只是一次性手工操作，下次就不可复现。
 * 【如何实现】
 * 1. 只复制运行所需目录（cli/core/models/tools/storage/runtime）→ app/
 * 2. 复制 process.execPath（或 FEATHER_NODE_BIN）→ runtime/node/node.exe，并写 SHA256SUMS
 * 3. 复制 release/ 下的启动脚本与中文提示（.cmd 保持纯 ASCII，避免代码页乱码）
 * 4. 写便携标记、释放空的 config/data/logs/licenses 目录（**不带 config/feather.json**：首次启动自动建默认配置，
 *    已有配置沿用；旧版本数据用 Upgrade.cmd 迁移）、写 release-manifest.json
 * 5. 自检：内置 node --version；app doctor（PATH 只剩 System32、模型端点指向死端口）
 * 【与谁关联】读取 package.json / release/* / runtime/appRoot.mjs 的便携标记约定；
 * 产物被 scripts/acceptance 的绿色启动用例直接使用。
 * 【不可破坏的约定】
 * - 绝不把 工作用/、docs/internal/、docs/audits/、tmp/、tests/.tmp/、.feather/ 打进发行包。
 * - 绝不把任何 apiKey 写进发行包。
 * - 自检失败必须非零退出，不得"构建成功但跑不起来"。
 * - 输出目录必须位于 dist/ 之下，删除前必须校验前缀，防止误删。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyDir, dirStats } from './lib/fsx.mjs';

/** 由 OS 分配本机空闲端口，避免固定随机区间与其它进程冲突。 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const version = pkg.version ?? '0.0.0';

const APP_DIRS = ['cli', 'core', 'models', 'tools', 'storage', 'runtime', 'gui'];

function log(msg) { process.stdout.write(`${msg}\n`); }
function fail(msg) { process.stderr.write(`\n[构建失败] ${msg}\n`); process.exit(1); }

/**
 * 步骤追踪：同时写 stdout 与 dist/build-trace.log。
 * 【为什么需要】构建在 Windows 上可能因杀毒/索引/权限被"静默终止"（进程直接消失，异常来不及打印），
 * 没有落盘追踪就完全不知道断在哪一步。这条日志在 CI 里同样有用。
 */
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
  // 【R8 P2】改用 `git rev-parse HEAD` 标准命令获取提交号，不再手工解析 .git/HEAD。
  // 旧实现曾导致 manifest gitHead=652eefb而实际 HEAD 已到 R6/R7——
  // 根因是 .git/refs/heads/main 在 fetch 后未更新，或 build 时 HEAD 指向旧提交。
  // 现在：spawnSync git rev-parse HEAD，失败时回退到 .git/HEAD 直读，再失败则 'unknown'。
  try {
    const { stdout, status } = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot, encoding: 'utf8', timeout: 5000,
    });
    if (status === 0 && stdout.trim()) return stdout.trim();
  } catch { /* git 不可用，走回退 */ }
  // 回退：直读 .git/HEAD（受限 PATH 下 spawnSync git 可能不可用）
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

// 0. 预检
const nodeBin = process.env.FEATHER_NODE_BIN || process.execPath;
if (!fs.existsSync(nodeBin)) fail(`内置运行时来源不存在: ${nodeBin}`);
const nodeLicenseSrc = path.join(path.dirname(nodeBin), 'LICENSE');
if (!fs.existsSync(nodeLicenseSrc)) fail(`找不到 Node 许可证文件: ${nodeLicenseSrc}`);

// 【R8 P2】工作区检查：发行构建前，若仓库有未提交的**生产代码**（cli/core/models/tools/
// storage/runtime/gui/package.json），则停止构建并报告。
// 原因：发行包必须可溯源到某个 Git 提交；若工作区有未提交改动，发行包内的代码
// 与 manifest.gitHead 指向的提交不一致，用户拿到的是一个"幽灵版本"。
// 文档/报告（docs/）和测试（tests/）不影响发行包内容，不阻断构建。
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
      // git status --porcelain 格式：XY<space>path
      // XY 占 2 字符（X=index, Y=worktree），后面跟 1 个空格分隔符，然后是路径。
      // 用正则稳健提取路径，避免 slice 在特殊情况下错位。
      // XY 各 1 字符：X ∈ {M,A,D,R,C,U?,space}, Y ∈ {M,A,D,R,C,U?,space}
      const m = line.match(/^([A-Z? ])([A-Z? ])\s+(.+)$/);
      if (!m) continue;
      const filePath = m[3].trim();
      // git 输出路径分隔符始终是 /（即使在 Windows），不用 path.sep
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

// 1. 清理（严格限制在 dist/<outName> 之下）
if (fs.existsSync(outDir)) {
  const guardOk = outDir.startsWith(distRoot + path.sep) && path.basename(outDir) === outName;
  if (!guardOk) fail(`拒绝删除可疑路径: ${outDir}`);
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });

// 2. 复制 app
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

// 复制 npm 依赖（docx/exceljs/pptxgenjs 等文档生成库）
const nmSrc = path.join(repoRoot, 'node_modules');
if (fs.existsSync(nmSrc)) {
  copyDir(nmSrc, path.join(appDir, 'node_modules'));
  step('  已复制 node_modules/（文档生成依赖）');
}

//
// 之前发行包只带 Node 运行时的 MIT 许可证（runtime/node/LICENSE），产品自身的
// Apache-2.0 LICENSE 没进包。开源发行包不带产品许可证 = 用户拿到代码却不知其许可条款，
// 不符合开源分发规范。这里把仓库根的 LICENSE 复制到发行包根。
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
// 运行支持组件：启动 GUI / 停止 / 诊断。
// 已移除 Start.cmd（交互式 CLI）：普通用户双击会进入终端 REPL，易困惑；
// CLI 仍可用内置运行时直接调用 app/cli/main.mjs（见 README 进阶说明）。
// 新增脚本必须同时加入 release/ 与这里，否则发行包里缺少该组件。
for (const f of ['Start-GUI.cmd', 'Stop-GUI.cmd', 'Doctor.cmd', 'Upgrade.cmd']) {
  const src = path.join(repoRoot, 'release', f);
  if (!fs.existsSync(src)) fail(`缺少启动脚本模板: release/${f}`);
  fs.copyFileSync(src, path.join(outDir, f));
}
copyDir(path.join(repoRoot, 'release', 'messages'), path.join(outDir, 'messages'));
fs.copyFileSync(path.join(repoRoot, 'release', 'README.txt'), path.join(outDir, 'README.txt'));

// 5. 初始目录 / 许可证
// 【升级约定】发行包不再携带 config/feather.json：解压覆盖升级不会把用户模型配置冲成空白模板。
// 首次启动时由 runtime/model-config.mjs 的 ensureDefaultConfig 自动创建空白默认配置；
// 已有配置一律沿用。旧版本数据迁移用 Upgrade.cmd（app/cli/upgrade.mjs）。
const cfgDir = path.join(outDir, 'config');
fs.mkdirSync(cfgDir, { recursive: true });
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

// 便携标记：运行时靠它在"发行包根"与"开发仓库根"之间做出正确判断
fs.writeFileSync(path.join(outDir, 'Northrealm-Feather.portable'), `version=${version}\n`, 'utf8');

// 6. 自检（这一步才是"绿色发行"的证据，不是目录长得像）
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
  PATH: 'C:\\Windows\\System32',        // 故意不含任何 Node 安装目录
  FEATHER_HOME: outDir,
  FEATHER_MODEL: '',                    // 不预设模型
  FEATHER_BASE: 'http://127.0.0.1:1/v1',// 指向必然不通的端口 = 模型离线
  FEATHER_LANG: 'zh',
};

// 自检步骤顺序执行（含 async GUI 启动检查），统一包进 async IIFE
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
 // 关键：必须去掉 FEATHER_HOME，否则来源就是 env，测不到便携标记这条路径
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
  // 原用例通过 Start.cmd 验证；Start.cmd 已移除（交互式 CLI 对普通用户无意义）。
  // 改为经 cmd.exe 调用内置运行时，验证同一链路：批处理 + 代码页 65001 + 中文不乱码。
  // 注意：命令串必须全 ASCII（用相对路径 + cwd），否则中文绝对路径会被 cmd 按
  // ANSI 代码页解析成乱码，报"不是内部或外部命令"。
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
  // 清单里只记录相对路径（data/），不写入构建机盘符，保证清单可移植。
  return 'data/（跟随程序根，非 cwd）';
});

//
// 模型未配置/离线时 GUI 仍能启动（HTTP 服务起来，浏览器可打开）。
// 这里用"启动 GUI 服务器 → 请求 / → 关闭"的方式真实验证，而非只看目录存在。
await check('GUI 绿色启动（模型未配置 + 离线）', async () => {
  const port = await getFreePort();
  const env = { ...cleanEnv, FEATHER_GUI_PORT: String(port) };
  const child = spawn(nodeDst, [path.join(appDir, 'gui', 'server.mjs')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  return new Promise((resolve, reject) => {
    let settled = false;
    let poll = null;
    const stopChild = () => new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} done(); }, 2000);
      child.once('exit', () => { clearTimeout(killTimer); done(); });
      try { child.kill(); } catch { clearTimeout(killTimer); done(); }
    });
    const finish = async (err, detail) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      await stopChild();
      if (err) reject(err); else resolve(detail);
    };
    const outputTail = () => `${stderr || stdout}`.trim().slice(0, 300);
    const timer = setTimeout(() => {
      finish(new Error(`GUI 启动超时${outputTail() ? ': ' + outputTail() : ''}`));
    }, 15000);
    child.once('exit', (code, signal) => {
      finish(new Error(`GUI 子进程提前退出 code=${code} signal=${signal}${outputTail() ? ': ' + outputTail() : ''}`));
    });
    child.once('error', (e) => {
      finish(new Error(`GUI 子进程启动失败: ${e.message}`));
    });
    poll = setInterval(async () => {
      if (settled || !stdout.includes('Feather GUI:')) return;
      if (poll) { clearInterval(poll); poll = null; }
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/`);
        const body = await resp.text();
        if (resp.status === 200 && body.includes('Feather')) finish(null, `HTTP 200, ${body.length}B`);
        else finish(new Error(`GUI 首页异常: status=${resp.status}`));
      } catch (e) {
        finish(e);
      }
    }, 200);
  });
});

// 【升级约定】上面的 GUI 自检会启动应用，ensureDefaultConfig 会在 outDir 自动生成
// config/feather.json；发行包不携带配置（首次启动自动创建、已有配置沿用不覆盖），
// 因此这里删除自检产生的配置文件，避免打进包里覆盖用户旧配置。
for (const f of ['feather.json', 'feather.example.json']) {
  try { fs.rmSync(path.join(outDir, 'config', f), { force: true }); } catch { /* 忽略清理失败 */ }
}

 // 7. 清单
  // 【R8 P2】files/bytes 口径固定：含 manifest 自身，不重复计数。
  // 旧实现：dirStats 在写 manifest 前跑，统计的是"不含 manifest"的文件。
  // 新口径：先 dirStats 得到基础值（不含 manifest），再预计算 manifest JSON 大小，
  // files+1、bytes+manifestSize，确保 manifest 记录的 files/bytes 包含它自己。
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
      // 只记录包内相对位置与校验和，不写构建机绝对路径（清单需可移植、不泄露机器信息）。
      source: 'runtime/node/node.exe',
      sha256: nodeSha,
      license: 'MIT',
    },
    entry: { gui: 'Start-GUI.cmd', stop: 'Stop-GUI.cmd', doctor: 'Doctor.cmd', upgrade: 'Upgrade.cmd', app: 'app/cli/main.mjs', guiApp: 'app/gui/server.mjs' },
    homeMarker: 'Northrealm-Feather.portable',
    // 先填基础值（不含自身），写入后校正
    files: baseStats.files,
    bytes: baseStats.bytes,
    verification: verify,
    zeroNpmDependencies: false,
    npmDependencies: ['docx', 'exceljs', 'pptxgenjs'],
    requiresInstall: false,
  };
  // 预计算 manifest 自身大小，校正 files/bytes 为"含 manifest"口径
  let manifestJson = JSON.stringify(manifest, null, 2);
  let manifestSize = Buffer.byteLength(manifestJson, 'utf8');
  manifest.files = baseStats.files + 1;
  manifest.bytes = baseStats.bytes + manifestSize;
  // 校正后大小可能微变（+1/+size 的数字位数变化），再算一次收敛
  manifestJson = JSON.stringify(manifest, null, 2);
  manifestSize = Buffer.byteLength(manifestJson, 'utf8');
  manifest.bytes = baseStats.bytes + manifestSize;
  fs.writeFileSync(path.join(outDir, 'release-manifest.json'), manifestJson, 'utf8');

 // 8. 汇总
  const failed = verify.filter((v) => !v.ok);
  // 最终体积 = 含 manifest 自身（与 manifest.files/bytes 口径一致）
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

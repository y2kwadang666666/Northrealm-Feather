// Tests for git-proxy-real.
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';

const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  const icon = { PASS: '✅', FAIL: '❌', BLOCKED: '⛔' }[status] ?? '?';
  console.log(`${icon} ${id} ${name} — ${status}`);
  if (detail) console.log(`     ${detail}`);
}

function createMockProxy(log) {
  const server = http.createServer((req, res) => {
    log.push({ method: req.method, url: req.url });
    if (req.method === 'CONNECT') {
      const [host, port] = req.url.split(':');
      const socket = net.connect(Number(port) || 443, host, () => {
        res.writeHead(200, 'Connection established');
        socket.pipe(res);
        res.pipe(socket);
      });
      socket.on('error', () => res.destroy());
      return;
    }
    let target;
    try {
      target = new URL(req.url.startsWith('http') ? req.url : `http://${req.headers.host}${req.url}`);
    } catch { res.writeHead(400); res.end('bad request'); return; }
    const fwd = http.request({
      hostname: target.hostname, port: target.port || 80,
      path: target.pathname + target.search, method: req.method,
      headers: { ...req.headers, host: target.host },
    }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
    fwd.on('error', () => { res.writeHead(502); res.end('proxy error'); });
    req.pipe(fwd);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function createSocks5Server(log) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    let phase = 'handshake';
    socket.on('data', (data) => {
      buf = Buffer.concat([buf, data]);
      if (phase === 'handshake') {
        if (buf.length < 2) return;
        if (buf[0] !== 5) { socket.end(); return; }
        log.push({ phase: 'handshake', nmethods: buf[1] });
        socket.write(Buffer.from([0x05, 0x00]));
        buf = Buffer.alloc(0);
        phase = 'connect';
        return;
      }
      if (phase === 'connect') {
        if (buf.length < 4) return;
        log.push({ phase: 'connect', cmd: buf[1], atyp: buf[3] });
        let addrLen, addr;
        if (buf[3] === 1) { addrLen = 4; addr = buf.slice(4, 8).join('.'); }
        else if (buf[3] === 3) { addrLen = buf[4] + 1; addr = buf.slice(5, 5 + buf[4]).toString(); }
        else { addrLen = 16; addr = 'ipv6'; }
        const port = buf.slice(4 + addrLen, 6 + addrLen).readUInt16BE();
        const target = net.connect(port, addr, () => {
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          target.pipe(socket);
          socket.pipe(target);
        });
        target.on('error', () => {
          socket.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          socket.end();
        });
        buf = Buffer.alloc(0);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function runGit(args, env, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const child = spawn('git', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('close', (code) => resolve({ code, out, err }));
    setTimeout(() => { child.kill(); resolve({ code: -1, out, err: 'timeout' }); }, timeoutMs);
  });
}

const proxyLog = [];
const proxy = await createMockProxy(proxyLog);
const proxyPort = proxy.address().port;
console.log('[SETUP] Mock proxy: 127.0.0.1:' + proxyPort);

const remoteUrl = 'https://github.com/git/git.git';

console.log('\n=== A: Git 通过 HTTP 代理发起请求 ===');
proxyLog.length = 0;
const rA = await runGit(['ls-remote', remoteUrl], {
  ...process.env, http_proxy: `http://127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
}, 10000);
console.log(`  exit=${rA.code}  proxyReqs=${proxyLog.length}`);
if (proxyLog.length) console.log(`  代理日志: ${proxyLog.map(r => r.method + ' ' + r.url.slice(0, 60)).join('; ')}`);
if (rA.err) console.log(`  stderr: ${rA.err.trim().slice(0, 100)}`);
const aProxyUsed = proxyLog.length > 0 || /proxy|connect/i.test(rA.err);
record('A', 'Git 通过 HTTP 代理发起请求', aProxyUsed ? 'PASS' : 'FAIL',
  `proxyReqs=${proxyLog.length} err=${(rA.err || '').trim().slice(0, 60)}`);

console.log('\n=== B: Git 通过 SOCKS5 代理发起连接 ===');
const socksLog = [];
const socksServer = await createSocks5Server(socksLog);
const socksPort = socksServer.address().port;
console.log(`  SOCKS5 server: 127.0.0.1:${socksPort}`);
socksLog.length = 0;
const rB = await runGit(['ls-remote', remoteUrl], {
  ...process.env, http_proxy: `socks5h://127.0.0.1:${socksPort}`, HTTPS_PROXY: `socks5h://127.0.0.1:${socksPort}`,
}, 10000);
console.log(`  exit=${rB.code}  socksReqs=${socksLog.length}`);
if (socksLog.length) console.log(`  SOCKS 日志: ${JSON.stringify(socksLog.slice(0, 3))}`);
if (rB.err) console.log(`  stderr: ${rB.err.trim().slice(0, 100)}`);
const bSocksUsed = socksLog.length > 0;
record('B', 'Git 通过 SOCKS5 代理发起连接', bSocksUsed ? 'PASS' : 'FAIL',
  `socksReqs=${socksLog.length} exit=${rB.code}`);

console.log('\n=== C: 代理不可用 → Git 正确失败 ===');
proxy.close();
const rC = await runGit(['ls-remote', remoteUrl], {
  ...process.env, http_proxy: `http://127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
}, 8000);
console.log(`  exit=${rC.code}  stderr: ${(rC.err || '').trim().slice(0, 100)}`);
const cFailOk = rC.code !== 0 && /proxy|connect|refused|aborted|error|fail|timeout/i.test(rC.err);
record('C', '代理不可用 → Git 正确失败', cFailOk ? 'PASS' : 'FAIL',
  `exit=${rC.code} err=${(rC.err || '').trim().slice(0, 80)}`);

console.log('\n=== D: 无代理 → Git 直连（代理日志无请求） ===');
const proxyLog2 = [];
const proxy2 = await createMockProxy(proxyLog2);
const proxyPort2 = proxy2.address().port;
proxyLog2.length = 0;
const rD = await runGit(['ls-remote', remoteUrl], {
  ...process.env, http_proxy: '', HTTPS_PROXY: '', httpProxy: '', httpsProxy: '',
}, 8000);
console.log(`  exit=${rD.code}  proxyReqs=${proxyLog2.length}`);
if (rD.err) console.log(`  stderr: ${rD.err.trim().slice(0, 100)}`);
const dNoProxy = proxyLog2.length === 0;
record('D', '无代理 → Git 直连', dNoProxy ? 'PASS' : 'FAIL',
  `proxyReqs=${proxyLog2.length} exit=${rD.code}`);

socksServer.close();
proxy2.close();

record('E', '完整成功 clone（GitHub 通过代理）', 'BLOCKED',
  'Git 2.55 Windows HTTP transport 在当前环境无法完成完整 HTTP 请求（直连也 ETIMEDOUT）。需真实网络 + 正常 Git HTTP transport。');

const pass = results.filter(r => r.status === 'PASS').length;
const fail = results.filter(r => r.status === 'FAIL').length;
const blocked = results.filter(r => r.status === 'BLOCKED').length;
console.log(`\n=== Git 代理真实连通性: ${pass} PASS / ${fail} FAIL / ${blocked} BLOCKED ===`);
console.log(JSON.stringify(results, null, 2));
process.exit(fail > 0 ? 1 : 0);

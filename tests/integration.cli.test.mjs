/**
 * 【做什么】CLI 端到端测试：脚本化 SSE 服务 + 真实 CLI 子进程，验证"CLI → 任务循环 → 工具注册表 → 文件工具"整链通。
 * 【为什么存在】本轮真实运行抓到过一个 P0 回归：CLI 把 workspace **守卫对象**退化成了字符串路径，
 *   导致所有文件工具在运行期炸掉，而单元测试全绿（因为单测里自己构造了守卫对象）。
 *   这个用例的价值就在于：它必须走真实 CLI 入口，才可能发现这类接线错误。
 * 【如何实现】起一个按脚本返回 tool_call 的 SSE 服务 → spawn `cli/main.mjs run` → 独立核验磁盘与事件日志。
 * 【与谁关联】cli/main.mjs、core/loop、tools/{registry,fs}、storage/session。
 * 【重要声明】模型部分为**模拟**；它验证的是接线与工具链，不替代真实模型验收。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tmp(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `feather-cli-${tag}-`));
}

const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

/** 第一轮：要求读文件；第二轮：给出最终答案 */
function startScriptedServer() {
  return new Promise((resolve) => {
    let n = 0;
    const srv = http.createServer((req, res) => {
      n += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (n === 1) {
        res.write(frame({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0, id: 'call_read_1',
                function: { name: 'read_file', arguments: '{"path":"probe.txt"}' },
              }],
            },
          }],
        }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }));
      } else {
        res.write(frame({ choices: [{ delta: { content: 'DONE-CLI-E2E' } }] }));
        res.write(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        res.write(frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        baseURL: `http://127.0.0.1:${srv.address().port}/v1`,
        close: () => new Promise((r) => srv.close(r)),
        hits: () => n,
      });
    });
  });
}

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(repoRoot, 'cli', 'main.mjs'), ...args], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.stdout.on('data', (b) => { stdout += b.toString(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

test('CLI 端到端：工具调用真正落到磁盘（workspace 守卫必须被正确传入）', async () => {
  const srv = await startScriptedServer();
  const ws = tmp('ws');
  const dataDir = tmp('data');
  fs.writeFileSync(path.join(ws, 'probe.txt'), 'CLI-E2E-MAGIC', 'utf8');

  try {
    const r = await runCli(
      ['run', '读 probe.txt', '--workspace', ws, '--data-dir', dataDir, '--max-steps', '3', '--base-url', srv.baseURL, '--model', 'mock'],
      { FEATHER_BASE: srv.baseURL, FEATHER_MODEL: 'mock', FEATHER_LANG: 'en' },
    );

    assert.equal(r.code, 0, `CLI 应正常结束，stderr=${r.stderr.slice(0, 300)}`);
    assert.match(r.stdout, /DONE-CLI-E2E/, '应输出模型最终文本');

    // 关键断言：工具必须真的 COMPLETED（若 workspace 传错，会变成 FAILED）
    const sessionsDir = path.join(dataDir, 'sessions');
    const ids = fs.readdirSync(sessionsDir);
    assert.equal(ids.length, 1, '应只有一个会话');
    const events = fs
      .readFileSync(path.join(sessionsDir, ids[0], 'events.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l));

    const toolResults = events.filter((e) => e.type === 'tool.result');
    assert.equal(toolResults.length, 1, '应有一次工具结果');
    assert.equal(toolResults[0].data.outcome, 'COMPLETED', '工具必须真实完成，而不是失败');
    assert.equal(toolResults[0].data.name, 'read_file');

    // 工具回填内容必须包含文件真实内容（证明读的是磁盘，不是幻觉）
    const toolMsg = events.find((e) => e.type === 'message' && e.data.message.role === 'tool');
    assert.match(String(toolMsg.data.message.content), /CLI-E2E-MAGIC/, '回填内容必须来自真实文件');

    // 任务必须以 COMPLETED 结束，且状态迁移事件带 reason（D4 回归）
    const states = events.filter((e) => e.type === 'task.state');
    assert.ok(states.some((e) => e.data.to === 'COMPLETED'));
    const toRunning = states.find((e) => e.data.to === 'RUNNING');
    assert.equal(toRunning.data.reason, 'start', '非终态迁移必须带 reason（不得为 undefined）');
  } finally {
    await srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('CLI 端到端：模型不可达时明确失败，且不得伪造成 COMPLETED', async () => {
  const ws = tmp('ws2');
  const dataDir = tmp('data2');
  try {
    const r = await runCli(
      ['run', '随便做点什么', '--workspace', ws, '--data-dir', dataDir, '--max-steps', '2', '--base-url', 'http://127.0.0.1:1/v1', '--model', 'm'],
      { FEATHER_BASE: 'http://127.0.0.1:1/v1', FEATHER_MODEL: 'm', FEATHER_LANG: 'en' },
    );
    assert.notEqual(r.code, 0, '模型不可达时退出码必须非 0');

    const ids = fs.readdirSync(path.join(dataDir, 'sessions'));
    const events = fs
      .readFileSync(path.join(dataDir, 'sessions', ids[0], 'events.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.type === 'model.error'), '必须记录 model.error');
    assert.ok(!events.some((e) => e.type === 'task.state' && e.data.to === 'COMPLETED'), '绝不允许伪造完成');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('CLI sessions/log 在没有模型时也可用（离线可用性）', async () => {
  const ws = tmp('ws3');
  const dataDir = tmp('data3');
  try {
    const r1 = await runCli(['sessions', '--data-dir', dataDir], { FEATHER_LANG: 'en', FEATHER_MODEL: '' });
    assert.equal(r1.code, 0);
    assert.match(r1.stdout, /No sessions yet/);

    const r2 = await runCli(['doctor', '--data-dir', dataDir, '--base-url', 'http://127.0.0.1:1/v1'], { FEATHER_LANG: 'en', FEATHER_BASE: 'http://127.0.0.1:1/v1' });
    assert.equal(r2.code, 0, '模型离线时 doctor 不应失败');
    assert.match(r2.stdout, /unreachable/);
    void ws;
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

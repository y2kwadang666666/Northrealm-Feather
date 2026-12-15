/**
 * §NRF-WO-017 跨进程召回验证 —— 子进程侧
 *
 * 【为什么需要独立进程】工作令 §3.1 明确：不得用同一个内存 session 对象冒充跨进程恢复。
 * 本文件由测试父进程 spawn 成一个**全新的 node 进程**，只拿到 dataDir / sessionId / callId
 * 三个字符串，然后重新打开会话、按 call_id 召回历史结果。
 *
 * 用法：node xproc-recall-helper.mjs <dataDir> <sessionId> <callId>
 * 输出：单行 JSON { ok, content, sessionDir }
 */
import { createSessionStore } from '../../storage/session.mjs';
import { readToolOutput } from '../../tools/fs.mjs';

const [dataDir, sessionId, callId] = process.argv.slice(2);
try {
  const store = createSessionStore(dataDir);
  const session = store.open(sessionId);
  if (!session) {
    console.log(JSON.stringify({ ok: false, error: 'session not found' }));
    process.exit(0);
  }
  const r = readToolOutput({ call_id: callId }, { sessionDir: session.dir, artifactDir: session.artifactDir });
  console.log(JSON.stringify({ ok: true, content: r.content, sessionDir: session.dir }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
}

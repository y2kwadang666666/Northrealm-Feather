// Tests for xproc-recall-helper.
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

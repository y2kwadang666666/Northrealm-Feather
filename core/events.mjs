// Event bus: typed event emission and subscription for inter-module communication.

import fs from 'node:fs';
import path from 'node:path';
import { FeatherError, ErrorCode } from './contracts.mjs';

export function createEventStore(filePath) {
  const file = path.resolve(filePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let seq = 0;
  if (fs.existsSync(file)) {
    const txt = fs.readFileSync(file, 'utf8');
    const lines = txt.split('\n').filter(Boolean);
    seq = lines.length;
  }

  function append(type, data = {}) {
    seq += 1;
    const event = { seq, ts: new Date().toISOString(), type, data };
    let line;
    try {
      line = JSON.stringify(event);
    } catch (e) {
      throw new FeatherError(ErrorCode.INTERNAL, `事件序列化失败: ${type}`, { cause: e.message });
    }
    try {
      fs.appendFileSync(file, line + '\n', 'utf8');
    } catch (e) {
      throw new FeatherError(ErrorCode.INTERNAL, `事件写入失败: ${type}`, { file, cause: e.message });
    }
    return event;
  }

  function readAll() {
    if (!fs.existsSync(file)) return { events: [], badLines: 0 };
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const events = [];
    let badLines = 0;
    for (const ln of lines) {
      try {
        events.push(JSON.parse(ln));
      } catch {
        badLines += 1;
      }
    }
    return { events, badLines };
  }

  return { file, append, readAll, get seq() { return seq; } };
}

/**
 * 【做什么】执行事件存储：append-only JSONL，每行一个事件，带自增 seq 与时间戳。
 * 【为什么存在】任务状态必须能从事件重建（V1.0 §6.1）。内存数组做不到崩溃后重放，JSONL 可以。
 * 【如何实现】同步追加写（单进程场景，简单可靠）；读取时跳过损坏行并在结果中报告坏行数。
 * 【与谁关联】storage/session 创建它；core/loop 与 tools 往里写；CLI 的 log/replay 读它。
 * 【不可破坏的约定】
 *   - 只追加，绝不改写历史行（恢复的正确性依赖此不变量）。
 *   - 单行必须自包含合法 JSON；写失败必须抛错，不得静默丢弃事件。
 */

import fs from 'node:fs';
import path from 'node:path';
import { FeatherError, ErrorCode } from './contracts.mjs';

export function createEventStore(filePath) {
  const file = path.resolve(filePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let seq = 0;
  // 续写时从已有行恢复 seq，避免重启后序号重复
  if (fs.existsSync(file)) {
    const txt = fs.readFileSync(file, 'utf8');
    const lines = txt.split('\n').filter(Boolean);
    seq = lines.length;
  }

  /** 追加一个事件 */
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

  /** 读取全部事件（坏行计入 badLines，不阻断） */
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

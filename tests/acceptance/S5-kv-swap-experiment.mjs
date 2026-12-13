/**
 * S5：物理 KV 交换实验（任务切换场景）
 * 目的：验证 Strata conversation_cache 在任务切换时的实际 KV park/restore 行为。
 *
 * 实验设计：
 * - 任务 A：执行一个多步任务（产生较长上下文）
 * - 任务 B：执行另一个独立任务（触发 A 的 KV park）
 * - 返回任务 A：继续 A（触发 A 的 KV restore）
 *
 * 记录：
 * - 每次请求的 prompt_tokens / reused / prompt_read / prompt_ms / hit_rate
 * - 任务切换前后的缓存状态变化
 * - 实际 TTFT / decode 速度
 *
 * 用法：node tests/acceptance/S5-kv-swap-experiment.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

const cfg = {
  baseURL: 'http://127.0.0.1:8080/v1',
  model: 'QWEN4',
  apiKey: '',
};

function getMetrics() {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 8080, path: '/metrics', method: 'GET', timeout: 5000 }, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.end();
  });
}

async function chat(messages, maxTokens = 100) {
  const body = JSON.stringify({ model: cfg.model, messages, max_tokens: maxTokens, temperature: 0, stream: false });
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: 8080, path: '/v1/chat/completions',
      method: 'POST', timeout: 120000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          resolve({
            content: j.choices?.[0]?.message?.content || '',
            usage: j.usage,
            finishReason: j.choices?.[0]?.finish_reason,
          });
        } catch (e) { reject(new Error('Parse error: ' + d.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(body);
    req.end();
  });
}

const results = [];
async function step(label, messages) {
  const t0 = Date.now();
  const r = await chat(messages);
  const ms = Date.now() - t0;
  const m = await getMetrics();
  const lastReq = m.requests?.[0];
  results.push({
    label, ms,
    prompt_tokens: r.usage?.prompt_tokens,
    completion_tokens: r.usage?.completion_tokens,
    total_tokens: r.usage?.total_tokens,
    ttft: null, // 非流式无 TTFT
    reused: lastReq?.reused,
    prompt_read: lastReq?.prompt_read,
    prompt_ms: lastReq?.prompt_ms,
    hit_rate: lastReq?.hit_rate,
    decode_tok_s: lastReq?.decode_tok_s,
    content: r.content?.slice(0, 100),
  });
  console.log(`[${label}] ${ms}ms prompt=${r.usage?.prompt_tokens} reused=${lastReq?.reused} hitRate=${(lastReq?.hit_rate ?? 0).toFixed(3)} promptMs=${lastReq?.prompt_ms} decodeTokS=${lastReq?.decode_tok_s}`);
}

console.log('S5: KV 交换实验（任务切换场景）');
console.log('Model: ' + cfg.model);

// 获取基线 metrics
const baseMetrics = await getMetrics();
console.log(`\n基线: conversation_cache slots=${baseMetrics.conversation_cache?.slots}, parked=${baseMetrics.conversation_cache?.parked}, bytes=${(baseMetrics.conversation_cache?.bytes/1024/1024).toFixed(1)}MiB, parks=${baseMetrics.conversation_cache?.parks}, restores=${baseMetrics.conversation_cache?.restores}`);

// === 任务 A：多步工程任务 ===
console.log('\n--- 任务 A: 多步工程分析 ---');
const sysPrompt = 'You are a senior software engineer. Be concise and precise. When asked to analyze code, provide specific findings with file names and line numbers. When asked to write code, produce complete working code.';
const tools = [
  { type: 'function', function: { name: 'read_file', description: 'Read a file from the workspace', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write_file', description: 'Write content to a file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'list_directory', description: 'List files in a directory', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] } } },
];

// A1: 初始请求（冷启动）
await step('A1-冷启动', [
  { role: 'system', content: sysPrompt },
  { role: 'user', content: 'I am building a task scheduling system in Node.js. The project has these files: src/scheduler.js (main scheduler), src/queue.js (priority queue), src/task.js (task definition), src/event-bus.js (event system), src/validator.js (task validation). Please analyze the architecture and identify the main design patterns used.' },
], 200);

// A2: 追加（同任务，前缀应被缓存）
await step('A2-同任务追加', [
  { role: 'system', content: sysPrompt },
  { role: 'user', content: 'I am building a task scheduling system in Node.js. The project has these files: src/scheduler.js (main scheduler), src/queue.js (priority queue), src/task.js (task definition), src/event-bus.js (event system), src/validator.js (task validation). Please analyze the architecture and identify the main design patterns used.' },
  { role: 'assistant', content: 'The architecture uses several key patterns:\n\n1. **Priority Queue Pattern** (queue.js): A min-heap based priority queue that orders tasks by deadline and priority. This ensures critical tasks are scheduled first.\n\n2. **Event-Driven Pattern** (event-bus.js): A pub/sub event bus that decouples task lifecycle events (created, started, completed, failed) from the scheduler core. Components subscribe to events without direct coupling.\n\n3. **State Machine Pattern** (task.js): Each task transitions through states: PENDING → RUNNING → COMPLETED/FAILED/CANCELLED. Transitions are validated to prevent illegal state changes.\n\n4. **Decorator Pattern** (validator.js): Task validators are composable decorators that can be chained to add validation rules (size limits, resource requirements, dependency checks).\n\n5. **Observer Pattern** (scheduler.js): The scheduler observes queue changes and event bus notifications to trigger scheduling decisions without polling.\n\nThe overall design emphasizes separation of concerns: the scheduler makes decisions, the queue maintains ordering, tasks encapsulate state, and events provide loose coupling between components.' },
  { role: 'user', content: 'Now identify potential bottlenecks in this design and suggest specific improvements.' },
], 200);

// A3: 继续（同任务第三轮）
await step('A3-同任务第三轮', [
  { role: 'system', content: sysPrompt },
  { role: 'user', content: 'I am building a task scheduling system in Node.js. The project has these files: src/scheduler.js (main scheduler), src/queue.js (priority queue), src/task.js (task definition), src/event-bus.js (event system), src/validator.js (task validation). Please analyze the architecture and identify the main design patterns used.' },
  { role: 'assistant', content: 'The architecture uses several key patterns:\n\n1. **Priority Queue Pattern** (queue.js): A min-heap based priority queue that orders tasks by deadline and priority.\n\n2. **Event-Driven Pattern** (event-bus.js): A pub/sub event bus that decouples task lifecycle events from the scheduler core.\n\n3. **State Machine Pattern** (task.js): Each task transitions through states: PENDING → RUNNING → COMPLETED/FAILED/CANCELLED.\n\n4. **Decorator Pattern** (validator.js): Composable validators for task validation rules.\n\n5. **Observer Pattern** (scheduler.js): The scheduler observes queue changes to trigger scheduling decisions.' },
  { role: 'user', content: 'Now identify potential bottlenecks in this design and suggest specific improvements.' },
  { role: 'assistant', content: 'Key bottlenecks and improvements:\n\n1. **Queue lock contention**: The priority queue uses a single lock for all operations. Under high concurrency, this becomes a bottleneck. **Fix**: Use a lock-free segmented heap with per-segment locks.\n\n2. **Event bus memory growth**: Unbounded subscriber lists cause O(n) dispatch. **Fix**: Add subscriber limits and weak references.\n\n3. **Task serialization**: Task state is serialized to disk on every transition. **Fix**: Batch writes with a 500ms debounce window.\n\n4. **Scheduler polling**: The scheduler polls the queue every 100ms. **Fix**: Switch to event-driven wake-up with a condition variable.\n\n5. **Validator chain overhead**: Each validator loads the task from disk. **Fix**: Pass task object by reference in the validation context.' },
  { role: 'user', content: 'Write the improved scheduler.js that uses event-driven wake-up instead of polling.' },
], 200);

// === 任务 B：完全不同的任务（触发 A 的 KV park）===
console.log('\n--- 任务 B: 独立任务（触发 A 的 KV park）---');
const sysPromptB = 'You are a data analyst. Be concise. Provide specific numbers and percentages.';
await step('B1-独立任务', [
  { role: 'system', content: sysPromptB },
  { role: 'user', content: 'Analyze this quarterly sales data: Q1: $2.4M, Q2: $3.1M, Q3: $2.8M, Q4: $3.5M. What is the year-over-year growth trend and which quarter shows the most improvement?' },
], 150);

await step('B2-同任务B追加', [
  { role: 'system', content: sysPromptB },
  { role: 'user', content: 'Analyze this quarterly sales data: Q1: $2.4M, Q2: $3.1M, Q3: $2.8M, Q4: $3.5M. What is the year-over-year growth trend and which quarter shows the most improvement?' },
  { role: 'assistant', content: 'Total annual revenue: $11.8M. Growth trend: Q1→Q2: +29.2%, Q2→Q3: -9.7%, Q3→Q4: +25.0%. The most improvement is Q2 (+$700K, +29.2% QoQ), driven likely by a spring product launch. Q4 also shows strong recovery (+$700K, +25.0%). The overall trend is positive with Q3 as a seasonal dip. Annual growth rate (Q4 vs Q1): +45.8%.' },
  { role: 'user', content: 'If Q1 next year follows the same growth rate, what would be the projected revenue?' },
], 100);

// === 返回任务 A（触发 A 的 KV restore）===
console.log('\n--- 返回任务 A: 继续（触发 A 的 KV restore）---');
await step('A4-返回A', [
  { role: 'system', content: sysPrompt },
  { role: 'user', content: 'I am building a task scheduling system in Node.js. The project has these files: src/scheduler.js (main scheduler), src/queue.js (priority queue), src/task.js (task definition), src/event-bus.js (event system), src/validator.js (task validation). Please analyze the architecture and identify the main design patterns used.' },
  { role: 'assistant', content: 'The architecture uses several key patterns:\n\n1. **Priority Queue Pattern** (queue.js): A min-heap based priority queue.\n\n2. **Event-Driven Pattern** (event-bus.js): A pub/sub event bus.\n\n3. **State Machine Pattern** (task.js): PENDING → RUNNING → COMPLETED/FAILED/CANCELLED.\n\n4. **Decorator Pattern** (validator.js): Composable validators.\n\n5. **Observer Pattern** (scheduler.js): Observes queue changes.' },
  { role: 'user', content: 'Now identify potential bottlenecks in this design and suggest specific improvements.' },
  { role: 'assistant', content: 'Key bottlenecks: 1. Queue lock contention. 2. Event bus memory growth. 3. Task serialization on every transition. 4. Scheduler polling every 100ms. 5. Validator chain overhead.' },
  { role: 'user', content: 'Write the improved scheduler.js that uses event-driven wake-up instead of polling.' },
  { role: 'assistant', content: 'Here is the improved scheduler using event-driven wake-up:\n\n```javascript\nimport { ConditionVariable } from \'./sync.js\';\n\nexport class EventScheduler {\n  constructor(queue, eventBus) {\n    this.queue = queue;\n    this.cv = new ConditionVariable();\n    this.running = false;\n    eventBus.on(\'task:completed\', () => this.cv.signal());\n    eventBus.on(\'task:failed\', () => this.cv.signal());\n    eventBus.on(\'queue:changed\', () => this.cv.signal());\n  }\n\n  async start() {\n    this.running = true;\n    while (this.running) {\n      // Wait for work instead of polling\n      await this.cv.wait(() => this.queue.size() > 0, 5000);\n      if (!this.running) break;\n      const task = this.queue.dequeue();\n      if (!task) continue;\n      await this.execute(task);\n    }\n  }\n\n  async execute(task) {\n    task.transitionTo(\'RUNNING\');\n    try {\n      const result = await task.run();\n      task.transitionTo(\'COMPLETED\', { result });\n    } catch (err) {\n      task.transitionTo(\'FAILED\', { error: err.message });\n    }\n  }\n\n  stop() {\n    this.running = false;\n    this.cv.signal();\n  }\n}\n```\n\nKey changes:\n- Replaced 100ms polling with `cv.wait()` with timeout\n- Event-driven wake-up on task completion/failure/queue change\n- 5s timeout as safety net for missed signals\n- Same task execution logic preserved' },
  { role: 'user', content: 'Now add graceful shutdown support to this scheduler. When stop() is called, wait for the current task to finish before exiting.' },
], 150);

// === 再次返回任务 B ===
console.log('\n--- 再次返回任务 B ---');
await step('B3-返回B', [
  { role: 'system', content: sysPromptB },
  { role: 'user', content: 'Analyze this quarterly sales data: Q1: $2.4M, Q2: $3.1M, Q3: $2.8M, Q4: $3.5M. What is the year-over-year growth trend and which quarter shows the most improvement?' },
  { role: 'assistant', content: 'Total: $11.8M. Q1→Q2: +29.2%, Q2→Q3: -9.7%, Q3→Q4: +25.0%. Most improvement: Q2.' },
  { role: 'user', content: 'If Q1 next year follows the same growth rate, what would be the projected revenue?' },
  { role: 'assistant', content: 'Q1 next year projection: $2.4M × 1.458 (Q4/Q1 growth) = $3.50M. Or using average QoQ growth of 16.3%: $2.4M × 1.163 = $2.79M. More likely in the $2.8M-$3.5M range depending on whether the growth is QoQ or annualized.' },
  { role: 'user', content: 'What factors could cause Q1 to underperform relative to this projection?' },
], 100);

// === 最终 metrics ===
const finalMetrics = await getMetrics();
const cc = finalMetrics.conversation_cache;
console.log('\n=== 最终 conversation_cache 状态 ===');
console.log(`slots: ${cc?.slots}, parked: ${cc?.parked}, bytes: ${(cc?.bytes/1024/1024).toFixed(1)}MiB`);
console.log(`parks: ${cc?.parks}, restores: ${cc?.restores}, evictions: ${cc?.evictions}`);
console.log(`last_event: ${cc?.last_event}, last_tokens: ${cc?.last_tokens}`);
console.log(`disk_on: ${cc?.disk_on}`);

// 保存完整结果
fs.writeFileSync(path.join(os.tmpdir(), 'nrf-accept-s5-kv-report.json'), JSON.stringify({ results, finalCache: cc, hardware: finalMetrics.hardware }, null, 2));
console.log('\nReport: (系统临时目录) nrf-accept-s5-kv-report.json');

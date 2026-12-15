#!/usr/bin/env node
/**
 * End-to-end speed test through the harness's own chatStream path.
 *
 * Measures TTFT (time to first token), total duration, throughput (tok/s),
 * tool-call handling, and stream integrity against a single local backend.
 * The target endpoint is supplied via FEATHER_SPEED_TEST_BASE_URL and
 * FEATHER_SPEED_TEST_MODEL; the four reference backend classes (Ollama,
 * vLLM, llama.cpp MTP, llama.cpp MoE) are listed for context only and are
 * not contacted by this script.
 *
 * Run:  node scripts/speed-test-4backends.mjs
 * Env:  FEATHER_SPEED_TEST_BASE_URL  (e.g. your local llama.cpp /v1 endpoint)
 *       FEATHER_SPEED_TEST_MODEL     (the model id that endpoint reports)
 *
 * Read-only: it issues inference requests only. It does not start, stop, or
 * restart any model service, kill any process, or change GPU configuration.
 */
import { chatStream } from '../models/gateway.mjs';

// Reference backend classes (documentation only — not contacted by this script).
// Each maps to the load profile the harness would detect for that class.
const BACKEND_CLASSES = [
  { name: 'Ollama (single-process)', profile: 'ollama / conservative' },
  { name: 'vLLM (batch server)',     profile: 'vllm / high-throughput' },
  { name: 'llama.cpp (MTP)',         profile: 'llama-cpp / moderate' },
  { name: 'llama.cpp (MoE)',         profile: 'llama-cpp / moderate' },
];

const TARGET = {
  name: process.env.FEATHER_SPEED_TEST_NAME || 'target backend',
  baseURL: process.env.FEATHER_SPEED_TEST_BASE_URL,
  model: process.env.FEATHER_SPEED_TEST_MODEL,
};

if (!TARGET.baseURL || !TARGET.model) {
  console.error('Set FEATHER_SPEED_TEST_BASE_URL and FEATHER_SPEED_TEST_MODEL.');
  console.error('Example: a local llama.cpp or vLLM /v1 endpoint.');
  process.exit(1);
}

const TESTS = [
  { id: 'T1', label: 'simple question', prompt: 'What is 2+2? Answer with just the number.' },
  { id: 'T2', label: 'reasoning',       prompt: 'If Alice is taller than Bob, and Bob is taller than Carol, who is the shortest? Answer with one word.' },
  { id: 'T3', label: 'code generation', prompt: 'Write a Python function named add that adds two integers a and b. Return only the function definition, no explanations.' },
  { id: 'T4', label: 'tool call',       prompt: 'What is the weather in Beijing right now? Use the get_weather tool to find out.',
    tools: [{ type: 'function', function: { name: 'get_weather', description: 'Get current weather for a city', parameters: { type: 'object', properties: { city: { type: 'string', description: 'City name' } }, required: ['city'] } } }],
    tool_choice: 'auto' },
  { id: 'T5', label: 'long output',     prompt: 'Write a one-paragraph summary of the solar system in about 80 words.' },
];

function fmtMs(ms) { return ms === null || ms === undefined ? '-' : `${ms}ms`; }

async function runOne(test, round) {
  const t0 = Date.now();
  try {
    const result = await chatStream({
      baseURL: TARGET.baseURL,
      model: TARGET.model,
      messages: [{ role: 'user', content: test.prompt }],
      tools: test.tools,
      temperature: 0,
      maxOutputTokens: test.id === 'T4' ? 64 : 512,
      timeoutMs: 120000,
      streaming: true,
    });
    const totalMs = result.durationMs ?? (Date.now() - t0);
    const tokens = result.usage?.completion_tokens ?? 0;
    const tps = tokens > 0 ? (tokens / (totalMs / 1000)).toFixed(1) : '-';
    let summary;
    if (result.toolCalls?.length) {
      summary = `tool: ${result.toolCalls.map(t => `${t.name}(${JSON.stringify(t.arguments)})`).join(', ')}`;
    } else {
      const text = (result.content || '').replace(/\s+/g, ' ').trim();
      summary = `"${text.slice(0, 70)}${text.length > 70 ? '...' : ''}"`;
    }
    return { test, round, ok: true, totalMs, ttftMs: result.ttftMs, tokens, tps, summary,
             finishReason: result.finishReason, badFrames: result.badFrames };
  } catch (e) {
    const totalMs = Date.now() - t0;
    return { test, round, ok: false, totalMs, ttftMs: null, tokens: 0, tps: '-',
             summary: `${e.code ?? ''} ${e.message}`.slice(0, 100),
             finishReason: 'ERR', badFrames: 0 };
  }
}

async function main() {
  console.log('=== Feather end-to-end speed test ===');
  console.log(`${new Date().toISOString()}\n`);

  console.log('Reference backend classes (not contacted):');
  for (const p of BACKEND_CLASSES) {
    console.log(`  - ${p.name.padEnd(28)} [${p.profile}]`);
  }
  console.log(`\nTarget: ${TARGET.name}  [${TARGET.baseURL}] model=${TARGET.model}\n`);

  const all = [];
  for (const test of TESTS) {
    for (let round = 1; round <= 2; round++) {
      const r = await runOne(test, round);
      all.push(r);
      const icon = r.ok ? 'ok' : 'FAIL';
      const ttft = r.ok ? fmtMs(r.ttftMs) : '-';
      console.log(
        `  [${icon}] ${r.test.id} ${r.test.label} R${round}: ` +
        `${r.totalMs}ms  TTFT=${ttft}  tok=${r.tokens}  ${r.tps}tok/s  ${r.summary}`
      );
    }
  }

  console.log('\n=== Summary ===');
  const rs = all.filter(r => r.ok);
  if (rs.length > 0) {
    const avgMs = Math.round(rs.reduce((s, r) => s + r.totalMs, 0) / rs.length);
    const ttfts = rs.filter(r => r.ttftMs !== null).map(r => r.ttftMs);
    const avgTtft = ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null;
    const totalTok = rs.reduce((s, r) => s + r.tokens, 0);
    const totalSec = rs.reduce((s, r) => s + r.totalMs, 0) / 1000;
    const aggTps = totalTok / totalSec;
    console.log(`  requests:  ${rs.length}/${all.length} succeeded`);
    console.log(`  avg total: ${avgMs}ms`);
    console.log(`  avg TTFT:  ${avgTtft !== null ? avgTtft + 'ms' : '-'}`);
    console.log(`  total out: ${totalTok} tokens`);
    console.log(`  aggregate: ${aggTps.toFixed(1)} tok/s`);
  } else {
    console.log('  no successful requests');
  }
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });

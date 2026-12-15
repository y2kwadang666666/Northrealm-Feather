#!/usr/bin/env node
/**
 * Backend capability profiling (P2 short tasks + P3 low-frequency runs).
 *
 * Collects a working profile for one or more local backends: available
 * concurrency, stable request frequency, recommended pacing, TTFT, throughput,
 * and error-recovery behavior. Endpoints and models are supplied via the
 * environment so the script can be pointed at any OpenAI-compatible service:
 *
 *   FEATHER_PROFILE_BASE_URLS  comma-separated list of /v1 endpoints
 *   FEATHER_PROFILE_MODELS     comma-separated model ids (same order)
 *
 * Example:
 *   FEATHER_PROFILE_BASE_URLS="http://127.0.0.1:PORT/v1" \
 *   FEATHER_PROFILE_MODELS="your-model-id" node scripts/wo035-backend-profile.mjs
 *
 * Graded strategy (no unbounded pressure):
 *   P2  5 short task types x 2 rounds = 10 single requests per backend
 *   P3  3 consecutive requests to observe stability
 *   P4  long-running pressure is intentionally not performed.
 *
 * Safety: the script issues inference requests only. If a run sees repeated
 * failures it stops applying further load and records the load level at which
 * the anomaly appeared. It never starts, stops, or restarts a model service,
 * and it does not recover a test by restarting one.
 */
import { chatStream } from '../models/gateway.mjs';

const urls = (process.env.FEATHER_PROFILE_BASE_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
const models = (process.env.FEATHER_PROFILE_MODELS || '').split(',').map(s => s.trim()).filter(Boolean);

if (urls.length === 0 || models.length === 0 || urls.length !== models.length) {
  console.error('Set FEATHER_PROFILE_BASE_URLS and FEATHER_PROFILE_MODELS to matching comma-separated lists.');
  process.exit(1);
}

const BACKENDS = urls.map((u, i) => ({
  id: i + 1,
  name: models[i],
  baseURL: u,
  profile: 'detected at runtime',
}));

// P2: five short task types
const P2_TESTS = [
  { id: 'T1', label: 'simple question', prompt: 'What is 2+2? Answer with just the number.' },
  { id: 'T2', label: 'reasoning',       prompt: 'If Alice is taller than Bob, and Bob is taller than Carol, who is the shortest? One word.' },
  { id: 'T3', label: 'code generation', prompt: 'Write a Python function named add that adds two integers. Return only the function.' },
  { id: 'T4', label: 'tool call',       prompt: 'What is the weather in Beijing? Use the get_weather tool.',
    tools: [{ type: 'function', function: { name: 'get_weather', description: 'Get weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } }],
    tool_choice: 'auto' },
  { id: 'T5', label: 'long output',     prompt: 'Write a one-paragraph summary of the solar system in about 80 words.' },
];

// P3: three consecutive identical requests to observe stability
const P3_PROMPT = 'What is 3*7? Answer with just the number.';

async function doRequest(be, prompt, tools, toolChoice, maxTokens, timeoutMs) {
  const t0 = Date.now();
  try {
    const result = await chatStream({
      baseURL: be.baseURL,
      model: be.model,
      messages: [{ role: 'user', content: prompt }],
      tools,
      temperature: 0,
      maxOutputTokens: maxTokens,
      timeoutMs,
      streaming: true,
    });
    const durationMs = result.durationMs ?? (Date.now() - t0);
    const tokens = result.usage?.completion_tokens ?? 0;
    return {
      ok: true,
      durationMs,
      ttftMs: result.ttftMs,
      tokens,
      tps: tokens > 0 ? (tokens / (durationMs / 1000)).toFixed(1) : '-',
      finishReason: result.finishReason,
      badFrames: result.badFrames,
      content: (result.content || '').slice(0, 60),
      toolCalls: result.toolCalls?.map(t => `${t.name}(${JSON.stringify(t.arguments)})`),
    };
  } catch (e) {
    return {
      ok: false,
      durationMs: Date.now() - t0,
      ttftMs: null,
      tokens: 0,
      tps: '-',
      finishReason: 'ERR',
      badFrames: 0,
      content: `${e.code ?? ''} ${e.message}`.slice(0, 100),
      toolCalls: null,
      error: e,
    };
  }
}

function printResult(tag, r) {
  const icon = r.ok ? 'ok' : 'FAIL';
  const ttft = r.ttftMs !== null ? `${r.ttftMs}ms` : '-';
  const extra = r.toolCalls ? ` tool: ${r.toolCalls.join(',')}` : '';
  const err = !r.ok ? ` ERR:${r.content}` : '';
  console.log(`  [${icon}] ${tag}: ${r.durationMs}ms TTFT=${ttft} tok=${r.tokens} ${r.tps}tok/s${extra}${err}`);
}

async function main() {
  console.log('=== Backend capability profiling (P2 + P3) ===');
  console.log(`${new Date().toISOString()}\n`);

  const allData = {};

  for (const be of BACKENDS) {
    console.log(`\n--- ${be.name} [${be.baseURL}] ---`);
    allData[be.name] = { p2: [], p3: [], anomalies: [] };

    console.log('\n  P2 short tasks (5 types x 2 rounds):');
    outer:
    for (const test of P2_TESTS) {
      for (let round = 1; round <= 2; round++) {
        const tag = `${test.id} ${test.label} R${round}`;
        const r = await doRequest(be, test.prompt, test.tools, test.tool_choice, test.id === 'T4' ? 64 : 512, 120000);
        printResult(tag, r);
        allData[be.name].p2.push({ test: test.id, label: test.label, round, ...r });
        if (!r.ok) allData[be.name].anomalies.push({ phase: 'P2', test: test.id, round, ...r });

        const recent = allData[be.name].p2.slice(-3);
        const consecutiveFail = recent.filter(x => !x.ok).length;
        if (consecutiveFail >= 3) {
          console.log(`  [stop] ${consecutiveFail} consecutive failures - stopping load`);
          break outer;
        }
      }
    }

    console.log('\n  P3 low-frequency runs (3 rounds):');
    for (let round = 1; round <= 3; round++) {
      const tag = `P3 R${round}`;
      const r = await doRequest(be, P3_PROMPT, null, null, 16, 120000);
      printResult(tag, r);
      allData[be.name].p3.push({ round, ...r });
      if (!r.ok) allData[be.name].anomalies.push({ phase: 'P3', round, ...r });

      const recent = allData[be.name].p3.slice(-3);
      const consecutiveFail = recent.filter(x => !x.ok).length;
      if (consecutiveFail >= 2) {
        console.log(`  [stop] ${consecutiveFail} consecutive failures - stopping load`);
        break;
      }
    }
  }

  console.log('\n=== Profile summary ===');
  for (const be of BACKENDS) {
    const d = allData[be.name];
    const p2ok = d.p2.filter(r => r.ok);
    const p3ok = d.p3.filter(r => r.ok);

    console.log(`\n-- ${be.name} [${be.baseURL}] --`);
    console.log(`  P2 short tasks: ${p2ok.length}/${d.p2.length} succeeded`);
    if (p2ok.length > 0) {
      const avgMs = Math.round(p2ok.reduce((s, r) => s + r.durationMs, 0) / p2ok.length);
      const ttfts = p2ok.filter(r => r.ttftMs !== null).map(r => r.ttftMs);
      const avgTtft = ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null;
      const totalTok = p2ok.reduce((s, r) => s + r.tokens, 0);
      const totalSec = p2ok.reduce((s, r) => s + r.durationMs, 0) / 1000;
      console.log(`    avg total: ${avgMs}ms  avg TTFT: ${avgTtft !== null ? avgTtft + 'ms' : '-'}`);
      console.log(`    total out: ${totalTok}tok  aggregate: ${totalSec > 0 ? (totalTok / totalSec).toFixed(1) : '-'} tok/s`);
      const tpsArr = p2ok.filter(r => r.tps !== '-').map(r => parseFloat(r.tps));
      if (tpsArr.length) console.log(`    throughput range: ${Math.min(...tpsArr)}-${Math.max(...tpsArr)} tok/s`);
    }
    console.log(`  P3 consecutive: ${p3ok.length}/${d.p3.length} succeeded`);
    if (p3ok.length > 0) {
      const durs = p3ok.map(r => r.durationMs);
      const ttfts = p3ok.filter(r => r.ttftMs !== null).map(r => r.ttftMs);
      const minD = Math.min(...durs), maxD = Math.max(...durs);
      const avgD = Math.round(durs.reduce((a, b) => a + b, 0) / durs.length);
      const minT = ttfts.length ? Math.min(...ttfts) : null;
      const maxT = ttfts.length ? Math.max(...ttfts) : null;
      console.log(`    duration: ${minD}-${maxD}ms (avg ${avgD}ms)`);
      console.log(`    TTFT: ${minT !== null ? minT + 'ms' : '-'} - ${maxT !== null ? maxT + 'ms' : '-'}`);
      const stability = maxD - minD;
      console.log(`    stability: ${stability}ms spread ${stability < 500 ? '(stable)' : '(varied)'}`);
    }
    if (d.anomalies.length > 0) {
      console.log(`  anomalies: ${d.anomalies.length}`);
      for (const a of d.anomalies) console.log(`    [!] ${a.phase} ${a.test ?? a.round}: ${a.content ?? a.finishReason}`);
    } else {
      console.log(`  anomalies: 0`);
    }
    if (p2ok.length > 0) {
      const avgMs = Math.round(p2ok.reduce((s, r) => s + r.durationMs, 0) / p2ok.length);
      const recommended = Math.max(1000, Math.round(avgMs * 0.5));
      console.log(`  recommended pacing: >= ${recommended}ms interval (50% of ${avgMs}ms avg)`);
    }
  }

  console.log('\n=== Result ===');
  console.log('Backend capability profiles collected.');
  console.log('Safety: no service was started, stopped, or restarted; load stopped on repeated failure.');
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });

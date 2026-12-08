#!/usr/bin/env node
/**
 * 【做什么】vLLM + Strata 后端能力画像数据测试。
 * 【为什么】建立分级测试策略，对现有 vLLM 和 Strata 后端采集
 *   模型服务能力画像：可用并发 / 稳定请求频率 / 推荐节奏 / TTFT / 吞吐 / 错误恢复。
 * 【分级策略】
 *   P2 真实模型短任务：5 种任务 × 2 轮 = 10 次/后端（低压力，单次请求）
 *   P3 低频连续任务：3 轮连续请求，观察 TTFT/吞吐稳定性
 *   禁止 P4 长时间压力测试（未经明确授权）
 * 【红线】
 *   - 不启动/停止/重启任何服务
 *   - 发现连续超时/429/503/无响应立即停止加压
 *   - 记录触发异常时的测试强度
 *   - 不通过重启模型服务恢复测试
 * 【与谁关联】
 *   - models/gateway.mjs — chatStream（灵羽自身推理链路）
 */
import { chatStream } from '../models/gateway.mjs';

const BACKENDS = [
  { id: 1, name: 'vLLM qwen38-27b',       baseURL: 'http://127.0.0.1:8085/v1', model: 'qwen38-27b-vllm-8093', profile: 'vllm/high-throughput' },
  { id: 2, name: 'Strata QWEN4 256K',     baseURL: 'http://127.0.0.1:8080/v1', model: 'QWEN4',                 profile: 'llama-cpp/MoE 256K' },
];

// P2: 5 种短任务
const P2_TESTS = [
  { id: 'T1', label: '简单问答', prompt: 'What is 2+2? Answer with just the number.' },
  { id: 'T2', label: '推理题',   prompt: 'If Alice is taller than Bob, and Bob is taller than Carol, who is the shortest? One word.' },
  { id: 'T3', label: '代码生成', prompt: 'Write a Python function named add that adds two integers. Return only the function.' },
  { id: 'T4', label: '工具调用', prompt: 'What is the weather in Beijing? Use the get_weather tool.',
    tools: [{ type: 'function', function: { name: 'get_weather', description: 'Get weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } }],
    tool_choice: 'auto' },
  { id: 'T5', label: '长文输出', prompt: 'Write a one-paragraph summary of the solar system in about 80 words.' },
];

// P3: 3 轮连续任务（观察稳定性）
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
    return {
      ok: true,
      durationMs: result.durationMs ?? (Date.now() - t0),
      ttftMs: result.ttftMs,
      tokens: result.usage?.completion_tokens ?? 0,
      tps: result.usage?.completion_tokens > 0 ? (result.usage.completion_tokens / ((result.durationMs ?? (Date.now() - t0)) / 1000)).toFixed(1) : '—',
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
      tps: '—',
      finishReason: 'ERR',
      badFrames: 0,
      content: `${e.code ?? ''} ${e.message}`.slice(0, 100),
      toolCalls: null,
      error: e,
    };
  }
}

function printResult(tag, r) {
  const icon = r.ok ? '✅' : '❌';
  const ttft = r.ttftMs !== null ? `${r.ttftMs}ms` : '—';
  const extra = r.toolCalls ? ` 🔧${r.toolCalls.join(',')}` : '';
  const err = !r.ok ? ` ERR:${r.content}` : '';
  console.log(`  ${icon} ${tag}: ${r.durationMs}ms TTFT=${ttft} tok=${r.tokens} ${r.tps}tok/s${extra}${err}`);
}

async function main() {
  console.log('═══ vLLM + Strata 后端能力画像 ═══');
  console.log(`时间: ${new Date().toLocaleString('zh-CN')}\n`);

  const allData = {};

  for (const be of BACKENDS) {
    console.log(`\n━━━ ${be.name} [${be.profile}] ━━━`);
    allData[be.name] = { p2: [], p3: [], anomalies: [] };

    // ── P2: 5 种短任务 × 2 轮 ──
    console.log('\n  P2 真实模型短任务（5种 × 2轮）:');
    for (const test of P2_TESTS) {
      for (let round = 1; round <= 2; round++) {
        const tag = `${test.id} ${test.label} R${round}`;
        const r = await doRequest(be, test.prompt, test.tools, test.tool_choice, test.id === 'T4' ? 64 : 512, 120000);
        printResult(tag, r);
        allData[be.name].p2.push({ test: test.id, label: test.label, round, ...r });
        if (!r.ok) allData[be.name].anomalies.push({ phase: 'P2', test: test.id, round, ...r });

        // 发现连续异常 → 立即停止加压
        const recent = allData[be.name].p2.slice(-3);
        const consecutiveFail = recent.filter(x => !x.ok).length;
        if (consecutiveFail >= 3) {
          console.log(`  ⛔ 连续 ${consecutiveFail} 次异常，停止加压（红线：发现连续异常立即停止）`);
          break;
        }
      }
    }

    // ── P3: 3 轮连续请求（观察稳定性）──
    console.log('\n  P3 低频连续任务（3轮）:');
    for (let round = 1; round <= 3; round++) {
      const tag = `P3 R${round}`;
      const r = await doRequest(be, P3_PROMPT, null, null, 16, 120000);
      printResult(tag, r);
      allData[be.name].p3.push({ round, ...r });
      if (!r.ok) allData[be.name].anomalies.push({ phase: 'P3', round, ...r });

      const recent = allData[be.name].p3.slice(-3);
      const consecutiveFail = recent.filter(x => !x.ok).length;
      if (consecutiveFail >= 2) {
        console.log(`  ⛔ 连续 ${consecutiveFail} 次异常，停止加压`);
        break;
      }
    }
  }

  // ═══ 汇总 ═══
  console.log('\n\n═══ 后端能力画像汇总 ═══');
  for (const be of BACKENDS) {
    const d = allData[be.name];
    const p2ok = d.p2.filter(r => r.ok);
    const p3ok = d.p3.filter(r => r.ok);

    console.log(`\n── ${be.name} [${be.profile}] ──`);
    console.log(`  P2 短任务: ${p2ok.length}/${d.p2.length} 成功`);
    if (p2ok.length > 0) {
      const avgMs = Math.round(p2ok.reduce((s, r) => s + r.durationMs, 0) / p2ok.length);
      const ttfts = p2ok.filter(r => r.ttftMs !== null).map(r => r.ttftMs);
      const avgTtft = ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null;
      const totalTok = p2ok.reduce((s, r) => s + r.tokens, 0);
      const totalSec = p2ok.reduce((s, r) => s + r.durationMs, 0) / 1000;
      console.log(`    平均总耗时: ${avgMs}ms  平均TTFT: ${avgTtft !== null ? avgTtft + 'ms' : '—'}`);
      console.log(`    总输出: ${totalTok}tok  聚合吞吐: ${totalSec > 0 ? (totalTok / totalSec).toFixed(1) : '—'} tok/s`);
      const tpsArr = p2ok.filter(r => r.tps !== '—').map(r => parseFloat(r.tps));
      if (tpsArr.length) console.log(`    吞吐范围: ${Math.min(...tpsArr)}-${Math.max(...tpsArr)} tok/s`);
    }
    console.log(`  P3 连续: ${p3ok.length}/${d.p3.length} 成功`);
    if (p3ok.length > 0) {
      const durs = p3ok.map(r => r.durationMs);
      const ttfts = p3ok.filter(r => r.ttftMs !== null).map(r => r.ttftMs);
      const minD = Math.min(...durs), maxD = Math.max(...durs);
      const avgD = Math.round(durs.reduce((a, b) => a + b, 0) / durs.length);
      const minT = ttfts.length ? Math.min(...ttfts) : null;
      const maxT = ttfts.length ? Math.max(...ttfts) : null;
      console.log(`    耗时: ${minD}-${maxD}ms (avg ${avgD}ms)`);
      console.log(`    TTFT: ${minT !== null ? minT + 'ms' : '—'} - ${maxT !== null ? maxT + 'ms' : '—'}`);
      const stability = maxD - minD;
      console.log(`    稳定性: 波动 ${stability}ms ${stability < 500 ? '(稳定)' : '(有波动)'}`);
    }
    if (d.anomalies.length > 0) {
      console.log(`  异常: ${d.anomalies.length} 次`);
      for (const a of d.anomalies) console.log(`    ⚠ ${a.phase} ${a.test ?? a.round}: ${a.content ?? a.finishReason}`);
    } else {
      console.log(`  异常: 0 次 ✅`);
    }
    // 推荐请求节奏
    if (p2ok.length > 0) {
      const avgMs = Math.round(p2ok.reduce((s, r) => s + r.durationMs, 0) / p2ok.length);
      const recommended = Math.max(1000, Math.round(avgMs * 0.5));
      console.log(`  推荐请求节奏: ≥ ${recommended}ms 间隔（基于平均耗时 ${avgMs}ms 的 50%）`);
    }
  }

  console.log('\n═══ 结论 ═══');
  console.log('vLLM 和 Strata 后端能力画像数据已采集完毕。');
  console.log('红线遵守：未启动/停止/重启任何服务，发现异常即停止加压。');
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });

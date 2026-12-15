// Arbitration: independent model resolves conflicts between Developer and Reviewer verdicts.
import { runTask } from './loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { mergeUsage } from './usage.mjs';

export const ARBITER_VERDICTS = Object.freeze([
  'developer', 'reviewer', 'both-fault', 'insufficient',
]);

function buildArbiterGoal({ requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint }) {
  return [
    'You are an independent arbiter in a software engineering dispute.',
    'You did not write the code and you did not review it. Decide only from evidence.',
    '',
    '## Original user requirement',
    String(requirement || '(not provided)').slice(0, 4000),
    '',
    '## Reviewer claim (this is a CLAIM, not established fact)',
    String(reviewerClaim || '(none)').slice(0, 4000),
    '',
    '## Developer rebuttal (this is also a CLAIM)',
    String(developerRebuttal || '(none)').slice(0, 4000),
    '',
    '## Test / verification evidence already collected',
    String(testEvidence || '(none)').slice(0, 2000),
    '',
    '## Where to look',
    String(filesHint || 'inspect the workspace source files yourself').slice(0, 800),
    '',
    'Use the read-only tools to inspect the actual source before deciding.',
    'If a referenced file does not exist, do NOT keep searching for it — decide from the written evidence above and answer insufficient if it cannot settle the dispute.',
    'Do not invent facts. If the evidence is not enough to decide, answer insufficient.',
    '',
    'ANSWER FORMAT — you MUST output exactly three lines, nothing else.',
    'No prose before them, no labels, no markdown header, no bullet list.',
    'Copy the header words VERDICT, REASON, and EVIDENCE into your reply as plain text.',
    'First line: VERDICT: developer | reviewer | both-fault | insufficient',
    'Second line: REASON: one or two sentences, concrete and evidence-based',
    'Third line: EVIDENCE: semi-colon separated concrete pointers (file:line, test result)',
  ].join('\n');
}

export function parseArbiterAnswer(text) {
  const s = String(text ?? '');
  const vm = s.match(/VERDICT\s*[:：]\s*([A-Za-z-]+)/i);
  const rm = s.match(/REASON\s*[:：]\s*([\s\S]*?)(?=\n\s*EVIDENCE\s*[:：]|$)/i);
  const em = s.match(/EVIDENCE\s*[:：]\s*([\s\S]*)$/i);
  let verdict = vm ? vm[1].toLowerCase().trim() : null;
  if (verdict === 'dev' || verdict === 'developer-correct') verdict = 'developer';
  if (verdict === 'rev' || verdict === 'reviewer-correct') verdict = 'reviewer';
  if (verdict === 'both' || verdict === 'both-faults') verdict = 'both-fault';
  if (verdict === 'unknown' || verdict === 'cannot-decide') verdict = 'insufficient';
  const valid = Boolean(verdict && ARBITER_VERDICTS.includes(verdict) && rm);
  const evidenceOk = Boolean(em && em[1] && em[1].trim());
  return {
    verdict: valid ? verdict : null,
    reason: rm ? rm[1].trim().replace(/\s+/g, ' ').slice(0, 600) : '',
    evidence: em ? em[1].trim().slice(0, 800) : '',
    valid,
    evidenceOk,
  };
}

export async function runArbitration({
  dataDir, workspace, model, requirement, reviewerClaim, developerRebuttal = '',
  testEvidence = '', filesHint = '', signal, maxSteps = 6,
}) {
  if (!dataDir) throw new Error('runArbitration: dataDir required');
  if (!model?.model) throw new Error('runArbitration: model required');

  const store = createSessionStore(dataDir);
  const session = store.create({
    workspace: workspace?.root ?? workspace ?? '.',
    model,
    createdBy: 'arbiter',
  });
  session.artifactDir = store.artifactDirOf(session.id);

  const arbiterTools = new Set(['read_file']);
  const full = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  registerFsTools(full);
  const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: session.artifactDir });
  for (const def of full.list()) {
    if (!arbiterTools.has(def.name)) continue;
    reg.register({
      name: def.name, description: def.description,
      parameters: def.parameters, sideEffect: def.sideEffect,
      handler: def.handler,
    });
  }

  const goal = buildArbiterGoal({
    requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint,
  });

  const task = await runTask({
    session,
    goal,
    registry: reg,
    config: {
      maxSteps,
      budgetExtensions: 0,
      maxTaskNudges: 1,
      temperature: 0,
      maxOutputTokens: model.maxOutputTokens ?? 4096,
      contextWindow: model.contextWindow ?? 16384,
      timeoutMs: 180000,
      workspace,
      dataDir,
      apiKey: model.apiKey || '',
      role: 'reviewer',
      mode: 'review-only',
    },
    signal,
    onEvent: () => {},
  });

  const raw = typeof task?.result === 'string' ? task.result : '';
  const parsed = parseArbiterAnswer(raw);
  const execFailed = /^\[(BUDGET EXHAUSTED|CANCELLED)/.test(raw);
  if (!parsed.valid && raw.length > 0 && !execFailed) {
    console.log('[arbiter] first attempt invalid, retrying with repair hint');
    const retryGoal = buildArbiterGoal({ requirement, reviewerClaim, developerRebuttal, testEvidence, filesHint })
      + '\n\nREMINDER: your last response was not in the expected format. '
      + 'Output exactly three lines starting with VERDICT:, REASON:, EVIDENCE:. No preamble, no extra prose.';
    const task2 = await runTask({
      session,
      goal: retryGoal,
      registry: reg,
      config: {
        maxSteps: 2,
        budgetExtensions: 0,
        maxTaskNudges: 1,
        temperature: 0,
        maxOutputTokens: model.maxOutputTokens ?? 4096,
        contextWindow: model.contextWindow ?? 16384,
        timeoutMs: 60000,
        workspace,
        dataDir,
        apiKey: model.apiKey || '',
        role: 'reviewer',
        mode: 'review-only',
      },
      signal,
      onEvent: () => {},
    });
    const raw2 = typeof task2?.result === 'string' ? task2.result : '';
    const parsed2 = parseArbiterAnswer(raw2);
    if (parsed2.valid && parsed2.evidenceOk) {
      return {
        ok: true,
        verdict: parsed2.verdict,
        reason: parsed2.reason,
        evidence: parsed2.evidence,
        raw: raw2,
        sessionId: session.id,
        usage: mergeUsage(task?.usage, task2?.usage),
        parsed: true,
      };
    }
  }
  const finalOk = parsed.valid && parsed.evidenceOk;
  return {
    ok: finalOk,
    verdict: parsed.verdict,
    reason: parsed.reason,
    evidence: parsed.evidence,
    raw,
    sessionId: session.id,
    usage: task?.usage ?? null,
    parsed: finalOk,
  };
}

export function verdictToKind(verdict) {
  switch (verdict) {
    case 'reviewer': return 'rev-found-defect';
    case 'developer': return 'rev-false-accusation';
    case 'both-fault': return 'both-fault';
    default: return 'insufficient-evidence';
  }
}

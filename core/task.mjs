// Task lifecycle: creation, state transitions, dual-agent (Developer/Reviewer) orchestration, and remediation.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TaskState, ToolOutcome } from './contracts.mjs';
import { runTask } from './loop.mjs';
import { createSessionStore } from '../storage/session.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { registerFsTools } from '../tools/fs.mjs';
import { registerDocumentTools } from '../tools/document.mjs';
import { registerDocumentCreateTools } from '../tools/document-create.mjs';
import { registerTerminalTools } from '../tools/terminal.mjs';
import { registerReviewTools, hashWorkspaceSources } from '../tools/review.mjs';
import { workspaceFingerprint } from '../runtime/workspace-fingerprint.mjs';

export function registerDelegationTool(registry, {
  session, config, model, workspace, dataDir, depth = 0, maxSubtasks = 1,
}) {
  if (depth > 0) return;

  let subtaskCount = 0;

  const handler = async (args, ctx) => {
    const goal = String(args.goal ?? '').trim();
    const constraints = String(args.constraints ?? '').trim();
    const hint = String(args.context ?? '').trim();
    if (!goal) {
      return { content: '参数错误：delegate_task 需要 goal（子任务要完成的具体目标）。' };
    }

    if (subtaskCount >= maxSubtasks) {
      return {
        content: `已达到子任务数量上限（${maxSubtasks}）。请在当前上下文内直接完成，不要再拆分。`,
      };
    }
    subtaskCount += 1;

    if (ctx.signal?.aborted) {
      return { content: '子任务未启动：主任务已被取消。', cancelled: true };
    }

    const childStore = createSessionStore(dataDir);
    const childSession = childStore.create({
      workspace: config.workspace ? config.workspace.root : (workspace.root ?? '.'),
      model,
    });
    childSession.artifactDir = childStore.artifactDirOf(childSession.id);

    const childRegistry = createToolRegistry({
      maxOutputChars: config.maxOutputChars ?? 8000,
      artifactDir: childSession.artifactDir,
    });
    registerFsTools(childRegistry);
    registerDocumentTools(childRegistry);
    registerDocumentCreateTools(childRegistry);
    registerTerminalTools(childRegistry);

    const childConfig = {
      contextWindow: config.contextWindow,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      maxSteps: Math.min(config.maxSteps ?? 12, 8),
      timeoutMs: config.timeoutMs ?? 120000,
      workspace,
      apiKey: config.apiKey,
      commandPolicy: config.commandPolicy,
      maxOutputChars: config.maxOutputChars,
    };

    const childGoalParts = [goal];
    if (constraints) childGoalParts.push(`必须遵守的约束：${constraints}`);
    if (hint) childGoalParts.push(`相关背景（仅供参考，不要照搬）：${hint}`);
    childGoalParts.push(
      '这是一个子任务。聚焦完成上述目标即可；完成后用简短中文汇报：实际改了什么文件、关键结果、验证证据、未解决的问题。',
    );
    const childGoal = childGoalParts.join('\n');

    const childTask = await runTask({
      session: childSession,
      goal: childGoal,
      registry: childRegistry,
      config: childConfig,
      signal: ctx.signal,
      onEvent: (e) => {
        ctx.onChildEvent?.(e);
      },
    });

    const state = childTask.state;
    const ok = state === TaskState.COMPLETED;
    const resultText = childTask.result ?? '';
    const report = [
      ok ? `子任务完成（COMPLETED）` : `子任务${state === TaskState.CANCELLED ? '被取消' : '失败'}（${state}）`,
      `步数: ${childTask.stepIndex}${childTask.stopReason ? ` · 停止原因: ${childTask.stopReason}` : ''}`,
      '',
      '── 子任务汇报 ──',
      resultText || '（无文字汇报）',
      '',
      `子任务会话: ${childSession.id}（完整执行记录可用 feather log ${childSession.id} 回看）`,
    ].join('\n');

    const outcome = ok ? ToolOutcome.COMPLETED : ToolOutcome.FAILED;
    const subUsage = childTask.usage
      ? {
          prompt_tokens: childTask.usage.prompt_tokens ?? 0,
          completion_tokens: childTask.usage.completion_tokens ?? 0,
          total_tokens: childTask.usage.total_tokens ?? 0,
          requests: childTask.usage.requests ?? 0,
          source: childTask.usage.source ?? 'measured',
        }
      : null;
    return {
      content: report,
      __subtaskUsage: subUsage,
      ...(ok ? {} : { cancelled: state === TaskState.CANCELLED }),
    };
  };

  registry.register({
    name: 'delegate_task',
    description:
      'Delegate a self-contained subtask to a clean, isolated context (does not inherit this conversation). ' +
      'Use only when the subtask has a clear, bounded goal and isolating it reduces cognitive load ' +
      '(e.g. locate a fault, implement+test one function, independently verify). Do not use for trivial work. ' +
      'Returns a result summary and file references.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The subtask goal: self-contained and independently completable.' },
        constraints: { type: 'string', description: 'Constraints the subtask must follow (optional).' },
        context: { type: 'string', description: 'Minimal background the subtask needs: file refs / key facts (optional).' },
      },
      required: ['goal'],
    },
    sideEffect: true,
    timeoutMs: 300000,
    handler,
  });

  registerDelegationTool._counters = { subtaskCount: () => subtaskCount };
}

function _rt(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  if (typeof x.result === 'string' && x.result) return x.result;
  return '';
}

export function parseStructuredVerdict(revText, taskState = null) {
  if (!revText || !revText.trim()) return null;
  if (taskState && String(taskState).toUpperCase() === 'FAILED') return null;

  const verdictMatches = [...revText.matchAll(/"verdict"\s*:\s*"(PASS|FINDINGS|INCONCLUSIVE)"/g)]
    .map((m) => m[1]);
  if (verdictMatches.length > 1 && new Set(verdictMatches).size > 1) return null;
  if (verdictMatches.length === 0) return null;

  let obj = null;
  const candidates = [];
  for (let i = 0; i < revText.length; i++) {
    if (revText[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < revText.length; j++) {
      const ch = revText[j];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const slice = revText.slice(i, j + 1);
          if (/"verdict"\s*:/.test(slice)) candidates.push(slice);
          break;
        }
      }
    }
  }
  for (const c of candidates) {
    try { const o = JSON.parse(c); if (o && typeof o === 'object' && 'verdict' in o) { obj = o; break; } } catch {}
  }
  if (!obj) return null;

  const VALID = ['PASS', 'FINDINGS', 'INCONCLUSIVE'];
  if (typeof obj.verdict !== 'string' || !VALID.includes(obj.verdict)) return null;
  if (!Array.isArray(obj.findings)) return null;

  const ids = new Set();
  for (const f of obj.findings) {
    if (!f || typeof f !== 'object') return null;
    const id = f.id ?? f.ID ?? f.findingId;
    if (id == null || String(id).trim() === '') return null;
    const idKey = String(id);
    if (ids.has(idKey)) return null;
    ids.add(idKey);
    if (obj.verdict === 'FINDINGS') {
      const hasDetail = (f.reason && String(f.reason).trim()) || (f.evidence && String(f.evidence).trim());
      if (!hasDetail) return null;
    }
  }

  if (obj.verdict === 'PASS' && obj.findings.length > 0) return null;
  if (obj.verdict === 'FINDINGS' && obj.findings.length === 0) return null;

  const checks = Array.isArray(obj.checks) ? obj.checks : [];
  const evidence = Array.isArray(obj.evidence) ? obj.evidence : [];
  return { verdict: obj.verdict, findings: obj.findings, checks, evidence, raw: obj };
}

export function classifyPassEvidence(sv, revText) {
  const TRIVIAL = /^(n\/?a|none|no\.?|na|-+|x|✓|ok|okay|yes|yep|lgtm|fine|good|great|nice|pass(?:ed)?|done|success(?:ful)?|looks?\s+(?:good|fine|ok|okay)|all\s+(?:good|fine|ok)|no\s+(?:issues?|problems?|defects?|errors?|bugs?))\s*[.!]?$/i;
  const countSubstantive = (arr) => {
    if (!Array.isArray(arr)) return 0;
    let n = 0;
    for (const x of arr) {
      if (typeof x !== 'string') continue;
      const t = x.trim();
      if (t.length >= 3 && !TRIVIAL.test(t)) n++;
    }
    return n;
  };
  const evidence = {
    checksSubstantive: countSubstantive(sv?.checks),
    evidenceSubstantive: countSubstantive(sv?.evidence),
  };
  let hasReportBody = false;
  if (typeof revText === 'string' && revText.length > 0) {
    let body = revText;
    const start = revText.search(/\{\s*"verdict"\s*:/);
    if (start >= 0) body = revText.slice(0, start);
    const lines = body.split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^(PASS|FINDINGS|INCONCLUSIVE)[\s:：]*$/i.test(l) && !/^no (?:issues|defects|problems)/i.test(l));
    hasReportBody = lines.join('\n').trim().length >= 40;
  }
  const reasons = [];
  if (!sv || typeof sv !== 'object') return { classification: 'invalid-protocol', reasons: ['no structured verdict'] };
  if (sv.verdict !== 'PASS') return { classification: 'not-a-pass', reasons: [`verdict=${sv.verdict}`] };
  if (evidence.checksSubstantive === 0 && evidence.evidenceSubstantive === 0 && !hasReportBody) {
    reasons.push('no substantive checks / evidence / report body');
    return { classification: 'empty-shell', reasons };
  }
  if (evidence.checksSubstantive > 0) reasons.push(`${evidence.checksSubstantive} checks`);
  if (evidence.evidenceSubstantive > 0) reasons.push(`${evidence.evidenceSubstantive} evidence items`);
  if (hasReportBody) reasons.push('report body has substance');
  return { classification: 'valid', reasons };
}

export async function runDualAgent({
  devGoal,
  devCtx,
  revCtx,
  devConfig,
  revConfig,
  signal,
  onEvent,
  revTools,
  champion,
  revOverride,
  devReasoningEffort,
  revReasoningEffort,
  enableRecheck = false,
  verdictCompletion = true,
  devReuseSession = false,
  reviewAllowScripts = false,
  remediateExecutor = 'developer',
  remediateScope = 'findings',
  language = 'en',
}) {
  const mod = await import('../storage/session.mjs');
  const createSessionStore = mod.createSessionStore;

  const fpStart = fingerprintWorkspace(devConfig?.workspace);

  const withChampion = (base, intro, feedback) => {
    const parts = [];
    if (intro) parts.push(intro);
    if (feedback) parts.push(feedback);
    parts.push(base);
    return parts.length > 1 ? parts.join('\n\n---\n\n') : base;
  };

  function fingerprintWorkspace(ws) {
    return workspaceFingerprint(ws);
  }

  function buildRegistry(whiteSet, { maxOutputChars, artifactDir }, reviewMode = false, reviewAllowScripts = false) {
    const full = createToolRegistry({ maxOutputChars, artifactDir });
    registerFsTools(full);
    if (!reviewMode) registerTerminalTools(full);
    registerDocumentTools(full);
    registerDocumentCreateTools(full);
    if (!whiteSet) return full;
    const out = createToolRegistry({ maxOutputChars, artifactDir });
    for (const def of full.list()) {
      if (!whiteSet.has(def.name)) continue;
      out.register({
        name: def.name, description: def.description,
        parameters: def.parameters, sideEffect: def.sideEffect,
        timeoutMs: def.timeoutMs, handler: def.handler,
      });
    }
    if (reviewMode) registerReviewTools(out, { allowScriptExecution: reviewAllowScripts === true });
    return out;
  }

  const innerDev = async (goal, ctx, config, reuseSession = null, reasoningEffort = undefined) => {
    const store = createSessionStore(config.dataDir);
    const session = reuseSession
      ?? store.create({ workspace: config.workspace, model: config.model });
    const whitelist = Array.isArray(ctx?.tools) && ctx.tools.length ? new Set(ctx.tools) : null;
    const reg = buildRegistry(whitelist, {
      maxOutputChars: config.maxOutputChars ?? 8000,
      artifactDir: session.artifactDir,
    });
    const out = await runTask({
      session, goal, registry: reg, config,
      signal, onEvent: (ev) => { ctx?.onEvent?.(ev); onEvent?.(ev); },
      reasoningEffort,
    });
    out._effectiveTools = reg.list().map((t) => t.name);
    out._session = session;
    return out;
  };

 const devFirst = await innerDev(
   withChampion(devGoal, champion?.devIntro, champion?.devFeedback),
   devCtx,
   { ...devConfig, role: 'developer' },
   null,
   devReasoningEffort,
 );
 const fpBeforeReview = fingerprintWorkspace(devConfig?.workspace);
 const revToolList = revTools ?? revCtx?.tools ?? ['read_file', 'list_directory', 'search_files'];
 const devFirstReport = effectiveDevReport(devFirst, 'Developer first delivery', null, language);
 const revCtxSlim = {
   mode: 'review-only',
   goal: '[review-only] 基于已有的 Engineer Output 独立调查设计/实施/测试完成性',
   context: {
     devGoal: String(devGoal ?? ''),
     devOutput: devFirstReport,
     workspace: revConfig.workspace,
   },
   toolNames: revToolList,
 };
 const revSess = createSessionStore(revConfig.dataDir).create({
   workspace: revConfig.workspace, model: revConfig.model,
   createdBy: 'runDualAgent',
 });
 const revWhiteSet = new Set([
   ...(revToolList ?? []),
   'read_file', 'list_directory', 'search_files',
 ]);
 const revReg = buildRegistry(revWhiteSet, {
   maxOutputChars: revConfig.maxOutputChars ?? 8000,
   artifactDir: revSess.artifactDir,
 }, true, reviewAllowScripts === true);
 const revSrcHashBefore = hashWorkspaceSources(revConfig?.workspace?.root ?? revConfig?.workspace);
 const revResult0 = (typeof revOverride === 'string' && revOverride.length > 0)
   ? { result: revOverride, state: 'COMPLETED', stepIndex: 0, _controlled: true, _session: revSess }
   : await runTask({
     session: revSess,
     goal: withChampion(
       buildReviewerGoal(devGoal, devFirstReport),
       champion?.revIntro,
       champion?.revFeedback,
     ),
     registry: revReg,
     config: { ...revConfig, ...revCtxSlim, role: 'reviewer', memory: false, maxSteps: revConfig.maxSteps ?? 12, budgetExtensions: 0 },
     signal,
     onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
     reasoningEffort: revReasoningEffort,
   });
 revResult0._effectiveTools = revReg.list().map((t) => t.name);
 const revSrcHashAfter = hashWorkspaceSources(revConfig?.workspace?.root ?? revConfig?.workspace);
 const reviewSourceIntegrityViolation = Boolean(revSrcHashBefore) && revSrcHashBefore !== revSrcHashAfter;
 if (reviewSourceIntegrityViolation) {
   onEvent?.({ type: 'dual-agent:integrity-violation', data: { phase: 'review', before: revSrcHashBefore, after: revSrcHashAfter } });
 }

 const _md5 = (str) => { try { return crypto.createHash('md5').update(str).digest('hex'); } catch { return null; } };
 const revText = _rt(revResult0);
 const _buildSummary = {
   md5Dev: _md5(_rt(devFirst)),
   revisionCount: revText.split('\n').filter(Boolean).length,
   reviewerConfidence: revText.match(/confidence:\s*(\w+)/i)?.[1] ?? 'unknown',
 };

 const devSecondGoal = buildDevSecondGoal(devGoal, devFirstReport, revText);

 /* ── R1 verdict routing: structured verdict is the only trusted entry, no text fallback ──
    1. parseStructuredVerdict strict validation
    2. Invalid → one format-completion request (same reviewer session, no re-audit)
    3. Still invalid → INCONCLUSIVE (never auto PASS)
    4. PASS → skip Dev round 2; FINDINGS → one revision; INCONCLUSIVE → deliver as-is */
 let devSecond = null;
 let structuredVerdict = parseStructuredVerdict(revText, revResult0.state);
 let verdictSource = structuredVerdict ? 'structured' : null;
 let completionAttempted = false;
 let completionTask = null;

 if (!structuredVerdict && verdictCompletion && !(typeof revOverride === 'string' && revOverride.length > 0)) {
   completionAttempted = true;
   onEvent?.({ type: 'dual-agent:verdict-completion', data: { reason: 'invalid-or-missing-verdict' } });
   try {
     const completionGoal = [
       'Your previous audit report did not contain a VALID machine-readable verdict object.',
       'Do NOT re-audit. Do NOT re-read source files. Only restate your existing conclusion',
       'as ONE JSON object on its own line, with this exact schema:',
       '{"verdict":"PASS|FINDINGS|INCONCLUSIVE","findings":[],"checks":[]}',
       'Rules: PASS requires findings=[]; FINDINGS requires >=1 finding with id/reason or id/evidence;',
       'if you cannot decide, use INCONCLUSIVE with findings=[]. Output ONLY the JSON object.',
       '\n\nYour previous report:\n' + revText.slice(0, 2000),
     ].join('\n');
     const completion = await runTask({
       session: revSess, goal: completionGoal,
       registry: revReg,
       config: { ...revConfig, ...revCtxSlim, role: 'reviewer', memory: false, maxSteps: 3, budgetExtensions: 0 },
       signal,
       onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
       reasoningEffort: revReasoningEffort,
     });
    const completionText = _rt(completion);
    completionTask = completion;
    const effectiveReviewState = (revResult0?.state === 'FAILED')
      ? 'FAILED'
      : completion.state;
    structuredVerdict = parseStructuredVerdict(completionText, effectiveReviewState);
    if (structuredVerdict) verdictSource = 'structured-after-completion';
   } catch (e) {
     onEvent?.({ type: 'dual-agent:verdict-completion-failed', data: { error: String(e?.message ?? e).slice(0, 120) } });
   }
 }

 let passVerdict = false;
 let isFindings = false;
 let isInconclusive = false;
 if (structuredVerdict) {
   passVerdict = structuredVerdict.verdict === 'PASS';
   isFindings = structuredVerdict.verdict === 'FINDINGS';
   isInconclusive = structuredVerdict.verdict === 'INCONCLUSIVE';
 } else {
   isInconclusive = true;
 }
 if (reviewSourceIntegrityViolation) {
   passVerdict = false;
   isFindings = false;
   isInconclusive = true;
 }
 let emptyShellPass = false;
 if (passVerdict) {
   const cls = classifyPassEvidence(structuredVerdict, revText);
   if (cls.classification === 'empty-shell') {
     emptyShellPass = true;
     passVerdict = false;
     isInconclusive = true;
   }
 }
 if (passVerdict) {
   onEvent?.({ type: 'dual-agent:pass', data: { reason: 'review-passed', source: verdictSource, revText: revText.slice(0, 200) } });
 } else if (isInconclusive) {
   onEvent?.({
     type: 'dual-agent:inconclusive',
     data: {
       reason: emptyShellPass ? 'empty-shell-pass' : (completionAttempted ? 'verdict-invalid-after-completion' : 'reviewer-inconclusive'),
       revText: revText.slice(0, 200),
     },
   });
 } else if (isFindings) {
   onEvent?.({ type: 'dual-agent:findings', data: { reason: 'review-findings', findings: structuredVerdict.findings.length, source: verdictSource, executor: remediateExecutor } });
   if (remediateExecutor === 'reviewer') {
     onEvent?.({ type: 'dual-agent:remediation-takeover', data: { executor: 'reviewer', reason: 'user-authorized-reviewer-remediation' } });
     const revRemediationGoal = buildReviewerRemediationGoal(devGoal, revText);
     devSecond = await innerDev(
       withChampion(revRemediationGoal, null, null),
       revCtx,
       {
         ...revConfig, role: 'developer', maxSteps: revConfig.maxSteps ?? 20,
         revision: true,
       },
       null,
       revReasoningEffort,
     );
     devSecond._remediationExecutor = 'reviewer';
   } else {
     devSecond = await innerDev(
       withChampion(devSecondGoal, null, champion?.devFeedback2 ?? null),
       devCtx,
       {
         ...devConfig, role: 'developer', maxSteps: devConfig.maxSteps ?? 20,
         revision: true,
       },
       devReuseSession ? (devFirst?._session ?? null) : null,
       devReasoningEffort,
     );
     devSecond._remediationExecutor = 'developer';
   }
 }

 /* ── Recheck is off by default (original design: one review round only).
    Only recheck when enableRecheck=true AND code changed after Dev correction.
    "Developer fixed it" ≠ "Reviewer confirmed the fix": finalReport states both. */
 let recheck = null;
 let fpAfterCorrection = null;
 if (devSecond && enableRecheck) {
   fpAfterCorrection = fingerprintWorkspace(devConfig?.workspace);
   const codeChangedAfterCorrection = fpBeforeReview.hash !== fpAfterCorrection.hash;
   if (codeChangedAfterCorrection) {
     onEvent?.({ type: 'dual-agent:recheck', data: { reason: 'code-changed-after-correction' } });
     const recheckSess = createSessionStore(revConfig.dataDir).create({
       workspace: revConfig.workspace, model: revConfig.model,
       createdBy: 'runDualAgent:recheck',
     });
     recheck = await runTask({
       session: recheckSess,
       goal: buildRecheckGoal(devGoal, _rt(devSecond)),
       registry: revReg,
       config: { ...revConfig, mode: 'review-only', role: 'reviewer', memory: false, budgetExtensions: 0 },
       signal,
       onEvent: (ev) => { revCtx?.onEvent?.(ev); onEvent?.(ev); },
       reasoningEffort: revReasoningEffort,
     });
     recheck._effectiveTools = revReg.list().map((t) => t.name);
   }
 }

 /* ── Did code actually change after review? (objective fact, no semantic judgment) ──
    Four cases, reported in the combined report and verdict:
      1. code-changed        : source changed after review (fix likely landed)
      2. no-change-observed  : review exists but source unchanged → review may be unaddressed
      3. no-review-report    : Reviewer produced no report → cannot judge
      4. no-baseline         : cannot fingerprint (non-file project) → mark as unknown
    This check does NOT claim "defect fixed/not fixed"; it only reports observed change. */
 const fpAfterReview = fingerprintWorkspace(devConfig?.workspace);
 const repair = (() => {
   const EMPTY = 'd41d8cd98f00b204e9800998ecf8427e';
   if (!fpAfterReview.hash || fpAfterReview.hash === EMPTY) {
     return { status: 'no-baseline', changed: null, filesBefore: fpBeforeReview.files, filesAfter: fpAfterReview.files };
   }
   const firstRoundChanged = fpStart.hash !== fpBeforeReview.hash;
   const correctionChanged = fpBeforeReview.hash !== fpAfterReview.hash;
   let status;
   if (correctionChanged) status = 'code-changed';
   else if (firstRoundChanged) status = 'first-round-only';
   else status = revText ? 'no-change-observed' : 'no-review-report';
   return {
     status,
     changed: correctionChanged,
     firstRoundChanged,
     correctionChanged,
     hashStart: fpStart.hash,
     hashBefore: fpBeforeReview.hash,
     hashAfter: fpAfterReview.hash,
     filesStart: fpStart.files,
     filesBefore: fpBeforeReview.files,
     filesAfter: fpAfterReview.files,
     truncated: fpStart.truncated || fpBeforeReview.truncated || fpAfterReview.truncated,
     reviewerReportPresent: Boolean(revText?.trim()),
   };
 })();

  const revDelta = null;

  const _diag = {
    dev: {
      model: devConfig?.model?.model ?? null,
      provider: devConfig?.model?.provider ?? null,
      contextWindow: devConfig?.contextWindow ?? null,
      maxOutputTokens: devConfig?.maxOutputTokens ?? null,
      maxSteps: devConfig?.maxSteps ?? null,
      tools: devFirst?._effectiveTools ?? [],
      toolCount: (devFirst?._effectiveTools ?? []).length,
    },
    rev: {
      model: revConfig?.model?.model ?? null,
      provider: revConfig?.model?.provider ?? null,
      contextWindow: revConfig?.contextWindow ?? null,
      maxOutputTokens: revConfig?.maxOutputTokens ?? null,
      maxSteps: revConfig?.maxSteps ?? 12,
      budgetExtensions: 0,
      tools: revResult0?._effectiveTools ?? [],
      toolCount: (revResult0?._effectiveTools ?? []).length,
    },
    repair,
    emptyShellPass,
  };
  const recheckVerdict = recheck ? parseStructuredVerdict(_rt(recheck), recheck.state) : null;
  let finalVerdict;
  if (recheck) {
    if (recheckVerdict) {
      finalVerdict = recheckVerdict.verdict === 'PASS' ? 'PASS' : recheckVerdict.verdict === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'DISPUTE';
    } else {
      finalVerdict = 'DISPUTE';
    }
  } else if (isInconclusive) {
    finalVerdict = 'INCONCLUSIVE';
  } else {
    finalVerdict = passVerdict ? 'PASS' : 'FINDINGS';
  }

  const remediationExecutor = devSecond?._remediationExecutor || 'developer';

  const finalReport = buildFinalReport(devGoal, devFirst, revResult0, devSecond, repair, recheck, finalVerdict, remediationExecutor, language);

  return {
    devFirst, revResult0, devSecond, recheck,
    verdictCompletion: completionTask,
    finalReport,
    verdict: finalVerdict,
    structuredVerdict,
    recheckVerdict,
    reviewSourceIntegrityViolation,
    revSrcHashBefore, revSrcHashAfter,
    devReuseSession,
    remediationExecutor,
    emptyShellPass,
    revDelta,
    repair,
    _buildSummary,
    _diag,
    protocol: '3.31-v6',
  };
}

function isPassReview(revText) {
  if (!revText || !revText.trim()) return false;
  const upper = revText.toUpperCase();
  if (!upper.includes('PASS')) return false;
  if (upper.includes('FINDINGS')) return false;
  return true;
}

function buildReviewerGoal(devGoal, devReport) {
  const devText = devReport || '(reviewer saw no report from dev)';
  return [
    'Original requirement:',
    devGoal,
    '\n\nDeveloper first report (investigation only):',
    devText,
    '\n\nIndependently audit the COMPLETE workspace source code against the original requirement.',
    '\n- Check semantic fit, file existence, interface contract, behavioral completeness',
    '\n- Check for syntax errors, logic gaps, cross-file dependency issues',
    '\n- Check exception handling and edge cases',
    '\n- Check test coverage of critical paths',
    '\n\nYou MAY use read_file, list_directory, search_files, and verify_syntax (node --check on a file).',
    '\nverify_syntax does not execute code. You cannot run arbitrary project scripts in this environment.',
    '\n\nOUTPUT FORMAT — your report MUST contain a human-readable section followed by a JSON verdict block:',
    '\n\nFirst, write a brief audit summary in plain text.',
    '\nIf you found issues, list each with: [F1] severity, file, line, evidence, reason, suggested fix.',
    '\nIf no issues, state clearly why the code is correct.',
    '\n\nThen, at the VERY END, output this exact JSON structure (on its own line):',
    '\n{"verdict":"PASS","findings":[],"checks":["<what you checked>"],"evidence":["<key evidence>"]}',
    '\n- verdict: "PASS" (no defects) | "FINDINGS" (defects found) | "INCONCLUSIVE" (cannot determine)',
    '\n- findings: array of {id,severity,file,line,evidence,reason,fix} — empty for PASS/INCONCLUSIVE',
    '\n- checks: array of strings describing what you verified',
    '\n- evidence: array of strings with key code snippets or test output',
    '\n\nDo NOT fabricate problems. If the code is correct, output PASS with empty findings.',
  ].join('\n');
}

function buildDevSecondGoal(devGoal, devReport, revReport) {
  return [
    'Original requirement:', devGoal,
    '\n\nYour own previous delivery (you are continuing the same work):', devReport || '(none)',
    '\n\nReviewer report on your work:', revReport || '(no report produced)',
    '\n\nYOUR TASK — process EVERY review finding with a structured response:',
    '\n\nFor EACH finding [F1, F2, ...] in the reviewer report, you MUST respond with one of:',
    '\n  ACCEPT:    You agree the finding is valid. Analyze root cause, make the minimal sufficient fix,',
    '\n                run relevant tests, and describe what you changed (file, line, before→after).',
    '\n  REJECT:    You disagree the finding is valid. Provide SPECIFIC technical evidence',
    '\n                (code snippet, execution output, or logical proof) for why it is not a real defect.',
    '\n                Do NOT reject without concrete evidence.',
    '\n  PARTIAL:   You partially agree. Explain exactly which part you fix and which you dispute, with evidence.',
    '\n\nRULES:',
    '\n- Do NOT silently ignore any finding. Every finding gets an explicit response.',
    '\n- Do NOT re-implement from scratch. Work on the existing code.',
    '\n- Do NOT rewrite unrelated code to "fix" one issue.',
    '\n- Cross-file fixes are allowed when the root cause spans multiple files.',
    '\n- Run relevant tests (execute_command) to verify your fixes before reporting.',
    '\n\nCORRECTION REPORT FORMAT (at the end of your response):',
    '\n---CORRECTION-REPORT---',
    '\nF1: ACCEPT | REJECT | PARTIAL',
    '\n  action: <what you did or why you disagree>',
    '\n  evidence: <code snippet / test output / reasoning>',
    '\n  files_changed: <list>',
    '\nF2: ...',
    '\n---END-CORRECTION-REPORT---',
    '\n\nReply DONE when finished.',
  ].join('\n');
}

function buildReviewerRemediationGoal(devGoal, revFindingsText) {
  return [
    'Original requirement:', devGoal,
    '\n\nYOUR PREVIOUS AUDIT REPORT (you are now the remediation executor for the findings you found):',
    revFindingsText || '(no findings reported)',
    '\n\nYOUR TASK — you have been AUTHORIZED by the user to directly remediate the findings you identified in your own audit.',
    '\nFor EACH finding [F1, F2, ...] in your audit report:',
    '\n  FIX:    Analyze the root cause, make the minimal sufficient fix, run relevant tests,',
    '\n          and report what you changed (file, line, before→after).',
    '\nRULES:',
    '\n- ONLY modify code related to the findings you reported. Do NOT rewrite unrelated code.',
    '\n- Do NOT re-implement from scratch. Work on the existing code.',
    '\n- Do NOT do "show-off" refactoring — fix the specific issues, nothing else.',
    '\n- Keep originally-correct code unchanged.',
    '\n- Run relevant tests to verify your fixes before reporting.',
    '\n\nREMEDIATION REPORT FORMAT (at the end of your response):',
    '\n---REMEDIATION-REPORT---',
    '\nF1: FIXED',
    '\n  action: <what you changed>',
    '\n  evidence: <code snippet / test output>',
    '\n  files_changed: <list>',
    '\nF2: ...',
    '\n---END-REMEDIATION-REPORT---',
    '\n\nNote: this report is a BUILDER VERIFICATION (you made the change). It is NOT an independent review.',
    '\nReply DONE when finished.',
  ].join('\n');
}

function buildRecheckGoal(devGoal, correctionReport) {
  return [
    'RECHECK — second review of corrected code.',
    '\nOriginal requirement:',
    devGoal,
    '\n\nDeveloper correction report:',
    correctionReport || '(no correction report)',
    '\n\nIndependently re-audit the COMPLETE workspace source code.',
    '\n- Verify that previously reported findings have been addressed.',
    '\n- Check for new issues introduced by the corrections.',
    '\n\nOUTPUT FORMAT — human-readable summary + JSON verdict block at the very end:',
    '\n{"verdict":"PASS|FINDINGS|INCONCLUSIVE","findings":[...],"checks":[...],"evidence":[...]}',
    '\n\nIf all previously reported issues are resolved and no new defects: PASS with empty findings.',
    '\nDo NOT fabricate problems.',
  ].join('\n');
}

function reportLabelZh(label) {
  const map = {
    'Developer first delivery': '开发者首次交付',
    'Developer correction': '开发者修正',
    'Reviewer remediation': '审核者整改',
    'Developer': '开发者',
    'Reviewer': '审核者',
  };
  return map[label] || label;
}

function stateTextZh(state) {
  const map = { COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', RUNNING: '执行中', WAITING: '等待中' };
  return map[String(state ?? '').toUpperCase()] || String(state ?? '');
}

function makeHarnessFactSummary(task, label, repair = null, language = 'en') {
  const zh = language === 'zh';
  const labelText = zh ? reportLabelZh(label) : label;
  if (!task) return zh ? `[${labelText}：无任务记录]` : `[${label}: no task record]`;
  const state = task.state ?? 'UNKNOWN';
  const steps = Number.isFinite(task.stepIndex) ? task.stepIndex : (task.metrics?.steps ?? '?');
  const writes = task.metrics?.writes;
  const m = task.metrics;
  const parts = zh ? [
    `[系统事实摘要 — ${labelText}；非开发者正式报告]`,
    `任务状态 = ${stateTextZh(state)}（${state}）`,
    `已执行步骤 = ${steps}`,
  ] : [
    `[HARNESS FACT SUMMARY — ${label}; NOT a Developer formal report]`,
    `task.state = ${state}`,
    `steps executed = ${steps}`,
  ];
  if (Number.isFinite(writes)) parts.push(zh ? `观察到的写入/编辑工具调用 = ${writes}` : `write/edit tool calls observed = ${writes}`);
  if (m && Number.isFinite(m.calls)) {
    parts.push(zh ? `工具调用 = ${m.calls}，失败 = ${m.failures ?? 0}` : `tool calls = ${m.calls}, failures = ${m.failures ?? 0}`);
  }
  if (repair) {
    if (zh) {
      parts.push(`审核前工作区文件数 = ${repair.filesBefore ?? '?'}，审核后 = ${repair.filesAfter ?? '?'}`);
      parts.push(`审核后观察到源码变化 = ${repair.changed === true ? '是' : repair.changed === false ? '否' : '未知'}`);
    } else {
      parts.push(`workspace files before review = ${repair.filesBefore ?? '?'}, after = ${repair.filesAfter ?? '?'}`);
      parts.push(`source change observed after review = ${repair.changed === true ? 'yes' : repair.changed === false ? 'no' : 'unknown'}`);
    }
  }
  if (zh) {
    parts.push('模型未输出正式书面报告；实现理由与设计决策未提供。');
    parts.push('不要把本摘要当作任何问题已修复的确认；验证仍需独立测试。');
  } else {
    parts.push('No formal written report was produced by the model; implementation rationale and design decisions were NOT supplied.');
    parts.push('Do NOT treat this summary as confirmation that any finding was fixed; verification requires independent tests.');
  }
  return parts.join('\n');
}

function effectiveDevReport(task, label = 'Developer first delivery', repair = null, language = 'en') {
  const formal = _rt(task);
  return formal.trim() ? formal : makeHarnessFactSummary(task, label, repair, language);
}

function buildFinalReport(devGoal, devFirst, revResult, devSecond, repair = null, recheck = null, finalVerdict = null, remediationExecutor = 'developer', language = 'en') {
  const zh = language === 'zh';
  const t = (x, label = 'Developer') => {
    if (!x) return zh ? '（无报告）' : '(no report)';
    if (typeof x === 'string') return x;
    if (typeof x.result === 'string' && x.result) return x.result;
    return x.state ? makeHarnessFactSummary(x, label, repair, language) : (zh ? '（无报告）' : '(no report)');
  };
  const repairNote = (() => {
    if (!repair) return '';
    if (zh) {
      switch (repair.status) {
        case 'code-changed':
          return `\n[观察到] 审核轮后工作区文件发生变化（${repair.filesBefore}→${repair.filesAfter} 个文件）— 变化是否确实修复问题仍需独立验证。`;
        case 'first-round-only':
          return '\n[仅首轮] 首次交付期间代码有变化，但审核轮后未观察到变化；针对修正后状态提出的审核问题不能视为已解决。';
        case 'no-change-observed':
          return '\n[未观察到变化] 本次运行未检测到源码变化。若审核者提出可操作问题，不能视为已修复；若开发者提出异议，争议等待仲裁。';
        case 'no-review-report':
          return '\n[无审核报告] 未产生审核文本，无法评估修正。';
        default:
          return '\n[未知] 工作区指纹不可用，无法评估修正。';
      }
    }
    switch (repair.status) {
      case 'code-changed':
        return '\n[observed] workspace files changed after the review round '
          + `(${repair.filesBefore}→${repair.filesAfter} files) — whether the change actually fixes the `
          + 'findings still requires independent verification.';
      case 'first-round-only':
        return '\n[first round only] code changed during the first delivery, but no change was observed '
          + 'after the review round. Reviewer findings raised against the corrected state are NOT '
          + 'confirmed as addressed.';
      case 'no-change-observed':
        return '\n[no change observed] no source change was detected during this run. If the reviewer '
          + 'raised actionable findings, they are NOT confirmed as fixed; if the developer disputes them, '
          + 'the dispute is pending arbitration.';
      case 'no-review-report':
        return '\n[no reviewer report] no audit text was produced, so no correction could be assessed.';
      default:
        return '\n[unknown] workspace fingerprint unavailable; correction cannot be assessed.';
    }
  })();
  const correctionSkipNote = (() => {
    if (devSecond) return '';
    if (zh) {
      switch (finalVerdict) {
        case 'PASS': return '（已跳过 — 审核通过）';
        case 'INCONCLUSIVE': return '（已跳过 — 审核未产生可用裁决，未启动修正轮）';
        case 'DISPUTE': return '（已跳过 — 争议等待仲裁）';
        case 'FINDINGS': return '（已跳过 — 审核发现未进入修正轮）';
        default: return '（已跳过 — 原因未知）';
      }
    }
    switch (finalVerdict) {
      case 'PASS': return '(skipped — review passed)';
      case 'INCONCLUSIVE': return '(skipped — the review produced no usable verdict, so no correction round was started)';
      case 'DISPUTE': return '(skipped — the dispute is pending arbitration)';
      case 'FINDINGS': return '(skipped — findings were not handed to a correction round)';
      default: return '(skipped — reason unknown)';
    }
  })();
  const p2Title = zh
    ? (remediationExecutor === 'reviewer'
      ? 'P2（用户授权后审核者整改 — 构建者自检，非独立审核）：'
      : 'P2（审核后开发者修正）：')
    : (remediationExecutor === 'reviewer'
      ? 'P2 (Reviewer remediation after user authorization — builder verification, NOT independent review):'
      : 'P2 (Developer correction after review):');
  const p2Content = devSecond
    ? (remediationExecutor === 'reviewer'
        ? t(devSecond, 'Reviewer remediation') + (zh
          ? '\n[整改说明] 审核者经用户授权直接修复其发现的问题。本报告属于构建者自检（同一模型修改并自检），不构成对修正产物的独立审核。'
          : '\n[remediation note] The Reviewer was user-authorized to directly fix its own findings. '
            + 'This report is a builder verification (the same model made and checked its own changes). '
            + 'It does NOT constitute an independent review of the corrected artifact.')
        : t(devSecond, 'Developer correction'))
    : correctionSkipNote;
  const verdictLines = (() => {
    const devState = String(devFirst?.state ?? 'UNKNOWN').toUpperCase();
    const devNotCompleted = devState !== 'COMPLETED';
    if (zh) {
      switch (finalVerdict) {
        case 'PASS':
          return ['PASS — 结构化裁决：审核未发现问题。'
            + (devNotCompleted
              ? `开发者执行状态为 ${devState}（见 P1）；本次交付裁决依据审核者的独立证据，而非开发者的执行状态。`
              : '代码按原样交付。')];
        case 'INCONCLUSIVE':
          return ['INCONCLUSIVE — 审核者补全格式后仍未给出有效结构化裁决，不自动通过，交由人工判断。'];
        case 'DISPUTE':
          return ['DISPUTE — 一轮修正后仍存在审核发现（或复审裁决无效），两份报告均保留供人工复核。'];
        case 'FINDINGS':
        default:
          return ['FINDINGS — 审核发现的问题已交给开发者进行一轮修正。每项问题是否解决仍需独立验证，见上方修正报告。'];
      }
    }
    switch (finalVerdict) {
      case 'PASS':
        return ['PASS — structured verdict: no findings on review. '
          + (devNotCompleted
            ? `Developer execution state was ${devState} (see P1); this delivery verdict rests on the `
              + "Reviewer's independent evidence, not on the Developer's execution status."
            : 'Code delivered as-is.')];
      case 'INCONCLUSIVE':
        return ['INCONCLUSIVE — reviewer produced no valid structured verdict after format completion. Not auto-passed; submitted for human decision.'];
      case 'DISPUTE':
        return ['DISPUTE — findings remain (or recheck verdict invalid) after one correction round. Both reports preserved for human review.'];
      case 'FINDINGS':
      default:
        return ['FINDINGS — review findings were handed to Developer for one correction round. '
          + 'Whether each finding is resolved requires independent verification; see correction report above.'];
    }
  })();
  const auditFacts = zh
    ? '\n\n[审核事实] 审核轮次：1' + (recheck ? ' + 1 次复审（显式启用）' : '（默认未启用复审，未执行第二轮审核）')
      + ' | 修正轮次：' + (devSecond ? 1 : 0)
      + ' | 修正执行者：' + (devSecond ? (remediationExecutor === 'reviewer' ? '审核者' : '开发者') : '不适用')
      + ' | 开发者执行状态：' + stateTextZh(devFirst?.state ?? 'UNKNOWN')
      + ' | 审核后观察到源码变化：' + (repair?.changed === true ? '是' : repair?.changed === false ? '否' : '未知')
    : '\n\n[audit facts] review rounds: 1' + (recheck ? ' + 1 recheck (explicitly enabled)' : ' (recheck disabled by default — no second review performed)')
      + ' | correction rounds: ' + (devSecond ? 1 : 0)
      + ' | correction executor: ' + (devSecond ? remediationExecutor : 'n/a')
      + ' | developer execution state: ' + String(devFirst?.state ?? 'UNKNOWN')
      + ' | source change observed after review: ' + (repair?.changed === true ? 'yes' : repair?.changed === false ? 'no' : 'unknown');
  return [
    (zh ? 'P1（开发者首次交付）：\n' : 'P1 (Developer first delivery):\n') + t(devFirst),
    '\n\n' + p2Title + '\n' + p2Content + repairNote,
    '\n\n' + (zh ? 'P3（审核者原始审核）：\n' : 'P3 (Reviewer original audit):\n') + t(revResult),
    ...(recheck ? ['\n\n' + (zh ? 'P4（修正后审核者复审）：\n' : 'P4 (Reviewer recheck after correction):\n') + t(recheck)] : []),
    '\n\n' + (zh ? '=== 最终裁决 ===' : '=== Final Verdict ==='),
    ...verdictLines,
    auditFacts,
  ].join('\n');
}

export function summarizeDualUsage(r) {
  const pick = (t) => {
    const u = t?.usage || {};
    const measured = u.source === 'measured' && Number(u.total_tokens) > 0;
    return {
      prompt: Number(u.prompt_tokens ?? 0),
      completion: Number(u.completion_tokens ?? 0),
      total: Number(u.total_tokens ?? 0),
      requests: Number(u.requests ?? 0),
      source: measured ? 'measured' : 'unavailable',
      status: measured ? 'measured' : (Number(u.requests) > 0 ? 'unavailable' : 'pending'),
    };
  };
  const add = (a, b) => {
    const anyMeasured = a.source === 'measured' || b.source === 'measured';
    const anyRequests = (a.requests || 0) + (b.requests || 0) > 0;
    return {
      prompt: a.prompt + b.prompt, completion: a.completion + b.completion,
      total: a.total + b.total, requests: a.requests + b.requests,
      source: anyMeasured ? 'measured' : 'unavailable',
      status: anyMeasured ? 'measured' : (anyRequests ? 'unavailable' : 'pending'),
    };
  };
  const zero = { prompt: 0, completion: 0, total: 0, requests: 0, source: 'unavailable', status: 'pending' };
  const executor = r?.remediationExecutor || 'developer';
  const devFirst = pick(r?.devFirst);
  const revAudit = pick(r?.revResult0);
  const completion = pick(r?.verdictCompletion);
  const recheck = pick(r?.recheck);
  const remediation = pick(r?.devSecond);
  const developer = add(devFirst, executor === 'developer' ? remediation : zero);
  const reviewer = add(add(add(revAudit, completion), recheck), executor === 'reviewer' ? remediation : zero);
  return { developer, reviewer, total: add(developer, reviewer) };
}

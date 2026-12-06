/**
 * 【做什么】中英文双语 UI 文案层：CLI 所有面向用户的文字都从这里取，不散落在代码里。
 * 【为什么存在】总工要求"支持中英文 UI 版本"。若文案硬编码在 CLI 各处，加语言就等于重写 CLI；
 *   集中成字典后，新增语言只是加一份表，不改任何逻辑。
 * 【如何实现】
 *   - 语言判定优先级：FEATHER_LANG 环境变量 > 配置文件 language > 系统区域自动判定 > zh
 *   - 字典是纯数据（zh / en 两份），键名扁平化，值支持 {name} 占位符插值。
 *   - 零依赖：系统语言判定用内置 Intl，不引第三方包。
 * 【与谁关联】被 cli/main.mjs 全面使用；被 runtime/appRoot 无关；不参与模型请求（模型侧文案是英文/中文工具描述，另有约定）。
 * 【不可破坏的约定】
 *   - 缺键必须回退到 zh，再回退到键名本身，绝不抛异常（UI 文案缺失不得让程序崩）。
 *   - 新增语言不得改变任何控制流；语言只影响展示。
 *   - 不得在字典里放任何密钥、本机路径或个人信息。
 */

const ZH = {
  // ── 通用
  'app.name': '北境灵羽 · Feather Agent',
  'common.yes': '是',
  'common.no': '否',
  'common.none': '-',
  'common.notConfigured': '未配置',
  'common.configured': '已配置（不显示）',
  'common.dash': '—',

  // ── 帮助
  'help.usage': '用法:',
  'help.run': '  feather run "<任务>" [--max-steps 12] [--workspace DIR] [--session ID]',
  'help.resume': '  feather resume <taskId>      续作被中断的任务（副作用未知时拒绝）',
  'help.chat': '  feather chat                 交互式多轮（同一会话内连续任务）',
  'help.sessions': '  feather sessions            列出历史会话',
  'help.log': '  feather log <sessionId> [--tail 50]   查看事件日志',
  'help.doctor': '  feather doctor              环境与模型服务诊断',
  'help.paths.title': '路径:',
  'help.paths.home': '  程序根由 FEATHER_HOME / 便携标记 / 代码位置推导；配置在 <程序根>/config/feather.json',
  'help.paths.data': '  数据在 <程序根>/data；可用 --data-dir 覆盖',
  'help.lang': '  界面语言: --lang zh|en（或 FEATHER_LANG，默认跟随系统）',
  'help.config': '配置: config/feather.json 或 FEATHER_BASE / FEATHER_MODEL / FEATHER_KEY',

  // ── 配置与错误
  'err.configParse': '配置解析失败 {path}: {msg}',
  'err.noModel': '缺少模型名。请在 config/feather.json 设置 "model"，或用 --model / FEATHER_MODEL 指定。',
  'err.configPath': '配置文件位置: {path}{suffix}',
  'err.configMissingSuffix': '（当前不存在）',
  'err.noModelHint': '提示: 先运行 feather doctor —— 它会列出你的模型服务上可用的模型名。',
  'err.noGoal': '缺少任务内容: feather run "<任务>"',
  'err.sessionNotFound': '会话不存在: {id}',
  'err.logUsage': '用法: feather log <sessionId>',
  'err.unknownCmd': '未知命令: {cmd}',
  'err.dirNotWritable': '无法创建目录 {path}: {msg}（请确认程序目录可写，或不要把灵羽放在只读位置）',
  'fatal.title': '致命错误',
  'fatal.logged': '诊断日志已写入: {path}',

  // ── 任务状态
  'state.READY': '待执行',
  'state.RUNNING': '执行中',
  'state.WAITING': '等待',
  'state.COMPLETED': '已完成',
  'state.FAILED': '失败',
  'state.CANCELLED': '已取消',
  'state.INTERRUPTED': '已中断',

  // ── 运行渲染
  'run.header': '会话={session}  模型={model}  窗口={window}  步数上限={maxSteps}',
  'run.step': '第 {n} 步',
  'run.toolCall': '调用 {name}',
  'run.toolResult': '结果 {outcome} 用时 {ms}ms',
  'run.truncated': '已截断',
  'run.retry': '重试 {n}：{code}',
  'run.noProgress': '检测到无进展：同一调用已重复 {n} 次',
  'run.contextError': '上下文错误',
  'run.modelError': '模型错误',
  'run.cancelling': '收到取消，正在停止…',
  'run.summary': '状态 {state} · 步数={steps} · 停止原因={reason}',
  'run.sessionLine': '会话: {id}',
  'run.logLine': '日志: feather log {id}',
  'run.interruptedHint': '该任务被中断，可执行 feather resume {taskId} 续作',

  // ── 交互模式
  'chat.header': '北境灵羽 {version} · 会话={session}',
  'chat.modelLine': '模型={model}  窗口={window}',
  'chat.tips': '直接输入任务；/exit 退出；/session 查看会话；/lang 切换中英文',
  'chat.prompt': '你 ›',
  'chat.sessionInfo': '会话={id}  消息数={n}',
  'chat.saved': '会话已保存: {id}',
  'chat.langSwitched': '界面语言已切换为中文',

  // ── 会话列表与日志
  'sessions.empty': '暂无会话',
  'sessions.header': '共 {n} 个会话（最新在前）',
  'log.badLines': '有 {n} 行损坏（已跳过）',
  'log.summary': '消息 {n} 条 · 最后任务状态 {state}',
  'log.recovered': '（曾为 {from}，已标记中断）',
  'log.empty': '该会话没有事件',

  // ── 诊断
  'doctor.home': '程序根: {path}  (来源: {source})',
  'doctor.config': '配置: {path}{suffix}',
  'doctor.configMissing': '（不存在，使用默认/环境变量）',
  'doctor.dataDir': '数据目录: {path}',
  'doctor.baseURL': '模型端点: {url}',
  'doctor.model': '模型: {model}',
  'doctor.apiKey': '访问密钥: {state}',
  'doctor.workspace': '任务目录: {path}',
  'doctor.window': '上下文窗口: {n}',
  'doctor.lang': '界面语言: {lang}',
  'doctor.runtime': '内置运行时: {version}',
  'doctor.modelService': '模型服务: HTTP {status} · 可用模型 {n} 个',
  'doctor.modelList': '  {list}',
  'doctor.modelNotFound': '  ⚠️ 配置的模型 "{model}" 不在服务列表中',
  'doctor.maxLen': '  max_model_len={n}',
  'doctor.modelOffline': '模型服务: 不可达 ({msg})',
  'doctor.modelOfflineHint': '  → 灵羽本体仍可正常使用：历史会话、配置、日志均不依赖模型服务。',
  'doctor.modelEmptyHint': '  提示: config/feather.json 里还没有设置 model；把它改成 "model": "{model}" 即可开始使用。',

  // ── 续作
  'resume.notFound': '找不到任务: {id}',
  'resume.needVerify': '该任务存在副作用未知的工具调用（{tool}），为防止重复执行，已拒绝自动续作。',
  'resume.needVerifyHint': '请先人工核验该工具的真实结果，再决定是否继续。',
  'resume.header': '续作任务 {taskId}（原状态 {state}，步数 {steps}）',
};

const EN = {
  'app.name': 'Northrealm Feather · Feather Agent',
  'common.yes': 'yes',
  'common.no': 'no',
  'common.none': '-',
  'common.notConfigured': 'not configured',
  'common.configured': 'configured (hidden)',
  'common.dash': '—',

  'help.usage': 'Usage:',
  'help.run': '  feather run "<task>" [--max-steps 12] [--workspace DIR] [--session ID]',
  'help.resume': '  feather resume <taskId>      Resume an interrupted task (refused if side effects are unknown)',
  'help.chat': '  feather chat                 Interactive multi-turn session',
  'help.sessions': '  feather sessions             List sessions',
  'help.log': '  feather log <sessionId> [--tail 50]   Inspect the event log',
  'help.doctor': '  feather doctor               Diagnose environment and model service',
  'help.paths.title': 'Paths:',
  'help.paths.home': '  Program home is derived from FEATHER_HOME / portable marker / code location; config at <home>/config/feather.json',
  'help.paths.data': '  Data lives in <home>/data; override with --data-dir',
  'help.lang': '  UI language: --lang zh|en (or FEATHER_LANG; defaults to system locale)',
  'help.config': 'Config: config/feather.json, or FEATHER_BASE / FEATHER_MODEL / FEATHER_KEY',

  'err.configParse': 'Failed to parse config {path}: {msg}',
  'err.noModel': 'No model name. Set "model" in config/feather.json, or pass --model / FEATHER_MODEL.',
  'err.configPath': 'Config file: {path}{suffix}',
  'err.configMissingSuffix': ' (does not exist yet)',
  'err.noModelHint': 'Hint: run feather doctor first — it lists the models your endpoint actually serves.',
  'err.noGoal': 'Missing task text: feather run "<task>"',
  'err.sessionNotFound': 'Session not found: {id}',
  'err.logUsage': 'Usage: feather log <sessionId>',
  'err.unknownCmd': 'Unknown command: {cmd}',
  'err.dirNotWritable': 'Cannot create directory {path}: {msg} (make sure the program folder is writable)',
  'fatal.title': 'FATAL',
  'fatal.logged': 'Diagnostic log written to: {path}',

  'state.READY': 'ready',
  'state.RUNNING': 'running',
  'state.WAITING': 'waiting',
  'state.COMPLETED': 'completed',
  'state.FAILED': 'failed',
  'state.CANCELLED': 'cancelled',
  'state.INTERRUPTED': 'interrupted',

  'run.header': 'session={session}  model={model}  window={window}  maxSteps={maxSteps}',
  'run.step': 'step {n}',
  'run.toolCall': 'calling {name}',
  'run.toolResult': 'result {outcome} in {ms}ms',
  'run.truncated': 'truncated',
  'run.retry': 'retry {n}: {code}',
  'run.noProgress': 'No progress: identical call repeated {n} times',
  'run.contextError': 'Context error',
  'run.modelError': 'Model error',
  'run.cancelling': 'Cancel received, stopping…',
  'run.summary': 'state {state} · steps={steps} · stop={reason}',
  'run.sessionLine': 'session: {id}',
  'run.logLine': 'log: feather log {id}',
  'run.interruptedHint': 'Task was interrupted. Resume with: feather resume {taskId}',

  'chat.header': 'Northrealm Feather {version} · session={session}',
  'chat.modelLine': 'model={model}  window={window}',
  'chat.tips': 'Type a task; /exit to quit; /session for info; /lang to switch UI language',
  'chat.prompt': 'you ›',
  'chat.sessionInfo': 'session={id}  messages={n}',
  'chat.saved': 'Session saved: {id}',
  'chat.langSwitched': 'UI language switched to English',

  'sessions.empty': 'No sessions yet',
  'sessions.header': '{n} session(s), newest first',
  'log.badLines': '{n} corrupted line(s) skipped',
  'log.summary': '{n} message(s) · last task state {state}',
  'log.recovered': ' (was {from}, now marked interrupted)',
  'log.empty': 'This session has no events',

  'doctor.home': 'Program home: {path}  (source: {source})',
  'doctor.config': 'Config: {path}{suffix}',
  'doctor.configMissing': ' (missing; using defaults/env)',
  'doctor.dataDir': 'Data dir: {path}',
  'doctor.baseURL': 'Model endpoint: {url}',
  'doctor.model': 'Model: {model}',
  'doctor.apiKey': 'API key: {state}',
  'doctor.workspace': 'Task workspace: {path}',
  'doctor.window': 'Context window: {n}',
  'doctor.lang': 'UI language: {lang}',
  'doctor.runtime': 'Bundled runtime: {version}',
  'doctor.modelService': 'Model service: HTTP {status} · {n} model(s) available',
  'doctor.modelList': '  {list}',
  'doctor.modelNotFound': '  warning: configured model "{model}" is not in the served list',
  'doctor.maxLen': '  max_model_len={n}',
  'doctor.modelOffline': 'Model service: unreachable ({msg})',
  'doctor.modelOfflineHint': '  -> Feather itself still works: sessions, config and logs do not depend on the model service.',
  'doctor.modelEmptyHint': '  hint: "model" is empty in config/feather.json; set it to "model": "{model}" to get started.',

  'resume.notFound': 'Task not found: {id}',
  'resume.needVerify': 'This task has a tool call with unknown side effects ({tool}); auto-resume is refused to avoid duplicate execution.',
  'resume.needVerifyHint': 'Verify the real outcome of that tool first, then decide whether to continue.',
  'resume.header': 'Resuming {taskId} (was {state}, step {steps})',
};

const DICT = { zh: ZH, en: EN };

/** 支持的语言 */
export const LANGS = Object.keys(DICT);

/**
 * 语言判定。
 * @param {string} [fromConfig] 配置文件里的 language（可选）
 */
export function detectLang(fromConfig) {
  const env = (process.env.FEATHER_LANG || '').trim().toLowerCase();
  if (DICT[env]) return env;

  const cfgLang = (fromConfig || '').trim().toLowerCase();
  if (DICT[cfgLang]) return cfgLang;

  try {
    const loc = (Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase();
    if (loc.startsWith('zh')) return 'zh';
    if (loc) return 'en';
  } catch {
    /* Intl 不可用 → 落回 zh */
  }
  return 'zh';
}

/**
 * 创建翻译器。
 * 【返回可调用函数】既支持 t('key') 直接调用，也保留 t.t('key') 与 t.lang 两种访问方式。
 *   这样 CLI 里可以写 t('x')，测试里可以写 i18n.t('x')，不会因为风格不同而崩。
 * @param {'zh'|'en'} lang
 */
export function createI18n(lang) {
  const table = DICT[lang] ?? ZH;
  const fallback = ZH;

  const t = (key, vars) => {
    let s = table[key];
    if (s === undefined) s = fallback[key];
    if (s === undefined) return key; // 缺键不得抛异常
    if (!vars) return s;
    return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  };

  t.lang = lang;
  t.available = LANGS;
  t.t = t; // 兼容对象式调用
  return t;
}

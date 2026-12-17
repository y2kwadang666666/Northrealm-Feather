/**
 * 【做什么】Feather GUI 前端逻辑：三栏工作台（会话导航 / 对话 / 状态面板）+
 * SSE 流式对话 + 模型状态与健康监测展示 + 模型 CRUD + 中英双语 + 深浅主题。
 * 【为什么存在】 Premium Glass UI：把 GUI 做成可长期使用的 Agent 工作台，
 * 不重写 Agent 核心，不改后端契约。
 * 【如何实现】纯原生 JavaScript，零第三方依赖。所有数据来自 /api/*
 * 右侧状态面板每 2.5s 轮询 GET /api/sessions/:id/status，只渲染后端返回的真实字段；
 * 字段为 null 时显示占位符，绝不编造数值。
 * 【与谁关联】gui/server.mjs（HTTP/SSE）、storage/session.mjs（statusOf/list）、
 * core/loop.mjs（runTask 产生的 SSE 事件）。
 * 【不可破坏的约定】
 * - 不引入任何第三方 JS 库或 CDN。
 * - 不破坏 SSE 通信、任务状态机语义、模型配置契约。
 * - API Key 永不回显明文。
 * - 状态面板不推断、不伪造任何指标。
 */

// State
let currentSessionId = null;
let sessionsLoadSeq = 0;
let sessionViewEpoch = 0;
let isRunning = false;
let lang = 'zh';
let modelStatusTimer = null;
let statusPanelTimer = null;
let currentAbort = null;
let modelsCache = [];
let previewOpen = null; // 右侧预览栏开合：null = 跟随视口默认（宽屏常驻 / 窄屏收起）

// I18N
const I18N = {
  zh: {
    newChat: '新建对话', search: '搜索会话…', settings: '设置', theme: '切换主题',
    you: '你', feather: '灵羽', tool: '工具',
    brandName: '北境灵羽', brandSub: 'FEATHER',
    send: '发送', stop: '停止',
    online: '已连接', connecting: '连接中', unavailable: '服务不可用',
    waiting: '等待恢复', configError: '配置错误', offline: '离线', noModel: '未配置模型',
    completed: '已完成', running: '执行中', waitingState: '等待模型恢复',
    taskWaiting: '模型服务暂时不可用，任务已保留，将在服务恢复后自动继续。',
    thinkingNoContent: '模型只产出了思考过程，没有正文。可重发，或换一个非思考型模型。',
    thinkingStopped: '未产出正文，任务结束状态：',
    taskRecovered: '模型服务已恢复，正在继续任务。',
    typeMsg: '输入消息…（Enter 发送，Shift+Enter 换行）',
    champOn: '最强AI 已开启：每位选手 1000 颗星',
    champOff: '已切回普通 Agent',
    champRunning: '最强AI 协作中：开发者 → 审核者 → 开发者',
    champTitle: '最强AI',
    modelSettings: '设置', activeModel: '当前模型', testConn: '测试连接',
    testing: '检测中…', close: '关闭',
    thinking: '思考过程',
    models: '模型', preferences: '偏好', language: '语言', themeLabel: '主题',
    light: '浅色', dark: '深色', maxSteps: '最大步数',
    addModel: '+ 添加模型', editModel: '编辑模型', addModelTitle: '添加模型', editModelTitle: '编辑模型',
    modelSaved: '模型已保存', modelDeleted: '模型已删除',
    confirmDelete: '确定删除此模型？',
    confirmDeleteSession: '确定删除此对话？删除后不可恢复。',
    save: '保存', cancel: '取消', delete: '删除',
    emptyTitle: '北境灵羽，我来帮你', emptySub: '输入任务开始执行。Enter 发送，Shift+Enter 换行。',
    emptyChipsLabel: '快速开始',
    emptyChipWrite: '写代码', emptyChipWritePrompt: '帮我写一个 Python 脚本，读取当前目录下所有 .txt 文件并把内容合并到一个 output.txt 中',
    emptyChipFix: '排查问题', emptyChipFixPrompt: '我的程序运行报错了，帮我检查最近的代码改动并定位问题原因',
    emptyChipExplore: '探索项目', emptyChipExplorePrompt: '帮我浏览当前项目结构，说明各模块的职责和它们之间的关系',
    emptyChipSummarize: '总结文件', emptyChipSummarizePrompt: '读取并总结 README.md 的核心内容，用三句话概括这个项目是做什么的',
 // 状态面板
    panelStatus: '状态', panelModel: '模型', panelTask: '任务', panelContext: '上下文', panelRuntime: '运行',
    stModel: '当前模型', stConn: '连接', stBase: 'Base URL', stWindow: '上下文窗口',
    afTitle: '活跃文件', afHint: '悬停展开活跃文件',
    charsUnit: '字', stepUnit: '步',
    docEmpty: '左侧工作区选择文件，内容显示在这里；对话始终留在中间。',
    pvPath: '路径', pvCopy: '复制', pvDownload: '下载', pvOpenBrowser: '浏览器打开',
    stState: '状态', stStep: '步骤', stTool: '当前工具', stDuration: '耗时', stWaiting: '等待原因', stGoal: '目标',
    stCtxUsed: '已用', stCtxBudget: '预算', stCtxMsgs: '消息数', stCtxTrim: '裁剪',
    stReq: '最近请求', stTtft: '首字延迟', stResp: '响应耗时', stTokens: 'Token', stReqs: '请求数',
    dash: '—', noData: '暂无数据', notTruncated: '否', truncated: '是',
    recent: '最近',
    appended: '已追加到当前任务（下一轮上下文立即生效）',
    appendFailed: '追加失败：任务可能已结束',
    stopping: '正在停止…',
    stopped: '已停止',
    nothingToStop: '当前没有运行中的任务',
    pausing: '正在暂停…',
    paused: '已暂停',
    resume: '继续',
    resumed: '已恢复执行',
    noPausedTask: '没有已暂停的任务',
    kindQuestion: '问题',
    kindConstraint: '约束',
    kindRedirect: '改目标',
    kindTask: '任务',
    kindCancel: '取消',
    kindPause: '暂停',
    tabChat: '对话', openFile: '打开文件', docError: '无法读取文件', docLoading: '加载中…', docReload: '重新加载', docClose: '关闭', closePreview: '收起预览栏',
    attach: '添加附件（文件/图片）',
 // ── 设置中心──
    settings: '设置',
    sc: { general: '常规', model: '模型', personal: '个性化', agent: 'Agent 工作', memory: '记忆', security: '安全', data: '数据', about: '关于' },
    general: { workspace: '当前工作区', sessRestore: '会话恢复策略', restoreAuto: '自动恢复等待中任务', restoreManual: '仅手动恢复', port: '服务端口', savePort: '保存', portHint: '改动需重启服务生效（停止后重新启动）' },
    pref: { language: '语言', langZh: '中文', langEn: 'English', theme: '主题', light: '浅色', dark: '深色', system: '跟随系统' },
    personal: { appearance: '界面外观', anim: '动画', layout: '布局偏好', sidebars: '左右栏宽度 / 展开', resetLayout: '恢复默认布局', layoutHint: '拖动栏边缘调整宽度，自动记忆；恢复默认将清除本地记忆。', instructions: '用户个性化指令' },
    persona: { ph: '例如：回答尽量简洁；优先中文；代码注释用中文', clear: '清空', note: '该指令计入上下文预算，会追加到系统提示，不覆盖安全规则。', saved: '已保存', cleared: '已清空', failed: '保存失败' },
    model: { list: '模型列表', add: '+ 添加', test: '测试连接', active: '活动模型', none: '未配置模型', configCustom: '配置模型', taskNote: '切换活动模型对新任务生效；正在执行的任务保持其原模型绑定。',
      presetDeepseek: 'DeepSeek', presetZhipu: '智谱 GLM', presetOpenai: 'OpenAI', presetAnthropic: 'Anthropic',
      presetMoonshot: '月之暗面', presetDoubao: '豆包', presetQwen: '通义千问', presetOpenrouter: 'OpenRouter',
      presetOllama: 'Ollama', presetVllm: 'vLLM', presetLlamacpp: 'llama.cpp', presetStrata: 'Strata', presetCustom: '自定义',
      hintDeepseek: '需要 DeepSeek API Key', hintZhipu: '需要智谱 API Key', hintOpenai: '需要 OpenAI API Key',
      hintAnthropic: '需要 Anthropic API Key（需 OpenAI 兼容代理）', hintMoonshot: '需要 Moonshot API Key',
      hintDoubao: '需要火山引擎 API Key', hintQwen: '需要阿里云 DashScope API Key',
      hintOpenrouter: '需要 OpenRouter API Key（可聚合多家模型）', hintOllama: '本地 Ollama，无需 Key',
      hintVllm: '本地 vLLM，无需 Key', hintLlamacpp: '本地 llama.cpp，无需 Key', hintStrata: '本地 Strata 推理服务，无需 Key，默认端口 8080（按实际部署填写）', hintCustom: '自定义 OpenAI 兼容端点' },
    agent: { maxSteps: '最大步数（默认）', maxStepsHint: '单个任务的最大工具调用步数，超出即停止。默认 20，可在 1–200 调整。', advanced: '高级（已内置稳定策略）', budget: '动态执行预算', recall: '历史结果召回', inject: '插话优先回答', builtin: '内置 · 按剩余预算自适应', advHint: '以上为经过验证的核心能力，非可关闭开关；为保持行为稳定不对外暴露。' },
    memory: { project: '项目约定', docPath: 'AGENTS.md 路径', docFound: '状态', sessions: '会话', total: '会话总数', empty: '空会话', dataDir: '存储位置', cleanEmpty: '清理空会话', cleanHint: '仅删除无消息、无附件、无任务状态的空会话；不删除真实历史。', confirmed: '已清理 {n} 个空会话', failed: '清理失败', notFound: '未找到', found: '已找到', saveDoc: '保存', docHint: '编辑项目约定后保存，Agent 每次任务会自动读取并遵循。留空则无项目约定。' },
    sec: { workspace: '工作区保护', pathGuard: '路径穿越防护', scope: '访问范围', local: '本地服务', listen: '监听', origin: 'Host / Origin 校验', enabled: '已启用', note: '仅绑定本机回环，不对外网开放；设置中心不提供放宽安全边界的开关。' },
    data: { config: '配置导入 / 导出', exportCfg: '导出配置', importCfg: '导入配置', credNote: '导出默认排除 API Key；导入前先预览与校验，合并导入优先，覆盖需确认。', session: '会话导出', exportSess: '导出当前会话', exported: '已导出', imported: '已导入', importInvalid: '导入失败：文件不合法', noSession: '当前没有活动会话' },
    about: { node: 'Node 运行时', env: '运行环境', dataDir: '数据目录', name: '北境灵羽 · NORTHREALM FEATHER' },
    me: { name: '名称', key: 'API Key', keyPh: '（可选）', ctx: '上下文窗口', maxOut: '最大输出',
          provider: '后端类型', providerOllama: 'Ollama', providerVllm: 'vLLM', providerStrata: 'Strata (llama.cpp)', providerOpenai: 'OpenAI 兼容', providerOther: '其他',
          caps: '能力声明', vision: '视觉 (Vision)', reasoning: '推理 (Reasoning)', tools: '工具 (Tools)',
          streaming: '流式 (Streaming)', reasoningEffort: '推理强度',
          effDefault: '默认（不发送）', effLow: '低 (low)', effMed: '中 (medium)', effHigh: '高 (high)', effXhigh: '极高 (xhigh)' },
    memory: { editPh: 'AGENTS.md 内容（可编辑）' },
    // 【NRF-WO-081】最强AI 竞争/裁决面板文案（中文界面全中文；角色名不再混用 Developer/Reviewer）。
    // 与 index.html 的 data-i18n / data-i18n-title 以及 app.js 动态渲染函数配套；en 词条同步存在。
    champ: {
      barTitle: '最强AI · 竞赛', modalTitle: '最强AI · 裁决',
      roleDev: '开发者', roleRev: '审核者', vs: '对阵', openPanelTitle: '点击查看裁决面板',
      remediate: '授权审核者整改',
      remediateTitle: '授权审核者直接整改：发现审核问题后，由审核者直接修复（而非交回开发者）。仅在有授权时产生额外模型调用。',
      toggleTitle: '最强AI 模式（双 Agent 竞赛）', adaptiveTitle: '自适应执行（自动决定单/双 Agent 与模型）',
      devModel: '开发者模型', revModel: '审核者模型', arbModel: '仲裁模型',
      verdictDev: '开发者正确', verdictRev: '审核者正确', verdictBoth: '双方均有问题',
      verdictInsufficient: '证据不足', verdictDispute: '暂不裁决',
      correct: '更正上一条裁决', arbitrate: '委托调度 AI 裁决',
      arbBoxTitle: '调度 AI 裁决依据', arbAdopt: '采纳并结算', arbIgnore: '不采纳（保持待裁决）',
      historyTitle: '裁决历史', historyEmpty: '暂无裁决记录', scoreTotal: '总分守恒：',
      verdictKind: {
        'dev-delivered-clean': '开发者正确', 'rev-found-defect': '审核者正确',
        'rev-false-accusation': '审核者误判', 'both-fault': '双方均有问题',
        'insufficient-evidence': '证据不足', 'dispute': '暂不裁决',
      },
      arbVerdict: { developer: '开发者正确', reviewer: '审核者正确', 'both-fault': '双方均有问题', insufficient: '证据不足' },
      source: { user: '人工', 'scheduler-ai': '调度 AI', 'objective-evidence': '客观证据' },
      corrected: '（更正 {id}）',
      investigating: '调度 AI 正在独立调查…（只读源码，不参与比赛）',
      verdictLabel: '结论：', reasonLabel: '依据：', evidenceLabel: '证据：', none: '（无）',
      nonIndependent: '⚠ 仲裁模型与参赛者物理相同（非独立裁决）',
      arbToken: '仲裁 Token：', tokStatus: { measured: '已测量', unavailable: '未测量', pending: '等待', failed: '失败', partial: '部分测量' },
      notSettled: '（未自动结算，需你确认后才改变星数）',
      noVerdict: '调度 AI 未给出有效结论，保持待裁决状态。',
      cause: '原因：', reqFailed: '裁决请求失败：',
      errNeedMaterial: '缺少裁决材料：请先执行一次最强AI 协作（刷新页面后需重新执行），再委托裁决。',
      errNoArbiterModel: '未指定仲裁模型：请在上方选择仲裁模型，并确认模型配置可用。',
      verdictFailed: '裁决失败：', verdictReqFailed: '裁决请求失败：',
      noVerdictToCorrect: '暂无可更正的裁决', noTransferNeeded: '该裁决不转移星星，无需更正',
      errorPrefix: '最强AI 错误：', failPrefix: '最强AI 失败：',
      tokDev: '开发者', tokRev: '审核者', tokTotal: '总计',
    },
  },
  en: {
    newChat: 'New Chat', search: 'Search sessions…', settings: 'Settings', theme: 'Toggle Theme',
    you: 'You', feather: 'Feather', tool: 'Tool',
    brandName: 'NORTHREALM', brandSub: 'FEATHER',
    send: 'Send', stop: 'Stop',
    online: 'Connected', connecting: 'Connecting', unavailable: 'Unavailable',
    waiting: 'Waiting', configError: 'Config Error', offline: 'Offline', noModel: 'No model',
    completed: 'Done', running: 'Running', waitingState: 'Waiting for model',
    taskWaiting: 'Model service unavailable. Task preserved, will resume automatically.',
    thinkingNoContent: 'The model produced only reasoning, no answer text. Retry, or switch to a non-thinking model.',
    thinkingStopped: 'No answer text produced. Task ended with state: ',
    taskRecovered: 'Model service recovered, resuming task.',
    typeMsg: 'Type a message… (Enter to send, Shift+Enter for newline)',
    champOn: 'AI Champion enabled: 1000 stars each',
    champOff: 'Back to normal agent',
    champRunning: 'AI Champion running: Developer → Reviewer → Developer',
    champTitle: 'AI Champion',
    modelSettings: 'Settings', activeModel: 'Active', testConn: 'Test Connection',
    testing: 'Testing…', close: 'Close',
    thinking: 'Reasoning',
    models: 'Models', preferences: 'Preferences', language: 'Language', themeLabel: 'Theme',
    light: 'Light', dark: 'Dark', maxSteps: 'Max Steps',
    addModel: '+ Add Model', editModel: 'Edit Model', addModelTitle: 'Add Model', editModelTitle: 'Edit Model',
    modelSaved: 'Model saved', modelDeleted: 'Model deleted',
    confirmDelete: 'Delete this model?',
    confirmDeleteSession: 'Delete this conversation? This cannot be undone.',
    save: 'Save', cancel: 'Cancel', delete: 'Delete',
    emptyTitle: 'Northrealm Feather, I can help', emptySub: 'Type a task to start. Enter to send, Shift+Enter for newline.',
    emptyChipsLabel: 'Quick start',
    emptyChipWrite: 'Write code', emptyChipWritePrompt: 'Write a Python script that reads all .txt files in the current directory and merges them into output.txt',
    emptyChipFix: 'Debug', emptyChipFixPrompt: 'My program is throwing an error. Check recent code changes and identify the root cause.',
    emptyChipExplore: 'Explore project', emptyChipExplorePrompt: 'Browse the current project structure and explain each module\'s responsibility and how they relate.',
    emptyChipSummarize: 'Summarize', emptyChipSummarizePrompt: 'Read and summarize the README.md in three sentences: what is this project about?',
 // Status panel
    panelStatus: 'Status', panelModel: 'Model', panelTask: 'Task', panelContext: 'Context', panelRuntime: 'Runtime',
    stModel: 'Model', stConn: 'Link', stBase: 'Base URL', stWindow: 'Window',
    afTitle: 'Active files', afHint: 'Hover to expand active files',
    charsUnit: 'chars', stepUnit: 'steps',
    docEmpty: 'Select a file in the left panel to preview it here. The conversation stays in the center.',
    pvPath: 'Path', pvCopy: 'Copy', pvDownload: 'Download', pvOpenBrowser: 'Open in browser',
    stState: 'State', stStep: 'Step', stTool: 'Tool', stDuration: 'Elapsed', stWaiting: 'Waiting on', stGoal: 'Goal',
    stCtxUsed: 'Used', stCtxBudget: 'Budget', stCtxMsgs: 'Messages', stCtxTrim: 'Trimmed',
    stReq: 'Last request', stTtft: 'TTFT', stResp: 'Response', stTokens: 'Tokens', stReqs: 'Requests',
    dash: '—', noData: 'No data', notTruncated: 'No', truncated: 'Yes',
    recent: 'Recent',
    appended: 'Appended to the running task — effective from the next context build',
    appendFailed: 'Append failed: the task may have already finished',
    stopping: 'Stopping…',
    stopped: 'Stopped',
    nothingToStop: 'No running task',
    pausing: 'Pausing…',
    paused: 'Paused',
    resume: 'Resume',
    resumed: 'Resumed',
    noPausedTask: 'No paused task',
    kindQuestion: 'Question',
    kindConstraint: 'Constraint',
    kindRedirect: 'Redirect',
    kindTask: 'Task',
    kindCancel: 'Cancel',
    kindPause: 'Pause',
    tabChat: 'Chat', openFile: 'Open File', docError: 'Cannot read file', docLoading: 'Loading…', docReload: 'Reload', docClose: 'Close', closePreview: 'Collapse preview',
    attach: 'Attach file / image',
 // ── Settings Center ──
    settings: 'Settings',
    sc: { general: 'General', model: 'Models', personal: 'Personal', agent: 'Agent', memory: 'Memory', security: 'Security', data: 'Data', about: 'About' },
    general: { workspace: 'Current workspace', sessRestore: 'Session recovery', restoreAuto: 'Auto-resume waiting tasks', restoreManual: 'Manual recovery only', port: 'Service port', savePort: 'Save', portHint: 'Takes effect after restarting the service (stop then start again).' },
    pref: { language: 'Language', langZh: '中文', langEn: 'English', theme: 'Theme', light: 'Light', dark: 'Dark', system: 'System' },
    personal: { appearance: 'Appearance', anim: 'Animation', layout: 'Layout', sidebars: 'Sidebar width / expand', resetLayout: 'Reset layout', layoutHint: 'Drag a panel edge to resize (remembered). Reset clears local memory.', instructions: 'Personal instructions' },
    persona: { ph: 'e.g. Answer concisely; prefer Chinese; code comments in Chinese', clear: 'Clear', note: 'Appended to the system prompt within the context budget; never overrides safety rules.', saved: 'Saved', cleared: 'Cleared', failed: 'Save failed' },
    model: { list: 'Models', add: '+ Add', test: 'Test connection', active: 'Active model', none: 'No models configured', configCustom: 'Configure models', taskNote: 'Switching the active model applies to new tasks; a running task keeps its bound model.',
      presetDeepseek: 'DeepSeek', presetZhipu: 'Zhipu GLM', presetOpenai: 'OpenAI', presetAnthropic: 'Anthropic',
      presetMoonshot: 'Moonshot', presetDoubao: 'Doubao', presetQwen: 'Qwen', presetOpenrouter: 'OpenRouter',
      presetOllama: 'Ollama', presetVllm: 'vLLM', presetLlamacpp: 'llama.cpp', presetStrata: 'Strata', presetCustom: 'Custom',
      hintDeepseek: 'Requires DeepSeek API key', hintZhipu: 'Requires Zhipu API key', hintOpenai: 'Requires OpenAI API key',
      hintAnthropic: 'Requires Anthropic API key (OpenAI-compatible proxy)', hintMoonshot: 'Requires Moonshot API key',
      hintDoubao: 'Requires Volcano Engine API key', hintQwen: 'Requires Aliyun DashScope API key',
      hintOpenrouter: 'Requires OpenRouter API key (aggregates multiple models)', hintOllama: 'Local Ollama, no key needed',
      hintVllm: 'Local vLLM, no key needed', hintLlamacpp: 'Local llama.cpp, no key needed', hintStrata: 'Local Strata inference server, no key needed, default port 8080', hintCustom: 'Custom OpenAI-compatible endpoint' },
    agent: { maxSteps: 'Max steps (default)', maxStepsHint: 'Max tool-call steps per task. Default 20, range 1–200.', advanced: 'Advanced (built-in stable policies)', budget: 'Dynamic execution budget', recall: 'History result recall', inject: 'Interruption priority', builtin: 'Built-in · adaptive to remaining budget', advHint: 'These are verified core capabilities, not togglable switches; kept hidden to preserve stable behavior.' },
    memory: { project: 'Project conventions', docPath: 'AGENTS.md path', docFound: 'Status', sessions: 'Sessions', total: 'Total sessions', empty: 'Empty sessions', dataDir: 'Storage location', cleanHint: 'Removes only empty sessions (no messages, attachments or task state). Real history is kept.', confirmed: 'Cleaned {n} empty sessions', failed: 'Cleanup failed', notFound: 'Not found', found: 'Found', saveDoc: 'Save', docHint: 'Edit project conventions and save. The agent reads and follows them on every task. Leave empty for none.' },
    sec: { workspace: 'Workspace protection', pathGuard: 'Path traversal guard', scope: 'Access scope', local: 'Local service', listen: 'Listening', origin: 'Host / Origin check', enabled: 'Enabled', note: 'Bound to loopback only, never exposed to the network; no switch here weakens these boundaries.' },
    data: { config: 'Config import / export', exportCfg: 'Export config', importCfg: 'Import config', credNote: 'Export excludes API keys by default. Import previews & validates first; merge preferred, overwrite requires confirmation.', session: 'Session export', exportSess: 'Export current session', exported: 'Exported', imported: 'Imported', importInvalid: 'Import failed: invalid file', noSession: 'No active session' },
    about: { node: 'Node runtime', env: 'Runtime', dataDir: 'Data directory', name: 'NORTHREALM FEATHER' },
    me: { name: 'Name', key: 'API Key', keyPh: '(optional)', ctx: 'Context Window', maxOut: 'Max Output',
          provider: 'Provider', providerOllama: 'Ollama', providerVllm: 'vLLM', providerStrata: 'Strata (llama.cpp)', providerOpenai: 'OpenAI-compatible', providerOther: 'Other',
          caps: 'Capabilities', vision: 'Vision', reasoning: 'Reasoning', tools: 'Tools',
          streaming: 'Streaming', reasoningEffort: 'Reasoning Effort',
          effDefault: 'Default (not sent)', effLow: 'Low', effMed: 'Medium', effHigh: 'High', effXhigh: 'X-High' },
    memory: { editPh: 'AGENTS.md content (editable)' },
    // 【NRF-WO-081】AI Champion UI strings (English UI fully English), mirrors the zh.champ keys.
    champ: {
      barTitle: 'AI Champion', modalTitle: 'AI Champion · Verdict',
      roleDev: 'Developer', roleRev: 'Reviewer', vs: 'vs', openPanelTitle: 'Open verdict panel',
      remediate: 'Authorize reviewer remediation',
      remediateTitle: 'Authorize the Reviewer to fix issues directly instead of handing them back to the Developer. Extra model calls happen only when authorized.',
      toggleTitle: 'AI Champion mode (dual-agent contest)', adaptiveTitle: 'Adaptive execution (auto single/dual agent and models)',
      devModel: 'Developer model', revModel: 'Reviewer model', arbModel: 'Arbiter model',
      verdictDev: 'Developer is correct', verdictRev: 'Reviewer is correct', verdictBoth: 'Both at fault',
      verdictInsufficient: 'Insufficient evidence', verdictDispute: 'No verdict yet',
      correct: 'Correct last verdict', arbitrate: 'Ask arbiter AI for verdict',
      arbBoxTitle: 'Arbiter AI verdict basis', arbAdopt: 'Adopt and settle', arbIgnore: 'Reject (keep pending)',
      historyTitle: 'Verdict history', historyEmpty: 'No verdicts yet', scoreTotal: 'Total conserved: ',
      verdictKind: {
        'dev-delivered-clean': 'Developer correct', 'rev-found-defect': 'Reviewer correct',
        'rev-false-accusation': 'Reviewer false accusation', 'both-fault': 'Both at fault',
        'insufficient-evidence': 'Insufficient evidence', 'dispute': 'No verdict',
      },
      arbVerdict: { developer: 'Developer correct', reviewer: 'Reviewer correct', 'both-fault': 'Both at fault', insufficient: 'Insufficient evidence' },
      source: { user: 'User', 'scheduler-ai': 'Arbiter AI', 'objective-evidence': 'Objective evidence' },
      corrected: '(corrects {id})',
      investigating: 'Arbiter AI is investigating independently… (read-only source, outside the contest)',
      verdictLabel: 'Verdict: ', reasonLabel: 'Reason: ', evidenceLabel: 'Evidence: ', none: '(none)',
      nonIndependent: '⚠ Arbiter model is physically identical to a participant (not independent)',
      arbToken: 'Arbiter tokens: ', tokStatus: { measured: 'measured', unavailable: 'unavailable', pending: 'pending', failed: 'failed', partial: 'partial' },
      notSettled: '(Not settled automatically; stars change only after you confirm)',
      noVerdict: 'Arbiter AI returned no valid verdict; keeping pending state.',
      cause: 'Cause: ', reqFailed: 'Arbitration request failed: ',
      errNeedMaterial: 'Missing verdict material: run an AI Champion task first (after a page refresh, run it again), then request arbitration.',
      errNoArbiterModel: 'No arbiter model selected: choose one above and make sure the model config is usable.',
      verdictFailed: 'Verdict failed: ', verdictReqFailed: 'Verdict request failed: ',
      noVerdictToCorrect: 'No verdict to correct', noTransferNeeded: 'This verdict does not transfer stars; no correction needed',
      errorPrefix: 'AI Champion error: ', failPrefix: 'AI Champion failed: ',
      tokDev: 'Developer', tokRev: 'Reviewer', tokTotal: 'Total',
    },
  },
};

// DOM
const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
// ── 聊天区滚动跟随 ──
// 【做什么】输出/工具事件只在用户本来就位于底部附近时自动跟随；用户向上翻看历史时
// 不抢滚动位置，流式文本与实时状态条不会把视口强行锁回底部。
// 【如何实现】记录 chatAutoFollow（距底部 ≤ 64px 为跟随），滚动事件更新；
// 用户发送新消息/切换会话时恢复跟随。
let chatAutoFollow = true;
function isChatNearBottom() {
  return chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight <= 64;
}
function scrollChatToBottom(force = false) {
  if (!force && !chatAutoFollow) return;
  chatAutoFollow = true;
  chatMessages.scrollTop = chatMessages.scrollHeight;
}
function bindChatScrollFollow() {
  chatMessages.addEventListener('scroll', () => {
    chatAutoFollow = isChatNearBottom();
  }, { passive: true });
}
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const btnPause = $('#btn-pause');
const btnResume = $('#btn-resume'); // 【NRF-WO-071 P05】恢复按钮（此前无 UI 控件，resumeTask 无触发点）
const modelBadge = $('#model-badge');
const connStatus = $('#conn-status');
const connStatusMain = $('#conn-status-main');
const taskStatus = $('#task-status');
const emptyState = $('#empty-state');
const sessionTitle = $('#session-title');
const modelIndicator = $('#model-indicator');
const modelIndicatorText = $('#model-indicator-text');
const modelPickerDropdown = $('#model-picker-dropdown');
const previewPanel = $('#preview-panel');
const statusBar = $('#status-bar');
const statusPopover = $('#status-popover');

// i18n
// 支持点路径 key（如 'sc.general' / 'pref.theme'）；缺失回退 zh 再回退 key 本身
function t(key) {
  const dict = I18N[lang] || {};
  const lookup = (d) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), d);
  return lookup(dict) ?? lookup(I18N.zh) ?? key;
}

/** 设置连接状态（结构为 .led + .conn-text，不能直接覆盖 textContent，否则 LED 被删除） */
function setConnState(el, text, cls) {
  if (!el) return;
  el.className = 'conn-status ' + (cls || '');
  const txt = el.querySelector('.conn-text') || el;
  txt.textContent = text;
}

function applyI18n() {
  $('#btn-new-session-label').textContent = t('newChat');
  $('#session-search').placeholder = t('search');
  $('#btn-settings').title = t('settings');
  $('#btn-theme').title = t('theme');
  btnSend.title = t('send');
  btnStop.title = t('stop');
  chatInput.placeholder = t('typeMsg');
  // 设置中心标题（ 由 #model-settings-title 改为 #sc-nav-title）
  const scTitle = $('#sc-nav-title'); if (scTitle) scTitle.textContent = t('settings');
  const amLabel = $('#active-model-label'); if (amLabel) amLabel.textContent = t('activeModel');
  const tConn = $('#btn-test-conn'); if (tConn) tConn.textContent = t('testConn');
  // #btn-close-settings 现在是图标按钮（无 textContent），不再设文案
  $('#model-edit-title').textContent = lang === 'zh' ? t('addModelTitle') : t('addModelTitle');
  $('#btn-add-model').textContent = t('addModel');
  $('#pref-lang-label').textContent = t('language');
  $('#pref-theme-label').textContent = t('themeLabel');
  $('#pref-steps-label').textContent = t('maxSteps');
  $('#btn-save-model').textContent = t('save');
  $('#btn-cancel-model').textContent = t('cancel');
 // 品牌名（中文=北境灵羽，英文=NORTHREALM FEATHER）
  const bn = $('#brand-name'); if (bn) bn.textContent = t('brandName');
  const bs = $('#brand-sub'); if (bs) bs.textContent = t('brandSub');
 // 设置中心：翻译所有 [data-i18n] 文本与 [data-i18n-ph] 占位符
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const v = t(el.dataset.i18n);
    if (typeof v === 'string') el.textContent = v;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    const v = t(el.dataset.i18nPh);
    if (typeof v === 'string') el.placeholder = v;
  });
  // 【NRF-WO-081】title 提示也按语言翻译（最强AI 模块的 data-i18n-title）
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const v = t(el.dataset.i18nTitle);
    if (typeof v === 'string') el.title = v;
  });
 // 状态面板标签
  const panelLabelMap = {
    '.panel-title': 'panelStatus',
    '#st-model': null, // 值区域，不设标签
  };
  const pt = document.querySelector('.panel-title');
  if (pt) pt.textContent = t('panelStatus');
  document.querySelector('#session-group-label') && ($('#session-group-label').textContent = t('recent'));
 // 状态卡标题与行标签（按出现顺序对应）
  const cardTitles = [t('panelModel'), t('panelTask'), t('panelContext'), t('panelRuntime')];
  document.querySelectorAll('.status-card-title').forEach((el, i) => {
    if (cardTitles[i]) el.textContent = cardTitles[i];
  });
  const rowLabels = [
    ['#st-model', 'stModel'], ['#st-conn', 'stConn'], ['#st-base', 'stBase'], ['#st-window', 'stWindow'],
    ['#st-task-state', 'stState'], ['#st-step', 'stStep'], ['#st-tool', 'stTool'],
    ['#st-duration', 'stDuration'], ['#st-waiting', 'stWaiting'],
    ['#st-ctx-used', 'stCtxUsed'], ['#st-ctx-budget', 'stCtxBudget'],
    ['#st-ctx-msgs', 'stCtxMsgs'], ['#st-ctx-trim', 'stCtxTrim'],
    ['#st-req', 'stReq'], ['#st-ttft', 'stTtft'], ['#st-resp', 'stResp'],
    ['#st-tokens', 'stTokens'], ['#st-reqs', 'stReqs'],
  ];
  for (const [sel, key] of rowLabels) {
    const row = document.querySelector(sel)?.closest('.stat-row');
    const k = row?.querySelector('.stat-k');
    if (k) k.textContent = t(key);
  }
  const goalK = document.querySelector('.stat-goal .stat-k');
  if (goalK) goalK.textContent = t('stGoal');
 // Empty state
  const et = $('#empty-state .empty-title');
  const es = $('#empty-state .empty-sub');
  if (et) et.textContent = t('emptyTitle');
  if (es) es.textContent = t('emptySub');
 // 重新渲染 chip 按钮（语言切换时 chip 文案必须跟随更新）
  const chipWrap = $('#empty-state .empty-chips');
  if (chipWrap) {
    chipWrap.innerHTML = '';
    for (const key of ['emptyChipWrite', 'emptyChipFix', 'emptyChipExplore', 'emptyChipSummarize']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'empty-chip';
      b.textContent = t(key);
      b.dataset.prompt = key === 'emptyChipWrite' ? t('emptyChipWritePrompt')
        : key === 'emptyChipFix' ? t('emptyChipFixPrompt')
        : key === 'emptyChipExplore' ? t('emptyChipExplorePrompt')
        : t('emptyChipSummarizePrompt');
      b.onclick = () => {
        chatInput.value = b.dataset.prompt;
        chatInput.focus();
        chatInput.dispatchEvent(new Event('input', { bubbles: true }));
      };
      chipWrap.appendChild(b);
    }
  }
 // 会话标题（语言切换时同步更新）
  if (sessionTitle) sessionTitle.textContent = t('newChat');
 // 模型徽章与指示器（语言切换时重新翻译"未配置模型"等状态文案）
  if (modelBadge && !modelBadge.dataset.activeModel) modelBadge.textContent = t('noModel');
  if (modelIndicatorText && !modelIndicatorText.dataset.activeModel) modelIndicatorText.textContent = '—';
  if (modelIndicator) modelIndicator.title = '';
 // 分界线把手标题
  const handleBtn = $('#btn-toggle-panel');
  if (handleBtn) handleBtn.title = t('closePreview');
 // 文档工具栏刷新按钮标题
  const btnRefresh = $('#btn-doc-refresh');
  if (btnRefresh) btnRefresh.title = t('docReload');
 // 附件按钮（已启用：文件选择 + 拖放 + 粘贴）
  const btnAttach = $('#btn-attach');
  if (btnAttach) {
    btnAttach.title = t('attach');
    btnAttach.disabled = false;
    btnAttach.style.opacity = '';
    btnAttach.style.cursor = '';
    btnAttach.onclick = () => fileInput.click();
  }
 // 最强AI：动态文案（状态条 / 裁决面板 / 已展示的仲裁依据）随语言切换重渲染（NRF-WO-081）
  if (typeof renderChampionBar === 'function') renderChampionBar();
  if (typeof renderChampModal === 'function') renderChampModal();
  const champArbBox = document.getElementById('champ-arbiter-box');
  if (champArbBox && !champArbBox.hidden && typeof renderArbitrationBody === 'function') {
    renderArbitrationBody(lastArbitration || null);
  }
 // Re-render sessions with i18n
  loadSessions();
}

// Init
async function init() {
 // Restore theme from URL param (debug/verification) or localStorage
  const urlTheme = new URLSearchParams(location.search).get('theme');
  const savedTheme = urlTheme || localStorage.getItem('feather-theme') || 'light';
  document.documentElement.dataset.theme = savedTheme;
  $('#pref-theme').value = savedTheme === 'dark' ? 'dark' : 'light';

 // 面板默认开合按视口决定（宽屏展开 / 窄屏收起）
  initPanelDefault();
 // 窄屏默认把侧栏收成抽屉
  initSidebarDefault();
 // 恢复上次拖拽的边栏宽度并挂载拖拽分隔带
  initResizeHandles();

 // Apply i18n to static markup BEFORE first paint of dynamic content
  applyI18n();
  updateSendState(); // 初始无内容 → 发送按钮禁用

  await loadConfig();
  await loadSessions();
  setupEvents();
  initModelPicker();
  initModelPresets();
  initDocViewToggle(); // HTML 源码/预览切换
  initChampion();      // 最强AI：状态条 + 裁决面板 + 模式开关
  setupDropZone(); // 附件拖放 + 粘贴
  updateModelStatus();
  modelStatusTimer = setInterval(updateModelStatus, 15000);

 // Create first session, or restore one from `?session=<id>` (shareable link / verification),
 // otherwise fall back to the session opened last time so a reload keeps the conversation.
  const urlSession = new URLSearchParams(location.search).get('session');
  if (urlSession) {
    await selectSession(urlSession);
    await loadSessions();
  } else {
    let last = null;
    try { last = localStorage.getItem('feather-last-session'); } catch (_) { /* 隐私模式忽略 */ }
    const restored = last ? await selectSession(last) : false;
    if (!restored) await newSession();
    else await loadSessions();
  }

 // Verification helper: `?open=settings` opens the settings drawer.
 // Used by automated visual checks (headless screenshots cannot click).
 // Has no effect on normal usage.
  if (new URLSearchParams(location.search).get('open') === 'settings') {
    openSettings();
    // Verification helper: ?sc=<cat> 打开设置中心并切到指定分类（headless 截图验收）
    const scCat = new URLSearchParams(location.search).get('sc');
    if (scCat && ['general','model','personal','agent','memory','security','data','about'].includes(scCat)) {
      setTimeout(() => setScCat(scCat), 150);
    }
  }
 // Verification helper: `?panel=open` forces the preview panel open (narrow viewports).
  if (new URLSearchParams(location.search).get('panel') === 'open') {
    previewOpen = true;
  }
 // Verification helper: `?file=<path>` opens a file in the workspace tab (headless screenshots).
  const urlFile = new URLSearchParams(location.search).get('file');
  if (urlFile) {
    openFileTab(urlFile);
  }

 // 状态面板轮询
  applyPanelState();
  startStatusPolling();
}

/**
 * 右侧预览栏展开/收起。
 * 默认收起（宽度 0，不占聊天区宽度）；打开文件或用户手动展开后 previewOpen = true。
 * 窄屏展开时以 .expanded 挤压布局；宽屏展开时使用 --preview-w 正常并排。
 * 用户手动开合后 previewOpen 覆盖默认值。
 */
function applyPanelState() {
  if (!previewPanel) return;
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  const open = previewOpen === true;
  previewPanel.classList.remove('collapsed', 'expanded');
  if (open) {
    if (narrow) previewPanel.classList.add('expanded');
  } else {
    previewPanel.classList.add('collapsed');
  }
  // 箭头指向"当前可执行动作"：右栏可见时朝左（可收起），收起时朝右（可展开）
  const btn = $('#btn-toggle-panel');
  if (btn) btn.style.transform = open ? '' : 'rotate(180deg)';
}

/**
 * 状态详情浮层开合。
 * 【做什么】点击底部状态条时向上浮出四张详情卡；Esc 或再次点击收起。
 * 【为什么存在】详情是低频信息，不该常驻占宽度；但必须随时可查。
 * 【如何实现】切换 .hidden；展开时刷新一次快照（避免看到过期数字）。
 */
function setStatusPopover(open) {
  if (!statusPopover) return;
  statusPopover.classList.toggle('hidden', !open);
  const btn = $('#btn-status-expand');
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) refreshStatusPanel();
}

function toggleStatusPopover() {
  if (!statusPopover) return;
  setStatusPopover(statusPopover.classList.contains('hidden'));
}

function togglePanel() {
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  const isOpen = narrow
    ? previewPanel.classList.contains('expanded')
    : !previewPanel.classList.contains('collapsed');
  previewOpen = !isOpen;
  applyPanelState();
}

/** 预览栏默认开合由视口决定，previewOpen 保持 null（未手动干预） */
function initPanelDefault() {
  previewOpen = null;
}

/**
 * 窄屏（≤900px）默认把侧栏收成抽屉，让对话占据主视野。
 * 宽屏侧栏常驻，不受影响。
 * 【修复】此前仅在 init 判断一次视口：窄窗口加载/被缩放后把窗口拉宽或最大化，侧栏仍保持收起，
 * 需刷新页面才恢复（表现为"左面对话条自动不显示，刷新后又有了"）。现在记录用户手动折叠
 * 意图（sidebarUserCollapsed：null=按视口自动，true=用户手动收起，false=用户手动展开），
 * 视口变化时由 applyResponsiveSidebar() 按规则恢复/收起，不覆盖用户的手动选择。
 */
let sidebarUserCollapsed = null;
function initSidebarDefault() {
  const sb = $('#sidebar');
  if (!sb) return;
  sidebarUserCollapsed = null;
  const narrow = window.matchMedia('(max-width: 900px)').matches;
  sb.classList.toggle('collapsed', narrow);
  syncSidebarState();
}

/** 视口变化时按规则同步侧栏：窄屏自动收成抽屉（用户手动展开除外）；宽屏恢复显示（用户手动收起除外） */
function applyResponsiveSidebar() {
  const sb = $('#sidebar');
  if (!sb) return;
  const narrow = window.matchMedia('(max-width: 900px)').matches;
  if (narrow) {
    if (sidebarUserCollapsed !== false && !sb.classList.contains('collapsed')) sb.classList.add('collapsed');
  } else if (sidebarUserCollapsed !== true && sb.classList.contains('collapsed')) {
    sb.classList.remove('collapsed');
  }
  syncSidebarState();
}

/** 窄屏切换侧栏抽屉 */
/** 侧栏收起状态同步：收起后宽度归零，展开入口由顶栏 #btn-menu 提供 */
function syncSidebarState() {
  const sb = $('#sidebar');
  if (!sb) return;
  document.body.classList.toggle('sidebar-collapsed', sb.classList.contains('collapsed'));
}

function toggleSidebarDrawer() {
  const sb = $('#sidebar');
  if (!sb) return;
  sb.classList.toggle('collapsed');
  sidebarUserCollapsed = sb.classList.contains('collapsed');
  syncSidebarState();
}

/* ═══════════════════════════════════════════════════════════════════════
   拖拽调整边栏宽度
   【做什么】左右两条分隔带支持鼠标左右拖动，实时改 --sidebar-w / --preview-w，
             拖完写入 localStorage，下次打开沿用上次宽度。
   【为什么存在】272/340 的固定宽在宽屏偏窄，拖拽是最直接放大的方式。
   【如何实现】mousedown 记录起点 X 与当前宽度 → mousemove 按横向位移算新宽
             并夹到 min/max（侧栏 200–460，预览 240–640）→ mouseup 落盘。
             拖动期间 body.resizing 关掉 transition 并锁滚动，保证跟手不抖动。
   【与谁关联】style.css .divider-handle / body.resizing；变量 --sidebar-w / --preview-w。
   ═══════════════════════════════════════════════════════════════════════ */
const RESIZE_LIMITS = { sidebar: [200, 460], preview: [240, 640] };

function clampW(v, [lo, hi]) { return Math.max(lo, Math.min(hi, v)); }

/** 并排状态下预览栏允许的最大宽度：把中栏压到约 180px；继续向左拖到左缘进入全屏预览。 */
function previewInlineMaxWidth() {
  const root = document.documentElement;
  const sidebarW = parseFloat(getComputedStyle(root).getPropertyValue('--sidebar-w')) || 0;
  return Math.max(RESIZE_LIMITS.preview[1], window.innerWidth - sidebarW - 180);
}

function persistWidth(key, px) {
  try { localStorage.setItem(key, String(Math.round(px))); } catch (_) {}
}

/** 读取上次保存的宽度；无值则用 CSS 默认变量。返回像素数。 */
function readSavedWidth(key, fallbackPx) {
  try {
    const v = parseInt(localStorage.getItem(key), 10);
    return Number.isFinite(v) && v > 0 ? v : fallbackPx;
  } catch (_) { return fallbackPx; }
}

function initResizeHandles() {
  const left = $('#divider-left');
  const right = $('#divider-right');
  if (!left && !right) return;

  function startDrag(handle, side) {
    const onDown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const root = document.documentElement;
      const curVar = side === 'sidebar' ? '--sidebar-w' : '--preview-w';
      const [lo, hi] = RESIZE_LIMITS[side];
      // 起点宽度：读当前实际计算宽度（含上一次拖拽值）
      const cur = parseFloat(getComputedStyle(root).getPropertyValue(curVar)) || 0;
      const startW = cur || (side === 'sidebar' ? 272 : 340);

      document.body.classList.add('resizing');
      handle.classList.add('dragging');
      let maximizedByDrag = false;

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        // 右栏预览：向左拖变宽；可超过原 640px 上限；拖到窗口左缘或接近全宽时
        // 直接进入应用内全屏预览（与最大化按钮/ESC 恢复同一状态），不把全屏宽度写入记忆。
        if (side === 'preview') {
          const raw = startW - dx;
          const fullTrigger = ev.clientX <= 24 || raw >= window.innerWidth - 80;
          if (fullTrigger) {
            if (!maximizedByDrag) {
              maximizedByDrag = true;
              setPreviewMaximized(true);
            }
            return;
          }
          if (maximizedByDrag) {
            maximizedByDrag = false;
            setPreviewMaximized(false);
          }
          const next = clampW(raw, [lo, previewInlineMaxWidth()]);
          root.style.setProperty(curVar, next + 'px');
          return;
        }
        // 左栏：分隔带在左缘，往右拖 = 变宽
        const next = clampW(startW + dx, [lo, hi]);
        root.style.setProperty(curVar, next + 'px');
      };
      const onUp = () => {
        document.body.classList.remove('resizing');
        handle.classList.remove('dragging');
        if (!(side === 'preview' && maximizedByDrag)) {
          const finalPx = parseFloat(root.style.getPropertyValue(curVar)) || startW;
          const limit = side === 'preview' ? [lo, previewInlineMaxWidth()] : [lo, hi];
          persistWidth(side === 'sidebar' ? 'feather-sidebar-w' : 'feather-preview-w', clampW(finalPx, limit));
        }
        maximizedByDrag = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onUp); // 窗口失焦兜底，避免拖到窗口外卡住
    };
    handle.addEventListener('mousedown', onDown);
  }

  // 恢复上次保存的宽度（仅在宽屏，避免窄屏强制拉宽）
  const applySaved = () => {
    if (window.matchMedia('(max-width: 1400px)').matches) return;
    const root = document.documentElement;
    const sw = readSavedWidth('feather-sidebar-w', null);
    if (sw) root.style.setProperty('--sidebar-w', clampW(sw, RESIZE_LIMITS.sidebar) + 'px');
    const pw = readSavedWidth('feather-preview-w', null);
    if (pw) root.style.setProperty('--preview-w', clampW(pw, [RESIZE_LIMITS.preview[0], previewInlineMaxWidth()]) + 'px');
  };
  applySaved();

  startDrag(left, 'sidebar');
  startDrag(right, 'preview');
  // 双击右侧分隔带可切换预览最大化/恢复（与按钮、ESC 同一状态）。
  if (right) right.addEventListener('dblclick', () => setPreviewMaximized(!previewMaximized));
}

// Config
async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    modelsCache = data.models || [];
    modelBadge.textContent = data.activeModel || t('noModel');
    modelBadge.dataset.activeModel = data.activeModel || '';
    const fm = $('#footer-model');
    if (fm) fm.textContent = data.activeModel || '';
    modelIndicatorText.textContent = data.activeModel || '—';
    modelIndicatorText.dataset.activeModel = data.activeModel || '';
    modelIndicator.title = data.activeModel || '';
    renderModelList(data);
    $('#pref-steps').value = data.maxSteps || 20;
    // 语言：以配置为准（zh / en）。此前 lang 硬编码为 'zh' 且 applyI18n 早于
    // loadConfig 执行，导致"在设置里改了语言、刷新后仍显示中文"。
    if (data.language === 'zh' || data.language === 'en') {
      if (lang !== data.language) {
        lang = data.language;
        document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
        const btnLang = $('#btn-lang');
        if (btnLang) btnLang.textContent = lang === 'zh' ? 'EN' : '中';
        applyI18n();
      }
    }
    $('#pref-lang').value = lang;
    if ($('#pref-port')) $('#pref-port').value = data.port || 3000;
 // 状态面板：模型名与上下文窗口（窗口来自配置，非推测）
    setStat('#st-model', data.activeModel || null);
    setBarText('#sb-model', data.activeModel || null);
    setStat('#st-window',
      typeof data.contextWindow === 'number' ? `${fmtTokens(data.contextWindow)} tok` : null);
 // 能力标识（来自配置字段，不靠模型名猜测）
    renderCapabilityBadges(data);
    // 模型配置可能被设置中心增删改后重新加载；同步最强AI模型选项与当前有效模型。
    if (champEl('champion-bar')) {
      const devResolved = resolveChampionModelId('dev');
      const revResolved = resolveChampionModelId('rev');
      champion.devModel = devResolved;
      champion.revModel = revResolved;
      if (champion.arbModel && !configuredModelIds().includes(champion.arbModel)) champion.arbModel = '';
      renderChampModels();
      renderChampionBar();
    }
    // 配置保存/导入/切换后立即刷新连接状态，避免等到下一次 15s 轮询才亮灯。
    updateModelStatus();
  } catch (e) {
    console.error('loadConfig:', e);
  }
}

/**
 * 能力徽章：仅展示配置里显式声明为真的能力（vision / reasoning / tools / streaming），
 * 不根据模型名称推断——符合"不能通过模型名称推测能力"的约束。
 */
function renderCapabilityBadges(data) {
  const box = $('#capability-badges');
  if (!box) return;
  const active = (data.models || []).find((m) => m.name === data.activeModel);
  if (!active) { box.innerHTML = ''; return; }
  const caps = [];
  if (active.capabilities?.tools !== false) caps.push('TOOLS');
  if (active.capabilities?.streaming !== false) caps.push('STREAM');
  if (active.capabilities?.vision === true) caps.push('VISION');
  if (active.capabilities?.reasoning === true) caps.push('REASON');
  box.innerHTML = caps.slice(0, 3).map((c) => `<span class="cap-badge">${esc(c)}</span>`).join('');
}

function renderModelList(data) {
  const select = $('#select-model');
  select.innerHTML = '';
  (data.models || []).forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `${m.name} (${m.modelId || m.baseURL || ''})`;
    opt.selected = m.name === data.activeModel;
    select.appendChild(opt);
  });
  renderModelCards(data);
  renderModelPicker(data);
}

// 输入框旁的模型切换下拉（点击 model-indicator 弹出）
// 模型切换下拉：只显示模型名字 + 选中勾 + 配置入口（精简）
function renderModelPicker(data) {
  if (!modelPickerDropdown) return;
  modelPickerDropdown.innerHTML = '';
  const models = data.models || [];
  const active = data.activeModel;

  // 模型为空：提示
  if (!models.length) {
    const empty = document.createElement('div');
    empty.className = 'mp-empty';
    empty.textContent = t('model.none');
    modelPickerDropdown.appendChild(empty);
  }

  // 纯名字列表
  models.forEach((m) => {
    const item = document.createElement('div');
    item.className = 'mp-item' + (m.name === active ? ' mp-active' : '');
    item.innerHTML = `<span class="mp-name">${esc(m.name)}</span>${m.name === active ? '<span class="mp-check">✓</span>' : ''}`;
    item.onclick = async () => {
      modelPickerDropdown.hidden = true;
      try {
        const r = await fetch('/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activeModel: m.name }),
        });
        if (r.ok) {
          modelIndicatorText.textContent = m.name;
          modelIndicator.title = m.name;
          renderModelPicker(data); // 刷新勾
          const cards = document.querySelectorAll('.model-card');
          cards.forEach((c) => c.classList.toggle('active', c.dataset.name === m.name));
        }
      } catch (e) { console.error('switchModel:', e); }
    };
    modelPickerDropdown.appendChild(item);
  });

  // 配置入口（保留：方便去添加/管理模型）
  const cfg = document.createElement('div');
  cfg.className = 'mp-config';
  cfg.innerHTML = '⚙ ' + t('model.configCustom');
  cfg.onclick = () => {
    modelPickerDropdown.hidden = true;
    openSettings('model');
  };
  modelPickerDropdown.appendChild(cfg);
}

// 预设模板：点击自动填充模型编辑表单
// name/hint 使用 i18n key（'model.presetXxx' / 'model.hintXxx'），运行时通过 t 解析为当前语言
const MODEL_PRESETS = {
  deepseek:   { nameKey: 'model.presetDeepseek',   baseURL: 'https://api.deepseek.com/v1', modelId: 'deepseek-chat', hintKey: 'model.hintDeepseek' },
  zhipu:      { nameKey: 'model.presetZhipu',      baseURL: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-4-flash', hintKey: 'model.hintZhipu' },
  openai:     { nameKey: 'model.presetOpenai',     baseURL: 'https://api.openai.com/v1', modelId: 'gpt-4o-mini', hintKey: 'model.hintOpenai' },
  anthropic:  { nameKey: 'model.presetAnthropic',  baseURL: 'https://api.anthropic.com/v1', modelId: 'claude-sonnet-4-20250514', hintKey: 'model.hintAnthropic' },
  moonshot:   { nameKey: 'model.presetMoonshot',   baseURL: 'https://api.moonshot.cn/v1', modelId: 'moonshot-v1-8k', hintKey: 'model.hintMoonshot' },
  doubao:     { nameKey: 'model.presetDoubao',     baseURL: 'https://ark.cn-beijing.volces.com/api/v3', modelId: 'doubao-lite-4k', hintKey: 'model.hintDoubao' },
  qwen:       { nameKey: 'model.presetQwen',       baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen-plus', hintKey: 'model.hintQwen' },
  openrouter: { nameKey: 'model.presetOpenrouter', baseURL: 'https://openrouter.ai/api/v1', modelId: 'meta-llama/llama-3.1-8b-instruct', hintKey: 'model.hintOpenrouter' },
  ollama:     { nameKey: 'model.presetOllama',     baseURL: 'http://127.0.0.1:11434/v1', modelId: 'qwen3.5:9b', provider: 'ollama', hintKey: 'model.hintOllama' },
  vllm:       { nameKey: 'model.presetVllm',       baseURL: 'http://127.0.0.1:8085/v1', modelId: '', provider: 'vllm', hintKey: 'model.hintVllm' },
  llamacpp:   { nameKey: 'model.presetLlamacpp',   baseURL: 'http://127.0.0.1:8080/v1', modelId: '', hintKey: 'model.hintLlamacpp' },
  // 【NRF-WO-080】Strata 本地推理服务预设：与 provider 下拉的 strata 对齐，
  // 默认本机 8080（与 llama.cpp 同一默认端口，按实际部署修改）。
  strata:     { nameKey: 'model.presetStrata',     baseURL: 'http://127.0.0.1:8080/v1', modelId: '', provider: 'strata', hintKey: 'model.hintStrata' },
  custom:     { nameKey: 'model.presetCustom',     baseURL: '', modelId: '', hintKey: 'model.hintCustom' },
};

function initModelPresets() {
  const container = $('#model-presets');
  if (!container) return;
  container.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.preset;
      const p = MODEL_PRESETS[key];
      if (!p) return;
      // 打开编辑弹窗并预填（name/hint 经 t 解析为当前语言）
      openModelEdit(-1);
      setTimeout(() => {
        // 【NRF-WO-080 P01 修复】原代码引用 #me-name/#me-base/#me-modelId/#me-key/#me-hint，
        // 这些 ID 在 index.html 中不存在（实际控件是 #model-edit-*）→ 点击任何预设都不会填充
        // 且不报错（静默失效）。改用真实控件 ID，并按模板可选设置 provider。
        const n = $('#model-edit-name'); if (n && p.nameKey) n.value = t(p.nameKey);
        const b = $('#model-edit-base'); if (b && p.baseURL) b.value = p.baseURL;
        const mid = $('#model-edit-modelid'); if (mid && p.modelId) mid.value = p.modelId;
        const key2 = $('#model-edit-key'); if (key2) key2.value = '';
        const prov = $('#model-edit-provider'); if (prov && p.provider) prov.value = p.provider;
        if (p.hintKey) {
          const hint = $('#me-hint');
          if (hint) hint.textContent = t(p.hintKey);
        }
      }, 100);
    };
  });
}

// 绑定模型切换器点击
function initModelPicker() {
  if (!modelIndicator || !modelPickerDropdown) return;
  modelIndicator.onclick = (e) => {
    e.stopPropagation();
    const wasHidden = modelPickerDropdown.hidden;
    modelPickerDropdown.hidden = !wasHidden;
    if (wasHidden) {
      // 只渲染内容；定位完全由 CSS 负责（absolute 锚定按钮行上方，向上弹出）。
      // 不再在 JS 计算坐标：input-wrap 的 backdrop-filter 会创建包含块，使 fixed 定位失效。
      renderModelPicker(featherConfig);
    }
  };
  // 点击其他区域关闭
  document.addEventListener('click', (e) => {
    if (!modelPickerDropdown.contains(e.target) && e.target !== modelIndicator) {
      modelPickerDropdown.hidden = true;
    }
  });
}

function renderModelCards(data) {
  const list = $('#model-list');
  list.innerHTML = '';
  (data.models || []).forEach((m, idx) => {
    const card = document.createElement('div');
    card.className = 'model-card' + (m.name === data.activeModel ? ' active' : '');
    card.innerHTML = `
      <div class="model-card-info">
        <div class="model-card-name">${esc(m.name)}</div>
        <div class="model-card-meta">${esc(m.baseURL || '')} · ${esc(m.modelId || '')}</div>
      </div>
      <div class="model-card-actions">
        <button class="icon-btn btn-edit-model" data-idx="${idx}" title="Edit">&#9998;</button>
        <button class="icon-btn btn-del-model" data-idx="${idx}" title="Delete">&times;</button>
      </div>`;
    list.appendChild(card);
  });
 // Wire up edit/delete
  list.querySelectorAll('.btn-edit-model').forEach((btn) => {
    btn.onclick = () => openModelEdit(parseInt(btn.dataset.idx));
  });
  list.querySelectorAll('.btn-del-model').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm(t('confirmDelete'))) return;
      const idx = parseInt(btn.dataset.idx);
      const name = modelsCache[idx]?.name;
      if (name) {
        await fetch('/api/config/delete-model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        loadConfig();
      }
    };
  });
}

// Sessions
async function loadSessions() {
  // 列表可能被搜索、新建、删除并发触发；只允许最后一次请求落地，避免迟到旧响应覆盖新状态。
  const seq = ++sessionsLoadSeq;
  const search = ($('#session-search')?.value || '').toLowerCase();
  try {
    const r = await fetch('/api/sessions');
    if (!r.ok) throw new Error('load sessions failed: ' + r.status);
    const data = await r.json();
    if (seq !== sessionsLoadSeq) return;
    // 先构建完整列表再替换 DOM：即使某条会话渲染时抛错，也不会留下半截空白侧栏。
    const frag = document.createDocumentFragment();
    (data.sessions || []).forEach((s) => {
 // 优先用后端提供的第一条用户消息标题（有辨识度）。
 // 无标题时不要把时间同时当作标题和副标题（会重复显示两遍时间）。
      const time = formatSessionLabel(s);
      const title = s.title || time;
      const meta = s.title ? time : '';
      if (search && !title.toLowerCase().includes(search) && !(s.id || '').includes(search)) return;
      const div = document.createElement('div');
      div.className = 'session-item' + (s.id === currentSessionId ? ' active' : '');
      div.dataset.id = s.id;
      div.innerHTML = `
        <span class="session-text">
          <span class="session-title">${esc(title)}</span>
          ${meta ? `<span class="session-meta">${esc(meta)}</span>` : ''}
        </span>
        <button class="session-del" title="${esc(t('delete'))}">&times;</button>`;
      div.onclick = (e) => {
        if (e.target.classList.contains('session-del')) {
          e.stopPropagation();
          deleteSession(s.id);
        } else {
          selectSession(s.id);
        }
      };
      frag.appendChild(div);
    });
    if (seq !== sessionsLoadSeq) return;
    sessionList.replaceChildren(frag);
  } catch (e) {
    if (seq === sessionsLoadSeq) console.error('loadSessions:', e);
  }
}

// 会话 id 形如 20261207-0447-xbxke1 → 显示为 "12-07 04:47"
function formatSessionLabel(s) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(s.id || '');
  if (m) {
    const [, , mo, d, hh, mm] = m;
    return `${mo}-${d} ${hh}:${mm}`;
  }
  return s.id?.slice(0, 12) || 'new';
}

async function newSession() {
  try {
    const r = await fetch('/api/sessions', { method: 'POST' });
    if (!r.ok) throw new Error('create session failed: ' + r.status);
    const data = await r.json();
    if (!data?.id) throw new Error('create session response missing id');
    // 新建对话必须展示完整历史：清掉上一次搜索过滤，否则新会话标题不匹配时侧栏会看似“消失”。
    const searchInput = $('#session-search');
    if (searchInput) searchInput.value = '';
    currentSessionId = data.id;
    sessionViewEpoch += 1;
    chatAutoFollow = true;
    clearSessionPreviewState();
    chatMessages.innerHTML = '';
    showEmptyState(true);
    sessionTitle.textContent = t('newChat');
    highlightSession(data.id);
    rememberSession(data.id);
    // 【修复】新建对话是空会话：清掉上一会话遗留的任务状态，并立即刷新状态条（否则空状态页面
    // 仍显示上一会话的「已完成 / 1/20 步 / 请求 1 / 5,058 tok」统计）。
    setTaskStatus('', '');
    stopLiveStatus();
    refreshStatusPanel();
    await loadSessions();
    chatInput.focus();
  } catch (e) {
    console.error('newSession:', e);
  }
}

// 记住最近打开的会话，刷新页面后回到原处（历史仍由后端提供）。
function rememberSession(id) {
  try { localStorage.setItem('feather-last-session', id); } catch (_) { /* 隐私模式忽略 */ }
}

async function selectSession(id) {
  const view = ++sessionViewEpoch;
  currentSessionId = id;
  chatAutoFollow = true;
  clearSessionPreviewState();
  chatMessages.innerHTML = '';
  showEmptyState(true);
  highlightSession(id);
  sessionTitle.textContent = formatSessionLabel({ id });
  try {
    const r = await fetch('/api/sessions/' + id);
    if (view !== sessionViewEpoch) return false;
    if (!r.ok) return false;
    const data = await r.json();
    if (view !== sessionViewEpoch) return false;
    showEmptyState(data.messages.length === 0);
    // 【NRF-WO-115 P08】历史恢复：把连续 tool 消息重建为默认折叠组，
    // assistant 联合报告重建为 dual-report 富结构。两者都只是一层展示重建，
    // 不改落盘数据；用 sessionViewEpoch 守卫，切换会话后旧数据不继续写入 DOM。
    let pendingTools = [];
    const flushTools = () => {
      if (!pendingTools.length) return;
      if (view === sessionViewEpoch) chatMessages.appendChild(buildRestoredToolGroup(pendingTools));
      pendingTools = [];
    };
    for (const m of data.messages) {
      if (view !== sessionViewEpoch) return false;
      if (m.role === 'tool') {
        pendingTools.push(m);
        continue;
      }
      flushTools();
      const div = addMessage(m.role, m.content, m.intent);
      // 联合报告富结构重建：用渲染后的文本判断（已含中文翻译），普通回复原样保留。
      if (m.role === 'assistant' && div) {
        const contentEl = div.querySelector('.content');
        if (contentEl && isDualReportText(contentEl.textContent)) {
          renderRestoredDualReport(contentEl, contentEl.textContent);
        }
      }
    }
    flushTools();
    if (data.lastTask) {
      const s = data.lastTask.state;
      if (s === 'RUNNING') setTaskStatus(t('running'), 'running');
      else if (s === 'WAITING') setTaskStatus(t('waitingState'), 'waiting');
      else if (s === 'COMPLETED') setTaskStatus(t('completed'), 'done');
    }
    rememberSession(id);
 // 切换会话后立即刷新状态面板（不等 2.5s 轮询）
    refreshStatusPanel();
    return true;
  } catch (e) {
    if (view === sessionViewEpoch) console.error('loadHistory:', e);
    return false;
  }
}

async function deleteSession(id) {
  if (!confirm(t('confirmDeleteSession'))) return;
  try {
    const r = await fetch('/api/sessions/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!r.ok) {
      // 【修复】此前忽略响应状态：磁盘未删时列表不变、用户只感觉“点了没反应”。
      let errCode = 'HTTP ' + r.status;
      try { const j = await r.json(); if (j?.error) errCode = j.error; } catch (_) { /* ignore */ }
      const msg = errCode === 'task running'
        ? (lang === 'zh' ? '该会话有任务正在运行，请先停止任务再删除。' : 'This session has a running task. Cancel it before deleting.')
        : (lang === 'zh' ? `删除会话失败：${errCode}` : `Failed to delete session: ${errCode}`);
      addSystemMessage('⚠ ' + msg);
      return;
    }
    if (currentSessionId === id) {
      currentSessionId = null;
      sessionViewEpoch += 1;
      chatAutoFollow = true;
      clearSessionPreviewState();
      chatMessages.innerHTML = '';
      showEmptyState(true);
      // 与 newSession() 一致：当前会话被删后不残留标题/任务状态/统计。
      sessionTitle.textContent = t('newChat');
      setTaskStatus('', '');
      stopLiveStatus();
      refreshStatusPanel();
      try { localStorage.removeItem('feather-last-session'); } catch (_) { /* ignore */ }
    }
    await loadSessions();
  } catch (e) {
    console.error('deleteSession:', e);
  }
}

function highlightSession(id) {
  sessionList.querySelectorAll('.session-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.id === id);
  });
}

function showEmptyState(show) {
 // P1 修复：chatMessages.innerHTML = '' 会把 #empty-state 一起删除，
 // 导致 emptyState 引用脱离 DOM，后续 show 无效（页面中间空白）。
 // 改为每次按需重建，保证元素始终存在。
  let el = $('#empty-state');
  if (!el) {
    el = document.createElement('div');
    el.className = 'empty-state';
    el.id = 'empty-state';
    el.innerHTML = `
      <div class="empty-mark">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/>
          <line x1="16" y1="8" x2="2" y2="22"/>
          <line x1="17.5" y1="15" x2="9" y2="15"/>
        </svg>
      </div>
      <div class="empty-title">${esc(t('emptyTitle'))}</div>
      <div class="empty-sub">${esc(t('emptySub'))}</div>
      <div class="empty-chips" role="group" aria-label="${esc(t('emptyChipsLabel'))}"></div>`;
    // 场景 chip：点击直接填入示例任务，引导用户从"不知道写什么"起步
    const chipWrap = el.querySelector('.empty-chips');
    for (const key of ['emptyChipWrite', 'emptyChipFix', 'emptyChipExplore', 'emptyChipSummarize']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'empty-chip';
      b.textContent = t(key);
      b.dataset.prompt = t(key).includes('代码') ? t('emptyChipWritePrompt')
        : key === 'emptyChipFix' ? t('emptyChipFixPrompt')
        : key === 'emptyChipExplore' ? t('emptyChipExplorePrompt')
        : t('emptyChipSummarizePrompt');
      b.onclick = () => {
        chatInput.value = b.dataset.prompt;
        chatInput.focus();
        chatInput.dispatchEvent(new Event('input', { bubbles: true }));
      };
      chipWrap.appendChild(b);
    }
    chatMessages.appendChild(el);
  }
  el.style.display = show ? 'flex' : 'none';
}

// Model Status
// conn-status 结构改为 .led + .conn-text，统一走 setConnState
// 写状态，避免旧的 textContent 赋值把 LED 节点一并删掉。
function updateModelStatus() {
  fetch('/api/model-status')
    .then((r) => r.json())
    .then((data) => {
      const state = data.state;
      let text, cls;
      switch (state) {
        case 'AVAILABLE': text = t('online'); cls = 'online'; break;
        case 'CHECKING': text = t('connecting'); cls = 'connecting'; break;
        case 'UNAVAILABLE': text = t('unavailable'); cls = 'offline'; break;
        case 'DEGRADED': text = t('unavailable'); cls = 'warn'; break;
        case 'CONFIG_ERROR': text = t('configError'); cls = 'error'; break;
        case 'UNCONFIGURED': text = t('noModel'); cls = 'offline'; break;
        default: text = state; cls = 'offline';
      }
      setConnState(connStatus, text, cls);
      setConnState(connStatusMain, text, cls);
      modelStateSnapshot = data;
      refreshStatusLed(lastTaskForLed);
      // 新建监测器刚启动时为 CHECKING，探测完成后状态会变；短间隔补查，避免 15s 内灯不亮。
      if (updateModelStatus._retry) { clearTimeout(updateModelStatus._retry); updateModelStatus._retry = null; }
      if (state === 'CHECKING') updateModelStatus._retry = setTimeout(updateModelStatus, 800);
 // 状态面板的模型区（连接 + Base URL）
      const stConn = $('#st-conn');
      if (stConn) {
        stConn.textContent = text;
        stConn.className = 'stat-v ' + (cls === 'online' ? 'ok' : cls === 'warn' ? 'warn' : 'bad');
      }
      const stBase = $('#st-base');
      if (stBase) stBase.textContent = data.baseURL || t('dash');
    })
    .catch(() => {
      setConnState(connStatus, t('offline'), 'offline');
      setConnState(connStatusMain, t('offline'), 'offline');
      const stConn = $('#st-conn');
      if (stConn) {
        stConn.textContent = t('offline');
        stConn.className = 'stat-v bad';
      }
    });
}

let modelStateSnapshot = null;
let lastTaskForLed = null;

/**
 * 底部模型灯：任务运行态优先；无任务时反映真实模型连接状态（已连接=绿、不可用/未配置=红）。
 * 必须由状态轮询与模型状态刷新共同调用，避免 1s 轮询把模型灯重置成无颜色。
 */
function refreshStatusLed(task = null) {
  lastTaskForLed = task;
  const led = $('#sb-led');
  if (!led) return;
  let cls = '';
  if (task?.state === 'RUNNING') cls = 'ok';
  else if (task?.state === 'WAITING') cls = 'warn';
  else if (task?.state === 'FAILED' || task?.state === 'CANCELLED') cls = 'bad';
  else {
    const st = modelStateSnapshot?.state;
    if (st === 'AVAILABLE') cls = 'ok';
    else if (st === 'DEGRADED') cls = 'warn';
    else if (st === 'UNAVAILABLE' || st === 'CONFIG_ERROR' || st === 'UNCONFIGURED') cls = 'bad';
  }
  led.className = 'sb-led' + (cls ? ' ' + cls : '');
}

// ══════════════════════════════════════════════════════════════════════
// Status Panel
// 【规则】所有数值来自 GET /api/sessions/:id/status；
// 字段为 null 一律渲染 "—"，绝不推算、绝不编造。
// ══════════════════════════════════════════════════════════════════════
const DASH = '—';

/** 毫秒 → 人类可读（<1s 显示 ms，否则 s） */
function fmtMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

/** 整数千分位 */
function fmtNum(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  return n.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
}

/** Token 数：>10000 用 k 缩写 */
function fmtTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  if (n < 10000) return fmtNum(n);
  return `${(n / 1000).toFixed(1)}k`;
}

/** 绝对时刻的相对表述 */
function fmtAgo(iso) {
  if (!iso) return DASH;
  const t0 = Date.parse(iso);
  if (!Number.isFinite(t0)) return DASH;
  const diff = Date.now() - t0;
  if (diff < 0) return DASH;
  if (diff < 5000) return lang === 'zh' ? '刚刚' : 'just now';
  if (diff < 60000) return `${Math.floor(diff / 1000)}s ${lang === 'zh' ? '前' : 'ago'}`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ${lang === 'zh' ? '前' : 'ago'}`;
  return new Date(t0).toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US',
    { hour: '2-digit', minute: '2-digit' });
}

function setStat(id, value, kind) {
  const el = $(id);
  if (!el) return;
  el.textContent = value == null || value === '' ? DASH : String(value);
  el.className = 'stat-v' + (kind ? ' ' + kind : '');
}

/** 状态条文本写入（保留元素自身 className，不覆盖为 stat-v） */
function setBarText(sel, value) {
  const el = $(sel);
  if (!el) return;
  el.textContent = value == null || value === '' ? DASH : String(value);
}

function setBar(id, ratio) {
  const el = $(id);
  if (!el) return;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) {
    el.style.width = '0%';
    return;
  }
  const pct = Math.max(0, Math.min(100, ratio * 100));
  el.style.width = pct.toFixed(1) + '%';
  el.classList.remove('warn', 'bad');
  if (pct >= 85) el.classList.add('bad');
  else if (pct >= 60) el.classList.add('warn');
}

async function refreshStatusPanel() {
  if (!currentSessionId) return;
  try {
    const r = await fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/status`);
    if (!r.ok) return;
    renderStatusPanel(await r.json());
    // 【R1 P08】刷新文件变更面板
    refreshChangePanel();
  } catch { /* 网络抖动不打断 UI */ }
}

/**
 * 【R1 P08】文件变更面板：显示当前会话的任务文件变更列表 + 撤销按钮。
 * 在 status 面板刷新时同步更新。
 */
async function refreshChangePanel() {
  if (!currentSessionId) return;
  const panel = $('#change-panel');
  if (!panel) return;
  try {
    const r = await fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/changes`);
    if (!r.ok) { panel.innerHTML = ''; return; }
    const data = await r.json();
    if (data.status === 'no_snapshot') {
      panel.innerHTML = `<div class="change-empty">${lang === 'zh' ? '暂无文件变更' : 'No file changes'}</div>`;
      return;
    }
    if (data.status === 'multiple_tasks') {
      let html = '<div class="change-list">';
      for (const t of data.tasks) {
        html += `<div class="change-task">
          <div class="change-task-header"><span class="change-task-id">${esc(t.taskId)}</span>
            <span class="change-task-count">${t.total} files (${t.reverted} reverted)</span></div>
          <div class="change-files">`;
        for (const f of t.files) {
          const mark = f.reverted ? '↩' : (f.type === 'deleted' ? '✗' : f.type === 'create' ? '+' : 'M');
          const cls = f.reverted ? 'change-reverted' : (f.type === 'deleted' ? 'change-deleted' : f.type === 'create' ? 'change-created' : 'change-modified');
          html += `<div class="change-file ${cls}">
            <span class="change-mark">${mark}</span>
            <span class="change-path">${esc(f.path)}</span>
            ${!f.reverted ? `<button class="change-revert-btn" data-task="${esc(t.taskId)}" data-file="${esc(f.path)}">${lang === 'zh' ? '撤销' : 'Revert'}</button>` : ''}
          </div>`;
        }
        html += `</div>
          <button class="change-revert-all-btn" data-task="${esc(t.taskId)}">${lang === 'zh' ? '撤销全部' : 'Revert All'}</button>
        </div>`;
      }
      html += '</div>';
      panel.innerHTML = html;
    } else {
      let html = '<div class="change-list"><div class="change-files">';
      for (const f of data.files) {
        const mark = f.reverted ? '↩' : (f.type === 'deleted' ? '✗' : f.type === 'create' ? '+' : 'M');
        const cls = f.reverted ? 'change-reverted' : (f.type === 'deleted' ? 'change-deleted' : f.type === 'create' ? 'change-created' : 'change-modified');
        html += `<div class="change-file ${cls}">
          <span class="change-mark">${mark}</span>
          <span class="change-path">${esc(f.path)}</span>
          ${!f.reverted ? `<button class="change-revert-btn" data-file="${esc(f.path)}">${lang === 'zh' ? '撤销' : 'Revert'}</button>` : ''}
        </div>`;
      }
      html += `</div><button class="change-revert-all-btn">${lang === 'zh' ? '撤销全部' : 'Revert All'}</button></div>`;
      panel.innerHTML = html;
    }
    // 绑定撤销按钮
    panel.querySelectorAll('.change-revert-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const taskId = btn.dataset.task;
        const file = btn.dataset.file;
        if (!confirm(lang === 'zh' ? `确认撤销 ${file}？` : `Confirm revert ${file}?`)) return;
        try {
          const body = { file };
          if (taskId) body.taskId = taskId;
          const r = await fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/revert`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          const result = await r.json();
          if (r.ok) {
            addSystemMessage(lang === 'zh' ? `✓ ${result.message || '已撤销'}` : `✓ ${result.message || 'Reverted'}`);
          } else {
            addSystemMessage(`✗ ${result.message || result.error || 'Revert failed'}`);
          }
          refreshChangePanel();
        } catch (e) { addSystemMessage('✗ ' + e.message); }
      });
    });
    panel.querySelectorAll('.change-revert-all-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const taskId = btn.dataset.task;
        if (!confirm(lang === 'zh' ? '确认撤销所有文件变更？' : 'Confirm revert all file changes?')) return;
        try {
          const body = {};
          if (taskId) body.taskId = taskId;
          const r = await fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/revert`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          const result = await r.json();
          if (r.ok) {
            addSystemMessage(`${lang === 'zh' ? '✓ 已撤销' : '✓ Reverted'}: ${result.restored} ${lang === 'zh' ? '恢复' : 'restored'}, ${result.conflicts} conflicts, ${result.failed} failed`);
          } else {
            addSystemMessage(`✗ ${result.error || 'Revert failed'}`);
          }
          refreshChangePanel();
        } catch (e) { addSystemMessage('✗ ' + e.message); }
      });
    });
  } catch { /* 网络抖动不打断 UI */ }
}

function renderStatusPanel(s) {
 // 更新时刻
  const upd = $('#panel-updated');
  if (upd) upd.textContent = s.updatedAt ? fmtAgo(s.updatedAt) : '';

 // 模型区（模型名与窗口来自 config，由 loadConfig 写入；这里只补窗口）
 // st-model / st-window 的静态值在 loadConfig 里设置

  // 任务区
  const task = s.task;
  // 状态枚举内部保持英文协议值，中文界面显示中文名称。
  const stateLabel = (st) => (lang === 'zh'
    ? ({ RUNNING: '运行中', WAITING: '等待中', COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消' }[st] || st)
    : st);
  setStat('#st-task-state', stateLabel(task?.state ?? null),
    task?.state === 'COMPLETED' ? 'ok'
      : task?.state === 'FAILED' ? 'bad'
      : task?.state === 'WAITING' ? 'warn'
      : task?.state === 'RUNNING' ? '' : 'muted');

  const stepIdx = task?.stepIndex;
  const stepBudget = s.stepBudget;
  setStat('#st-step',
    (typeof stepIdx === 'number' && typeof stepBudget === 'number')
      ? `${stepIdx} / ${stepBudget}` : null);
  setBar('#st-progress',
    (typeof stepIdx === 'number' && stepBudget > 0) ? stepIdx / stepBudget : null);

  setStat('#st-tool', task?.currentTool ?? null, 'mono');
  setStat('#st-duration',
    typeof task?.durationMs === 'number' ? fmtMs(task.durationMs) : null);

  const waitingRow = $('#row-waiting');
  if (waitingRow) {
    const waiting = Boolean(task?.waitingReason);
    waitingRow.hidden = !waiting;
    if (waiting) setStat('#st-waiting', task.waitingReason, 'warn');
  }

  const goalEl = $('#st-goal');
  if (goalEl) goalEl.textContent = task?.goal || (lang === 'zh' ? '暂无任务' : 'No task');

 // 上下文区
  const ctx = s.context;
  const used = ctx?.estimatedTokens;
  const windowSize = ctx?.budget?.window;
  setStat('#st-ctx-used',
    typeof used === 'number' ? `${fmtTokens(used)} tok` : null);
  setBar('#st-ctx-bar',
    (typeof used === 'number' && typeof windowSize === 'number' && windowSize > 0)
      ? used / windowSize : null);
  setStat('#st-ctx-budget',
    typeof windowSize === 'number' ? `${fmtTokens(windowSize)} tok` : null);
  setStat('#st-ctx-msgs',
    typeof ctx?.messageCount === 'number' ? fmtNum(ctx.messageCount) : null);
  setStat('#st-ctx-trim',
    ctx?.trimmed === true ? t('truncated')
      : ctx?.trimmed === false ? t('notTruncated') : null,
    ctx?.trimmed === true ? 'warn' : ctx?.trimmed === false ? 'ok' : 'muted');

 // 运行时区
  const rt = s.runtime;
  setStat('#st-req', rt?.lastRequestAt ? fmtAgo(rt.lastRequestAt) : null);
  setStat('#st-ttft', typeof rt?.ttftMs === 'number' ? fmtMs(rt.ttftMs) : null);
  setStat('#st-resp', typeof rt?.lastDurationMs === 'number' ? fmtMs(rt.lastDurationMs) : null);
  setStat('#st-tokens', typeof rt?.totalTokens === 'number' ? fmtTokens(rt.totalTokens) : null);
  setStat('#st-reqs', typeof rt?.requests === 'number' ? fmtNum(rt.requests) : null);

 // 底部状态条（与详情浮层同源，压缩成一行）
  renderStatusBar(s);
}

/**
 * 底部状态条渲染。
 * 【做什么】把同一份 status 快照压成一行：KV 占用（含量条）、步骤、耗时、累计 token、状态灯。
 * 【为什么存在】原右栏 300px 承担这些数字；右栏改为内容预览后，这些关键数字仍需常驻可见，
 * 但不该再占用可观的宽度。
 * 【如何实现】数据源与详情浮层完全相同（GET /api/sessions/:id/status 快照），
 * 缺失一律 "—"，不推算不伪造（沿用详情面板同一约束）。
 */
function renderStatusBar(s) {
  // 双 Agent 运行中：当前会话 status 快照没有它的任务事件，保持 SSE 实时统计，
  // 避免每秒轮询把底部数字清空；结束后 stopDualLive 再恢复普通快照。
  if (dualLive && dualLive.viewEpoch === sessionViewEpoch) {
    renderDualStatusBar();
    return;
  }
  const task = s.task;
  const ctx = s.context;
  const rt = s.runtime;

  const used = ctx?.estimatedTokens;
  const windowSize = ctx?.budget?.window;
  const hasCtx = typeof used === 'number' && typeof windowSize === 'number';

  const stepIdx = task?.stepIndex;
  const stepBudget = s.stepBudget;
  const hasStep = typeof stepIdx === 'number' && typeof stepBudget === 'number';
  const running = task?.state === 'RUNNING' || task?.state === 'WAITING';
  const liveDur = typeof task?.durationMs === 'number'
    ? task.durationMs
    : (running && task?.startedAt ? Date.now() - Date.parse(task.startedAt) : null);
  const hasDur = Number.isFinite(liveDur) && liveDur >= 0;
  const hasTok = typeof rt?.totalTokens === 'number';
  const hasTool = typeof task?.toolCalls === 'number' && typeof task?.toolCompleted === 'number';
  const reqCount = typeof rt?.requests === 'number' ? rt.requests : null;

  setBarText('#sb-kv', hasCtx ? `${fmtTokens(used)} / ${fmtTokens(windowSize)}` : null);
  setBar('#sb-kvbar', hasCtx && windowSize > 0 ? used / windowSize : null);
  setBarText('#sb-step', hasStep ? `${stepIdx} / ${stepBudget} ${t('stepUnit')}` : null);
  setBarText('#sb-tool-calls', hasTool
    ? `${lang === 'zh' ? '工具' : 'tools'} ${task.toolCompleted}/${task.toolCalls}${task.toolFailures ? ` · ${lang === 'zh' ? '失败' : 'fail'} ${task.toolFailures}` : ''}${reqCount != null ? ` · ${lang === 'zh' ? '请求' : 'req'} ${reqCount}` : ''}`
    : null);
  setBarText('#sb-dur', hasDur ? fmtMs(liveDur) : null);
  setBarText('#sb-token', hasTok ? `${fmtTokens(rt.totalTokens)} tok` : null);

 // 无数据的分组整组隐藏（含分隔符），避免一排 "—" 看起来像坏了
  const showGroup = (id, show) => { const g = $(id); if (g) g.hidden = !show; };
  showGroup('#grp-kv', hasCtx);
  showGroup('#grp-step', hasStep);
  showGroup('#grp-tool', hasTool);
  showGroup('#grp-dur', hasDur);
  showGroup('#grp-token', hasTok);

 // 状态灯：优先反映任务状态，无任务时由模型连接状态决定
  refreshStatusLed(task);
}

function startStatusPolling() {
  if (statusPanelTimer) clearInterval(statusPanelTimer);
  refreshStatusPanel();
 // 1s 轮询：只读快照，服务端有 mtime 缓存；关键 SSE 事件还会立即触发刷新。
  statusPanelTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshStatusPanel();
  }, 1000);
}

// ══════════════════════════════════════════════════════════════════════
// 文件工作区
// 【做什么】中央工作区标签页：对话 + 多文件 Markdown 阅读器。
// 【为什么存在】Agent 执行任务时，用户需要直接打开/阅读/检查 Agent 正在处理的文件。
// 【如何实现】纯前端标签管理 + 原生 Markdown 渲染（零第三方依赖）。
// 文件内容从 GET /api/file 获取（经 workspace 守卫），不缓存、每次重新读取。
// 【与谁关联】gui/server.mjs（/api/file, /api/directory）、index.html（tab-bar, doc-view）。
// 【不可破坏的约定】
// - 切换文件不丢失对话状态（对话视图保持 DOM 不动）。
// - Markdown 中的原始 HTML 不执行（全部转义后重建结构）。
// - 文件路径必须经后端 workspace 守卫，前端不拼接绝对路径。
// ══════════════════════════════════════════════════════════════════════

/** @type {Map<string, {name: string, path: string}>} 已打开的文件标签 */
const chatView = $('#chat-view');
const docContent = $('#doc-content');
const docPath = $('#doc-path');
/** 当前预览的文件路径（null = 右栏无内容） */
let currentDocPath = null;
// HTML 预览：保存当前 .html 文件源码，供「源码 / 预览」切换复用。
// docViewMode: 'source' 显示源码文本；'preview' 用 sandbox iframe 渲染成网页。
let docHtmlSource = null;
let docSvgSource = null;
let docViewMode = 'preview';
let docLoadSeq = 0;
/** 预览栏已打开的文件标签：path -> { name } */
const openFiles = new Map();

/**
 * 在右侧预览栏打开文件（可同时开多个，用标签切换）。
 * 【做什么】把文件内容显示在 #preview-panel，对话永远留在中央区。
 * 【为什么存在】旧实现把文件开成中央区标签页，会顶掉对话视图——任务执行中想看
 * 文件就得在"对话 / 文件"之间来回切，等于用遮挡换可见。
 * 【如何实现】写入 openFiles 标签集合 → 渲染标签条 → 挤压展开右栏 → 读取渲染。
 * @param {string} filePath - workspace 相对路径（如 'README.md'）
 * @param {string} [displayName] - 备用显示名（默认取 basename）
 */
async function openFileTab(filePath, displayName) {
  const name = displayName || filePath.split('/').pop() || filePath;
  openFiles.set(filePath, { name });
  currentDocPath = filePath;
  previewOpen = true;
  applyPanelState();
  renderPreviewTabs();
  await loadDocContent(filePath);
}

/** 关闭单个文件标签；关掉最后一个则回到空态（右栏仍常驻） */
function closeFileTab(filePath) {
  openFiles.delete(filePath);
  if (currentDocPath === filePath) {
    const rest = [...openFiles.keys()];
    currentDocPath = rest.length ? rest[rest.length - 1] : null;
    if (currentDocPath) loadDocContent(currentDocPath);
    else showPreviewEmpty();
  }
  renderPreviewTabs();
}

/** 渲染预览栏标签条（无标签时整体隐藏） */
function renderPreviewTabs() {
  const el = $('#preview-tabs');
  if (!el) return;
  if (openFiles.size === 0) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = [...openFiles.entries()].map(([p, info]) => `
    <div class="preview-tab${p === currentDocPath ? ' active' : ''}" data-path="${esc(p)}" title="${esc(p)}">
      <span class="preview-tab-label">${esc(info.name)}</span>
      <button class="preview-tab-close" data-close="${esc(p)}" title="${t('docClose')}">&times;</button>
    </div>`).join('');
  el.querySelectorAll('.preview-tab').forEach((tab) => {
    tab.onclick = (e) => {
      const closeBtn = e.target.closest('.preview-tab-close');
      if (closeBtn) {
        e.stopPropagation();
        closeFileTab(closeBtn.dataset.close);
        return;
      }
      if (tab.dataset.path !== currentDocPath) openFileTab(tab.dataset.path);
    };
  });
}

/** 预览栏空态（无打开文件） */
function showPreviewEmpty() {
  docLoadSeq += 1;
  docPath.textContent = '';
  docHtmlSource = null;
  docSvgSource = null;
  _revokeSvgBlob();
  setDocViewToggle(false);
  docContent.className = 'doc-content markdown-body';
  docContent.innerHTML = `<div class="doc-empty">${esc(t('docEmpty'))}</div>`;
  syncPreviewChrome();
}

/** 切换会话时清空上一会话的预览与活跃文件，避免显示不属于当前会话的作品。 */
function clearSessionPreviewState() {
  openFiles.clear();
  activeFiles.clear();
  currentDocPath = null;
  previewOpen = false;
  applyPanelState();
  renderPreviewTabs();
  renderActiveFiles();
  showPreviewEmpty();
}

/** 只有既有预览能力支持的文件才自动呈现；其它产物仍可手动打开。 */
function isAutoPreviewable(path) {
  return /\.(svg|html?|png|jpe?g|webp|gif|bmp|ico|avif|md|txt|json|xml)$/i.test(String(path || ''));
}

/** 根据是否有当前文件，同步标签条与操作条的显隐 */
function syncPreviewChrome() {
  const actions = $('#preview-actions');
  if (actions) actions.hidden = !currentDocPath;
  // HTML 作品额外提供“浏览器打开”：在新标签页运行同一沙箱预览文档（等价于 0.9 在浏览器查看作品）。
  const openBtn = $('#pv-act-open-browser');
  if (openBtn) openBtn.hidden = !/\.html?$/i.test(String(currentDocPath || ''));
}

/** 关闭预览：右栏收起（标签保留，重新打开文件时恢复） */
function closePreview() {
  previewOpen = false;
  applyPanelState();
}

/** 应用内预览最大化：只改布局 class，不改会话、当前文件、iframe sandbox 或已保存宽度。 */
let previewMaximized = false;
function setPreviewMaximized(on) {
  previewMaximized = Boolean(on);
  document.body.classList.toggle('preview-maximized', previewMaximized);
  if (previewMaximized) {
    previewOpen = true;
    applyPanelState();
  }
  const btn = $('#btn-maximize-preview');
  if (btn) {
    btn.title = previewMaximized
      ? (lang === 'zh' ? '恢复布局' : 'Restore layout')
      : (lang === 'zh' ? '最大化预览' : 'Maximize preview');
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = previewMaximized
      ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v3H3M10 13v-3h3M3 10h3V7M13 6h-3V3"/></svg>'
      : '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/></svg>';
  }
}

/** 操作条反馈提示（1.6s 后淡出） */
function previewFeedback(msg) {
  const el = $('#pv-act-feedback');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(previewFeedback._t);
  previewFeedback._t = setTimeout(() => el.classList.remove('show'), 1600);
}

/**
 * 预览操作条：复制路径 / 复制内容 / 下载。
 * 【为什么存在】用户要求右栏具备和同类工具一致的文件操作；
 * 只显示内容而不能带走内容，等于只读不能取。
 * 【如何实现】复制走 navigator.clipboard（127.0.0.1 属安全上下文）；
 * 下载走 /api/file?download=1，由服务端设 Content-Disposition，前端不拼绝对路径。
 */
async function handlePreviewAction(e) {
  const btn = e.target.closest('.pv-act');
  if (!btn || !currentDocPath) return;
  const act = btn.dataset.act;
  try {
    if (act === 'copy-path') {
      await navigator.clipboard.writeText(currentDocPath);
      previewFeedback('路径已复制');
    } else if (act === 'copy-content') {
      const text = docContent.innerText || '';
      if (!text.trim()) {
        previewFeedback('当前文件没有可复制的文本');
        return;
      }
      await navigator.clipboard.writeText(text);
      previewFeedback('内容已复制');
    } else if (act === 'download') {
      const a = document.createElement('a');
      a.href = '/api/file?download=1&path=' + encodeURIComponent(currentDocPath);
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      previewFeedback('已开始下载');
    } else if (act === 'open-browser') {
      if (!/\.html?$/i.test(currentDocPath)) {
        previewFeedback('仅 HTML 文件可在浏览器打开');
        return;
      }
      window.open('/api/preview?path=' + encodeURIComponent(currentDocPath), '_blank', 'noopener');
      previewFeedback('已在新标签页打开');
    }
  } catch (err) {
    previewFeedback('操作失败：' + err.message);
  }
}

/** 图片扩展名：走二进制流（/api/file?raw=1）渲染为 <img>，不当文本解码 */
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
/** SVG 扩展名：需要「预览 / 源码」双视图，预览态用 Blob URL 交给浏览器图片解码器 */
const SVG_EXT_RE = /\.svg$/i;

// ── HTML 预览：源码 / 预览 切换 ──────────────────────────────────
// 【做什么】让 .html 文件在右侧预览栏可切换「源码」与「网页渲染」两种视图。
// 【为什么】此前所有非 Markdown 文件都按纯文本展示，HTML 只能看到代码，无法当网页打开。
// 【如何实现】预览模式用 sandbox iframe 加载同源 /api/preview 独立文档（旧 srcdoc 会继承宿主 CSP 拦截脚本）；
// 切换按钮仅对 .html 显示；HTML 另提供“浏览器打开”在新标签页运行同一预览文档。
// 【安全】iframe 加 sandbox="allow-scripts"（不给 allow-same-origin），
// 脚本可运行但 origin 为不透明源，读不到宿主 localStorage / 调不到 /api。
function setDocViewToggle(show) {
  const toggle = $('#doc-view-toggle');
  if (toggle) toggle.hidden = !show;
}

/**
 * 预览视图切换应用器（HTML 与 SVG 共用）。
 * 【做什么】根据 docViewMode（'preview' | 'source'）把当前文件渲染成对应视图。
 * 【为什么存在】原先只有 .html 有源码/预览切换；SVG 需要同样能看图像也能看 XML。
 * 【如何实现】
 *  - HTML：沿用 sandbox iframe + srcdoc（不放开 same-origin，保护宿主 API/localStorage）。
 *  - SVG：用 Blob URL + <img>，交给浏览器图片资源管线渲染；
 *    这样脚本/事件处理器/外部资源都不会在主文档 DOM 里执行。
 *    Blob URL 在切换视图或加载下一文件时主动 revoke，避免内存泄漏。
 *  - 源码：保留 pre 纯文本显示，保留复制/下载/路径等原有操作。
 * 【与谁关联】loadDocContent / setDocViewToggle / initDocViewToggle / applyDocView
 */
let _svgBlobUrl = null;
let _svgPreviewTimer = null;

function _revokeSvgBlob() {
  if (_svgPreviewTimer) {
    clearTimeout(_svgPreviewTimer);
    _svgPreviewTimer = null;
  }
  if (_svgBlobUrl) {
    URL.revokeObjectURL(_svgBlobUrl);
    _svgBlobUrl = null;
  }
}

function applyDocView() {
  const toggle = $('#doc-view-toggle');
  if (toggle) {
    toggle.querySelectorAll('.dvt-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === docViewMode);
    });
  }

  // 清理旧的 SVG Blob（切换视图或文件时统一在此释放）
  _revokeSvgBlob();

  // SVG 视图
  if (docSvgSource != null) {
    if (docViewMode === 'preview') {
      // 创建 Blob URL（image/svg+xml），交给主文档 <img> 渲染。
      // 页面 CSP 禁止脚本加载/对象/外链 base，SVG 内联脚本与外部资源不会被执行。
      _svgBlobUrl = URL.createObjectURL(new Blob([docSvgSource], { type: 'image/svg+xml' }));
      docContent.className = 'doc-content doc-iframe-mode';
      docContent.innerHTML = `<div class="doc-svg-preview"><img class="doc-image" alt="" src="${_svgBlobUrl}"></div>`;
      const img = docContent.querySelector('.doc-svg-preview img');
      // 加载失败（SVG 完全无法解析）→ 回退到源码视图
      img.addEventListener('error', () => {
        _revokeSvgBlob();
        docSvgSource = docSvgSource; // keep source
        docViewMode = 'source';
        applyDocView();
      }, { once: true });
      // 超时兜底：1.5s 后仍未加载完成且无尺寸 → 回退
      _svgPreviewTimer = setTimeout(() => {
        const el = docContent.querySelector('.doc-svg-preview img');
        if (el && !el.complete && !el.naturalWidth) {
          _revokeSvgBlob();
          docViewMode = 'source';
          applyDocView();
        }
      }, 1500);
    } else {
      // 源码模式：直接显示 XML 文本
      docContent.className = 'doc-content markdown-body';
      docContent.innerHTML = `<pre class="doc-plain-text">${esc(docSvgSource)}</pre>`;
    }
    docContent.scrollTop = 0;
    return;
  }

  // HTML 视图（原有逻辑）
  if (docHtmlSource == null) return;

  if (docViewMode === 'preview') {
    // 通过同源 /api/preview 独立文档加载，避免 srcdoc 继承宿主 CSP（script-src 'self'）拦截
    // 生成页面里的内联脚本/CDN 模块；响应头 sandbox 指令继续保证不透明源隔离。
    docContent.className = 'doc-content doc-iframe-mode';
    docContent.innerHTML = '';
    const frame = document.createElement('iframe');
    frame.className = 'doc-html-preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
    frame.setAttribute('title', 'HTML 预览');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    if (currentDocPath) frame.src = '/api/preview?path=' + encodeURIComponent(currentDocPath);
    else frame.srcdoc = docHtmlSource;
    docContent.appendChild(frame);
  } else {
    docContent.className = 'doc-content markdown-body';
    docContent.innerHTML = `<pre class="doc-plain-text">${esc(docHtmlSource)}</pre>`;
  }
  docContent.scrollTop = 0;
}

function initDocViewToggle() {
  const toggle = $('#doc-view-toggle');
  if (!toggle) return;
  toggle.querySelectorAll('.dvt-btn').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      docViewMode = btn.dataset.view === 'preview' ? 'preview' : 'source';
      applyDocView();
    };
  });
}

async function loadDocContent(filePath) {
  // 快速切换标签或自动刷新时，只允许最后一次加载落地；同时清掉上一文件的渲染源，防止旧 HTML/SVG 复活。
  const seq = ++docLoadSeq;
  docHtmlSource = null;
  docSvgSource = null;
  _revokeSvgBlob();
  setDocViewToggle(false);
  docViewMode = 'preview';
 // 加载反馈
  docContent.innerHTML = `<div class="doc-loading"><span class="doc-spinner"></span>${t('docLoading')}</div>`;
  docContent.className = 'doc-content';
  docPath.textContent = filePath;
  syncPreviewChrome();
  try {
 // SVG：走文本 JSON 读取，再由 applyDocView 生成「预览 / 源码」切换
 // （位图继续走下方二进制 <img> 路径）
    if (SVG_EXT_RE.test(filePath)) {
      const r = await fetch('/api/file?json=1&path=' + encodeURIComponent(filePath));
      if (seq !== docLoadSeq) return;
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        if (seq !== docLoadSeq) return;
        const errMsg = d.error || t('docError');
        docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(errMsg)}</div></div>`;
        docContent.className = 'doc-content';
        return;
      }
      const data = await r.json();
      if (seq !== docLoadSeq) return;
      docPath.textContent = data.path;
      const btnRefresh = $('#btn-doc-refresh');
      if (btnRefresh) btnRefresh.title = t('docReload');
      docSvgSource = data.content;
      docHtmlSource = null;
      setDocViewToggle(true);
      docViewMode = 'preview';
      applyDocView();
      docContent.scrollTop = 0;
      return;
    }
 // 图片：直接用 <img src> 取二进制，不经 JSON（服务端对图片默认返回 raw）
    if (IMAGE_EXT_RE.test(filePath)) {
      const name = filePath.split('/').pop();
      docContent.className = 'doc-content markdown-body';
      docContent.innerHTML = `<div class="doc-image-wrap"><img class="doc-image" alt="${esc(name)}"
        src="/api/file?raw=1&path=${encodeURIComponent(filePath)}"></div>`;
      docContent.scrollTop = 0;
      return;
    }
 // 文本：显式 json=1，避免服务端把它当二进制处理
    const r = await fetch('/api/file?json=1&path=' + encodeURIComponent(filePath));
    if (seq !== docLoadSeq) return;
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      if (seq !== docLoadSeq) return;
      const errMsg = d.error || t('docError');
      docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(errMsg)}</div></div>`;
      docContent.className = 'doc-content';
      return;
    }
    const data = await r.json();
    if (seq !== docLoadSeq) return;
    docPath.textContent = data.path;
    const btnRefresh = $('#btn-doc-refresh');
    if (btnRefresh) btnRefresh.title = t('docReload');
    docContent.className = 'doc-content markdown-body';
    const lowerName = (data.name || '').toLowerCase();
    if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown')) {
      docHtmlSource = null;
      docSvgSource = null;
      _revokeSvgBlob();
      setDocViewToggle(false);
      docContent.innerHTML = renderMarkdown(data.content);
    } else if (lowerName.endsWith('.html') || lowerName.endsWith('.htm')) {
      // HTML 文件：保存源码，默认显示「预览」（网页渲染），可切回「源码」
      docHtmlSource = data.content;
      docSvgSource = null;
      _revokeSvgBlob();
      setDocViewToggle(true);
      docViewMode = 'preview';
      applyDocView();
    } else {
      // 其他纯文本
      docHtmlSource = null;
      docSvgSource = null;
      _revokeSvgBlob();
      setDocViewToggle(false);
      docContent.innerHTML = `<pre class="doc-plain-text">${esc(data.content)}</pre>`;
    }
    docContent.scrollTop = 0;
  } catch (e) {
    if (seq !== docLoadSeq) return;
    docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(e.message)}</div></div>`;
    docContent.className = 'doc-content';
  }
}

// 原生 Markdown 渲染器（零依赖，安全：全部 HTML 转义）

/**
 * 将 Markdown 文本渲染为安全 HTML。
 * 【安全原则】所有原始文本先 esc，再按 Markdown 语法重建结构。
 * 原始 HTML 标签不会执行（被转义为 &lt; &gt; 等实体）。
 * 支持：H1-H6 / 段落 / 粗斜体 / 有序无序列表 / 引用 / 表格 / 行内代码 /
 * 代码块 / 分割线 / 链接 / 任务清单。
 */
function renderMarkdown(md) {
  if (!md) return '';
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let i = 0;
  let inList = false;
  let listType = ''; // 'ul' | 'ol'
  let inTable = false;
  let tableRows = [];

  function closeList() {
    if (inList) { html += `</${listType}>`; inList = false; listType = ''; }
  }
  function closeTable() {
    if (inTable) {
      html += '<table>' + tableRows.map((r, idx) => {
        const tag = idx === 0 ? 'th' : 'td';
        return '<tr>' + r.map((c) => `<${tag}>${inlineMd(c)}</${tag}>`).join('') + '</tr>';
      }).join('') + '</table>';
      inTable = false; tableRows = [];
    }
  }

  while (i < lines.length) {
    const line = lines[i];

 // 代码块 ```
    if (line.trimStart().startsWith('```')) {
      closeList(); closeTable();
      const lang = line.trim().slice(3).trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]); i++;
      }
      i++; // skip closing ```
      html += `<pre class="code-block"><code${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(codeLines.join('\n'))}</code></pre>`;
      continue;
    }

 // 表格
    if (line.includes('|') && line.trim().startsWith('|')) {
 // 检测分隔行 |---|---|
      if (i + 1 < lines.length && /^\|[\s\-:|]+\|/.test(lines[i + 1])) {
        closeList();
        const parseRow = (l) => l.split('|').map((c) => c.trim()).filter((c, idx, arr) => idx > 0 && idx < arr.length - 1 || (arr[0].trim() !== '' && idx === 0));
 // 更可靠的表格行解析
        const parseRow2 = (l) => {
          let cells = l.split('|').map((c) => c.trim());
          if (cells[0] === '') cells = cells.slice(1);
          if (cells[cells.length - 1] === '') cells = cells.slice(0, -1);
          return cells;
        };
        inTable = true;
        tableRows = [parseRow2(line)];
        i += 2; // skip header + separator
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          tableRows.push(parseRow2(lines[i]));
          i++;
        }
        closeTable();
        continue;
      }
    }

 // 分割线
    if (/^(\s*)(---+|\*\*\*+|___+)\s*$/.test(line)) {
      closeList(); closeTable();
      html += '<hr>';
      i++; continue;
    }

 // 标题
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hMatch) {
      closeList(); closeTable();
      const level = hMatch[1].length;
      html += `<h${level}>${inlineMd(hMatch[2])}</h${level}>`;
      i++; continue;
    }

 // 引用
    if (line.trimStart().startsWith('>')) {
      closeList(); closeTable();
      const quoteLines = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html += `<blockquote>${quoteLines.map((l) => inlineMd(l)).join('<br>')}</blockquote>`;
      continue;
    }

 // 无序列表（含任务清单）
    const ulMatch = /^(\s*)([-*+])\s+(.*)$/.exec(line);
    if (ulMatch) {
      closeTable();
      if (!inList || listType !== 'ul') {
        closeList();
        inList = true; listType = 'ul';
        html += '<ul>';
      }
      let content = ulMatch[3];
 // 任务清单
      const taskMatch = /^\[([ xX])\]\s*(.*)$/.exec(content);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        html += `<li class="task-item"><input type="checkbox" disabled ${checked ? 'checked' : ''}> ${inlineMd(taskMatch[2])}</li>`;
      } else {
        html += `<li>${inlineMd(content)}</li>`;
      }
      i++; continue;
    }

 // 有序列表
    const olMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
    if (olMatch) {
      closeTable();
      if (!inList || listType !== 'ol') {
        closeList();
        inList = true; listType = 'ol';
        html += '<ol>';
      }
      html += `<li>${inlineMd(olMatch[3])}</li>`;
      i++; continue;
    }

 // 空行
    if (line.trim() === '') {
      closeList(); closeTable();
      i++; continue;
    }

 // 普通段落
    closeList(); closeTable();
    const paraLines = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s|\|)/.test(lines[i])) {
      paraLines.push(lines[i]); i++;
    }
    html += `<p>${inlineMd(paraLines.join(' '))}</p>`;
  }
  closeList(); closeTable();
  return html;
}

/**
 * 行内 Markdown：粗体 / 斜体 / 行内代码 / 链接。
 * 【安全】先 esc 整个文本，再在转义后的文本上匹配模式。
 */
function inlineMd(text) {
  let s = esc(text);
 // 行内代码（优先，避免内部被其他规则干扰）
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
 // 粗体+斜体
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
 // 粗体
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
 // 斜体
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
 // 链接：[text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, txt, href) => {
 // 安全：只允许 http/https/相对路径
    if (/^(https?:\/\/|\/|#)/i.test(href)) {
      const safeHref = href.startsWith('http') ? href : href;
      return `<a href="${safeHref}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${txt}</a>`;
    }
    return txt; // 不安全链接 → 只显示文本
  });
  return s;
}

/** 刷新当前预览的文档（重新从后端读取，文件可能已被 Agent 修改） */
function refreshCurrentDoc() {
  if (currentDocPath) {
    loadDocContent(currentDocPath);
  }
}

// 工具气泡文件路径检测

/**
 * 从工具调用/结果中提取文件路径，用于"打开文件"按钮。
 * 匹配 write_file / read_file / edit_file 的 path 参数。
 * @returns {string|null} workspace 相对路径
 */
function extractFilePath(toolName, args) {
  if (!args) return null;
  if (['write_file', 'read_file', 'edit_file'].includes(toolName)) {
    return args.path || null;
  }
  if (toolName === 'list_directory') {
    return null; // 目录不提供"打开"
  }
  return null;
}

/* ═══════════════════════════════════════════════════════════════════════
   活跃文件面板（Active Files Panel）
   【做什么】左栏工作区区块默认折叠成一条"活跃文件"入口；Agent 在中间列
             read_file / write_file / edit_file 时，对应文件实时出现在这里——
             读取=高亮，写入=文件名闪烁 + 红点。只展示最近 3–5 个活跃文件，
             不渲染完整目录树（"基于注意力的文件展示"）。文件项可拖进聊天框，
             松手预填"请仔细审阅 <path>"。
   【为什么存在】原"一次一层目录 + emoji 图标"的静态浏览是死的，看不出 Agent
             在巡视哪些文件。联动后用户不仅看对话，还看 Agent 的活动领地，
             即"所见即所得的黑盒"。
   【如何实现】SSE 的 tool.call / tool.result 已携带 name + arguments.path
             （见 core/loop.mjs emit('tool.call')），复用 extractFilePath() 抽路径，
             写入 activeFiles Map（路径 → {action:'read'|'write', ts}），
             按 ts 降序取前 5 个渲染到 #active-files-list。
             默认折叠：.active-files 加 .collapsed（列表隐藏，只留头部条）。
             悬停展开：mouseenter 移除 collapsed，mouseleave 若无任务则复原。
   【与谁关联】extractFilePath()、openFileTab()（点击打开右栏预览）、
             #chat-input（拖拽落点）、style.css .active-files / .af-item。
   【不可破坏】不改动 /api/file 守卫、侧栏整栏收起(.collapsed)、拖拽调宽把手；
             只重写"工作区"这一区块的渲染，会话列表 / 设置 / 状态条不动。
   ═══════════════════════════════════════════════════════════════════════ */
const ACTIVE_MAX = 5;              // 面板最多列出的活跃文件数
const activeFiles = new Map();     // path → { action:'read'|'write', ts:number, flashed:boolean }
const activeFlashes = new Set();   // 当前正在闪烁的 path（用于去重定时器）

/** 扩展名 → 简单文本图标（不引 emoji，统一简洁线条风格） */
function fileGlyph(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['js', 'mjs', 'ts', 'jsx', 'tsx'].includes(ext)) return '</>';
  if (ext === 'json') return '{}';
  if (['md', 'txt'].includes(ext)) return '¶';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif'].includes(ext)) return '▣';
  if (ext === 'html') return '<>';
  return '·';
}

/**
 * 记录一次 Agent 文件活动。
 * @param {string} path workspace 相对路径
 * @param {'read'|'write'} action read=读取（高亮），write=修改（闪烁+红点）
 * 调用后重渲左栏活跃文件列表。
 */
function trackActiveFile(path, action) {
  if (!path) return;
  // 规整：去掉前导 ./，统一相对路径
  const p = path.replace(/^\.\//, '');
  activeFiles.set(p, { action, ts: Date.now(), flashed: action === 'write' });
  renderActiveFiles();
  // 新文件到来时把面板展开让用户看见（方案 A：平时折叠，有活动才露出来）
  const block = $('#active-files');
  if (block) block.classList.remove('collapsed');
  if (action === 'write') flashActiveFile(p);
}

/** 写入文件：文件名闪烁一下 + 红点；1.2s 后停止闪烁但保留红点。 */
function flashActiveFile(p) {
  if (activeFlashes.has(p)) return; // 去重，避免并发同文件多次闪烁
  activeFlashes.add(p);
  const el = document.querySelector(`#active-files-list .af-item[data-path="${CSS.escape(p)}"]`);
  if (el) {
    el.classList.add('af-flash', 'af-dirty');
    clearTimeout(el._afTimer);
    el._afTimer = setTimeout(() => {
      el.classList.remove('af-flash'); // 保留 af-dirty 红点，直到点开
      activeFlashes.delete(p);
    }, 1200);
  }
}

/**
 * 渲染左栏"活跃文件"列表。
 * 只列最近 ACTIVE_MAX 个（按 ts 降序）；无活动则显示占位提示。
 * 点击=打开右栏预览并清除该文件红点；可拖拽进聊天框。
 */
function renderActiveFiles() {
  const list = $('#active-files-list');
  if (!list) return;
  // 更新入口处的活跃数徽标
  const badge = $('#af-count');
  if (badge) {
    badge.textContent = activeFiles.size;
    badge.hidden = activeFiles.size === 0;
  }
  const items = [...activeFiles.entries()]
    .sort((a, b) => b[1].ts - a[1].ts)
    .slice(0, ACTIVE_MAX);

  list.innerHTML = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'af-empty';
    empty.textContent = 'Agent 读/写文件时会显示在这里';
    list.appendChild(empty);
    return;
  }
  for (const [p, info] of items) {
    const name = p.split('/').pop();
    const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) + '/' : '';
    const el = document.createElement('div');
    el.className = 'af-item' + (info.flashed ? ' af-dirty' : '');
    el.dataset.path = p;
    el.draggable = true;
    el.title = p + '（拖到聊天框可让 Agent 审阅）';
    el.innerHTML =
      `<span class="af-glyph">${fileGlyph(name)}</span>` +
      `<span class="af-parent">${esc(parent)}</span>` +
      `<span class="af-name">${esc(name)}</span>` +
      (info.action === 'write' ? '<span class="af-dot" title="已修改"></span>' : '');
    // 点击：打开右栏预览 + 清除红点
    el.onclick = () => {
      openFileTab(p);
      info.flashed = false; // 点开即清除"已修改"红点
      renderActiveFiles();
    };
    // 拖拽：拖入 #input-area 预填审阅消息
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', p);
      e.dataTransfer.effectAllowed = 'copy';
    });
    list.appendChild(el);
  }
}

// ── 聊天区文件路径链接化 ──
// 【做什么】把助手回复/联合报告中真实存在于工作区的文件路径变成可点击链接：
// 点击在右侧预览打开；同时把文件登记到左栏“活跃文件”，必要时自动打开到右侧预览。
// 【为什么存在】用户问“文件在哪”时，路径不能只是纯文本，左栏也应列出真实文件/产物。
// 【如何实现】正则提取候选相对路径（仅常见文件扩展名，排除 URL/穿越/绝对路径）→
// GET /api/file?meta=1 逐个校验存在（只查元数据，走同一 workspace 守卫）→ DOM 文本节点分割
// 插入 button.file-link（不 innerHTML 未校验文本）。异步完成后若预览为空且为新输出，
// 自动打开第一个可预览文件；旧历史回放只登记/加链接，不抢占预览。
const FILE_MENTION_RE = /(^|[^A-Za-z0-9_./\\-])((?:\.?\/)?(?:[A-Za-z0-9_.\-\u4e00-\u9fff]+\/)*[A-Za-z0-9_.\-\u4e00-\u9fff]+\.(?:html?|mjs|cjs|js|json|css|md|txt|svg|png|jpe?g|gif|webp|bmp|ico|avif|xml|ya?ml|csv|py|tsx?|jsx|vue|sh|bat|cmd|ps1|pdf|docx?|xlsx?|pptx?))(?![A-Za-z0-9_./\\-])/gi;
const fileMentionCache = new Map(); // path -> { promise, ts }

function normalizeMentionPath(raw) {
  let p = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.length > 180 || p.includes('..')) return '';
  if (/^[A-Za-z]:/.test(p) || p.startsWith('/')) return '';
  return p;
}

function workspaceFileExists(path) {
  const hit = fileMentionCache.get(path);
  if (hit && Date.now() - hit.ts < 8000) return hit.promise;
  const promise = fetch(`/api/file?meta=1&path=${encodeURIComponent(path)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => Boolean(j?.exists && j.path))
    .catch(() => false);
  fileMentionCache.set(path, { promise, ts: Date.now() });
  return promise;
}

async function enhanceFileLinksIn(root, { autoOpenPreview = false, registerActive = true } = {}) {
  if (!root || root.dataset.fileLinkBusy === '1') return;
  const raw = root.textContent || '';
  const candidates = [];
  const seen = new Set();
  FILE_MENTION_RE.lastIndex = 0;
  let m;
  while ((m = FILE_MENTION_RE.exec(raw))) {
    const p = normalizeMentionPath(m[2]);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    candidates.push(p);
  }
  if (!candidates.length) return;
  root.dataset.fileLinkBusy = '1';
  try {
    const checked = await Promise.all(candidates.map(async (p) => ({ p, ok: await workspaceFileExists(p) })));
    if (!root.isConnected) return;
    const existing = checked.filter((x) => x.ok).map((x) => x.p);
    if (!existing.length) return;
    const verified = new Set(existing);

    if (registerActive) {
      let changed = false;
      for (const p of existing) {
        if (!activeFiles.has(p)) {
          activeFiles.set(p, { action: 'read', ts: Date.now(), flashed: false });
          changed = true;
        }
      }
      if (changed) {
        renderActiveFiles();
        const block = $('#active-files');
        if (block) block.classList.remove('collapsed');
      }
    }

    const alt = existing.slice().sort((a, b) => b.length - a.length)
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const linkRe = new RegExp(`(^|[^A-Za-z0-9_./\\\\-])((?:\\.\\/)?(?:${alt.join('|')}))(?![A-Za-z0-9_./\\\\-])`, 'g');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('button, .file-link, script, style')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue || '';
      linkRe.lastIndex = 0;
      let mm;
      let last = 0;
      let frag = null;
      while ((mm = linkRe.exec(text))) {
        const pNorm = normalizeMentionPath(mm[2]);
        if (!verified.has(pNorm)) continue;
        if (!frag) frag = document.createDocumentFragment();
        const pathStart = mm.index + mm[1].length;
        if (pathStart > last) frag.appendChild(document.createTextNode(text.slice(last, pathStart)));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'file-link';
        btn.dataset.path = pNorm;
        btn.title = lang === 'zh' ? `在右侧预览打开：${pNorm}` : `Open in preview: ${pNorm}`;
        btn.textContent = pNorm;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openFileTab(pNorm);
        });
        frag.appendChild(btn);
        last = mm.index + mm[0].length;
      }
      if (frag) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      }
    }

    // 新完成的回答/报告：右侧预览为空时自动展示第一个可预览的真实文件（不抢占用户已选文件）。
    if (autoOpenPreview && !currentDocPath) {
      const target = existing.find((p) => isAutoPreviewable(p));
      if (target) void openFileTab(target);
    }
  } finally {
    delete root.dataset.fileLinkBusy;
  }
}

/** 左栏工作区区块的悬停展开 / 复原（方案 A）。
 * mouseenter 展开（移除 .collapsed），mouseleave 若无运行中任务则复原折叠。 */
function wireActiveFilesHover() {
  const block = $('#active-files');
  if (!block) return;
  block.addEventListener('mouseenter', () => block.classList.remove('collapsed'));
  block.addEventListener('mouseleave', () => {
    // 任务运行中保持展开（用户正看着 Agent 巡视），空闲时复原折叠
    if (!isRunning) block.classList.add('collapsed');
  });
  // 入口条（折叠态可见部分）点击 → 展开
  const head = $('#af-header');
  if (head) head.onclick = () => block.classList.remove('collapsed');
}

// ── End of File Workspace ──

// Task Status
function setTaskStatus(text, cls) {
  if (!taskStatus) return;
  taskStatus.textContent = text || '';
  taskStatus.className = 'task-status ' + (cls || '');
}

/**
 * 【做什么】把任务失败原因（done 事件的 stopReason，如 model:MODEL_NOT_FOUND）转成可读提示。
 * 【为什么】此前任务失败只显示裸 "FAILED"，模型 ID 配错（404 模型不存在）等可直接修复的配置问题
 *   无从排查；done 事件已下发 stopReason，这里如实展示，不隐藏证据。
 * 【如何实现】按已知错误码映射中英提示；未识别的 stopReason 原样返回（不丢原因）。
 * 【与谁关联】runChatTask 的 done / model.error 事件、设置中心测试连接（found 校验）。
 */
function describeFailure(stopReason) {
  const r = String(stopReason || '');
  const zh = lang === 'zh';
  if (r.startsWith('model:MODEL_NOT_FOUND')) {
    return zh
      ? '模型不存在：请检查设置→模型里的「模型 ID」是否与服务端可用模型列表一致'
      : 'Model not found: check that the configured model ID exists on the model server';
  }
  if (r.startsWith('model:MODEL_AUTH_ERROR')) {
    return zh ? '模型鉴权失败：请检查 API Key 是否有效' : 'Model auth failed: check whether the API Key is valid';
  }
  if (r.startsWith('model:MODEL_BAD_REQUEST')) {
    return zh ? '模型请求被拒绝（参数或上下文不被接受）' : 'Model rejected the request (parameters or context not accepted)';
  }
  if (r.startsWith('model:MODEL_RATE_LIMIT')) {
    return zh ? '模型请求被限流，请稍后重试' : 'Model rate-limited, try again shortly';
  }
  if (r.startsWith('model:MODEL_TIMEOUT')) {
    return zh ? '模型响应超时' : 'Model response timed out';
  }
  if (r.startsWith('model:')) {
    return (zh ? '模型请求失败：' : 'Model request failed: ') + r.slice(6);
  }
  if (r.startsWith('context:')) {
    return (zh ? '上下文构建失败：' : 'Context build failed: ') + r.slice(8);
  }
  return r;
}

// 聊天区实时执行状态：所有字段来自真实 SSE 事件，不使用定时器伪造 token 或百分比。
// 【做什么】在对话区显示连接/思考/生成/工具执行/等待恢复等状态、耗时、步数、真实字符数与工具名。
// 【为什么】长任务中正文可能全部进入工具参数，聊天区长时间空白会让用户误判卡死。
// 【关联】runChatTask 的 SSE 事件；Gateway 的 model.delta(tool_delta) 与 core/loop 的任务事件。
let liveStatusEl = null;
let liveStatusTimer = null;
let liveState = null;

function renderLiveStatus() {
  if (!liveStatusEl || !liveState) return;
  const now = Date.now();
  const elapsed = Math.max(0, Math.round((now - liveState.startedAt) / 1000));
  const stale = Math.max(0, Math.round((now - liveState.lastEventAt) / 1000));
  const parts = [liveState.label, `${elapsed}s`];
  if (liveState.chars > 0) parts.push(`${liveState.chars} ${t('charsUnit')}`);
  if (liveState.step) parts.push(lang === 'zh' ? `第 ${liveState.step} 步` : `Step ${liveState.step}`);
  if (liveState.toolName) parts.push(liveState.toolName);
  if (stale >= 3) parts.push(lang === 'zh' ? `距最后事件 ${stale}s` : `${stale}s since last event`);
  liveStatusEl.textContent = parts.join(' · ');
  // 双 Agent 运行中由同一计时器刷新底部耗时（真实墙钟），避免 1s 轮询覆盖或数字静止。
  if (dualLive && dualLive.viewEpoch === sessionViewEpoch) renderDualStatusBar();
}

function startLiveStatus(label) {
  stopLiveStatus();
  showEmptyState(false);
  liveState = {
    label,
    startedAt: Date.now(),
    lastEventAt: Date.now(),
    chars: 0,
    step: 0,
    toolName: '',
  };
  liveStatusEl = document.createElement('div');
  liveStatusEl.className = 'live-status';
  chatMessages.appendChild(liveStatusEl);
  renderLiveStatus();
  liveStatusTimer = setInterval(renderLiveStatus, 500);
}

function updateLiveStatus(patch = {}) {
  if (!liveState) return;
  Object.assign(liveState, patch, { lastEventAt: Date.now() });
  renderLiveStatus();
}

function stopLiveStatus() {
  if (liveStatusTimer) clearInterval(liveStatusTimer);
  liveStatusTimer = null;
  if (liveStatusEl) liveStatusEl.remove();
  liveStatusEl = null;
  liveState = null;
}

// ── 双 Agent（最强AI / 自适应执行）实时反馈与底部统计 ──
// 【做什么】dual-agent 在独立临时会话里执行，不写当前会话 events，因此普通
// /api/sessions/:id/status 轮询看不到运行中数字；这里只用真实 SSE 事件驱动
// 聊天区状态条与底部耗时/步骤/工具/请求数，不伪造 Token、预算或百分比。
// 【与谁关联】gui/server.mjs /api/dual-agent 的 SSE 事件、runChampionTask、runAdaptiveTask、
// renderStatusBar、startLiveStatus。
const DUAL_ROLE_LABEL = {
  developer: ['开发者', 'Developer'],
  reviewer: ['审核者', 'Reviewer'],
  single: ['模型', 'Model'],
};
let dualLive = null;

function dualRoleText(role) {
  const pair = DUAL_ROLE_LABEL[role];
  if (!pair) return '';
  return lang === 'zh' ? pair[0] : pair[1];
}

function startDualLive(goal = '') {
  dualLive = {
    startedAt: Date.now(),
    viewEpoch: sessionViewEpoch,
    goal: String(goal || ''),
    step: 0,
    requests: 0,
    toolIds: new Set(),
    toolResultIds: new Set(),
    toolCalls: 0,
    toolDone: 0,
    toolFail: 0,
    toolName: '',
    role: '',
    stage: '',
    waiting: false,
    lastRequestAt: '',
    lastRespMs: null,
  };
  renderDualStatusBar();
}

function renderDualStatusBar() {
  if (!dualLive) return;
  if (dualLive.viewEpoch !== sessionViewEpoch) return;
  const elapsed = Math.max(0, Date.now() - dualLive.startedAt);
  const zh = lang === 'zh';
  const showGroup = (id, show) => { const g = $(id); if (g) g.hidden = !show; };
  setBarText('#sb-step', `${dualLive.step} ${t('stepUnit')}`);
  setBarText('#sb-tool-calls',
    `${zh ? '工具' : 'tools'} ${dualLive.toolDone}/${dualLive.toolCalls}`
    + `${dualLive.toolFail ? ` · ${zh ? '失败' : 'fail'} ${dualLive.toolFail}` : ''}`
    + ` · ${zh ? '请求' : 'req'} ${dualLive.requests}`);
  setBarText('#sb-dur', fmtMs(elapsed));
  showGroup('#grp-kv', false);
  showGroup('#grp-step', true);
  showGroup('#grp-tool', true);
  showGroup('#grp-dur', true);
  showGroup('#grp-token', false);
  refreshStatusLed({ state: 'RUNNING' });

  // 状态详情浮层同源：双 Agent 运行期间也显示真实任务状态/步骤/工具/耗时/请求数，
  // 不再停留在 “— / 暂无任务”；上下文与 Token 无实时测量值，保持 “—”，不推算。
  const phaseLabel = liveState?.label || (zh ? '正在执行…' : 'Running…');
  setStat('#st-task-state', dualLive.waiting ? (zh ? '等待模型恢复' : 'WAITING') : (zh ? '运行中' : 'RUNNING'), dualLive.waiting ? 'warn' : '');
  setStat('#st-step', dualLive.step);
  setStat('#st-tool', dualLive.toolName || phaseLabel, 'mono');
  setStat('#st-duration', fmtMs(elapsed));
  setBar('#st-progress', null);
  const waitingRow = $('#row-waiting');
  if (waitingRow) {
    waitingRow.hidden = !dualLive.waiting;
    if (dualLive.waiting) {
      setStat('#st-waiting', zh ? '模型服务恢复中…' : 'Model service recovering…', 'warn');
    }
  }
  const goalEl = $('#st-goal');
  if (goalEl) goalEl.textContent = dualLive.goal || DASH;
  const upd = $('#panel-updated');
  if (upd) upd.textContent = fmtAgo(new Date().toISOString());
  setStat('#st-req', dualLive.lastRequestAt ? fmtAgo(dualLive.lastRequestAt) : null);
  setStat('#st-resp', typeof dualLive.lastRespMs === 'number' ? fmtMs(dualLive.lastRespMs) : null);
  setStat('#st-reqs', dualLive.requests);
  setStat('#st-tokens', null);
  setStat('#st-ttft', null);
  setStat('#st-ctx-used', null);
  setBar('#st-ctx-bar', null);
  setStat('#st-ctx-budget', null);
  setStat('#st-ctx-msgs', null);
  setStat('#st-ctx-trim', null);
}

function stopDualLive(epoch = sessionViewEpoch) {
  if (dualLive && dualLive.viewEpoch !== epoch) return;
  dualLive = null;
  if (epoch === sessionViewEpoch) refreshStatusPanel();
}

function toolResultIsFailure(d) {
  if (d?.error) return true;
  return String(d?.outcome || '').toUpperCase() !== 'COMPLETED';
}

function updateDualLive(ev, d) {
  if (!dualLive || dualLive.viewEpoch !== sessionViewEpoch) return;
  if (d && d.dualRole && DUAL_ROLE_LABEL[d.dualRole]) dualLive.role = d.dualRole;
  switch (ev) {
    case 'step.started':
      if (typeof d?.step === 'number') dualLive.step = Math.max(dualLive.step, d.step);
      dualLive.waiting = false;
      break;
    case 'model.request':
      dualLive.requests += 1;
      dualLive.lastRequestAt = new Date().toISOString();
      dualLive.waiting = false;
      break;
    case 'model.done':
      if (typeof d?.durationMs === 'number') dualLive.lastRespMs = d.durationMs;
      break;
    case 'task.waiting':
      dualLive.waiting = true;
      break;
    case 'model.recovered':
      dualLive.waiting = false;
      break;
    case 'tool.call':
      dualLive.toolName = d?.name || '';
      if (d?.id && !dualLive.toolIds.has(d.id)) {
        dualLive.toolIds.add(d.id);
        dualLive.toolCalls = dualLive.toolIds.size;
      }
      break;
    case 'tool.result':
      dualLive.toolName = '';
      if (d?.id) {
        if (!dualLive.toolIds.has(d.id)) {
          dualLive.toolIds.add(d.id);
          dualLive.toolCalls = dualLive.toolIds.size;
        }
        if (!dualLive.toolResultIds.has(d.id)) {
          dualLive.toolResultIds.add(d.id);
          if (toolResultIsFailure(d)) dualLive.toolFail += 1;
          else dualLive.toolDone += 1;
        }
      }
      break;
    default:
      break;
  }
  renderDualStatusBar();
}

function keepLiveStatusVisible() {
  if (!liveStatusEl) return;
  // 用户向上翻阅时不移动状态条、不滚到底部，避免输出过程把视口锁死在底部。
  if (!chatAutoFollow) return;
  if (liveStatusEl.parentElement === chatMessages && chatMessages.lastElementChild !== liveStatusEl) {
    chatMessages.appendChild(liveStatusEl);
  }
  scrollChatToBottom();
}

function dualProgressText(d, text) {
  const role = dualRoleText(d?.dualRole) || dualRoleText(dualLive?.role);
  return role ? `${role} · ${text}` : text;
}

/**
 * 双 Agent 工具事件 → 左栏活跃文件 + 右侧自动预览。
 * 与普通聊天的 tool.call/tool.result 处理保持同一契约：不修改工具结果，只做展示联动。
 */
function observeDualToolEvent(ev, d, toolPaths) {
  if (ev === 'tool.call') {
    const fp = extractFilePath(d?.name, d?.arguments);
    if (fp) {
      if (d?.id) toolPaths.set(d.id, fp);
      trackActiveFile(fp, d.name === 'read_file' ? 'read' : 'write');
    }
  } else if (ev === 'tool.result') {
    const fp = toolPaths.get(d?.id) || null;
    if (!fp) return;
    const ok = !toolResultIsFailure(d);
    if (ok && (d?.name === 'write_file' || d?.name === 'edit_file')) {
      fileMentionCache.delete(fp); // 新写入文件：刷新存在性缓存，便于随后报告链接/预览
    }
    if (d?.name === 'read_file') trackActiveFile(fp, 'read');
    if (ok && isAutoPreviewable(fp)) {
      if (currentDocPath === fp) loadDocContent(fp);
      else if (!currentDocPath) openFileTab(fp);
    }
  }
}

/** 消费双 Agent SSE 事件：真实状态条文案 + 底部统计；纯展示，不改变业务结果。 */
function applyDualLiveEvent(ev, d) {
  updateDualLive(ev, d);
  if (!dualLive || dualLive.viewEpoch !== sessionViewEpoch || !liveState) return;
  const zh = lang === 'zh';
  switch (ev) {
    case 'step.started':
      updateLiveStatus({
        step: d?.step || liveState.step,
        label: dualProgressText(d, zh ? '正在执行步骤…' : 'Starting step…'),
      });
      break;
    case 'model.request':
      updateLiveStatus({
        step: d?.step || liveState.step,
        label: dualProgressText(d, zh ? '等待模型响应…' : 'Waiting for model…'),
      });
      break;
    case 'model.delta':
      if (d?.type === 'reasoning' && d.delta) {
        updateLiveStatus({
          label: dualProgressText(d, zh ? '正在思考…' : 'Thinking…'),
          chars: (liveState.chars || 0) + d.delta.length,
        });
      } else if (d?.type === 'tool_delta') {
        updateLiveStatus({
          label: dualProgressText(d, zh ? '正在生成工具参数…' : 'Generating tool arguments…'),
          toolName: d.name || '',
          chars: (liveState.chars || 0) + String(d.argsDelta || '').length,
        });
      }
      break;
    case 'delta':
      if (d?.text) {
        updateLiveStatus({
          label: dualProgressText(d, zh ? '正在生成内容…' : 'Writing response…'),
          chars: (liveState.chars || 0) + d.text.length,
        });
      }
      break;
    case 'tool.call':
      updateLiveStatus({
        label: dualProgressText(d, zh ? '正在执行工具…' : 'Running tool…'),
        toolName: d?.name || '',
        step: d?.step || liveState.step,
      });
      break;
    case 'tool.result':
      updateLiveStatus({
        label: dualProgressText(d, zh ? '工具执行完成…' : 'Tool finished…'),
        toolName: d?.name || '',
        step: d?.step || liveState.step,
      });
      break;
    case 'task.waiting':
      updateLiveStatus({ label: dualProgressText(d, zh ? '正在等待模型服务恢复…' : 'Waiting for model service…') });
      break;
    case 'model.recovered':
      updateLiveStatus({ label: dualProgressText(d, zh ? '模型已恢复，继续执行…' : 'Model recovered, resuming…') });
      break;
    case 'dual-agent:findings':
      updateLiveStatus({ label: zh ? '审核发现问题，进入整改…' : 'Findings reported, starting remediation…' });
      break;
    case 'dual-agent:remediation-takeover':
      updateLiveStatus({ label: zh ? '审核者开始整改…' : 'Reviewer taking over remediation…' });
      break;
    case 'dual-agent:pass':
      updateLiveStatus({ label: zh ? '审核通过，正在汇总报告…' : 'Review passed, building report…' });
      break;
    case 'dual-agent:recheck':
      updateLiveStatus({ label: zh ? '正在复审整改结果…' : 'Rechecking remediation…' });
      break;
    case 'dual-agent:verdict-completion':
      updateLiveStatus({ label: zh ? '正在补全审核结论…' : 'Completing review verdict…' });
      break;
    default:
      break;
  }
  keepLiveStatusVisible();
}

let flashTimer = null;
/**
 * 短暂提示（追加成功/失败），随后恢复为"执行中"。
 * 用于让用户确认"追加已生效"，同时不污染对话历史。
 */
function flashTaskStatus(text) {
  if (!taskStatus) return;
  setTaskStatus(text, 'running');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    if (isRunning) setTaskStatus(t('running'), 'running');
  }, 1800);
}

// Chat
async function sendMessage() {
  const msg = chatInput.value.trim();
  const hasAtts = attachments.length > 0;
  if (!msg && !hasAtts) return;
  // 用户主动发送：视为要查看最新输出，恢复滚动跟随。
  chatAutoFollow = true;

  // 渲染用户气泡：文本 + 附件缩略图
  addMessage('user', msg || (hasAtts ? '[附件]' : ''));
  if (hasAtts) {
    const lastBubble = chatMessages.querySelector('.msg.user:last-child');
    if (lastBubble) {
      const attRow = document.createElement('div');
      attRow.className = 'msg-attachments';
      for (const att of attachments) {
        if (att.isImage && att.thumbnail) {
          attRow.innerHTML += `<img class="msg-att-thumb" src="${att.thumbnail}" title="${esc(att.filename)}">`;
        } else {
          attRow.innerHTML += `<span class="msg-att-file">&#128196; ${esc(att.filename)}</span>`;
        }
      }
      lastBubble.querySelector('.content').appendChild(attRow);
    }
  }
  showEmptyState(false);
  chatInput.value = '';
  autoResize();
  updateSendState();

  if (!isRunning) {
    await runChatTask(msg, hasAtts ? attachments.map((a) => a.id) : []);
    clearAttachments();
  } else {
 // 有任务运行中：交给服务端分类并按其结论调度。
 // question → 优先回答（loop 下个 step 的 system 提示会要求先答）
 // constraint / redirect / task → 追加进当前任务上下文
 // cancel → 立即中止任务（control，不进入模型上下文）
 // pause → 如实告知本期不支持
    try {
      const r = await fetch('/api/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: currentSessionId, message: msg }),
      });
      const d = await r.json().catch(() => ({}));
      const kind = d.intent && d.intent.kind;

      if (d.action === 'cancelling') {
        setTaskStatus(t('stopped'), 'error');
        isRunning = false;
        if (currentAbort) currentAbort.abort();
        currentAbort = null;
        updateSendState();
        btnStop.disabled = true;
        return;
      }
      if (d.action === 'pausing') {
        setTaskStatus(t('pausing'), 'warn');
        btnPause.style.display = 'none';
        // 【NRF-WO-071 P05】暂停成功后显示恢复按钮，用户可主动继续
        if (btnResume) btnResume.style.display = '';
        btnStop.disabled = false;
        return;
      }
      if (d.action === 'no-running-task') {
 // 任务其实已结束：这条消息不能丢，改为作为新任务发出去
 // （用户气泡已渲染，runChatTask 只发请求不会重复渲染）
        isRunning = false;
        btnStop.disabled = true;
        await runChatTask(msg);
        return;
      }
      if (r.ok) {
        markLastUserMessage(kind);
        flashTaskStatus(t('appended'));
      } else {
        flashTaskStatus(t('appendFailed'));
      }
    } catch (e) {
      console.error('inject:', e);
      flashTaskStatus(t('appendFailed'));
    }
  }
}

/** 给最后一条用户气泡打上意图徽章（实时追加时用） */
function markLastUserMessage(kind) {
  if (!kind) return;
  const bubbles = chatMessages.querySelectorAll('.msg.user');
  const last = bubbles[bubbles.length - 1];
  if (last) attachIntentBadge(last, kind);
}

async function runChatTask(message, attachmentIds) {
 // 最强AI 模式：走 /api/dual-agent（Developer → Reviewer → Developer）。
 // 同一套 Core，只是编排不同；不建设第二套 Agent Loop。
  if (champion.enabled) {
    return runChampionTask(message);
  }
  // 【NRF-WO-071 P02】自适应执行：走 /api/dual-agent（adaptive:true，不传 devModel/revModel，
  // 让后端按任务难度自主决定单/双 Agent 与模型），并把 started 决策可视化。
  if (adaptiveState.enabled) {
    return runAdaptiveTask(message);
  }
 // 运行期间不再禁用发送按钮。
 // 设计决策要求"执行期间仍允许用户追加指令"，sendMessage 已有 isRunning
 // 分支走 /api/inject 持久化；禁用按钮会让追加能力形同虚设。
  const viewAtStart = sessionViewEpoch;
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('running'), 'running');
  startLiveStatus(lang === 'zh' ? '正在连接模型…' : 'Connecting to model…');
  currentAbort = new AbortController();

  try {
    const payload = { sessionId: currentSessionId, message: message || '', language: lang };
    if (attachmentIds && attachmentIds.length) payload.attachmentIds = attachmentIds;
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: currentAbort.signal,
    });

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let assistantDiv = null;
    let content = '';
    let waitingShown = false;
    // 思考型模型（如 qwen3.5）会先吐大量 reasoning 增量，正文延迟出现。
    // 这里把 reasoning 累积成一个「思考过程」折叠块：实时可见、默认收起、点击展开。
    let reasoningText = '';
    let thinkingBlock = null;
    // 工具调用分组：把连续 tool.call / tool.result 收进一个默认折叠块。
    // 计数以 tool.call.id 为准，避免把 call 与 result 当成两次调用；失败和进行中数量直接显示在标题。
    let toolGroup = null;
    const toolCallIds = new Set();
    const toolMsgById = new Map();
    const toolPathById = new Map();
    let toolOk = 0;
    let toolFail = 0;
    let toolRunning = 0;

    // 工具成败只认结构化协议：error 存在或 outcome 不是 COMPLETED 才算失败。
    // 不从 content 自然语言里猜结果，避免“输出里提到错误但调用成功”被误判。
    function toolResultFailed(d) {
      if (d?.error) return true;
      return String(d?.outcome || '').toUpperCase() !== 'COMPLETED';
    }

    function updateToolGroupLabel() {
      if (!toolGroup) return;
      const label = toolGroup.querySelector('.tool-group-label');
      if (!label) return;
      const total = toolCallIds.size;
      label.innerHTML = lang === 'zh'
        ? `工具调用 · ${total}次 · 成功${toolOk} · <span class="fail">失败${toolFail}</span> · <span class="running">执行中${toolRunning}</span>`
        : `Tool calls · ${total} · ok ${toolOk} · <span class="fail">failed ${toolFail}</span> · <span class="running">running ${toolRunning}</span>`;
    }

    function ensureToolGroup() {
      if (!toolGroup) {
        toolGroup = document.createElement('div');
        toolGroup.className = 'tool-group';
        toolGroup.innerHTML = `
          <div class="tool-group-header"><span class="tool-group-icon">⚙</span><span class="tool-group-label"></span></div>
          <div class="tool-group-body"></div>`;
        const header = toolGroup.querySelector('.tool-group-header');
        header.addEventListener('click', (e) => {
          const group = e.currentTarget.closest('.tool-group');
          if (group) group.classList.toggle('open');
        });
        chatMessages.appendChild(toolGroup);
        updateToolGroupLabel();
      }
      return toolGroup;
    }

    function closeToolGroup() {
      if (toolGroup) updateToolGroupLabel();
      toolGroup = null;
    }

    function addToolMsg(text, toolInfo, meta = {}) {
      const g = ensureToolGroup();
      const div = document.createElement('div');
      div.className = 'msg tool tool-grouped';
      if (meta.id) {
        div.dataset.toolId = meta.id;
        toolMsgById.set(meta.id, div);
      }
      const contentSpan = document.createElement('div');
      contentSpan.className = 'content';
      if (text && text.startsWith('&#')) contentSpan.innerHTML = text;
      else contentSpan.textContent = text;
      div.appendChild(contentSpan);
      if (meta.statusText) {
        const st = document.createElement('span');
        st.className = `tool-status ${meta.statusClass || ''}`;
        st.textContent = meta.statusText;
        div.appendChild(st);
      }
      if (toolInfo && toolInfo.filePath) {
        const btn = document.createElement('button');
        btn.className = 'file-open-btn';
        btn.textContent = t('openFile');
        btn.title = toolInfo.filePath;
        btn.addEventListener('click', (e) => { e.stopPropagation(); openFileTab(toolInfo.filePath, toolInfo.displayName); });
        div.appendChild(btn);
      }
      g.querySelector('.tool-group-body').appendChild(div);
      scrollChatToBottom();
      updateToolGroupLabel();
      return div;
    }

    function updateToolMsg(id, text, meta = {}) {
      const div = toolMsgById.get(id);
      if (!div) return false;
      const content = div.querySelector('.content');
      if (content) {
        if (text && text.startsWith('&#')) content.innerHTML = text;
        else content.textContent = text;
      }
      let st = div.querySelector('.tool-status');
      if (!st && meta.statusText) {
        st = document.createElement('span');
        div.appendChild(st);
      }
      if (st && meta.statusText) {
        st.className = `tool-status ${meta.statusClass || ''}`;
        st.textContent = meta.statusText;
      }
      updateToolGroupLabel();
      return true;
    }

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      const lines = buf.split('\n');
      buf = lines.pop() || '';

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        const eventLine = lines[i - 1];
        const event = eventLine?.startsWith('event:') ? eventLine.slice(6).trim() : 'delta';

        try {
          const d = JSON.parse(dataStr);
          // 已切到其它会话：继续读完流以免影响服务端任务，但不得把旧事件写进新会话界面。
          if (viewAtStart !== sessionViewEpoch) continue;
          switch (event) {
            case 'step.started':
              updateLiveStatus({ step: d.step || 0, label: lang === 'zh' ? '正在执行步骤…' : 'Starting step…' });
              refreshStatusPanel();
              break;
            case 'model.request':
              updateLiveStatus({ step: d.step || liveState?.step || 0, label: lang === 'zh' ? '等待模型响应…' : 'Waiting for model…' });
              refreshStatusPanel();
              break;
            // 服务端原始事件 model.delta 携带 type=reasoning|text|tool_delta。
            // reasoning → 累积进「思考过程」折叠块；text 由独立 delta 事件下发。
            case 'model.delta':
              if (d.type === 'tool_delta') {
                updateLiveStatus({
                  label: lang === 'zh' ? '正在生成工具参数…' : 'Generating tool arguments…',
                  chars: (liveState?.chars || 0) + String(d.argsDelta || '').length,
                  toolName: d.name || liveState?.toolName || '',
                });
              } else if (d.type === 'reasoning' && d.delta) {
                reasoningText += d.delta;
                updateLiveStatus({ label: lang === 'zh' ? '正在思考…' : 'Thinking…', chars: reasoningText.length });
                showEmptyState(false);
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
                if (!thinkingBlock) thinkingBlock = ensureThinkingBlock(assistantDiv);
                const body = thinkingBlock.querySelector('.thinking-body');
                if (body) {
                  body.textContent = reasoningText;
                  // 用户展开着时跟随最新思考，收起时不动
                  if (!thinkingBlock.classList.contains('collapsed')) body.scrollTop = body.scrollHeight;
                }
                const lenEl = thinkingBlock.querySelector('.thinking-len');
                if (lenEl) lenEl.textContent = `· ${reasoningText.length} ${t('charsUnit')}`;
                thinkingBlock.classList.add('live');
              }
              break;
            case 'delta':
              closeToolGroup();
              if (d.text) {
                showEmptyState(false);
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
                // 正文开始产出：思考块不再标记"进行中"
                if (thinkingBlock) thinkingBlock.classList.remove('live');
                content += d.text;
                updateLiveStatus({ label: lang === 'zh' ? '正在生成回答…' : 'Writing answer…', chars: content.length });
                assistantDiv.querySelector('.content').textContent = content;
              }
              break;
            case 'tool.call':
              showEmptyState(false);
              updateLiveStatus({
                label: lang === 'zh' ? '正在执行工具…' : 'Running tool…',
                toolName: d.name || '',
                step: d.step || liveState?.step || 0,
              });
              refreshStatusPanel();
              {
                const fp = extractFilePath(d.name, d.arguments);
                if (fp && d.id) toolPathById.set(d.id, fp);
                if (d.id && !toolCallIds.has(d.id)) {
                  toolCallIds.add(d.id);
                  toolRunning += 1;
                }
                addToolMsg(
                  `&#128295; ${esc(d.name)}(${esc(JSON.stringify(d.arguments || {}).slice(0, 120))})`,
                  fp ? { filePath: fp, displayName: fp.split('/').pop() } : null,
                  { id: d.id, statusText: lang === 'zh' ? '执行中' : 'running', statusClass: 'running' },
                );
 // 联动左栏：read_file=read（高亮），write_file/edit_file=write（闪烁+红点）
                if (fp) trackActiveFile(fp, d.name === 'read_file' ? 'read' : 'write');
              }
              break;
            case 'tool.result':
              {
                updateLiveStatus({
                  label: lang === 'zh' ? '工具执行完成…' : 'Tool finished…',
                  toolName: d.name || '',
                  step: d.step || liveState?.step || 0,
                });
                refreshStatusPanel();
 // 文件修改操作 → 也提供打开入口（重新读取最新内容）
                const fp = extractFilePath(d.name, null);
 // tool.result 不携带 arguments，但 d.name 可用；
 // 对于 write_file/edit_file，路径已在 tool.call 里显示过了，
 // 这里只为 read_file 结果提供入口（路径可从 content 前缀提取）
                let resultFp = null;
                if (d.name === 'read_file' && d.content) {
 // readFile 返回格式: "path [start-end/total]\n..."
                  const m = /^(\S[\S\s]*?)\s+\[\d/.exec(d.content);
                  if (m) resultFp = m[1];
                }
                // 渲染工具：renderOutput 是 PNG 截图路径，提供预览入口（1.0 render_preview 接线）
                if (d.renderOutput) resultFp = d.renderOutput;
                const ok = !toolResultFailed(d);
                if (d.id) {
                  if (!toolCallIds.has(d.id)) toolCallIds.add(d.id);
                  toolRunning = Math.max(0, toolRunning - 1);
                  if (ok) toolOk += 1; else toolFail += 1;
                }
                const errDetail = typeof d.error === 'string' ? d.error : (d.error?.message || d.error?.code || 'error');
                const errorText = d.error ? ` · ${esc(String(errDetail))}` : '';
                const resultText = `&#128196; ${esc((d.content || '').slice(0, 300))}${errorText}`;
                const statusText = `${ok ? (lang === 'zh' ? '成功' : 'ok') : (lang === 'zh' ? '失败' : 'failed')}${d.durationMs != null ? ` ${d.durationMs}ms` : ''}`;
                const meta = { id: d.id, statusText, statusClass: ok ? '' : 'failed' };
                if (!updateToolMsg(d.id, resultText, meta)) {
                  addToolMsg(resultText, resultFp ? { filePath: resultFp, displayName: resultFp.split('/').pop() } : null, meta);
                }
 // 联动左栏：write 成功才点亮红点（失败不标脏），read 结果确认路径
                if (resultFp) trackActiveFile(resultFp, 'read');
                if (d.name === 'write_file' || d.name === 'edit_file') {
                  if (d.outcome && d.outcome !== 'failed' && d.outcome !== 'error') {
 // tool.result 无 arguments，路径从本会话最近的同工具 tool.call 兜底（已在 tool.call 阶段记过，
 // 这里仅补"写入成功"状态——若该 path 已在活跃列表则保持 dirty 标记）
                    for (const [p, info] of activeFiles) {
                      if (info.action === 'write' && !info.flashed) info.flashed = true;
                    }
                    renderActiveFiles();
                  }
                }
                // 文件自动预览：仅在预览为空时打开新的可预览作品；用户已选择的文件不被抢占。
                // 当前预览文件被再次写入时，直接刷新内容。
                const productPath = toolPathById.get(d.id) || resultFp;
                if (ok && productPath && isAutoPreviewable(productPath)) {
                  if (currentDocPath === productPath) loadDocContent(productPath);
                  else if (!currentDocPath) openFileTab(productPath);
                }
              }
              break;
            case 'task.waiting':
              if (!waitingShown) {
                addSystemMessage(t('taskWaiting'));
                waitingShown = true;
              }
              setTaskStatus(t('waitingState'), 'waiting');
              updateLiveStatus({ label: lang === 'zh' ? '正在等待模型服务恢复…' : 'Waiting for model service…' });
              break;
            case 'model.recovered':
              addSystemMessage(t('taskRecovered'));
              setTaskStatus(t('running'), 'running');
              updateLiveStatus({ label: lang === 'zh' ? '模型已恢复，继续执行…' : 'Model recovered, resuming…' });
              break;
            case 'done':
              closeToolGroup();
              stopLiveStatus();
              refreshStatusPanel();
              const st = d.state || 'COMPLETED';
              const failReason = st === 'COMPLETED' ? '' : describeFailure(d.stopReason);
              setTaskStatus(st === 'COMPLETED' ? t('completed') : (failReason || st), st === 'COMPLETED' ? 'done' : 'error');
              // 失败原因同时写进对话区（不依赖底部状态条是否可见），并保留原始 stopReason 供排查
              if (st === 'FAILED' && failReason) {
                addSystemMessage(`⚠ ${failReason}${d.stopReason ? ` [${d.stopReason}]` : ''}`);
              }
              // 边界：思考结束但没有任何正文（模型只吐了 reasoning / 被长度截断）
              if (thinkingBlock) thinkingBlock.classList.remove('live');
              if (assistantDiv && !content) {
                const el = assistantDiv.querySelector('.content');
                if (el) {
                  el.innerHTML = `<span class="thinking-empty">${esc(st === 'COMPLETED'
                    ? t('thinkingNoContent')
                    : t('thinkingStopped') + ' (' + st + ')')}</span>`;
                }
              } else if (assistantDiv && content) {
                // 正文完成后再扫描文件路径：链接化并登记左栏；右侧预览为空时自动展示作品。
                void enhanceFileLinksIn(assistantDiv.querySelector('.content'), { autoOpenPreview: true });
              }
              if (d.usage?.total_tokens) {
                connStatusMain.textContent = `${t('completed')} (${d.usage.total_tokens} tok)`;
                connStatusMain.className = 'conn-status online';
              }
              break;
            case 'error':
              stopLiveStatus();
              setTaskStatus('Error: ' + d.message, 'error');
              addMessage('tool', `&#9888; ${esc(d.message)}`);
              break;
          }
        } catch (e) {
          console.error('SSE event render error:', e);
        }
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError' && viewAtStart === sessionViewEpoch) {
      setTaskStatus('Error: ' + e.message, 'error');
      addMessage('tool', `&#9888; ${esc(e.message)}`);
    }
  }

  if (viewAtStart === sessionViewEpoch) {
    stopLiveStatus();
    chatInput.focus();
  }
  isRunning = false;
  btnStop.disabled = true;
  updateSendState();
  currentAbort = null;
  updateModelStatus();
  refreshStatusPanel(); // 任务结束后刷新状态面板
}

/**
 * 发送按钮可用性：只看输入框是否为空，与任务是否在跑无关
 * （运行期间允许追加指令，见 runChatTask 注释）。
 */
function updateSendState() {
  btnSend.disabled = chatInput.value.trim().length === 0 && attachments.length === 0;
  btnStop.disabled = !isRunning;
  btnPause.style.display = isRunning ? '' : 'none';
  // 【NRF-WO-071 P05】运行时隐藏恢复按钮（恢复只在暂停态出现）
  if (btnResume) btnResume.style.display = 'none';
}

/**
 * 停止任务。
 * 【为什么先调 /api/cancel】此前只 abort 本地 fetch，那只是断开 SSE ——
 * 服务端 runTask 仍在执行、工具照常跑，停止按钮形同虚设。
 * 现在先请求服务端真实中止（它会 abort 传给 runTask 的 AbortController），
 * 再断开本地事件流。
 */
async function stopTask() {
  const sid = currentSessionId;
  setTaskStatus(t('stopping'), 'waiting');
  if (sid) {
    try {
      const r = await fetch('/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      });
      const d = await r.json().catch(() => ({}));
      setTaskStatus(d.action === 'no-running-task' ? t('nothingToStop') : t('stopped'), 'error');
    } catch (e) {
      console.error('cancel:', e);
      setTaskStatus(t('stopped'), 'error');
    }
  }
  if (currentAbort) currentAbort.abort();
  isRunning = false;
  updateSendState();
  btnStop.disabled = true;
  btnPause.style.display = 'none';
  if (btnResume) btnResume.style.display = 'none'; // 【NRF-WO-071 P05】停止时隐藏恢复按钮
  currentAbort = null;
  refreshStatusPanel();
}

/** 暂停：请求服务端在安全边界暂停任务 */
async function pauseTask() {
  const sid = currentSessionId;
  if (!sid) return;
  try {
    const r = await fetch('/api/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 【NRF-WO-071 P05 修复】此前发 '__pause__'，后端 classifyMessage 的暂停正则
      // 只认中文/英文暂停词（message-intent.mjs:49-50），__pause__ 落入普通 TASK，
      // 被当消息写进会话，暂停分支永不命中。改发后端可识别的整句暂停指令。
      body: JSON.stringify({ sessionId: sid, message: '暂停' }),
    });
    const d = await r.json().catch(() => ({}));
    // 【NRF-WO-073 P0 修复】此前无论后端返回什么都在请求前显示"暂停中"，
    // 后端 no-running-task/500 时用户看到假状态（任务其实仍在跑）。
    // 只有后端确认 ok:true 才进入暂停态，否则如实回退并显示真实原因。
    if (d.ok === true) {
      setTaskStatus(t('pausing'), 'warn');
    } else {
      setTaskStatus(t('noRunningTask') || 'no running task to pause', 'warn');
    }
  } catch (e) {
    console.error('pause:', e);
    setTaskStatus(t('noRunningTask') || 'pause request failed', 'warn');
  }
}

/** 恢复：继续已暂停的任务 */
async function resumeTask() {
  const sid = currentSessionId;
  if (!sid) return;
  setTaskStatus(t('resumed'), 'ok');
  try {
    const r = await fetch('/api/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid }),
    });
    const d = await r.json().catch(() => ({}));
    if (d.action === 'resuming') {
      isRunning = true;
      btnStop.disabled = false;
      updateSendState();
      refreshStatusPanel();
    } else {
      setTaskStatus(t('noPausedTask'), 'warn');
    }
  } catch (e) {
    console.error('resume:', e);
    setTaskStatus(t('noPausedTask'), 'warn');
  }
}

// Messages
/**
 * 旧历史中保存的英文双 Agent 联合报告在中文界面下的显示翻译。
 * 新任务由后端按请求语言直接生成中文报告；这里兼容此前已保存到磁盘的旧会话，
 * 不改写磁盘记录、不影响英文界面。
 */
function localizeDualReportText(text) {
  if (lang !== 'zh' || typeof text !== 'string') return text;
  if (!/P[1-4] \((?:Developer|Reviewer)|=== Final Verdict ===|\[HARNESS FACT SUMMARY/.test(text)) return text;
  let s = text;
  s = s.replace(/^P1 \(Developer first delivery\):/gm, 'P1（开发者首次交付）：');
  s = s.replace(/^P2 \(Reviewer remediation after user authorization — builder verification, NOT independent review\):/gm, 'P2（用户授权后审核者整改 — 构建者自检，非独立审核）：');
  s = s.replace(/^P2 \(Developer correction after review\):/gm, 'P2（审核后开发者修正）：');
  s = s.replace(/^P3 \(Reviewer original audit\):/gm, 'P3（审核者原始审核）：');
  s = s.replace(/^P4 \(Reviewer recheck after correction\):/gm, 'P4（修正后审核者复审）：');
  s = s.replace(/^=== Final Verdict ===$/gm, '=== 最终裁决 ===');
  s = s.replace(/\(skipped — review passed\)/g, '（已跳过 — 审核通过）');
  s = s.replace(/\(skipped — the review produced no usable verdict, so no correction round was started\)/g, '（已跳过 — 审核未产生可用裁决，未启动修正轮）');
  s = s.replace(/\(skipped — the dispute is pending arbitration\)/g, '（已跳过 — 争议等待仲裁）');
  s = s.replace(/\(skipped — findings were not handed to a correction round\)/g, '（已跳过 — 审核发现未进入修正轮）');
  s = s.replace(/\(skipped — reason unknown\)/g, '（已跳过 — 原因未知）');
  s = s.replace(/^\(no report\)$/gm, '（无报告）');
  s = s.replace(/^\[observed\] workspace files changed after the review round \((\d+)→(\d+) files\) — whether the change actually fixes the findings still requires independent verification\.$/gm,
    '[观察到] 审核轮后工作区文件发生变化（$1→$2 个文件）— 变化是否确实修复问题仍需独立验证。');
  s = s.replace(/^\[first round only\] code changed during the first delivery, but no change was observed after the review round\. Reviewer findings raised against the corrected state are NOT confirmed as addressed\.$/gm,
    '[仅首轮] 首次交付期间代码有变化，但审核轮后未观察到变化；针对修正后状态提出的审核问题不能视为已解决。');
  s = s.replace(/^\[no change observed\] no source change was detected during this run\. If the reviewer raised actionable findings, they are NOT confirmed as fixed; if the developer disputes them, the dispute is pending arbitration\.$/gm,
    '[未观察到变化] 本次运行未检测到源码变化。若审核者提出可操作问题，不能视为已修复；若开发者提出异议，争议等待仲裁。');
  s = s.replace(/^\[no reviewer report\] no audit text was produced, so no correction could be assessed\.$/gm,
    '[无审核报告] 未产生审核文本，无法评估修正。');
  s = s.replace(/^\[unknown\] workspace fingerprint unavailable; correction cannot be assessed\.$/gm,
    '[未知] 工作区指纹不可用，无法评估修正。');
  s = s.replace(/^\[remediation note\] The Reviewer was user-authorized to directly fix its own findings\. This report is a builder verification \(the same model made and checked its own changes\)\. It does NOT constitute an independent review of the corrected artifact\.$/gm,
    '[整改说明] 审核者经用户授权直接修复其发现的问题。本报告属于构建者自检（同一模型修改并自检），不构成对修正产物的独立审核。');
  s = s.replace(/^\[HARNESS FACT SUMMARY — ([^;]+); NOT a Developer formal report\]$/gm, (_, label) => {
    const map = { 'Developer first delivery': '开发者首次交付', 'Developer correction': '开发者修正', 'Reviewer remediation': '审核者整改', 'Developer': '开发者', 'Reviewer': '审核者' };
    return `[系统事实摘要 — ${map[label] || label}；非开发者正式报告]`;
  });
  s = s.replace(/^task\.state = (\w+)$/gm, (_, st) => {
    const map = { COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', RUNNING: '执行中', WAITING: '等待中' };
    return `任务状态 = ${map[st] || st}（${st}）`;
  });
  s = s.replace(/^steps executed = (.+)$/gm, '已执行步骤 = $1');
  s = s.replace(/^write\/edit tool calls observed = (.+)$/gm, '观察到的写入/编辑工具调用 = $1');
  s = s.replace(/^tool calls = (\d+), failures = (\d+)$/gm, '工具调用 = $1，失败 = $2');
  s = s.replace(/^workspace files before review = (.+), after = (.+)$/gm, '审核前工作区文件数 = $1，审核后 = $2');
  s = s.replace(/^source change observed after review = yes$/gm, '审核后观察到源码变化 = 是');
  s = s.replace(/^source change observed after review = no$/gm, '审核后观察到源码变化 = 否');
  s = s.replace(/^source change observed after review = unknown$/gm, '审核后观察到源码变化 = 未知');
  s = s.replace(/^No formal written report was produced by the model; implementation rationale and design decisions were NOT supplied\.$/gm,
    '模型未输出正式书面报告；实现理由与设计决策未提供。');
  s = s.replace(/^Do NOT treat this summary as confirmation that any finding was fixed; verification requires independent tests\.$/gm,
    '不要把本摘要当作任何问题已修复的确认；验证仍需独立测试。');
  s = s.replace(/^PASS — structured verdict: no findings on review\. Code delivered as-is\.$/gm,
    'PASS — 结构化裁决：审核未发现问题。代码按原样交付。');
  s = s.replace(/^PASS — structured verdict: no findings on review\. Developer execution state was (\w+) \(see P1\); this delivery verdict rests on the Reviewer's independent evidence, not on the Developer's execution status\.$/gm,
    (_, st) => {
      const map = { COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', RUNNING: '执行中', WAITING: '等待中' };
      return `PASS — 结构化裁决：审核未发现问题。开发者执行状态为 ${map[st] || st}（见 P1）；本次交付裁决依据审核者的独立证据，而非开发者的执行状态。`;
    });
  s = s.replace(/^INCONCLUSIVE — reviewer produced no valid structured verdict after format completion\. Not auto-passed; submitted for human decision\.$/gm,
    'INCONCLUSIVE — 审核者补全格式后仍未给出有效结构化裁决，不自动通过，交由人工判断。');
  s = s.replace(/^DISPUTE — findings remain \(or recheck verdict invalid\) after one correction round\. Both reports preserved for human review\.$/gm,
    'DISPUTE — 一轮修正后仍存在审核发现（或复审裁决无效），两份报告均保留供人工复核。');
  s = s.replace(/^FINDINGS — review findings were handed to Developer for one correction round\. Whether each finding is resolved requires independent verification; see correction report above\.$/gm,
    'FINDINGS — 审核发现的问题已交给开发者进行一轮修正。每项问题是否解决仍需独立验证，见上方修正报告。');
  s = s.replace(/^\[audit facts\] review rounds: 1( \+ 1 recheck \(explicitly enabled\)| \(recheck disabled by default — no second review performed\)) \| correction rounds: (\d+) \| correction executor: (developer|reviewer|n\/a) \| developer execution state: (\w+) \| source change observed after review: (yes|no|unknown)$/gm,
    (_, recheck, rounds, executor, state, change) => {
      const sm = { COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', RUNNING: '执行中', WAITING: '等待中' };
      const em = { developer: '开发者', reviewer: '审核者', 'n/a': '不适用' };
      const cm = { yes: '是', no: '否', unknown: '未知' };
      return `[审核事实] 审核轮次：1${recheck ? ' + 1 次复审（显式启用）' : '（默认未启用复审，未执行第二轮审核）'} | 修正轮次：${rounds} | 修正执行者：${em[executor] || executor} | 开发者执行状态：${sm[state] || state} | 审核后观察到源码变化：${cm[change] || change}`;
    });
  return s;
}

function addMessage(role, text, intent, toolInfo) {
  if (role === 'assistant' && lang === 'zh' && typeof text === 'string') text = localizeDualReportText(text);
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  const roleSpan = document.createElement('div');
  roleSpan.className = 'role';
  roleSpan.textContent = role === 'user' ? t('you') : role === 'assistant' ? t('feather') : t('tool');
  const contentSpan = document.createElement('div');
  contentSpan.className = 'content';
  if (text && text.startsWith('&#')) {
    contentSpan.innerHTML = text;
  } else {
    contentSpan.textContent = text;
  }
  div.appendChild(roleSpan);
  div.appendChild(contentSpan);

 // 追加消息的意图徽章（问题/约束/改目标/任务）；历史回放同样显示
  if (intent && intent.kind) attachIntentBadge(div, intent.kind);

 // Tool bubbles are collapsible ( 工具调用应能够折叠展开)
  if (role === 'tool') {
    div.title = lang === 'zh' ? '点击展开/收起' : 'Click to expand/collapse';
    div.addEventListener('click', (e) => {
 // 如果点击的是"打开文件"按钮，不触发折叠
      if (e.target.classList.contains('file-open-btn')) return;
      div.classList.toggle('expanded');
    });

 // 文件相关工具 → 显示"打开文件"按钮
    if (toolInfo && toolInfo.filePath) {
      const btn = document.createElement('button');
      btn.className = 'file-open-btn';
      btn.textContent = t('openFile');
      btn.title = toolInfo.filePath;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFileTab(toolInfo.filePath, toolInfo.displayName);
      });
      div.appendChild(btn);
    }
  }

  chatMessages.appendChild(div);
  scrollChatToBottom();
  if (role === 'assistant' && typeof text === 'string' && text && !text.startsWith('&#')) {
    // 历史回放/一次性渲染的助手消息：校验真实存在的文件路径后再链接化（不改写不存在的路径）。
    void enhanceFileLinksIn(contentSpan);
  }
  return div;
}

/**
 * 【NRF-WO-115 P08 历史恢复】把一段连续的 tool 消息重建为默认折叠的工具组。
 * 【做什么】历史会话回放时，把 role=tool 的消息收进与实时路径相同的 .tool-group DOM 结构。
 * 【为什么】FEATURES 6357 记录：0.9.0 起历史回放不重建实时工具折叠组，工具记录被摊平成裸消息。
 * 【如何实现】复用实时路径的 .tool-group/.tool-status CSS 契约与计数语义：
 *   计数只认 toolCallId 去重（同一调用的多条消息不重复计）；成败只认结构化 outcome/errorCode，
 *   与实时 toolResultFailed 同契约，不从 content 文本猜测。不修改任何落盘数据。
 * 【与谁关联】selectSession（历史回放入口）、server.mjs /api/sessions/:id 透传的工具字段、
 *   style.css 的 .tool-group/.tool-status；不触碰 sendMessage 的实时 addToolMsg 路径。
 */
function buildRestoredToolGroup(toolMsgs) {
  const group = document.createElement('div');
  group.className = 'tool-group';
  group.innerHTML = `
    <div class="tool-group-header"><span class="tool-group-icon">⚙</span><span class="tool-group-label"></span></div>
    <div class="tool-group-body"></div>`;
  const header = group.querySelector('.tool-group-header');
  header.addEventListener('click', (e) => {
    const g = e.currentTarget.closest('.tool-group');
    if (g) g.classList.toggle('open');
  });
  const body = group.querySelector('.tool-group-body');
  const seen = new Set();
  let ok = 0, fail = 0;
  toolMsgs.forEach((m, idx) => {
    const key = m.toolCallId || ('__row_' + idx);
    const out = String(m.outcome || '').toUpperCase();
    const failed = Boolean(m.errorCode) || (out !== '' && out !== 'COMPLETED');
    const div = document.createElement('div');
    div.className = 'msg tool tool-grouped';
    if (m.toolCallId) div.dataset.toolId = m.toolCallId;
    const contentSpan = document.createElement('div');
    contentSpan.className = 'content';
    const text = String(m.content || '');
    if (text.startsWith('&#')) contentSpan.innerHTML = text;
    else contentSpan.textContent = text;
    div.appendChild(contentSpan);
    const st = document.createElement('span');
    st.className = 'tool-status' + (failed ? ' failed' : '');
    st.textContent = failed ? (lang === 'zh' ? '失败' : 'failed') : (lang === 'zh' ? '成功' : 'ok');
    div.appendChild(st);
    body.appendChild(div);
    // 计数按调用去重：同一 toolCallId 只计一次；无 id 的历史消息按行计。
    if (seen.has(key)) return;
    seen.add(key);
    if (failed) fail += 1; else ok += 1;
  });
  const total = seen.size;
  const label = group.querySelector('.tool-group-label');
  label.innerHTML = lang === 'zh'
    ? `工具调用 · ${total}次 · 成功${ok} · <span class="fail">失败${fail}</span>`
    : `Tool calls · ${total} · ok ${ok} · <span class="fail">failed ${fail}</span>`;
  return group;
}

/**
 * 【NRF-WO-115 P08 历史恢复】判断一段 assistant 文本是否为双 Agent 联合报告。
 * 【为什么】历史里 finalReport 以纯文本落盘，回放时需在保持原文本的前提下重建三段富结构；
 *   识别必须严格，避免把普通 assistant 回复误判为报告。
 * 【如何实现】要求同时出现 P1 段标记与（P2/P3/P4 或最终裁决）标记，与实时分块正则一致。
 */
function isDualReportText(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const hasP1 = /(^|\n\n)P1\s*[（(]/.test(text);
  const hasMore = /(^|\n\n)(P2|P3|P4)\s*[（(]/.test(text) || /(最终裁决|Final Verdict)/.test(text);
  return hasP1 && hasMore;
}

/**
 * 【NRF-WO-115 P08 历史恢复】在已渲染的 assistant 消息 content 容器内重建 dual-report 富结构。
 * 【怎么做】复用实时 runChampionTask 的 P1-P4 分块正则与 .dual-report/.dual-part DOM 契约，
 *   但作为独立函数只服务历史回放，不改动实时渲染函数（保护已验收路径）。
 * 【与谁关联】selectSession、localizeDualReportText（中文界面先翻译再分块）、enhanceFileLinksIn。
 */
function renderRestoredDualReport(contentEl, text) {
  const parts = String(text || '').split(/\n\n(?=P[1-4]\s*[（(]|=== (?:最终裁决|Final Verdict) ===)/);
  const wrap = document.createElement('div');
  wrap.className = 'dual-report';
  for (const part of parts) {
    if (!part.trim()) continue;
    const m = part.match(/^(P[1-4]\s*(?:\([^)]*\)|（[^）]*）))[:：]\n?([\s\S]*)$/);
    const block = document.createElement('div');
    block.className = 'dual-part';
    if (m) {
      const ti = document.createElement('span');
      ti.className = 'dual-part-title';
      ti.textContent = m[1];
      block.appendChild(ti);
      block.appendChild(document.createTextNode(m[2]));
    } else {
      block.textContent = part;
    }
    wrap.appendChild(block);
  }
  contentEl.innerHTML = '';
  contentEl.appendChild(wrap);
  // 历史回放不自动打开右侧预览，只做可点击链接化（与实时 autoOpenPreview 区分）。
  void enhanceFileLinksIn(wrap);
  return wrap;
}

/**
 * 为助手消息插入「思考过程」折叠块（思考型模型的 reasoning 内容）。
 * 【做什么】在 .content 之前插入一个可折叠区域，实时显示模型思考链。
 * 【为什么】qwen3.5 等思考模型先输出大量 reasoning，正文延迟；不展示会像"卡死"。
 * 【如何实现】button 切换 collapsed 类；.thinking-body 承载 reasoning 文本；
 * live 类表示"仍在思考"（显示脉冲点）。
 * 【与谁关联】sendMessage 的 SSE 循环（model.delta/reasoning、delta、done）。
 */
function ensureThinkingBlock(msgDiv) {
  const existing = msgDiv.querySelector('.thinking-block');
  if (existing) return existing;
  const block = document.createElement('div');
  block.className = 'thinking-block collapsed';
  block.innerHTML = `
    <button class="thinking-toggle" type="button">
      <span class="thinking-caret">▸</span>
      <span class="thinking-label">${esc(t('thinking'))}</span>
      <span class="thinking-len"></span>
    </button>
    <div class="thinking-body"></div>`;
  const content = msgDiv.querySelector('.content');
  if (content) msgDiv.insertBefore(block, content);
  else msgDiv.appendChild(block);
  const toggle = block.querySelector('.thinking-toggle');
  if (toggle) {
    toggle.onclick = (e) => {
      e.stopPropagation();
      block.classList.toggle('collapsed');
      const caret = block.querySelector('.thinking-caret');
      if (caret) caret.textContent = block.classList.contains('collapsed') ? '▸' : '▾';
    };
  }
  return block;
}

/** 在消息的 role 行上追加意图徽章 */
function attachIntentBadge(msgEl, kind) {
  const labelMap = {
    question: 'kindQuestion',
    constraint: 'kindConstraint',
    redirect: 'kindRedirect',
    task: 'kindTask',
    cancel: 'kindCancel',
    pause: 'kindPause',
  };
  const key = labelMap[kind];
  if (!key) return;
  const role = msgEl.querySelector('.role');
  if (!role) return;
  const badge = document.createElement('span');
  badge.className = 'intent-badge ' + kind;
  badge.textContent = t(key);
  role.appendChild(badge);
}

function addSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg system';
  div.textContent = text;
  chatMessages.appendChild(div);
  scrollChatToBottom();
}

// Auto-resize textarea
function autoResize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
}

// Settings Panel
// ── 设置中心：左导航 + 右内容，8 分类 ──
// 做什么：统一设置入口。导航切换分类，各分类加载/保存真实配置。
// 关联：/api/config(GET/PUT)、/api/config/save-model、/api/config/delete-model、
// /api/config/test、/api/sessions、/api/session-doc、/api/env。
// 不变约定：模型离线/无会话/左右栏收起时仍可打开；不改正在运行任务的模型绑定。
let scActiveCat = 'general';
function openSettings() {
  // 打开设置前，先关闭模型下拉与状态浮层，避免多层菜单叠加
  const mp = $('#model-picker-dropdown'); if (mp) mp.hidden = true;
  const sp = $('#status-popover'); if (sp) sp.classList.add('hidden');
  $('#settings-overlay').classList.remove('hidden');
  loadSettingsForCat(scActiveCat);
}
function closeSettings() {
  $('#settings-overlay').classList.add('hidden');
}
function setScCat(cat) {
  scActiveCat = cat;
  document.querySelectorAll('.sc-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  document.querySelectorAll('.sc-page').forEach((p) => p.hidden = p.dataset.page !== cat);
  loadSettingsForCat(cat);
}
// 各分类按需加载（避免打开时全部拉取）
async function loadSettingsForCat(cat) {
  if (cat === 'general') {
    loadConfig();
    // 工作区来自 /api/env（config 顶层不含 workspace）
    fetch('/api/env').then((r) => r.json()).then((d) => {
      const ws = $('#sc-workspace'); if (ws) ws.textContent = d.workspace || '';
    }).catch(() => {});
  } else if (cat === 'model') {
    loadConfig();
  } else if (cat === 'agent') {
    loadConfig(); // 回填 pref-steps
  } else if (cat === 'memory') {
    loadMemoryCat();
  } else if (cat === 'security') {
    loadSecurityCat();
  } else if (cat === 'about') {
    loadAboutCat();
  }
}

// 记忆分类：会话统计 + 项目约定 + 清理空会话
async function loadMemoryCat() {
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    const sessions = data.sessions || [];
    const total = sessions.length;
    const empty = sessions.filter((s) => !(s.messageCount > 0) && !(s.title)).length;
    const tt = $('#sc-sess-total'); if (tt) tt.textContent = String(total);
    const te = $('#sc-sess-empty'); if (te) te.textContent = String(empty);
    const dd = $('#sc-data-dir'); if (dd) dd.textContent = data.dataDir || '';
  } catch (e) { console.error('memory cat:', e); }
  // 项目约定（可编辑）
  try {
    const dr = await fetch('/api/session-doc');
    const d = await dr.json();
    const ap = $('#sc-agents-path'); if (ap) ap.textContent = d.path || '—';
    const af = $('#sc-agents-found'); if (af) {
      af.textContent = d.found ? t('memory.found') : t('memory.notFound');
      af.className = 'stat-v' + (d.found ? ' sc-on' : '');
    }
    const ta = $('#sc-agents-edit'); if (ta) ta.value = d.text || '';
  } catch (e) { /* 约定端点可能不存在，留空 */ }
}

// 保存 AGENTS.md（项目约定）
async function saveAgentsDoc() {
  const ta = $('#sc-agents-edit');
  const status = $('#sc-agents-save-status');
  if (!ta) return;
  if (status) { status.textContent = '…'; status.className = 'sc-save-status'; }
  try {
    const r = await fetch('/api/session-doc', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: ta.value }),
    });
    const d = await r.json();
    if (r.ok) {
      if (status) { status.textContent = t('memory.found'); status.className = 'sc-save-status sc-on'; }
      const af = $('#sc-agents-found'); if (af) { af.textContent = t('memory.found'); af.className = 'stat-v sc-on'; }
    } else {
      if (status) { status.textContent = d.error || t('memory.failed'); status.className = 'sc-save-status'; }
    }
  } catch (e) {
    if (status) { status.textContent = t('memory.failed'); status.className = 'sc-save-status'; }
    console.error('saveAgentsDoc:', e);
  }
}

// 安全分类：工作区保护 + 本地服务（只读展示真实状态）
function loadSecurityCat() {
  const scope = $('#sec-scope'); if (scope) scope.textContent = config?.workspace || '';
  const listen = $('#sec-listen'); if (listen) listen.textContent = `127.0.0.1:${location.port || 3000}`;
}

// 关于分类：版本 / Node / 环境 / 数据目录
async function loadAboutCat() {
  try {
    const r = await fetch('/api/env');
    const d = await r.json();
    const av = $('#about-version'); if (av) av.textContent = d.version || d.build || '—';
    const an = $('#about-node'); if (an) an.textContent = d.node || process_version;
    const ae = $('#about-env'); if (ae) ae.textContent = [d.os, d.arch].filter(Boolean).join(' · ') || '—';
    const ad = $('#about-data'); if (ad) ad.textContent = d.dataDir || '';
  } catch (e) {
    const an = $('#about-node'); if (an) an.textContent = '—';
  }
}

// 个性化指令保存（追加到 config.persona，计入系统提示）
async function savePersona() {
  const el = $('#sc-persona');
  const status = $('#sc-persona-status');
  try {
    await fetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persona: el.value.trim() }),
    });
    if (status) { status.textContent = t('persona.saved'); status.className = 'sc-save-status ok'; }
  } catch (e) {
    if (status) { status.textContent = t('persona.failed'); status.className = 'sc-save-status fail'; }
  }
}
async function clearPersona() {
  const el = $('#sc-persona');
  el.value = '';
  await savePersona();
  const status = $('#sc-persona-status');
  if (status) { status.textContent = t('persona.cleared'); status.className = 'sc-save-status ok'; }
}

// 清理空会话（独立确认，复用现有 DELETE /api/sessions/:id，只删空会话）
// 安全边界：仅删除 messageCount===0 且无 title 的会话（严格空会话定义），
// 不删除任何有真实历史/附件/任务状态的会话。逐个复用既有守卫端点，不新建危险批量删除接口。
async function cleanEmptySessions() {
  const status = $('#sc-sess-clean-status');
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    const empty = (data.sessions || []).filter((s) => !s.messageCount && !s.title);
    if (empty.length === 0) {
      if (status) { status.textContent = lang === 'zh' ? '没有可清理的空会话' : 'No empty sessions to clean'; status.className = 'sc-save-status ok'; }
      return;
    }
    const msg = lang === 'zh'
      ? `确定清理 ${empty.length} 个空会话（无消息、无标题）？此操作不可恢复。`
      : `Clean ${empty.length} empty sessions (no messages, no title)? This cannot be undone.`;
    if (!confirm(msg)) return;
    let cleaned = 0;
    for (const s of empty) {
      try {
        const dr = await fetch('/api/sessions/' + encodeURIComponent(s.id), { method: 'DELETE' });
        if (dr.ok) cleaned++;
      } catch { /* 单个失败不阻塞 */ }
    }
    loadSessions();
    loadSettingsForCat('memory');
    if (status) { status.textContent = t('memory.confirmed').replace('{n}', cleaned); status.className = 'sc-save-status ok'; }
  } catch (e) {
    if (status) { status.textContent = t('memory.failed'); status.className = 'sc-save-status fail'; }
  }
}

// 配置导出（默认排除 API Key）
async function exportConfig() {
  const status = $('#sc-io-status');
  try {
    const r = await fetch('/api/config');
    const d = await r.json();
    // 导出前剥离 apiKey
    const safe = { ...d, models: (d.models || []).map(({ apiKey, ...rest }) => ({ ...rest, hasKey: !!apiKey })) };
    const blob = new Blob([JSON.stringify({ format: 'feather-config', version: 1, ...safe }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'feather-config.json'; a.click();
    URL.revokeObjectURL(url);
    if (status) { status.textContent = t('data.exported'); status.className = 'sc-save-status ok'; }
  } catch (e) {
    if (status) { status.textContent = t('data.importInvalid'); status.className = 'sc-save-status fail'; }
  }
}
async function importConfig(file) {
  const status = $('#sc-io-status');
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !Array.isArray(data.models)) {
      if (status) { status.textContent = t('data.importInvalid'); status.className = 'sc-save-status fail'; }
      return;
    }
    // 预览确认：合并导入（不直接覆盖全部）
    const msg = lang === 'zh'
      ? `导入 ${data.models.length} 个模型（合并模式）。继续？`
      : `Import ${data.models.length} models (merge mode). Continue?`;
    if (!confirm(msg)) return;
    const r = await fetch('/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data, merge: true }) });
    if (!r.ok) throw new Error('import failed');
    if (status) { status.textContent = t('data.imported'); status.className = 'sc-save-status ok'; }
    loadConfig();
  } catch (e) {
    if (status) { status.textContent = t('data.importInvalid'); status.className = 'sc-save-status fail'; }
  }
}

// 会话导出（当前会话 → JSON + 提示可读性）
async function exportSession() {
  const status = $('#sc-sess-export-status');
  if (!currentSessionId) {
    if (status) { status.textContent = t('data.noSession'); status.className = 'sc-save-status fail'; }
    return;
  }
  try {
    const r = await fetch(`/api/sessions/${currentSessionId}/export`);
    if (!r.ok) throw new Error('export failed');
    const d = await r.json();
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `session-${currentSessionId}.json`; a.click();
    URL.revokeObjectURL(url);
    if (status) { status.textContent = t('data.exported'); status.className = 'sc-save-status ok'; }
  } catch (e) {
    if (status) { status.textContent = t('data.importInvalid'); status.className = 'sc-save-status fail'; }
  }
}

// 恢复默认布局（清 localStorage 记忆 + 重置）
function resetLayout() {
  localStorage.removeItem('feather-sidebar-w');
  localStorage.removeItem('feather-preview-w');
  closeSettings();
  location.reload();
}

// Model Edit Modal
function openModelEdit(idx) {
  const overlay = $('#model-edit-overlay');
  overlay.classList.remove('hidden');
  $('#model-edit-title').textContent = idx >= 0 ? t('editModelTitle') : t('addModelTitle');
  $('#model-edit-idx').value = idx;

  if (idx >= 0 && modelsCache[idx]) {
    const m = modelsCache[idx];
    $('#model-edit-name').value = m.name || '';
    $('#model-edit-base').value = m.baseURL || '';
    $('#model-edit-modelid').value = m.modelId || '';
    $('#model-edit-key').value = '';
    $('#model-edit-key').placeholder = m.hasKey ? '(has key — leave blank to keep)' : '(optional)';
    // KV（Context Window）回填：已保存值不在预设选项内时动态补一个 option，
    // 否则 select.value 赋不进去 → 显示/保存回吐默认 32768，用户改的 KV 被悄悄重置。
    {
      const sel = $('#model-edit-ctx');
      const ctxVal = String(m.contextWindow || 32768);
      if (![...sel.options].some((o) => o.value === ctxVal)) {
        const opt = document.createElement('option');
        opt.value = ctxVal;
        opt.textContent = `${lang === 'zh' ? '自定义' : 'Custom'} (${ctxVal})`;
        sel.appendChild(opt);
      }
      sel.value = ctxVal;
    }
    $('#model-edit-out').value = m.maxOutputTokens || 4096;
    const caps = m.capabilities || {};
    $('#model-edit-cap-vision').checked = caps.vision === true;
    $('#model-edit-cap-reasoning').checked = caps.reasoning === true;
    $('#model-edit-cap-tools').checked = caps.tools !== false;
    $('#model-edit-cap-streaming').checked = caps.streaming !== false;
    $('#model-edit-reasoning-effort').value = m.reasoningEffort || '';
    $('#model-edit-provider').value = m.provider || 'openai';
  } else {
    $('#model-edit-name').value = '';
    $('#model-edit-base').value = '';
    $('#model-edit-modelid').value = '';
    $('#model-edit-key').value = '';
    $('#model-edit-key').placeholder = '(optional)';
    $('#model-edit-ctx').value = '32768';
    $('#model-edit-out').value = 4096;
    $('#model-edit-provider').value = 'openai';
    $('#model-edit-cap-vision').checked = false;
    $('#model-edit-cap-reasoning').checked = false;
    $('#model-edit-cap-tools').checked = true;
    $('#model-edit-cap-streaming').checked = true;
    $('#model-edit-reasoning-effort').value = '';
  }
}

function closeModelEdit() {
  $('#model-edit-overlay').classList.add('hidden');
}

async function saveModel() {
  const idx = parseInt($('#model-edit-idx').value);
  const model = {
    name: $('#model-edit-name').value.trim(),
    baseURL: $('#model-edit-base').value.trim(),
    modelId: $('#model-edit-modelid').value.trim(),
    apiKey: $('#model-edit-key').value,
    provider: $('#model-edit-provider').value || 'openai',
    contextWindow: parseInt($('#model-edit-ctx').value) || 32768,
    maxOutputTokens: parseInt($('#model-edit-out').value) || 4096,
    capabilities: {
      vision: $('#model-edit-cap-vision').checked,
      reasoning: $('#model-edit-cap-reasoning').checked,
      tools: $('#model-edit-cap-tools').checked,
      streaming: $('#model-edit-cap-streaming').checked,
    },
    reasoningEffort: $('#model-edit-reasoning-effort').value || undefined,
  };
  if (!model.name || !model.baseURL || !model.modelId) return;

  await fetch('/api/config/save-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, idx }),
  });
  closeModelEdit();
  loadConfig();
  updateModelStatus();
}

// ── 附件管理（多模态交互）──────────────────────────────────────────
// 做什么：管理当前输入框中的附件（文件选择 / 拖放 / 粘贴），
// 上传到后端 /api/attachment，在发送时携带 attachmentIds。
// 有什么用：让用户在对话中附带文档和图片，支持视觉模型理解图片。
// 如何实现：FileReader 读 base64 → fetch 上传 → 附件卡片 UI → 发送时传 IDs。
// 关联：index.html 的 #attachment-cards 容器、#btn-attach 按钮、
// gui/server.mjs 的 POST /api/attachment 和 GET /api/sessions/attachments。
const attachments = []; // 当前消息的附件 [{id, filename, mime, size, isImage, thumbnail}]
const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.multiple = true;
fileInput.accept = '.txt,.md,.markdown,.json,.csv,.xml,.log,.py,.js,.mjs,.ts,.html,.css,.sh,.bat,.c,.h,.cpp,.java,.rs,.go,.rb,.php,.sql,.png,.jpg,.jpeg,.webp,.gif';
fileInput.style.display = 'none';
document.body.appendChild(fileInput);
fileInput.onchange = () => { handleFiles(fileInput.files); fileInput.value = ''; };

/** 处理文件列表（选择 / 拖放 / 粘贴统一入口） */
async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  const maxAttach = 8;
  const room = maxAttach - attachments.length;
  if (room <= 0) return;
  for (const file of files.slice(0, room)) {
    if (file.size > 10 * 1024 * 1024) continue; // 10MB 限制
    try {
      const b64 = await readFileAsBase64(file);
      const r = await fetch('/api/attachment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: currentSessionId,
          filename: file.name,
          mime: file.type || guessMime(file.name),
          data: b64,
        }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        console.warn('attachment upload failed:', d.error);
        continue;
      }
      const att = await r.json();
      att._file = file; // 本地引用（用于重试）
      attachments.push(att);
    } catch (e) {
      console.warn('attachment error:', e.message);
    }
  }
  renderAttachmentCards();
  updateSendState();
}

/** File → base64（不含 data: 前缀） */
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** 从文件名猜 MIME */
function guessMime(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const map = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif',
    txt:'text/plain', md:'text/markdown', json:'application/json', csv:'text/csv', xml:'application/xml',
    html:'text/html', css:'text/css', js:'text/javascript', py:'text/x-python', sh:'text/x-shellscript' };
  return map[ext] || 'application/octet-stream';
}

/** 格式化文件大小 */
function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/** 渲染附件卡片 */
function renderAttachmentCards() {
  const container = $('#attachment-cards');
  if (!container) return;
  container.innerHTML = '';
  for (const att of attachments) {
    const card = document.createElement('div');
    card.className = 'att-card';
    card.dataset.id = att.id;
    let thumbHtml = '';
    if (att.isImage && att.thumbnail) {
      thumbHtml = `<img class="att-thumb" src="${att.thumbnail}" alt="">`;
    } else {
      thumbHtml = `<span class="att-icon"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M4 1.5h5.5L13 5v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z"/><path d="M9 1.5V5h4"/></svg></span>`;
    }
    card.innerHTML = `${thumbHtml}
      <div class="att-info">
        <div class="att-name">${esc(att.filename)}</div>
        <div class="att-meta">${fmtSize(att.size)}</div>
      </div>
      <button class="att-remove" title="Remove" aria-label="Remove">&times;</button>`;
    card.querySelector('.att-remove').onclick = (e) => {
      e.stopPropagation();
      removeAttachment(att.id);
    };
    container.appendChild(card);
  }
}

/** 移除附件 */
function removeAttachment(id) {
  const idx = attachments.findIndex((a) => a.id === id);
  if (idx >= 0) attachments.splice(idx, 1);
  renderAttachmentCards();
  updateSendState();
}

/** 清空附件（发送后调用） */
function clearAttachments() {
  attachments.length = 0;
  renderAttachmentCards();
}

/** 拖放支持 */
function setupDropZone() {
  const wrap = $('#input-wrap');
  if (!wrap) return;
  ['dragenter', 'dragover'].forEach((ev) => {
    wrap.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); wrap.classList.add('drag-over'); });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    wrap.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); wrap.classList.remove('drag-over'); });
  });
  wrap.addEventListener('drop', (e) => {
    // 活跃文件拖入：dataTransfer 携带 workspace 相对路径（text/plain），
    // 预填"请仔细审阅 <path>"并聚焦输入框，用户可改后发送
    const droppedPath = e.dataTransfer?.getData('text/plain');
    if (droppedPath && isWorkspacePath(droppedPath)) {
      e.preventDefault();
      prefillReviewMessage(droppedPath);
      return;
    }
    if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
  });
  // 粘贴图片
  chatInput.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          // 给粘贴的图片一个文件名
          f.name = 'pasted-' + Date.now() + (f.type.includes('png') ? '.png' : f.type.includes('jpeg') ? '.jpg' : '.gif');
          files.push(f);
        }
      }
    }
    if (files.length) { e.preventDefault(); handleFiles(files); }
  });
}

/* 活跃文件拖入聊天框（方案 A 的拖拽交互）
   【做什么】把左栏活跃文件项拖到 #input-area 的输入框，松手后在输入框
             预填"请仔细审阅 <path>"，聚焦等待用户补充/发送。
   【为什么存在】拖拽是最直接地告诉 Agent"仔细看这个文件"的方式，比手敲路径快。
   【如何实现】文件项 dragstart 时写 dataTransfer text/plain = workspace 相对路径；
             drop 落到 #input-wrap 时，若内容是工作区路径（非系统文件）则预填。
             工作区路径只来自前端活跃列表（源自后端事件），不落绝对路径，
             与 /api/file 守卫一致（Fail-Closed：只接受 workspace 相对路径）。
   【与谁关联】renderActiveFiles() 的 dragstart、setupDropZone() 的 drop、
             #chat-input / sendMessage()。 */

/** 判断字符串是否是 workspace 相对路径（活跃文件拖入用，防误伤普通文件 drop）。
 * 判据：无盘符（如 J:\）、无绝对路径开头（/ 或 C:\），且不含 ..（防穿越）。 */
function isWorkspacePath(s) {
  if (!s) return false;
  if (s.includes('..')) return false;                       // 防路径穿越
  if (/^[A-Za-z]:[\\/]/.test(s)) return false;              // Windows 盘符绝对路径
  if (s.startsWith('/') && s !== '/') return false;          // 系统绝对路径
  return true;                                              // 相对路径（如 core/loop.mjs）
}

/** 预填审阅消息：把"请仔细审阅 <path>"追加到输入框并聚焦。 */
function prefillReviewMessage(p) {
  const box = $('#chat-input');
  if (!box) return;
  const text = `请仔细审阅 \`${p}\``;
  // 输入框已有内容则换行追加，避免覆盖用户已写的
  const prev = box.value;
  box.value = prev ? prev + '\n' + text : text;
  box.focus();
  autoResize();
  updateSendState();
}

/** 给活跃文件项的拖拽起点加视觉反馈：拖起时整个活跃文件区轻微高亮，
 * 提示"正在拖一个文件"。实际落点高亮由 #input-wrap 的 .drag-over 负责。 */
function wireActiveFilesDrop() {
  const block = $('#active-files');
  if (!block) return;
  block.addEventListener('dragstart', () => block.classList.add('af-dragging'));
  block.addEventListener('dragend', () => block.classList.remove('af-dragging'));
  // 整页拖拽结束兜底（dragend 可能在别处触发）
  window.addEventListener('dragend', () => block.classList.remove('af-dragging'));
}

// 原"一次一层目录浏览"loadFileBrowse 已移除：左栏改为活跃文件面板
// （见文件上方 Active Files Panel 模块），不再静态列举工作区目录。

// Event Wiring
function setupEvents() {
 // Send / Stop / Pause
  btnSend.onclick = sendMessage;
  btnStop.onclick = stopTask;
  btnPause.onclick = pauseTask;
  if (btnResume) btnResume.onclick = resumeTask; // 【NRF-WO-071 P05】恢复按钮绑定
  chatInput.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };
  chatInput.oninput = () => {
    autoResize();
    updateSendState();
  };

 // New session
  $('#btn-new-session').onclick = newSession;

 // Status panel toggle
  const btnPanel = $('#btn-toggle-panel');
  if (btnPanel) btnPanel.onclick = togglePanel;
  const btnMaxPreview = $('#btn-maximize-preview');
  if (btnMaxPreview) btnMaxPreview.onclick = () => setPreviewMaximized(!previewMaximized);
 // 窄屏侧栏抽屉（菜单按钮）
  const btnMenu = $('#btn-menu');
  if (btnMenu) btnMenu.onclick = toggleSidebarDrawer;
 // 视口跨断点时重新应用面板状态与侧栏响应式显示（窄屏加载→拉宽/最大化后自动恢复左栏）
  window.addEventListener('resize', () => { applyPanelState(); applyResponsiveSidebar(); });

 // 文件工作区
 // 右侧预览栏（初始无内容：宽屏常驻空态，窄屏收起）
 // 收起入口只有分界线把手 #btn-toggle-panel 一处，避免同一动作两个按钮
  renderPreviewTabs();
  syncPreviewChrome();
  const pvActions = $('#preview-actions');
  if (pvActions) pvActions.onclick = handlePreviewAction;

 // 底部状态条：整条可点击展开详情
  // 注意：状态栏内部有设置按钮等交互控件，点击它们必须阻止冒泡，
  // 否则会同时打开状态详情浮层，表现为"点一下出两个菜单"。
  if (statusBar) statusBar.onclick = toggleStatusPopover;
  const btnDocRefresh = $('#btn-doc-refresh');
  if (btnDocRefresh) btnDocRefresh.onclick = refreshCurrentDoc;

 // 活跃文件面板（替代原静态目录浏览）
 // 初始渲染空态 + 悬停展开 + 拖入聊天框落点
  renderActiveFiles();
  wireActiveFilesHover();
  wireActiveFilesDrop();
  bindChatScrollFollow();

 // Session search
  $('#session-search').oninput = loadSessions;

 // Collapse sidebar
  $('#btn-collapse').onclick = () => {
    $('#sidebar').classList.toggle('collapsed');
    sidebarUserCollapsed = $('#sidebar').classList.contains('collapsed');
    syncSidebarState();
  };

 // Settings
  // 阻止冒泡：设置按钮位于状态栏内，不拦截会连带触发 toggleStatusPopover，
  // 导致设置面板与状态浮层同时弹出（用户反馈"点一下出 2 个菜单"）。
  $('#btn-settings').onclick = (e) => {
    e.stopPropagation();
    openSettings();
  };
  $('#btn-close-settings').onclick = closeSettings;
  $('#settings-overlay').onclick = (e) => {
    if (e.target === $('#settings-overlay')) closeSettings();
  };

 // Theme
  $('#btn-theme').onclick = () => {
    const cur = document.documentElement.dataset.theme;
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('feather-theme', next);
    $('#pref-theme').value = next;
  };
  $('#pref-theme').onchange = (e) => {
    const v = e.target.value;
    localStorage.setItem('feather-theme', v);
    if (v === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      document.documentElement.dataset.theme = mq.matches ? 'dark' : 'light';
      // 跟随系统：监听变化
      if (!mq.addEventListener) return;
      mq.addEventListener('change', (ev) => {
        if (localStorage.getItem('feather-theme') === 'system') {
          document.documentElement.dataset.theme = ev.matches ? 'dark' : 'light';
        }
      });
    } else {
      document.documentElement.dataset.theme = v;
    }
  };

 // Language
  $('#btn-lang').onclick = () => {
    lang = lang === 'zh' ? 'en' : 'zh';
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    $('#btn-lang').textContent = lang === 'zh' ? 'EN' : '中';
    applyI18n();
    updateModelStatus();
  };
  $('#pref-lang').onchange = (e) => {
    lang = e.target.value;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    $('#btn-lang').textContent = lang === 'zh' ? 'EN' : '中';
    applyI18n();
    updateModelStatus();
  };

 // Model switch
  $('#select-model').onchange = async (e) => {
    try {
      await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeModel: e.target.value }),
      });
      loadConfig();
      updateModelStatus();
    } catch (err) {
      console.error('model switch:', err);
    }
  };

 // Test connection
  $('#btn-test-conn').onclick = async () => {
    const result = $('#test-result');
    result.textContent = t('testing');
    result.className = 'test-result';
    try {
      const r = await fetch('/api/config/test', { method: 'POST' });
      const data = await r.json();
      if (data.ok) {
        // 【修复】测试连接成功 ≠ 模型可用：/api/config/test 已返回 found（配置的 model ID 是否在服务端
        // 模型列表里）。此前只看 ok 显示 OK，模型 ID 写错时仍显示正常，真实聊天 404 立即 FAILED。
        if (data.found === false) {
          result.textContent = lang === 'zh'
            ? `已连通，但模型「${data.model}」不在服务端可用列表（${data.ids.length} 个）`
            : `Connected, but model "${data.model}" is not in the server list (${data.ids.length} available)`;
          result.className = 'test-result fail';
        } else {
          result.textContent = `OK (${data.ids.length} models)`;
          result.className = 'test-result ok';
        }
      } else {
        result.textContent = `FAIL: ${data.error}`;
        result.className = 'test-result fail';
      }
    } catch (e) {
      result.textContent = `FAIL: ${e.message}`;
      result.className = 'test-result fail';
    }
  };

 // Add model
  $('#btn-add-model').onclick = () => openModelEdit(-1);

 // 设置中心：导航切换 + ESC 关闭 + 各分类动作
  document.querySelectorAll('.sc-nav-item').forEach((b) => {
    b.onclick = () => setScCat(b.dataset.cat);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (previewMaximized) { setPreviewMaximized(false); return; }
    if (!$('#settings-overlay').classList.contains('hidden')) closeSettings();
  });
 // 语言持久化（写入 config.language，下次启动沿用）
  $('#pref-lang').onchange = (e) => {
    lang = e.target.value;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    $('#btn-lang').textContent = lang === 'zh' ? 'EN' : '中';
    applyI18n();
    updateModelStatus();
    fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: lang }) }).catch(() => {});
  };
 // 最大步数（保存全局 maxSteps）
  $('#pref-steps').onchange = async (e) => {
    const n = parseInt(e.target.value, 10);
    if (!n || n < 1 || n > 200) { e.target.value = 20; return; }
    await fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxSteps: n }) });
    if (config) config.maxSteps = n;
  };
 // 个性化指令
  $('#sc-persona-clear').onclick = clearPersona;
  $('#sc-persona').onchange = savePersona;
 // 服务端口（保存需重启生效）
  const btnSavePort = $('#btn-save-port');
  if (btnSavePort) btnSavePort.onclick = async (e) => {
    const n = parseInt($('#pref-port').value, 10);
    if (!n || n < 1 || n > 65535) { $('#pref-port').value = 3000; return; }
    const r = await fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ port: n }) });
    if (r.ok) {
      btnSavePort.textContent = '✓ ' + (t('general.savePort') === '保存' ? '已保存，重启生效' : 'Saved, restart to apply');
      setTimeout(() => { btnSavePort.textContent = t('general.savePort'); }, 2500);
    } else {
      btnSavePort.textContent = '✗';
      setTimeout(() => { btnSavePort.textContent = t('general.savePort'); }, 2000);
    }
  };
 // 布局恢复默认
  $('#sc-reset-layout').onclick = resetLayout;
 // 记忆：清理空会话 + 保存项目约定
  $('#sc-sess-clean').onclick = cleanEmptySessions;
  const btnSaveAgents = $('#btn-save-agents'); if (btnSaveAgents) btnSaveAgents.onclick = saveAgentsDoc;
 // 数据：导出/导入配置、导出会话
  $('#sc-export-cfg').onclick = exportConfig;
  $('#sc-import-cfg').onclick = () => $('#sc-import-file').click();
  $('#sc-import-file').onchange = (e) => { if (e.target.files[0]) importConfig(e.target.files[0]); e.target.value = ''; };
  $('#sc-export-sess').onclick = exportSession;

 // Model edit modal
  $('#btn-close-model-edit').onclick = closeModelEdit;
  $('#btn-cancel-model').onclick = closeModelEdit;
  $('#btn-save-model').onclick = saveModel;
  $('#model-edit-overlay').onclick = (e) => {
    if (e.target === $('#model-edit-overlay')) closeModelEdit();
  };

 // Keyboard: Escape closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSettings();
      closeModelEdit();
      setStatusPopover(false);
    }
  });
}

// Utility
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s || '';
  return d.innerHTML;
}

/* ─────────────── 最强AI（AI Champion）───────────────
   【做什么】比赛状态条（双方模型 + 星数）+ 裁决面板 + 最强AI 模式开关。
   【为什么】后端 API 不够，必须给用户真实操作入口；否则只是接口而非产品功能。
   【如何实现】星数一律以后端 /api/champion 返回为准；前端只渲染，不计算、不持久化，
     避免出现第二套账：积分只由后端账本维护。
   【与谁关联】gui/server.mjs 的 /api/champion*、/api/dual-agent；core/competition.mjs 账本。
   【不可破坏的约定】点星星只打开面板，不直接扣分；必须显式选择并确认才结算。
*/
// 最近一次双 Agent 任务的材料，供"委托调度 AI 裁决"使用
let lastDual = { goal: '', revReport: '', devReport: '', repairStatus: '' };

const champion = {
  enabled: false,
  competitionId: '',
  devModel: '',
  revModel: '',
  arbModel: '',
  initialStars: 1000,
  dev: { stars: 1000, model: '' },
  rev: { stars: 1000, model: '' },
  verdicts: [],
  // 【NRF-WO-064 P02/P07】整改执行者：'developer'（默认，原 Developer 整改）
  // | 'reviewer'（用户授权 Reviewer 直接整改，角色转换）。
  remediateExecutor: 'developer',
};

// 【NRF-WO-071 P02】自适应执行开关：后端已完整支持 /api/dual-agent 的 adaptive:true，
// 但此前前端从未接线（无开关、不传参数、不消费 started 决策）。这里补最小前端状态：
// 用户开启后，普通任务走 /api/dual-agent 由后端按任务难度自动决定单/双 Agent 与模型，
// 并把 started 事件里的决策（mode/执行模型/审核模型/原因）可视化。与 champion 互斥。
const adaptiveState = {
  enabled: false,
};


function champEl(id) { return document.getElementById(id); }

/** 当前配置中可用的真实模型 id（与最强AI下拉选项同口径，避免把失效历史值当成当前可用模型）。 */
function configuredModelIds() {
  return modelsCache.map((m) => m.modelId || m.model || m.name).filter(Boolean);
}

/** 当前活动模型的真实 id（activeModel 是配置条目名，真正模型 id 在 modelId/model）。 */
function activeConfiguredModelId() {
  const entryName = modelIndicatorText?.dataset.activeModel || '';
  const entry = modelsCache.find((m) => m.name === entryName) || modelsCache[0] || {};
  return entry.modelId || entry.model || entry.name || '';
}

/**
 * 解析最强AI角色（dev/rev）的当前模型：
 * - 已保存的选择必须在当前配置模型中，否则视为失效历史值；
 * - 失效时回退当前活动模型；
 * - 未配置任何模型时返回空串，界面显示“未配置模型”，不把历史竞赛模型名显示为可用模型。
 */
function resolveChampionModelId(side) {
  const ids = new Set(configuredModelIds());
  const stored = side === 'dev' ? champion.devModel : champion.revModel;
  if (stored && ids.has(stored)) return stored;
  const active = activeConfiguredModelId();
  if (active && ids.has(active)) return active;
  return '';
}

/** 最强AI模型标签：无可用配置时明确显示“未配置模型”，历史记录仅在提示中说明。 */
function championModelView(side) {
  const id = resolveChampionModelId(side);
  if (id) return { text: id, title: id };
  const historical = side === 'dev' ? champion.dev?.model : champion.rev?.model;
  const text = t('noModel');
  const title = historical
    ? (lang === 'zh' ? `历史竞赛模型：${historical}（当前未配置）` : `Previous contest model: ${historical} (not configured)`)
    : text;
  return { text, title };
}

function renderChampionBar() {
  const bar = champEl('champion-bar');
  if (!bar) return;
  bar.hidden = !champion.enabled;
  const ds = champEl('champ-dev-stars');
  const rs = champEl('champ-rev-stars');
  if (ds) ds.textContent = '★ ' + champion.dev.stars;
  if (rs) rs.textContent = '★ ' + champion.rev.stars;
  const dm = champEl('champ-dev-model');
  const rm = champEl('champ-rev-model');
  const devView = championModelView('dev');
  const revView = championModelView('rev');
  if (dm) { dm.textContent = devView.text; dm.title = devView.title; }
  if (rm) { rm.textContent = revView.text; rm.title = revView.title; }
  const btn = champEl('btn-champion');
  if (btn) btn.classList.toggle('on', champion.enabled);
}

async function loadChampionState() {
  try {
    const q = champion.competitionId ? ('?competitionId=' + encodeURIComponent(champion.competitionId)) : '';
    const r = await fetch('/api/champion' + q);
    const d = await r.json();
    if (!d.exists) {
      champion.verdicts = [];
      return d;
    }
    champion.competitionId = d.competitionId;
    champion.initialStars = d.initialStars;
    champion.dev = { stars: d.dev.stars, model: d.dev.model };
    champion.rev = { stars: d.rev.stars, model: d.rev.model };
    if (d.arbModel !== undefined) champion.arbModel = d.arbModel;
    champion.verdicts = d.verdicts || [];
    renderChampionBar();
    return d;
  } catch (e) {
    return null;
  }
}

async function ensureCompetition() {
  // 取真实模型 id：仅使用当前配置中有效的模型；无配置时不伪造模型名。
  const devModel = resolveChampionModelId('dev');
  const revModel = resolveChampionModelId('rev');
  const arbModel = configuredModelIds().includes(champion.arbModel) ? champion.arbModel : '';
  const body = {
    competitionId: champion.competitionId || undefined,
    initialStars: champion.initialStars || 1000,
    devModel: devModel || undefined,
    revModel: revModel || undefined,
    arbModel,
    conversationId: currentSessionId || '',
  };
  const r = await fetch('/api/champion/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  if (d.ok) {
    champion.competitionId = d.competitionId;
    champion.initialStars = d.initialStars;
    champion.dev = { stars: d.dev.stars, model: d.dev.model };
    champion.rev = { stars: d.rev.stars, model: d.rev.model };
    if (d.arbModel !== undefined) champion.arbModel = d.arbModel;
    renderChampionBar();
  }
  return d;
}

async function toggleChampion() {
  champion.enabled = !champion.enabled;
  // 【NRF-WO-071 P02】竞争模式与自适应互斥：开启竞争时关闭自适应，避免两套决策叠加。
  if (champion.enabled && adaptiveState.enabled) setAdaptiveEnabled(false);
  // 模式开关是用户选择，刷新后应保持（账本本身另有磁盘持久化）
  try { localStorage.setItem('feather-champion-mode', champion.enabled ? '1' : '0'); } catch { /* private mode */ }
  renderChampionBar();
  if (champion.enabled) {
    await ensureCompetition();
    setTaskStatus(t('champOn') || '最强AI 已开启：每位选手 1000 颗星', 'running');
    setTimeout(() => setTaskStatus('', ''), 2600);
  } else {
    setTaskStatus(t('champOff') || '已切回普通 Agent', '');
    setTimeout(() => setTaskStatus('', ''), 1800);
  }
}

// 【NRF-WO-071 P02】自适应开关：更新状态、按钮高亮、localStorage，刷新后可恢复。
function setAdaptiveEnabled(on) {
  adaptiveState.enabled = !!on;
  const btn = $('#btn-adaptive');
  if (btn) btn.classList.toggle('on', adaptiveState.enabled);
  try { localStorage.setItem('feather-adaptive-mode', adaptiveState.enabled ? '1' : '0'); } catch { /* private mode */ }
}
function toggleAdaptive() {
  const on = !adaptiveState.enabled;
  if (on && champion.enabled) {
    // 与竞争模式互斥：开启自适应时关闭竞争（竞争沿用固定双方模型，不需要自适应决策）
    champion.enabled = false;
    try { localStorage.setItem('feather-champion-mode', '0'); } catch { /* private mode */ }
    renderChampionBar();
  }
  setAdaptiveEnabled(on);
  setTaskStatus(on ? '自适应执行已开启：自动决定单/双 Agent 与模型' : '自适应已关闭', '');
  setTimeout(() => setTaskStatus('', ''), 2200);
}

// 【NRF-WO-071 P02】把 started 事件里的自适应决策渲染成用户可见的徽标，
// 让"当前单/双、Dev/Rev 实际模型、是否自适应、选择原因"可见，而非后台黑箱。
function renderAdaptiveDecision(d) {
  const area = $('#input-area');
  if (!area) return;
  let el = $('#adaptive-decision');
  if (!el) {
    el = document.createElement('div');
    el.id = 'adaptive-decision';
    el.className = 'adaptive-decision';
    area.insertBefore(el, area.firstChild);
  }
  if (!d || !d.adaptive) { el.hidden = true; el.textContent = ''; return; }
  const a = d.adaptive;
  const dev = d.devModel || a.executorName || '?';
  const rev = d.reviewerName || '—';
  const mode = a.mode === 'dual' ? '双 Agent' : '单 Agent';
  const zone = a.zone ? ` · 难度区 ${a.zone}` : '';
  const reasons = Array.isArray(a.reasons) && a.reasons.length ? ' · ' + a.reasons.join('；') : '';
  el.hidden = false;
  el.textContent = `自适应：${mode}${zone} · 施工=${dev} · 审核=${rev}${reasons}`;
}

/* ── 裁决面板 ──
 * 【做什么】渲染裁决面板的比分与裁决历史；所有可见文案按当前界面语言（zh/en）输出。
 * 【为什么】WO-081：中文界面原混有 Developer/Reviewer/Dev/Rev 等英文及内部 kind 标识。
 * 【如何实现】角色名/历史记录/类型/source 从 I18N champ 词条映射，未知值回退原始字段。
 * 【与谁关联】index.html #champ-modal（data-i18n）、I18N.champ、applyI18n（语言切换时重渲染）。
 */
function renderChampModal() {
  const score = champEl('champ-modal-score');
  if (score) {
    score.innerHTML = ''
      + '<div><span class="hl">' + esc(t('champ.roleDev')) + '</span> ' + champion.dev.stars + ' ★'
      + ' &nbsp;·&nbsp; <span class="hl">' + esc(t('champ.roleRev')) + '</span> ' + champion.rev.stars + ' ★</div>'
      + '<div style="color:var(--text-3);margin-top:4px">' + esc(t('champ.scoreTotal'))
      + (champion.dev.stars + champion.rev.stars) + ' / ' + (champion.initialStars * 2) + '</div>';
  }
  const list = champEl('champ-hist-list');
  if (list) {
    if (!champion.verdicts.length) {
      list.innerHTML = '<div class="champ-hist-item">' + esc(t('champ.historyEmpty')) + '</div>';
    } else {
      const kindMap = t('champ.verdictKind') || {};
      const srcMap = t('champ.source') || {};
      const corrTpl = t('champ.corrected');
      list.innerHTML = champion.verdicts.slice().reverse().slice(0, 12).map((v) => {
        const dd = v.delta ? (t('champ.roleDev') + ' ' + (v.delta.dev > 0 ? '+' : '') + v.delta.dev + ' / '
          + t('champ.roleRev') + ' ' + (v.delta.rev > 0 ? '+' : '') + v.delta.rev) : '';
        const corr = v.corrects ? corrTpl.replace('{id}', () => esc(v.corrects)) : '';
        return '<div class="champ-hist-item"><span class="hl">' + esc(kindMap[v.kind] || v.kind) + '</span> '
          + corr + ' · ' + esc(dd) + ' · ' + esc(srcMap[v.source] || v.source || '')
          + (v.reason ? '<br>' + esc(String(v.reason).slice(0, 160)) : '') + '</div>';
      }).join('');
    }
  }
}

function openChampModal() {
  const m = champEl('champ-modal');
  if (!m) return;
  m.hidden = false;
  renderChampModels();
  loadChampionState().then(() => { renderChampModal(); renderChampModels(); });
  renderChampModal();
}

function closeChampModal() {
  const m = champEl('champ-modal');
  if (m) m.hidden = true;
}

async function submitChampVerdict(kind, opts) {
  const o = opts || {};
  try {
    if (!champion.competitionId) await ensureCompetition();
    // 【NRF-WO-075 P02 修复】verdictId 此前用 Date.now()：同一裁决按钮双击（相隔 >1ms）
    // 产生两个不同 ID，绕过服务端按 verdictId 的幂等 → 同一结果重复扣/加星（已真实复现：
    // 1000/1000 → 998/1002）。最小修复：改为确定性 ID，由 (比赛 + 裁决类型 + 裁决理由)
    // 派生——重复点击同一决定得到同一 ID，服务端既有幂等自然拦截；不改任何积分规则。
    // 合法多轮靠不同 kind / 更正(corrects 走独立 ID 路径)区分，不受影响。
    const reason0 = o.reason || (kind + ' (user decision)');
    const stableHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
    const body = {
      competitionId: champion.competitionId,
      kind,
      verdictId: o.corrects ? undefined : ('v1:' + kind + ':' + stableHash(champion.competitionId + '|' + reason0)),
      reason: reason0,
      source: 'user',
      taskId: (typeof currentTaskId !== 'undefined' && currentTaskId) ? currentTaskId : '',
      ...(o.corrects ? { corrects: o.corrects } : {}),
    };
    const r = await fetch('/api/champion/verdict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (d.applied || d.duplicate) {
      const prevDev = champion.dev.stars;
      const prevRev = champion.rev.stars;
      champion.dev.stars = d.dev;
      champion.rev.stars = d.rev;
      renderChampionBar();
      // 轻量变化反馈
      const ds = champEl('champ-dev-stars');
      const rs = champEl('champ-rev-stars');
      if (ds && d.dev !== prevDev) {
        ds.classList.add(d.dev > prevDev ? 'up' : 'down');
        setTimeout(() => ds.classList.remove('up', 'down'), 520);
      }
      if (rs && d.rev !== prevRev) {
        rs.classList.add(d.rev > prevRev ? 'up' : 'down');
        setTimeout(() => rs.classList.remove('up', 'down'), 520);
      }
      await loadChampionState();
      renderChampModal();
    } else if (d.error) {
      setTaskStatus(t('champ.verdictFailed') + (d.message || d.error), '');
      setTimeout(() => setTaskStatus('', ''), 3200);
    }
  } catch (e) {
    setTaskStatus(t('champ.verdictReqFailed') + (e.message || e), '');
    setTimeout(() => setTaskStatus('', ''), 3200);
  }
}

/* ── 自适应任务执行（走 /api/dual-agent，adaptive:true） ──
 * 【NRF-WO-071 P02】后端已实现自适应决策与 started 事件下发，这里补前端消费者：
 * 不传 devModel/revModel（否则 server.mjs:478 的自适应条件不成立），由后端按难度决策；
 * 消费 started.adaptive 显示"单/双 + Dev/Rev 实际模型 + 原因"，消费 delta 渲染正文。
 * 与 runChampionTask 共用同一 /api/dual-agent 核心，只是不带 champion/账本参数。
 */
async function runAdaptiveTask(message) {
  const viewAtStart = sessionViewEpoch;
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('running'), 'running');
  startDualLive(message);
  startLiveStatus(lang === 'zh' ? '自适应执行 · 正在连接模型…' : 'Adaptive run · connecting to model…');
  currentAbort = new AbortController();
  renderAdaptiveDecision(null); // 清空上次决策徽标
  try {
    const r = await fetch('/api/dual-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 关键：只传 adaptive:true，不传 devModel/revModel/dev_model/rev_model，
      // 满足后端自适应触发条件；不带 champion → 普通双/单 Agent，不进竞赛账本。
      body: JSON.stringify({
        goal: message || '',
        adaptive: true,
        language: lang,
        sessionId: currentSessionId || undefined,
      }),
      signal: currentAbort.signal,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', content = '', assistantDiv = null;
    const toolPaths = new Map();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        const evLine = lines[i - 1];
        const ev = evLine && evLine.startsWith('event:') ? evLine.slice(6).trim() : 'delta';
        let d = null;
        try { d = JSON.parse(dataStr); } catch { continue; }
        if (viewAtStart !== sessionViewEpoch) continue;
        applyDualLiveEvent(ev, d);
        observeDualToolEvent(ev, d, toolPaths);
        if (ev === 'started') {
          renderAdaptiveDecision(d); // 显示本次自适应决策（单/双、模型、原因）
        } else if (ev === 'model.delta' || ev === 'delta') {
          const text = ev === 'delta' ? d.text : (d.type === 'text' ? d.delta : '');
          if (text) {
            content += text;
            if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
            const c = assistantDiv.querySelector('.content');
            if (c) c.textContent = content;
            updateLiveStatus({
              label: dualProgressText(d, lang === 'zh' ? '正在生成内容…' : 'Writing response…'),
              chars: content.length,
            });
            keepLiveStatusVisible();
          }
        } else if (ev === 'error') {
          setTaskStatus('自适应执行错误：' + (d.message || ''), '');
        }
      }
    }
    if (viewAtStart === sessionViewEpoch && !assistantDiv) {
      showEmptyState(false);
      assistantDiv = addMessage('assistant', content || '（自适应执行完成，无文本输出）');
    }
    if (viewAtStart === sessionViewEpoch && assistantDiv && content) {
      void enhanceFileLinksIn(assistantDiv.querySelector('.content'), { autoOpenPreview: true });
    }
  } catch (e) {
    if (e.name !== 'AbortError' && viewAtStart === sessionViewEpoch) {
      setTaskStatus('自适应执行失败：' + (e.message || e), '');
      setTimeout(() => setTaskStatus('', ''), 3200);
    }
  } finally {
    if (viewAtStart === sessionViewEpoch) {
      stopLiveStatus();
      chatInput.focus();
    }
    stopDualLive(viewAtStart);
    isRunning = false;
    updateSendState();
    btnStop.disabled = true;
    currentAbort = null;
  }
}

/* ── 最强AI 任务执行（走 /api/dual-agent） ── */
async function runChampionTask(message) {
  const viewAtStart = sessionViewEpoch;
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('champRunning') || '最强AI 协作中：开发者 → 审核者 → 开发者', 'running');
  // 发送后立刻给出可见反馈与底部实时统计，避免长推理期间界面看起来卡死。
  startDualLive(message);
  startLiveStatus(lang === 'zh' ? '最强AI · 正在准备竞赛…' : 'AI Champion · preparing…');
  currentAbort = new AbortController();

  try {
    if (!champion.competitionId) await ensureCompetition();
    const r = await fetch('/api/dual-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: message || '',
        devModel: resolveChampionModelId('dev') || undefined,
        revModel: resolveChampionModelId('rev') || undefined,
        champion: true,
        competitionId: champion.competitionId,
        initialStars: champion.initialStars,
        conversationId: currentSessionId || '',
        language: lang,
        // 【NRF-WO-065 P04】显式带会话 id：任务文本写入该会话事件流，刷新后可恢复
        sessionId: currentSessionId || undefined,
        // 【NRF-WO-064 P02】授权 Reviewer 直接整改（角色转换）
        remediateExecutor: champion.remediateExecutor === 'reviewer' ? 'reviewer' : 'developer',
      }),
      signal: currentAbort.signal,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let assistantDiv = null;
    let content = '';
    let finalPayload = null;
    const toolPaths = new Map();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        const evLine = lines[i - 1];
        const ev = evLine && evLine.startsWith('event:') ? evLine.slice(6).trim() : 'delta';
        let d = null;
        try { d = JSON.parse(dataStr); } catch { continue; }
        // 已切到其它会话：继续读完流让服务端任务收尾，但不写新会话界面。
        if (viewAtStart !== sessionViewEpoch) continue;
        applyDualLiveEvent(ev, d);
        observeDualToolEvent(ev, d, toolPaths);
        if (ev === 'started') {
          const model = d.devModel ? ` ${d.devModel}` : '';
          updateLiveStatus({
            label: lang === 'zh'
              ? `最强AI · 开发者${model} 正在开始…`
              : `AI Champion · Developer${model} starting…`,
          });
          keepLiveStatusVisible();
        } else if (ev === 'champion') {
          champion.initialStars = d.initialStars;
          champion.dev.stars = d.dev;
          champion.rev.stars = d.rev;
          renderChampionBar();
        } else if (ev === 'model.delta') {
          if (d.type === 'text' && d.delta) {
            content += d.delta;
            if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
            const c = assistantDiv.querySelector('.content');
            if (c) { c.textContent = content; c.scrollTop = c.scrollHeight; }
            updateLiveStatus({
              label: dualProgressText(d, lang === 'zh' ? '正在生成内容…' : 'Writing response…'),
              chars: content.length,
            });
            keepLiveStatusVisible();
          }
        } else if (ev === 'delta') {
          if (d.text) {
            content += d.text;
            if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
            const c = assistantDiv.querySelector('.content');
            if (c) c.textContent = content;
            updateLiveStatus({
              label: dualProgressText(d, lang === 'zh' ? '正在生成内容…' : 'Writing response…'),
              chars: content.length,
            });
            keepLiveStatusVisible();
          }
        } else if (ev === 'final') {
          finalPayload = d;
        } else if (ev === 'error') {
          setTaskStatus(t('champ.errorPrefix') + (d.message || ''), '');
        }
      }
    }

    // 保存裁决材料（原文，不改写）
    if (finalPayload) {
      lastDual = {
        goal: message || '',
        revReport: String(finalPayload.revResult?.result || ''),
        devReport: String(finalPayload.devSecond?.result || ''),
        repairStatus: finalPayload.repair?.status || '',
      };
    }

    // 渲染三部分联合报告（P1 交付 / P2 审核处理 / P3 Reviewer 原文）
    if (finalPayload) {
      const wrap = document.createElement('div');
      wrap.className = 'dual-report';
      const reportText = localizeDualReportText(String(finalPayload.finalReport || ''));
      const parts = reportText.split(/\n\n(?=P[1-4]\s*[（(]|=== (?:最终裁决|Final Verdict) ===)/);
      for (const part of parts) {
        if (!part.trim()) continue;
        const m = part.match(/^(P[1-4]\s*(?:\([^)]*\)|（[^）]*）))[:：]\n?([\s\S]*)$/);
        const block = document.createElement('div');
        block.className = 'dual-part';
        if (m) {
          const ti = document.createElement('span');
          ti.className = 'dual-part-title';
          ti.textContent = m[1];
          block.appendChild(ti);
          block.appendChild(document.createTextNode(m[2]));
        } else {
          block.textContent = part;
        }
        wrap.appendChild(block);
      }
      // 【NRF-WO-078 P01】分角色 Token 展示：Developer / Reviewer / 总计，
      // 复用 dual-report 容器（不新增页面）。仲裁 Token 在仲裁面板单独展示。
      // source/status 严格区分 measured/unavailable/pending，不把零值伪装为已测量。
      const usage = finalPayload?.usage;
      if (usage) {
        const tok = document.createElement('div');
        tok.className = 'dual-part';
        tok.style.cssText = 'font-size:12px;opacity:.85;border-top:1px solid rgba(128,128,128,.25);padding-top:8px;margin-top:8px';
        const stMap = t('champ.tokStatus') || {};
        const fmt = (label, x) => {
          const total = Number(x?.total ?? 0);
          const req = Number(x?.requests ?? 0);
          const st = x?.status || (x?.source === 'measured' ? 'measured' : 'unavailable');
          const markZh = st === 'measured' ? '' : `（${stMap[st] || st}）`;
          const markEn = st === 'measured' ? '' : ` (${stMap[st] || st})`;
          if (lang === 'zh') return `${label}：${total} Token / ${req} 次请求${markZh}`;
          return label + ': ' + total + ' tok / ' + req + ' req' + markEn;
        };
        tok.textContent = [fmt(t('champ.tokDev'), usage.developer), fmt(t('champ.tokRev'), usage.reviewer), fmt(t('champ.tokTotal'), usage.total)].join('  ·  ');
        wrap.appendChild(tok);
      }
      if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
      assistantDiv.querySelector('.content').innerHTML = '';
      assistantDiv.querySelector('.content').appendChild(wrap);
      void enhanceFileLinksIn(wrap, { autoOpenPreview: true });
      await loadChampionState();
    }
  } catch (e) {
    if (e.name !== 'AbortError' && viewAtStart === sessionViewEpoch) {
      setTaskStatus(t('champ.failPrefix') + e.message, '');
    }
  } finally {
    if (viewAtStart === sessionViewEpoch) {
      stopLiveStatus();
      chatInput.focus();
    }
    stopDualLive(viewAtStart);
    isRunning = false;
    updateSendState();
    btnStop.disabled = true;
    currentAbort = null;
    setTaskStatus('', '');
  }
}

/**
 * renderChampModels — 填充三方模型下拉（来自真实已配置模型，不硬编码）
 * 允许同一模型复用：各角色各持独立 Session，模型复用 ≠ 上下文复用。
 * 【NRF-WO-076 P01】新增仲裁模型 select：用户从已配置模型列表中选定独立仲裁模型，
 * 持久化到 localStorage + 比赛账本（via /api/champion/arb-model），刷新后恢复。
 */
function renderChampModels() {
  const ds = champEl('champ-dev-model-select');
  const rs = champEl('champ-rev-model-select');
  const ab = champEl('champ-arb-model-select');
  if (!ds || !rs) return;
  const opts = modelsCache.map((m) => {
    // 配置条目的真实模型 id 在 modelId（早期版本可能用 model）
    const id = m.modelId || m.model || m.name;
    return `<option value="${esc(id)}">${esc(id)}</option>`;
  }).join('');
  if (!opts) {
    // 无已配置模型：显式清空旧选项并禁用，避免残留历史模型看起来仍可选择/执行。
    const placeholder = `<option value="">${esc(t('noModel'))}</option>`;
    ds.innerHTML = placeholder;
    rs.innerHTML = placeholder;
    if (ab) ab.innerHTML = placeholder;
    ds.disabled = true;
    rs.disabled = true;
    if (ab) ab.disabled = true;
  } else {
    ds.disabled = false;
    rs.disabled = false;
    if (ab) ab.disabled = false;
    ds.innerHTML = opts;
    rs.innerHTML = opts;
    if (ab) ab.innerHTML = opts;
    const devId = resolveChampionModelId('dev');
    const revId = resolveChampionModelId('rev');
    if (devId) ds.value = devId;
    if (revId) rs.value = revId;
    if (ab) {
      if (!configuredModelIds().includes(champion.arbModel)) champion.arbModel = '';
      if (champion.arbModel) ab.value = champion.arbModel;
    }
  }
  if (!ds.dataset.bound) {
    ds.dataset.bound = '1';
    ds.addEventListener('change', () => {
      champion.devModel = ds.value;
      try { localStorage.setItem('feather-champ-dev-model', ds.value); } catch { /* ignore */ }
      renderChampionBar();
    });
  }
  if (!rs.dataset.bound) {
    rs.dataset.bound = '1';
    rs.addEventListener('change', () => {
      champion.revModel = rs.value;
      try { localStorage.setItem('feather-champ-rev-model', rs.value); } catch { /* ignore */ }
      renderChampionBar();
      loadChampionState().then(renderChampionBar);
    });
  }
  // 【NRF-WO-076 P01】仲裁模型变更：持久化到 localStorage + 比赛账本
  if (ab && !ab.dataset.bound) {
    ab.dataset.bound = '1';
    ab.addEventListener('change', async () => {
      champion.arbModel = ab.value;
      try { localStorage.setItem('feather-champ-arb-model', ab.value); } catch { /* ignore */ }
      renderChampionBar();
      // 持久化到比赛账本（已有比赛时）
      if (champion.competitionId) {
        try {
          await fetch('/api/champion/arb-model', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ competitionId: champion.competitionId, arbModel: ab.value }),
          });
        } catch { /* 账本写入失败不阻塞 UI，下次 create 会补 */ }
      }
    });
  }
}

let lastArbitration = null;

/* ── 仲裁面板渲染（NRF-WO-081 本地化）──
 * 【做什么】把 /api/champion/arbitrate 的结果渲染到裁决依据面板；所有可见文案走 I18N champ。
 * 【为什么】中文界面原混排 "结论：developer"、"reviewerClaim 或 developerRebuttal required" 等英文/内部标识；
 *           语言切换时也需要按新语言重渲染同一结果（不重新调用模型）。
 * 【如何实现】仲裁错误按 error 码映射为可操作的中文/英文提示（未知错误保留原始 message）；
 *           verdict 内部值（developer/reviewer/both-fault/insufficient）映射为角色结论文案。
 * 【与谁关联】requestArbitration、applyI18n、gui/server.mjs /api/champion/arbitrate 响应字段。
 */
function arbitrationErrorText(d) {
  if (d.error === 'need_material') return t('champ.errNeedMaterial');
  if (d.error === 'no_arbiter_model') return t('champ.errNoArbiterModel');
  return d.message || d.error || '';
}

function renderArbitrationBody(d) {
  const bodyEl = champEl('champ-arbiter-body');
  if (!bodyEl) return;
  if (!d) { bodyEl.textContent = t('champ.investigating'); return; }
  const adopt = champEl('champ-arbiter-adopt');
  if (d.ok && d.verdict) {
    const vMap = t('champ.arbVerdict') || {};
    const stMap = t('champ.tokStatus') || {};
    const lines = [
      t('champ.verdictLabel') + (vMap[d.verdict] || d.verdict),
      t('champ.reasonLabel') + (d.reason || t('champ.none')),
    ];
    if (d.evidence) lines.push(t('champ.evidenceLabel') + d.evidence);
    // 【NRF-WO-076 P01】显示独立性标记
    if (d.independent === false) lines.push(t('champ.nonIndependent'));
    // 【NRF-WO-078 P01】仲裁 Token 独立展示（与 Dev/Rev 分列，不入参赛者归因）
    const ud = d.usageDisplay;
    if (ud) {
      const st = ud.status || ud.source || 'unavailable';
      lines.push(t('champ.arbToken') + ud.totalTokens + ' tok / ' + ud.requests + ' req'
        + (st === 'measured' ? '' : ' (' + (stMap[st] || st) + ')'));
    }
    lines.push('');
    lines.push(t('champ.notSettled'));
    bodyEl.textContent = lines.join('\n');
    if (adopt) adopt.hidden = false;
  } else {
    const msg = [t('champ.noVerdict')];
    const cause = arbitrationErrorText(d);
    if (cause) msg.push(t('champ.cause') + cause);
    bodyEl.textContent = msg.join('\n');
    if (adopt) adopt.hidden = true;
  }
}

/**
 * requestArbitration — 委托调度 AI 独立裁决（不自动改星）
 * 只把工程材料送过去：不给任何一方星数，避免排名影响判断。
 */
async function requestArbitration() {
  const box = champEl('champ-arbiter-box');
  const bodyEl = champEl('champ-arbiter-body');
  if (box) box.hidden = false;
  renderArbitrationBody(null);

  const payload = {
    competitionId: champion.competitionId,
    // 【NRF-WO-076 P01】裁决模型 = 用户选定的仲裁模型（独立于参赛者）；
    // 未设定时回退当前有效的 Developer 模型（后端会标记 independent=false）。
    model: champion.arbModel || champion.devModel || undefined,
    requirement: lastDual.goal || '',
    reviewerClaim: lastDual.revReport || '',
    developerRebuttal: lastDual.devReport || '',
    testEvidence: lastDual.repairStatus ? ('repair status: ' + lastDual.repairStatus) : '',
    filesHint: 'inspect the workspace source files related to the requirement',
  };
  try {
    const r = await fetch('/api/champion/arbitrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    lastArbitration = d;
    if (!bodyEl) return;
    renderArbitrationBody(d);
  } catch (e) {
    if (bodyEl) bodyEl.textContent = t('champ.reqFailed') + (e.message || e);
    lastArbitration = null;
  }
}

function initChampion() {
  const toggle = champEl('btn-champion');
  if (toggle) toggle.addEventListener('click', toggleChampion);
  // 【NRF-WO-071 P02】自适应开关绑定与刷新恢复
  const adaptiveToggle = champEl('btn-adaptive');
  if (adaptiveToggle) adaptiveToggle.addEventListener('click', toggleAdaptive);
  const dev = champEl('champ-dev');
  const rev = champEl('champ-rev');
  if (dev) dev.addEventListener('click', openChampModal);
  if (rev) rev.addEventListener('click', openChampModal);
  const close = champEl('champ-close');
  if (close) close.addEventListener('click', closeChampModal);
  const modal = champEl('champ-modal');
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeChampModal(); });
  const actions = document.querySelector('.champ-modal-actions');
  if (actions) {
    actions.addEventListener('click', (e) => {
      const b = e.target.closest('[data-verdict]');
      // 【NRF-WO-081】reason 取 data-reason 的稳定原文（不随界面语言变化），
      // 避免同一裁决按钮在切换语言后生成不同 verdictId 造成重复结算；无 data-reason 时回退可见文本。
      if (b) submitChampVerdict(b.dataset.verdict, { reason: b.dataset.reason || b.textContent.trim() });
    });
  }
  const corr = champEl('champ-correct');
  if (corr) {
    corr.addEventListener('click', async () => {
      const last = champion.verdicts[champion.verdicts.length - 1];
      if (!last) { setTaskStatus(t('champ.noVerdictToCorrect'), ''); setTimeout(() => setTaskStatus('', ''), 2200); return; }
      // 【NRF-WO-071 P03 修复】更正必须是对原裁决的合法反向结算（delta 相反），
      // 与后端 competition.isValidCorrection 口径一致。零转移裁决（争议/证据不足/双方共同失误）
      // 没有可反转的星数，禁止 flip 成转移裁决——否则凭空转移星数、破坏守恒。
      // 只有 rev-found-defect ↔ rev-false-accusation、dev-delivered-clean ↔ rev-found-defect
      // 这类互逆对才允许更正。
      const CORRECTION_FLIP = {
        'rev-found-defect': 'rev-false-accusation',
        'rev-false-accusation': 'rev-found-defect',
        'dev-delivered-clean': 'rev-found-defect',
      };
      const flip = CORRECTION_FLIP[last.kind];
      if (!flip) {
        setTaskStatus(t('champ.noTransferNeeded'), '');
        setTimeout(() => setTaskStatus('', ''), 2200);
        return;
      }
      await submitChampVerdict(flip, { corrects: last.verdictId, reason: 'user correction of ' + last.verdictId });
    });
  }
  // 默认双方模型 = 当前活动配置模型；旧 localStorage/比赛账本中的模型值仅在当前仍配置时有效。
  const actId = activeConfiguredModelId();
  const validIds = new Set(configuredModelIds());
  try {
    const storedDev = localStorage.getItem('feather-champ-dev-model');
    const storedRev = localStorage.getItem('feather-champ-rev-model');
    const storedArb = localStorage.getItem('feather-champ-arb-model');
    champion.devModel = storedDev && validIds.has(storedDev) ? storedDev : actId;
    champion.revModel = storedRev && validIds.has(storedRev) ? storedRev : actId;
    // 【NRF-WO-076 P01】恢复仲裁模型选择（未设定/失效时为空，仲裁回退 Developer 并标记 non-independent）
    champion.arbModel = storedArb && validIds.has(storedArb) ? storedArb : '';
  } catch {
    champion.devModel = actId;
    champion.revModel = actId;
    champion.arbModel = '';
  }
  renderChampModels();

  // 【NRF-WO-064 P02/P07】授权 Reviewer 直接整改：用户显式勾选后才启用角色转换。
  // 默认不勾选（Developer 整改）。若 Reviewer 是付费云端模型，勾选会提示可能产生额外模型成本。
  const remedToggle = champEl('champ-remediate-toggle');
  if (remedToggle) {
    try { remedToggle.checked = localStorage.getItem('feather-champ-remediate') === '1'; } catch { /* ignore */ }
    remedToggle.addEventListener('change', () => {
      champion.remediateExecutor = remedToggle.checked ? 'reviewer' : 'developer';
      try { localStorage.setItem('feather-champ-remediate', remedToggle.checked ? '1' : '0'); } catch { /* ignore */ }
      renderChampionBar();
    });
  }
  // 调度 AI 裁决入口：点击只请求结论，不自动改星（用户必须再点"采纳"）
  const arbBtn = champEl('champ-arbitrate');
  if (arbBtn) arbBtn.addEventListener('click', requestArbitration);
  const arbClose = champEl('champ-arbiter-close');
  if (arbClose) arbClose.addEventListener('click', () => { const b = champEl('champ-arbiter-box'); if (b) b.hidden = true; });
  const arbAdopt = champEl('champ-arbiter-adopt');
  if (arbAdopt) {
    arbAdopt.addEventListener('click', async () => {
      if (!lastArbitration?.ok || !lastArbitration?.suggestedKind) return;
      await submitChampVerdict(lastArbitration.suggestedKind, {
        reason: 'scheduler-ai: ' + (lastArbitration.reason || ''),
      });
      const b = champEl('champ-arbiter-box'); if (b) b.hidden = true;
    });
  }
  const arbIgnore = champEl('champ-arbiter-ignore');
  if (arbIgnore) arbIgnore.addEventListener('click', () => {
    const b = champEl('champ-arbiter-box'); if (b) b.hidden = true;
  });

  loadChampionState().then(renderChampionBar);
  // 恢复上次的最强AI 模式选择（刷新不丢失用户选择；账本数值另由后端持久化）
  try {
    if (localStorage.getItem('feather-champion-mode') === '1') {
      champion.enabled = true;
      renderChampionBar();
      loadChampionState().then(renderChampionBar);
    }
  } catch { /* private mode */ }
  // 【NRF-WO-071 P02】恢复自适应开关；与竞争互斥（同时为 1 时以竞争优先，关闭自适应）
  try {
    const wasAdaptive = localStorage.getItem('feather-adaptive-mode') === '1';
    setAdaptiveEnabled(wasAdaptive && !champion.enabled);
  } catch { /* private mode */ }
  renderChampionBar();
}


init();

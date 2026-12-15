// GUI frontend logic: chat rendering, file preview (SVG/HTML/PNG/TXT/JSON), model settings, task control.

let currentSessionId = null;
let isRunning = false;
let lang = 'zh';
let modelStatusTimer = null;
let statusPanelTimer = null;
let currentAbort = null;
let modelsCache = [];
let previewOpen = null;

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
    panelStatus: '状态', panelModel: '模型', panelTask: '任务', panelContext: '上下文', panelRuntime: '运行',
    stModel: '当前模型', stConn: '连接', stBase: 'Base URL', stWindow: '上下文窗口',
    afTitle: '活跃文件', afHint: '悬停展开活跃文件',
    charsUnit: '字', stepUnit: '步',
    docEmpty: '左侧工作区选择文件，内容显示在这里；对话始终留在中间。',
    pvPath: '路径', pvCopy: '复制', pvDownload: '下载',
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
    attach: '附件（即将推出）',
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
    panelStatus: 'Status', panelModel: 'Model', panelTask: 'Task', panelContext: 'Context', panelRuntime: 'Runtime',
    stModel: 'Model', stConn: 'Link', stBase: 'Base URL', stWindow: 'Window',
    afTitle: 'Active files', afHint: 'Hover to expand active files',
    charsUnit: 'chars', stepUnit: 'steps',
    docEmpty: 'Select a file in the left panel to preview it here. The conversation stays in the center.',
    pvPath: 'Path', pvCopy: 'Copy', pvDownload: 'Download',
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
    attach: 'Attach (coming soon)',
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

const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const btnPause = $('#btn-pause');
const btnResume = $('#btn-resume');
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

function t(key) {
  const dict = I18N[lang] || {};
  const lookup = (d) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), d);
  return lookup(dict) ?? lookup(I18N.zh) ?? key;
}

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
  const scTitle = $('#sc-nav-title'); if (scTitle) scTitle.textContent = t('settings');
  const amLabel = $('#active-model-label'); if (amLabel) amLabel.textContent = t('activeModel');
  const tConn = $('#btn-test-conn'); if (tConn) tConn.textContent = t('testConn');
  $('#model-edit-title').textContent = lang === 'zh' ? t('addModelTitle') : t('addModelTitle');
  $('#btn-add-model').textContent = t('addModel');
  $('#pref-lang-label').textContent = t('language');
  $('#pref-theme-label').textContent = t('themeLabel');
  $('#pref-steps-label').textContent = t('maxSteps');
  $('#btn-save-model').textContent = t('save');
  $('#btn-cancel-model').textContent = t('cancel');
  const bn = $('#brand-name'); if (bn) bn.textContent = t('brandName');
  const bs = $('#brand-sub'); if (bs) bs.textContent = t('brandSub');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const v = t(el.dataset.i18n);
    if (typeof v === 'string') el.textContent = v;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    const v = t(el.dataset.i18nPh);
    if (typeof v === 'string') el.placeholder = v;
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const v = t(el.dataset.i18nTitle);
    if (typeof v === 'string') el.title = v;
  });
  const panelLabelMap = {
    '.panel-title': 'panelStatus',
    '#st-model': null,
  };
  const pt = document.querySelector('.panel-title');
  if (pt) pt.textContent = t('panelStatus');
  document.querySelector('#session-group-label') && ($('#session-group-label').textContent = t('recent'));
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
  const et = $('#empty-state .empty-title');
  const es = $('#empty-state .empty-sub');
  if (et) et.textContent = t('emptyTitle');
  if (es) es.textContent = t('emptySub');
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
  if (sessionTitle) sessionTitle.textContent = t('newChat');
  if (modelBadge && !modelBadge.dataset.activeModel) modelBadge.textContent = t('noModel');
  if (modelIndicatorText && !modelIndicatorText.dataset.activeModel) modelIndicatorText.textContent = '—';
  if (modelIndicator) modelIndicator.title = '';
  const handleBtn = $('#btn-toggle-panel');
  if (handleBtn) handleBtn.title = t('closePreview');
  const btnRefresh = $('#btn-doc-refresh');
  if (btnRefresh) btnRefresh.title = t('docReload');
  const btnAttach = $('#btn-attach');
  if (btnAttach) {
    btnAttach.title = t('attach');
    btnAttach.disabled = false;
    btnAttach.style.opacity = '';
    btnAttach.style.cursor = '';
    btnAttach.onclick = () => fileInput.click();
  }
  if (typeof renderChampionBar === 'function') renderChampionBar();
  if (typeof renderChampModal === 'function') renderChampModal();
  const champArbBox = document.getElementById('champ-arbiter-box');
  if (champArbBox && !champArbBox.hidden && typeof renderArbitrationBody === 'function') {
    renderArbitrationBody(lastArbitration || null);
  }
  loadSessions();
}

async function init() {
  const urlTheme = new URLSearchParams(location.search).get('theme');
  const savedTheme = urlTheme || localStorage.getItem('feather-theme') || 'light';
  document.documentElement.dataset.theme = savedTheme;
  $('#pref-theme').value = savedTheme === 'dark' ? 'dark' : 'light';

  initPanelDefault();
  initSidebarDefault();
  initResizeHandles();

  applyI18n();
  updateSendState();

  await loadConfig();
  await loadSessions();
  setupEvents();
  initModelPicker();
  initModelPresets();
  initDocViewToggle();
  initChampion();
  setupDropZone();
  updateModelStatus();
  modelStatusTimer = setInterval(updateModelStatus, 15000);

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

  if (new URLSearchParams(location.search).get('open') === 'settings') {
    openSettings();
    const scCat = new URLSearchParams(location.search).get('sc');
    if (scCat && ['general','model','personal','agent','memory','security','data','about'].includes(scCat)) {
      setTimeout(() => setScCat(scCat), 150);
    }
  }
  if (new URLSearchParams(location.search).get('panel') === 'open') {
    previewOpen = true;
  }
  const urlFile = new URLSearchParams(location.search).get('file');
  if (urlFile) {
    openFileTab(urlFile);
  }

  applyPanelState();
  startStatusPolling();
}

function applyPanelState() {
  if (!previewPanel) return;
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  const open = previewOpen === null ? !narrow : previewOpen === true;
  previewPanel.classList.remove('collapsed', 'expanded');
  if (narrow) {
    if (open) previewPanel.classList.add('expanded');
  } else if (!open) {
    previewPanel.classList.add('collapsed');
  }
  const btn = $('#btn-toggle-panel');
  if (btn) btn.style.transform = open ? '' : 'rotate(180deg)';
}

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

function initPanelDefault() {
  previewOpen = null;
}

function initSidebarDefault() {
  const sb = $('#sidebar');
  if (!sb) return;
  const narrow = window.matchMedia('(max-width: 900px)').matches;
  sb.classList.toggle('collapsed', narrow);
  syncSidebarState();
}

function syncSidebarState() {
  const sb = $('#sidebar');
  if (!sb) return;
  document.body.classList.toggle('sidebar-collapsed', sb.classList.contains('collapsed'));
}

function toggleSidebarDrawer() {
  const sb = $('#sidebar');
  if (!sb) return;
  sb.classList.toggle('collapsed');
  syncSidebarState();
}

   拖拽调整边栏宽度
             拖完写入 localStorage，下次打开沿用上次宽度。
             并夹到 min/max（侧栏 200–460，预览 240–640）→ mouseup 落盘。
             拖动期间 body.resizing 关掉 transition 并锁滚动，保证跟手不抖动。
   ═══════════════════════════════════════════════════════════════════════ */
const RESIZE_LIMITS = { sidebar: [200, 460], preview: [240, 640] };

function clampW(v, [lo, hi]) { return Math.max(lo, Math.min(hi, v)); }

function persistWidth(key, px) {
  try { localStorage.setItem(key, String(Math.round(px))); } catch (_) {}
}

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
      const cur = parseFloat(getComputedStyle(root).getPropertyValue(curVar)) || 0;
      const startW = cur || (side === 'sidebar' ? 272 : 340);

      document.body.classList.add('resizing');
      handle.classList.add('dragging');

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const next = clampW(side === 'sidebar' ? startW + dx : startW - dx, [lo, hi]);
        root.style.setProperty(curVar, next + 'px');
      };
      const onUp = () => {
        document.body.classList.remove('resizing');
        handle.classList.remove('dragging');
        const finalPx = parseFloat(root.style.getPropertyValue(curVar)) || startW;
        persistWidth(side === 'sidebar' ? 'feather-sidebar-w' : 'feather-preview-w', finalPx);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onUp);
    };
    handle.addEventListener('mousedown', onDown);
  }

  const applySaved = () => {
    if (window.matchMedia('(max-width: 1400px)').matches) return;
    const root = document.documentElement;
    const sw = readSavedWidth('feather-sidebar-w', null);
    if (sw) root.style.setProperty('--sidebar-w', clampW(sw, RESIZE_LIMITS.sidebar) + 'px');
    const pw = readSavedWidth('feather-preview-w', null);
    if (pw) root.style.setProperty('--preview-w', clampW(pw, RESIZE_LIMITS.preview) + 'px');
  };
  applySaved();

  startDrag(left, 'sidebar');
  startDrag(right, 'preview');
}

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
    setStat('#st-model', data.activeModel || null);
    setBarText('#sb-model', data.activeModel || null);
    setStat('#st-window',
      typeof data.contextWindow === 'number' ? `${fmtTokens(data.contextWindow)} tok` : null);
    renderCapabilityBadges(data);
  } catch (e) {
    console.error('loadConfig:', e);
  }
}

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

function renderModelPicker(data) {
  if (!modelPickerDropdown) return;
  modelPickerDropdown.innerHTML = '';
  const models = data.models || [];
  const active = data.activeModel;

  if (!models.length) {
    const empty = document.createElement('div');
    empty.className = 'mp-empty';
    empty.textContent = t('model.none');
    modelPickerDropdown.appendChild(empty);
  }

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
          renderModelPicker(data);
          const cards = document.querySelectorAll('.model-card');
          cards.forEach((c) => c.classList.toggle('active', c.dataset.name === m.name));
        }
      } catch (e) { console.error('switchModel:', e); }
    };
    modelPickerDropdown.appendChild(item);
  });

  const cfg = document.createElement('div');
  cfg.className = 'mp-config';
  cfg.innerHTML = '⚙ ' + t('model.configCustom');
  cfg.onclick = () => {
    modelPickerDropdown.hidden = true;
    openSettings('model');
  };
  modelPickerDropdown.appendChild(cfg);
}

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
      openModelEdit(-1);
      setTimeout(() => {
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

function initModelPicker() {
  if (!modelIndicator || !modelPickerDropdown) return;
  modelIndicator.onclick = (e) => {
    e.stopPropagation();
    const wasHidden = modelPickerDropdown.hidden;
    modelPickerDropdown.hidden = !wasHidden;
    if (wasHidden) {
      renderModelPicker(featherConfig);
    }
  };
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

async function loadSessions() {
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    const search = ($('#session-search')?.value || '').toLowerCase();
    sessionList.innerHTML = '';
    (data.sessions || []).forEach((s) => {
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
      sessionList.appendChild(div);
    });
  } catch (e) {
    console.error('loadSessions:', e);
  }
}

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
    const data = await r.json();
    currentSessionId = data.id;
    chatMessages.innerHTML = '';
    showEmptyState(true);
    sessionTitle.textContent = t('newChat');
    highlightSession(data.id);
    rememberSession(data.id);
    loadSessions();
    chatInput.focus();
  } catch (e) {
    console.error('newSession:', e);
  }
}

function rememberSession(id) {
  try { localStorage.setItem('feather-last-session', id); } catch (_) { /* 隐私模式忽略 */ }
}

async function selectSession(id) {
  currentSessionId = id;
  chatMessages.innerHTML = '';
  showEmptyState(true);
  highlightSession(id);
  sessionTitle.textContent = formatSessionLabel({ id });
  try {
    const r = await fetch('/api/sessions/' + id);
    if (!r.ok) return false;
    const data = await r.json();
    showEmptyState(data.messages.length === 0);
    for (const m of data.messages) {
      addMessage(m.role, m.content, m.intent);
    }
    if (data.lastTask) {
      const s = data.lastTask.state;
      if (s === 'RUNNING') setTaskStatus(t('running'), 'running');
      else if (s === 'WAITING') setTaskStatus(t('waitingState'), 'waiting');
      else if (s === 'COMPLETED') setTaskStatus(t('completed'), 'done');
    }
    rememberSession(id);
    refreshStatusPanel();
    return true;
  } catch (e) {
    console.error('loadHistory:', e);
    return false;
  }
}

async function deleteSession(id) {
  if (!confirm(t('confirmDeleteSession'))) return;
  try {
    await fetch('/api/sessions/' + id, { method: 'DELETE' });
    if (currentSessionId === id) {
      currentSessionId = null;
      chatMessages.innerHTML = '';
      showEmptyState(true);
      try { localStorage.removeItem('feather-last-session'); } catch (_) { /* ignore */ }
    }
    loadSessions();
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
      const sbLed = $('#sb-led');
      if (sbLed && !sbLed.classList.contains('ok') && !sbLed.classList.contains('warn')
          && !sbLed.classList.contains('bad')) {
        sbLed.className = 'sb-led ' + (cls === 'online' ? 'ok' : cls === 'warn' ? 'warn' : 'bad');
      }
      const stConn = $('#st-conn');
      if (stConn) {
        stConn.textContent = text;
        stConn.className = 'stat-v ' + (cls === 'online' ? 'ok' : cls === 'warn' ? 'warn' : 'bad');
      }
      const stBase = $('#st-base');
      if (stBase) stBase.textContent = data.baseURL || t('dash');
      modelStateSnapshot = data;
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

const DASH = '—';

function fmtMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

function fmtNum(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  return n.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
}

function fmtTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  if (n < 10000) return fmtNum(n);
  return `${(n / 1000).toFixed(1)}k`;
}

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
  } catch { /* 网络抖动不打断 UI */ }
}

function renderStatusPanel(s) {
  const upd = $('#panel-updated');
  if (upd) upd.textContent = s.updatedAt ? fmtAgo(s.updatedAt) : '';


  const task = s.task;
  setStat('#st-task-state', task?.state ?? null,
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

  const rt = s.runtime;
  setStat('#st-req', rt?.lastRequestAt ? fmtAgo(rt.lastRequestAt) : null);
  setStat('#st-ttft', typeof rt?.ttftMs === 'number' ? fmtMs(rt.ttftMs) : null);
  setStat('#st-resp', typeof rt?.lastDurationMs === 'number' ? fmtMs(rt.lastDurationMs) : null);
  setStat('#st-tokens', typeof rt?.totalTokens === 'number' ? fmtTokens(rt.totalTokens) : null);
  setStat('#st-reqs', typeof rt?.requests === 'number' ? fmtNum(rt.requests) : null);

  renderStatusBar(s);
}

function renderStatusBar(s) {
  const task = s.task;
  const ctx = s.context;
  const rt = s.runtime;

  const used = ctx?.estimatedTokens;
  const windowSize = ctx?.budget?.window;
  const hasCtx = typeof used === 'number' && typeof windowSize === 'number';

  const stepIdx = task?.stepIndex;
  const stepBudget = s.stepBudget;
  const hasStep = typeof stepIdx === 'number' && typeof stepBudget === 'number';
  const hasDur = typeof task?.durationMs === 'number';
  const hasTok = typeof rt?.totalTokens === 'number';

  setBarText('#sb-kv', hasCtx ? `${fmtTokens(used)} / ${fmtTokens(windowSize)}` : null);
  setBar('#sb-kvbar', hasCtx && windowSize > 0 ? used / windowSize : null);
  setBarText('#sb-step', hasStep ? `${stepIdx} / ${stepBudget} ${t('stepUnit')}` : null);
  setBarText('#sb-dur', hasDur ? fmtMs(task.durationMs) : null);
  setBarText('#sb-token', hasTok ? `${fmtTokens(rt.totalTokens)} tok` : null);

  const showGroup = (id, show) => { const g = $(id); if (g) g.hidden = !show; };
  showGroup('#grp-kv', hasCtx);
  showGroup('#grp-step', hasStep);
  showGroup('#grp-dur', hasDur);
  showGroup('#grp-token', hasTok);

  const led = $('#sb-led');
  if (led) {
    led.className = 'sb-led';
    if (task?.state === 'RUNNING') led.classList.add('ok');
    else if (task?.state === 'WAITING') led.classList.add('warn');
    else if (task?.state === 'FAILED' || task?.state === 'CANCELLED') led.classList.add('bad');
  }
}

function startStatusPolling() {
  if (statusPanelTimer) clearInterval(statusPanelTimer);
  refreshStatusPanel();
  statusPanelTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshStatusPanel();
  }, 2500);
}


const chatView = $('#chat-view');
const docContent = $('#doc-content');
const docPath = $('#doc-path');
let currentDocPath = null;
let docHtmlSource = null;
let docSvgSource = null;
let docViewMode = 'preview';
const openFiles = new Map();

async function openFileTab(filePath, displayName) {
  const name = displayName || filePath.split('/').pop() || filePath;
  openFiles.set(filePath, { name });
  currentDocPath = filePath;
  previewOpen = true;
  applyPanelState();
  renderPreviewTabs();
  await loadDocContent(filePath);
}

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

function showPreviewEmpty() {
  docPath.textContent = '';
  docHtmlSource = null;
  docSvgSource = null;
  _revokeSvgBlob();
  setDocViewToggle(false);
  docContent.className = 'doc-content markdown-body';
  docContent.innerHTML = `<div class="doc-empty">${esc(t('docEmpty'))}</div>`;
  syncPreviewChrome();
}

function syncPreviewChrome() {
  const actions = $('#preview-actions');
  if (actions) actions.hidden = !currentDocPath;
}

function closePreview() {
  previewOpen = false;
  applyPanelState();
}

function previewFeedback(msg) {
  const el = $('#pv-act-feedback');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(previewFeedback._t);
  previewFeedback._t = setTimeout(() => el.classList.remove('show'), 1600);
}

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
    }
  } catch (err) {
    previewFeedback('操作失败：' + err.message);
  }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
const SVG_EXT_RE = /\.svg$/i;


function setDocViewToggle(show) {
  const toggle = $('#doc-view-toggle');
  if (toggle) toggle.hidden = !show;
}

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

  _revokeSvgBlob();

  if (docSvgSource != null) {
    if (docViewMode === 'preview') {
      _svgBlobUrl = URL.createObjectURL(new Blob([docSvgSource], { type: 'image/svg+xml' }));
      docContent.className = 'doc-content doc-iframe-mode';
      docContent.innerHTML = `<div class="doc-svg-preview"><img class="doc-image" alt="" src="${_svgBlobUrl}"></div>`;
      const img = docContent.querySelector('.doc-svg-preview img');
      img.addEventListener('error', () => {
        _revokeSvgBlob();
        docSvgSource = docSvgSource;
        docViewMode = 'source';
        applyDocView();
      }, { once: true });
      _svgPreviewTimer = setTimeout(() => {
        const el = docContent.querySelector('.doc-svg-preview img');
        if (el && !el.complete && !el.naturalWidth) {
          _revokeSvgBlob();
          docViewMode = 'source';
          applyDocView();
        }
      }, 1500);
    } else {
      docContent.className = 'doc-content markdown-body';
      docContent.innerHTML = `<pre class="doc-plain-text">${esc(docSvgSource)}</pre>`;
    }
    docContent.scrollTop = 0;
    return;
  }

  if (docHtmlSource == null) return;

  if (docViewMode === 'preview') {
    docContent.className = 'doc-content doc-iframe-mode';
    docContent.innerHTML = '';
    const frame = document.createElement('iframe');
    frame.className = 'doc-html-preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
    frame.setAttribute('title', 'HTML 预览');
    frame.srcdoc = docHtmlSource;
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
  docContent.innerHTML = `<div class="doc-loading"><span class="doc-spinner"></span>${t('docLoading')}</div>`;
  docContent.className = 'doc-content';
  docPath.textContent = filePath;
  syncPreviewChrome();
  try {
    if (SVG_EXT_RE.test(filePath)) {
      const r = await fetch('/api/file?json=1&path=' + encodeURIComponent(filePath));
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        const errMsg = d.error || t('docError');
        docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(errMsg)}</div></div>`;
        docContent.className = 'doc-content';
        return;
      }
      const data = await r.json();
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
    if (IMAGE_EXT_RE.test(filePath)) {
      const name = filePath.split('/').pop();
      docContent.className = 'doc-content markdown-body';
      docContent.innerHTML = `<div class="doc-image-wrap"><img class="doc-image" alt="${esc(name)}"
        src="/api/file?raw=1&path=${encodeURIComponent(filePath)}"></div>`;
      docContent.scrollTop = 0;
      return;
    }
    const r = await fetch('/api/file?json=1&path=' + encodeURIComponent(filePath));
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      const errMsg = d.error || t('docError');
      docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(errMsg)}</div></div>`;
      docContent.className = 'doc-content';
      return;
    }
    const data = await r.json();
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
      docHtmlSource = data.content;
      docSvgSource = null;
      _revokeSvgBlob();
      setDocViewToggle(true);
      docViewMode = 'preview';
      applyDocView();
    } else {
      docHtmlSource = null;
      docSvgSource = null;
      _revokeSvgBlob();
      setDocViewToggle(false);
      docContent.innerHTML = `<pre class="doc-plain-text">${esc(data.content)}</pre>`;
    }
    docContent.scrollTop = 0;
  } catch (e) {
    docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(e.message)}</div></div>`;
    docContent.className = 'doc-content';
  }
}


function renderMarkdown(md) {
  if (!md) return '';
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let i = 0;
  let inList = false;
  let listType = '';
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

    if (line.trimStart().startsWith('```')) {
      closeList(); closeTable();
      const lang = line.trim().slice(3).trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]); i++;
      }
      i++;
      html += `<pre class="code-block"><code${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(codeLines.join('\n'))}</code></pre>`;
      continue;
    }

    if (line.includes('|') && line.trim().startsWith('|')) {
      if (i + 1 < lines.length && /^\|[\s\-:|]+\|/.test(lines[i + 1])) {
        closeList();
        const parseRow = (l) => l.split('|').map((c) => c.trim()).filter((c, idx, arr) => idx > 0 && idx < arr.length - 1 || (arr[0].trim() !== '' && idx === 0));
        const parseRow2 = (l) => {
          let cells = l.split('|').map((c) => c.trim());
          if (cells[0] === '') cells = cells.slice(1);
          if (cells[cells.length - 1] === '') cells = cells.slice(0, -1);
          return cells;
        };
        inTable = true;
        tableRows = [parseRow2(line)];
        i += 2;
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          tableRows.push(parseRow2(lines[i]));
          i++;
        }
        closeTable();
        continue;
      }
    }

    if (/^(\s*)(---+|\*\*\*+|___+)\s*$/.test(line)) {
      closeList(); closeTable();
      html += '<hr>';
      i++; continue;
    }

    const hMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hMatch) {
      closeList(); closeTable();
      const level = hMatch[1].length;
      html += `<h${level}>${inlineMd(hMatch[2])}</h${level}>`;
      i++; continue;
    }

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

    const ulMatch = /^(\s*)([-*+])\s+(.*)$/.exec(line);
    if (ulMatch) {
      closeTable();
      if (!inList || listType !== 'ul') {
        closeList();
        inList = true; listType = 'ul';
        html += '<ul>';
      }
      let content = ulMatch[3];
      const taskMatch = /^\[([ xX])\]\s*(.*)$/.exec(content);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        html += `<li class="task-item"><input type="checkbox" disabled ${checked ? 'checked' : ''}> ${inlineMd(taskMatch[2])}</li>`;
      } else {
        html += `<li>${inlineMd(content)}</li>`;
      }
      i++; continue;
    }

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

    if (line.trim() === '') {
      closeList(); closeTable();
      i++; continue;
    }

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

function inlineMd(text) {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, txt, href) => {
    if (/^(https?:\/\/|\/|#)/i.test(href)) {
      const safeHref = href.startsWith('http') ? href : href;
      return `<a href="${safeHref}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${txt}</a>`;
    }
    return txt;
  });
  return s;
}

function refreshCurrentDoc() {
  if (currentDocPath) {
    loadDocContent(currentDocPath);
  }
}


function extractFilePath(toolName, args) {
  if (!args) return null;
  if (['write_file', 'read_file', 'edit_file'].includes(toolName)) {
    return args.path || null;
  }
  if (toolName === 'list_directory') {
    return null;
  }
  return null;
}

   活跃文件面板（Active Files Panel）
             read_file / write_file / edit_file 时，对应文件实时出现在这里——
             读取=高亮，写入=文件名闪烁 + 红点。只展示最近 3–5 个活跃文件，
             不渲染完整目录树（"基于注意力的文件展示"）。文件项可拖进聊天框，
             松手预填"请仔细审阅 <path>"。
             在巡视哪些文件。联动后用户不仅看对话，还看 Agent 的活动领地，
             即"所见即所得的黑盒"。
             （见 core/loop.mjs emit('tool.call')），复用 extractFilePath() 抽路径，
             写入 activeFiles Map（路径 → {action:'read'|'write', ts}），
             按 ts 降序取前 5 个渲染到 #active-files-list。
             默认折叠：.active-files 加 .collapsed（列表隐藏，只留头部条）。
             悬停展开：mouseenter 移除 collapsed，mouseleave 若无任务则复原。
             #chat-input（拖拽落点）、style.css .active-files / .af-item。
   【不可破坏】不改动 /api/file 守卫、侧栏整栏收起(.collapsed)、拖拽调宽把手；
             只重写"工作区"这一区块的渲染，会话列表 / 设置 / 状态条不动。
   ═══════════════════════════════════════════════════════════════════════ */
const ACTIVE_MAX = 5;
const activeFiles = new Map();
const activeFlashes = new Set();

function fileGlyph(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['js', 'mjs', 'ts', 'jsx', 'tsx'].includes(ext)) return '</>';
  if (ext === 'json') return '{}';
  if (['md', 'txt'].includes(ext)) return '¶';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif'].includes(ext)) return '▣';
  if (ext === 'html') return '<>';
  return '·';
}

function trackActiveFile(path, action) {
  if (!path) return;
  const p = path.replace(/^\.\
  activeFiles.set(p, { action, ts: Date.now(), flashed: action === 'write' });
  renderActiveFiles();
  const block = $('#active-files');
  if (block) block.classList.remove('collapsed');
  if (action === 'write') flashActiveFile(p);
}

function flashActiveFile(p) {
  if (activeFlashes.has(p)) return;
  activeFlashes.add(p);
  const el = document.querySelector(`#active-files-list .af-item[data-path="${CSS.escape(p)}"]`);
  if (el) {
    el.classList.add('af-flash', 'af-dirty');
    clearTimeout(el._afTimer);
    el._afTimer = setTimeout(() => {
      el.classList.remove('af-flash');
      activeFlashes.delete(p);
    }, 1200);
  }
}

function renderActiveFiles() {
  const list = $('#active-files-list');
  if (!list) return;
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
    el.onclick = () => {
      openFileTab(p);
      info.flashed = false;
      renderActiveFiles();
    };
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', p);
      e.dataTransfer.effectAllowed = 'copy';
    });
    list.appendChild(el);
  }
}

function wireActiveFilesHover() {
  const block = $('#active-files');
  if (!block) return;
  block.addEventListener('mouseenter', () => block.classList.remove('collapsed'));
  block.addEventListener('mouseleave', () => {
    if (!isRunning) block.classList.add('collapsed');
  });
  const head = $('#af-header');
  if (head) head.onclick = () => block.classList.remove('collapsed');
}


function setTaskStatus(text, cls) {
  if (!taskStatus) return;
  taskStatus.textContent = text || '';
  taskStatus.className = 'task-status ' + (cls || '');
}

let flashTimer = null;
function flashTaskStatus(text) {
  if (!taskStatus) return;
  setTaskStatus(text, 'running');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    if (isRunning) setTaskStatus(t('running'), 'running');
  }, 1800);
}

async function sendMessage() {
  const msg = chatInput.value.trim();
  const hasAtts = attachments.length > 0;
  if (!msg && !hasAtts) return;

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
        if (btnResume) btnResume.style.display = '';
        btnStop.disabled = false;
        return;
      }
      if (d.action === 'no-running-task') {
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

function markLastUserMessage(kind) {
  if (!kind) return;
  const bubbles = chatMessages.querySelectorAll('.msg.user');
  const last = bubbles[bubbles.length - 1];
  if (last) attachIntentBadge(last, kind);
}

async function runChatTask(message, attachmentIds) {
  if (champion.enabled) {
    return runChampionTask(message);
  }
  if (adaptiveState.enabled) {
    return runAdaptiveTask(message);
  }
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('running'), 'running');
  currentAbort = new AbortController();

  try {
    const payload = { sessionId: currentSessionId, message: message || '' };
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
    let reasoningText = '';
    let thinkingBlock = null;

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
          switch (event) {
            case 'model.delta':
              if (d.type === 'reasoning' && d.delta) {
                reasoningText += d.delta;
                showEmptyState(false);
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
                if (!thinkingBlock) thinkingBlock = ensureThinkingBlock(assistantDiv);
                const body = thinkingBlock.querySelector('.thinking-body');
                if (body) {
                  body.textContent = reasoningText;
                  if (!thinkingBlock.classList.contains('collapsed')) body.scrollTop = body.scrollHeight;
                }
                const lenEl = thinkingBlock.querySelector('.thinking-len');
                if (lenEl) lenEl.textContent = `· ${reasoningText.length} ${t('charsUnit')}`;
                thinkingBlock.classList.add('live');
              }
              break;
            case 'delta':
              if (d.text) {
                showEmptyState(false);
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
                if (thinkingBlock) thinkingBlock.classList.remove('live');
                content += d.text;
                assistantDiv.querySelector('.content').textContent = content;
              }
              break;
            case 'tool.call':
              showEmptyState(false);
              {
                const fp = extractFilePath(d.name, d.arguments);
                addMessage('tool', `&#128295; ${esc(d.name)}(${esc(JSON.stringify(d.arguments || {}).slice(0, 120))})`, null,
                  fp ? { filePath: fp, displayName: fp.split('/').pop() } : null);
                if (fp) trackActiveFile(fp, d.name === 'read_file' ? 'read' : 'write');
              }
              break;
            case 'tool.result':
              {
                const fp = extractFilePath(d.name, null);
                let resultFp = null;
                if (d.name === 'read_file' && d.content) {
                  const m = /^(\S[\S\s]*?)\s+\[\d/.exec(d.content);
                  if (m) resultFp = m[1];
                }
                addMessage('tool', `&#128196; ${esc((d.content || '').slice(0, 300))}`, null,
                  resultFp ? { filePath: resultFp, displayName: resultFp.split('/').pop() } : null);
                if (resultFp) trackActiveFile(resultFp, 'read');
                if (d.name === 'write_file' || d.name === 'edit_file') {
                  if (d.outcome && d.outcome !== 'failed' && d.outcome !== 'error') {
                    for (const [p, info] of activeFiles) {
                      if (info.action === 'write' && !info.flashed) info.flashed = true;
                    }
                    renderActiveFiles();
                  }
                }
              }
              break;
            case 'task.waiting':
              if (!waitingShown) {
                addSystemMessage(t('taskWaiting'));
                waitingShown = true;
              }
              setTaskStatus(t('waitingState'), 'waiting');
              break;
            case 'model.recovered':
              addSystemMessage(t('taskRecovered'));
              setTaskStatus(t('running'), 'running');
              break;
            case 'done':
              const st = d.state || 'COMPLETED';
              setTaskStatus(st === 'COMPLETED' ? t('completed') : st, st === 'COMPLETED' ? 'done' : 'error');
              if (thinkingBlock) thinkingBlock.classList.remove('live');
              if (assistantDiv && !content) {
                const el = assistantDiv.querySelector('.content');
                if (el) {
                  el.innerHTML = `<span class="thinking-empty">${esc(st === 'COMPLETED'
                    ? t('thinkingNoContent')
                    : t('thinkingStopped') + ' (' + st + ')')}</span>`;
                }
              }
              if (d.usage?.total_tokens) {
                connStatusMain.textContent = `${t('completed')} (${d.usage.total_tokens} tok)`;
                connStatusMain.className = 'conn-status online';
              }
              break;
            case 'error':
              setTaskStatus('Error: ' + d.message, 'error');
              addMessage('tool', `&#9888; ${esc(d.message)}`);
              break;
          }
        } catch {}
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      setTaskStatus('Error: ' + e.message, 'error');
      addMessage('tool', `&#9888; ${esc(e.message)}`);
    }
  }

  isRunning = false;
  btnStop.disabled = true;
  updateSendState();
  currentAbort = null;
  updateModelStatus();
  refreshStatusPanel();
  chatInput.focus();
}

function updateSendState() {
  btnSend.disabled = chatInput.value.trim().length === 0 && attachments.length === 0;
  btnStop.disabled = !isRunning;
  btnPause.style.display = isRunning ? '' : 'none';
  if (btnResume) btnResume.style.display = 'none';
}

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
  if (btnResume) btnResume.style.display = 'none';
  currentAbort = null;
  refreshStatusPanel();
}

async function pauseTask() {
  const sid = currentSessionId;
  if (!sid) return;
  try {
    const r = await fetch('/api/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, message: '暂停' }),
    });
    const d = await r.json().catch(() => ({}));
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

function addMessage(role, text, intent, toolInfo) {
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

  if (intent && intent.kind) attachIntentBadge(div, intent.kind);

  if (role === 'tool') {
    div.title = lang === 'zh' ? '点击展开/收起' : 'Click to expand/collapse';
    div.addEventListener('click', (e) => {
      if (e.target.classList.contains('file-open-btn')) return;
      div.classList.toggle('expanded');
    });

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
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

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
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function autoResize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
}

let scActiveCat = 'general';
function openSettings() {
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
async function loadSettingsForCat(cat) {
  if (cat === 'general') {
    loadConfig();
    fetch('/api/env').then((r) => r.json()).then((d) => {
      const ws = $('#sc-workspace'); if (ws) ws.textContent = d.workspace || '';
    }).catch(() => {});
  } else if (cat === 'model') {
    loadConfig();
  } else if (cat === 'agent') {
    loadConfig();
  } else if (cat === 'memory') {
    loadMemoryCat();
  } else if (cat === 'security') {
    loadSecurityCat();
  } else if (cat === 'about') {
    loadAboutCat();
  }
}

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

function loadSecurityCat() {
  const scope = $('#sec-scope'); if (scope) scope.textContent = config?.workspace || '';
  const listen = $('#sec-listen'); if (listen) listen.textContent = `127.0.0.1:${location.port || 3000}`;
}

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
      try { await fetch('/api/sessions/' + s.id, { method: 'DELETE' }); cleaned++; } catch { /* 单个失败不阻塞 */ }
    }
    loadSessions();
    loadSettingsForCat('memory');
    if (status) { status.textContent = t('memory.confirmed').replace('{n}', cleaned); status.className = 'sc-save-status ok'; }
  } catch (e) {
    if (status) { status.textContent = t('memory.failed'); status.className = 'sc-save-status fail'; }
  }
}

async function exportConfig() {
  const status = $('#sc-io-status');
  try {
    const r = await fetch('/api/config');
    const d = await r.json();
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

function resetLayout() {
  localStorage.removeItem('feather-sidebar-w');
  localStorage.removeItem('feather-preview-w');
  closeSettings();
  location.reload();
}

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
    $('#model-edit-ctx').value = m.contextWindow || 32768;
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

const attachments = [];
const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.multiple = true;
fileInput.accept = '.txt,.md,.markdown,.json,.csv,.xml,.log,.py,.js,.mjs,.ts,.html,.css,.sh,.bat,.c,.h,.cpp,.java,.rs,.go,.rb,.php,.sql,.png,.jpg,.jpeg,.webp,.gif';
fileInput.style.display = 'none';
document.body.appendChild(fileInput);
fileInput.onchange = () => { handleFiles(fileInput.files); fileInput.value = ''; };

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  const maxAttach = 8;
  const room = maxAttach - attachments.length;
  if (room <= 0) return;
  for (const file of files.slice(0, room)) {
    if (file.size > 10 * 1024 * 1024) continue;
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
      att._file = file;
      attachments.push(att);
    } catch (e) {
      console.warn('attachment error:', e.message);
    }
  }
  renderAttachmentCards();
  updateSendState();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function guessMime(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const map = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif',
    txt:'text/plain', md:'text/markdown', json:'application/json', csv:'text/csv', xml:'application/xml',
    html:'text/html', css:'text/css', js:'text/javascript', py:'text/x-python', sh:'text/x-shellscript' };
  return map[ext] || 'application/octet-stream';
}

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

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

function removeAttachment(id) {
  const idx = attachments.findIndex((a) => a.id === id);
  if (idx >= 0) attachments.splice(idx, 1);
  renderAttachmentCards();
  updateSendState();
}

function clearAttachments() {
  attachments.length = 0;
  renderAttachmentCards();
}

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
    const droppedPath = e.dataTransfer?.getData('text/plain');
    if (droppedPath && isWorkspacePath(droppedPath)) {
      e.preventDefault();
      prefillReviewMessage(droppedPath);
      return;
    }
    if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
  });
  chatInput.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          f.name = 'pasted-' + Date.now() + (f.type.includes('png') ? '.png' : f.type.includes('jpeg') ? '.jpg' : '.gif');
          files.push(f);
        }
      }
    }
    if (files.length) { e.preventDefault(); handleFiles(files); }
  });
}

             预填"请仔细审阅 <path>"，聚焦等待用户补充/发送。
             drop 落到 #input-wrap 时，若内容是工作区路径（非系统文件）则预填。
             工作区路径只来自前端活跃列表（源自后端事件），不落绝对路径，
             与 /api/file 守卫一致（Fail-Closed：只接受 workspace 相对路径）。
             #chat-input / sendMessage()。 */

function isWorkspacePath(s) {
  if (!s) return false;
  if (s.includes('..')) return false;
  if (/^[A-Za-z]:[\\/]/.test(s)) return false;
  if (s.startsWith('/') && s !== '/') return false;
  return true;
}

function prefillReviewMessage(p) {
  const box = $('#chat-input');
  if (!box) return;
  const text = `请仔细审阅 \`${p}\``;
  const prev = box.value;
  box.value = prev ? prev + '\n' + text : text;
  box.focus();
  autoResize();
  updateSendState();
}

function wireActiveFilesDrop() {
  const block = $('#active-files');
  if (!block) return;
  block.addEventListener('dragstart', () => block.classList.add('af-dragging'));
  block.addEventListener('dragend', () => block.classList.remove('af-dragging'));
  window.addEventListener('dragend', () => block.classList.remove('af-dragging'));
}

function setupEvents() {
  btnSend.onclick = sendMessage;
  btnStop.onclick = stopTask;
  btnPause.onclick = pauseTask;
  if (btnResume) btnResume.onclick = resumeTask;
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

  $('#btn-new-session').onclick = newSession;

  const btnPanel = $('#btn-toggle-panel');
  if (btnPanel) btnPanel.onclick = togglePanel;
  const btnMenu = $('#btn-menu');
  if (btnMenu) btnMenu.onclick = toggleSidebarDrawer;
  window.addEventListener('resize', () => applyPanelState());

  renderPreviewTabs();
  syncPreviewChrome();
  const pvActions = $('#preview-actions');
  if (pvActions) pvActions.onclick = handlePreviewAction;

  if (statusBar) statusBar.onclick = toggleStatusPopover;
  const btnDocRefresh = $('#btn-doc-refresh');
  if (btnDocRefresh) btnDocRefresh.onclick = refreshCurrentDoc;

  renderActiveFiles();
  wireActiveFilesHover();
  wireActiveFilesDrop();

  $('#session-search').oninput = loadSessions;

  $('#btn-collapse').onclick = () => {
    $('#sidebar').classList.toggle('collapsed');
    syncSidebarState();
  };

  $('#btn-settings').onclick = (e) => {
    e.stopPropagation();
    openSettings();
  };
  $('#btn-close-settings').onclick = closeSettings;
  $('#settings-overlay').onclick = (e) => {
    if (e.target === $('#settings-overlay')) closeSettings();
  };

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

  $('#btn-test-conn').onclick = async () => {
    const result = $('#test-result');
    result.textContent = t('testing');
    result.className = 'test-result';
    try {
      const r = await fetch('/api/config/test', { method: 'POST' });
      const data = await r.json();
      if (data.ok) {
        result.textContent = `OK (${data.ids.length} models)`;
        result.className = 'test-result ok';
      } else {
        result.textContent = `FAIL: ${data.error}`;
        result.className = 'test-result fail';
      }
    } catch (e) {
      result.textContent = `FAIL: ${e.message}`;
      result.className = 'test-result fail';
    }
  };

  $('#btn-add-model').onclick = () => openModelEdit(-1);

  document.querySelectorAll('.sc-nav-item').forEach((b) => {
    b.onclick = () => setScCat(b.dataset.cat);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#settings-overlay').classList.contains('hidden')) closeSettings();
  });
  $('#pref-lang').onchange = (e) => {
    lang = e.target.value;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    $('#btn-lang').textContent = lang === 'zh' ? 'EN' : '中';
    applyI18n();
    updateModelStatus();
    fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: lang }) }).catch(() => {});
  };
  $('#pref-steps').onchange = async (e) => {
    const n = parseInt(e.target.value, 10);
    if (!n || n < 1 || n > 200) { e.target.value = 20; return; }
    await fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxSteps: n }) });
    if (config) config.maxSteps = n;
  };
  $('#sc-persona-clear').onclick = clearPersona;
  $('#sc-persona').onchange = savePersona;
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
  $('#sc-reset-layout').onclick = resetLayout;
  $('#sc-sess-clean').onclick = cleanEmptySessions;
  const btnSaveAgents = $('#btn-save-agents'); if (btnSaveAgents) btnSaveAgents.onclick = saveAgentsDoc;
  $('#sc-export-cfg').onclick = exportConfig;
  $('#sc-import-cfg').onclick = () => $('#sc-import-file').click();
  $('#sc-import-file').onchange = (e) => { if (e.target.files[0]) importConfig(e.target.files[0]); e.target.value = ''; };
  $('#sc-export-sess').onclick = exportSession;

  $('#btn-close-model-edit').onclick = closeModelEdit;
  $('#btn-cancel-model').onclick = closeModelEdit;
  $('#btn-save-model').onclick = saveModel;
  $('#model-edit-overlay').onclick = (e) => {
    if (e.target === $('#model-edit-overlay')) closeModelEdit();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSettings();
      closeModelEdit();
      setStatusPopover(false);
    }
  });
}

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s || '';
  return d.innerHTML;
}

     避免出现第二套账：积分只由后端账本维护。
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
  remediateExecutor: 'developer',
};

const adaptiveState = {
  enabled: false,
};

function champEl(id) { return document.getElementById(id); }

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
  if (dm) dm.textContent = champion.devModel || champion.dev.model || '—';
  if (rm) rm.textContent = champion.revModel || champion.rev.model || '—';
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
  const entryName = modelIndicatorText?.dataset.activeModel || '';
  const entry = modelsCache.find((m) => m.name === entryName) || modelsCache[0] || {};
  const activeModelId = entry.modelId || entry.model || entry.name || '';
  const body = {
    competitionId: champion.competitionId || undefined,
    initialStars: champion.initialStars || 1000,
    devModel: champion.devModel || activeModelId,
    revModel: champion.revModel || activeModelId,
    arbModel: champion.arbModel || '',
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
  if (champion.enabled && adaptiveState.enabled) setAdaptiveEnabled(false);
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

function setAdaptiveEnabled(on) {
  adaptiveState.enabled = !!on;
  const btn = $('#btn-adaptive');
  if (btn) btn.classList.toggle('on', adaptiveState.enabled);
  try { localStorage.setItem('feather-adaptive-mode', adaptiveState.enabled ? '1' : '0'); } catch { /* private mode */ }
}
function toggleAdaptive() {
  const on = !adaptiveState.enabled;
  if (on && champion.enabled) {
    champion.enabled = false;
    try { localStorage.setItem('feather-champion-mode', '0'); } catch { /* private mode */ }
    renderChampionBar();
  }
  setAdaptiveEnabled(on);
  setTaskStatus(on ? '自适应执行已开启：自动决定单/双 Agent 与模型' : '自适应已关闭', '');
  setTimeout(() => setTaskStatus('', ''), 2200);
}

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

async function runAdaptiveTask(message) {
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('running'), 'running');
  currentAbort = new AbortController();
  renderAdaptiveDecision(null);
  try {
    const r = await fetch('/api/dual-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: message || '',
        adaptive: true,
        sessionId: currentSessionId || undefined,
      }),
      signal: currentAbort.signal,
    });
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', content = '', assistantDiv = null;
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
        if (ev === 'started') {
          renderAdaptiveDecision(d);
        } else if (ev === 'model.delta' || ev === 'delta') {
          const text = ev === 'delta' ? d.text : (d.type === 'text' ? d.delta : '');
          if (text) {
            content += text;
            if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
            const c = assistantDiv.querySelector('.content');
            if (c) c.textContent = content;
          }
        } else if (ev === 'error') {
          setTaskStatus('自适应执行错误：' + (d.message || ''), '');
        }
      }
    }
    if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', content || '（自适应执行完成，无文本输出）'); }
  } catch (e) {
    setTaskStatus('自适应执行失败：' + (e.message || e), '');
    setTimeout(() => setTaskStatus('', ''), 3200);
  }
}

async function runChampionTask(message) {
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('champRunning') || '最强AI 协作中：开发者 → 审核者 → 开发者', 'running');
  currentAbort = new AbortController();

  if (!champion.competitionId) await ensureCompetition();

  try {
    const r = await fetch('/api/dual-agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: message || '',
        devModel: champion.devModel || undefined,
        revModel: champion.revModel || undefined,
        champion: true,
        competitionId: champion.competitionId,
        initialStars: champion.initialStars,
        conversationId: currentSessionId || '',
        sessionId: currentSessionId || undefined,
        remediateExecutor: champion.remediateExecutor === 'reviewer' ? 'reviewer' : 'developer',
      }),
      signal: currentAbort.signal,
    });

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let assistantDiv = null;
    let content = '';
    let finalPayload = null;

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

        if (ev === 'champion') {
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
          }
        } else if (ev === 'delta') {
          if (d.text) {
            content += d.text;
            if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
            const c = assistantDiv.querySelector('.content');
            if (c) c.textContent = content;
          }
        } else if (ev === 'final') {
          finalPayload = d;
        } else if (ev === 'error') {
          setTaskStatus(t('champ.errorPrefix') + (d.message || ''), '');
        }
      }
    }

    if (finalPayload) {
      lastDual = {
        goal: message || '',
        revReport: String(finalPayload.revResult?.result || ''),
        devReport: String(finalPayload.devSecond?.result || ''),
        repairStatus: finalPayload.repair?.status || '',
      };
    }

    if (finalPayload) {
      const wrap = document.createElement('div');
      wrap.className = 'dual-report';
      const parts = String(finalPayload.finalReport || '').split(/\n\n(?=P[123] \()/);
      for (const part of parts) {
        if (!part.trim()) continue;
        const m = part.match(/^(P[123] \([^)]*\)):\n?([\s\S]*)$/);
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
          const mark = st === 'measured' ? '' : ' (' + (stMap[st] || st) + ')';
          return label + ': ' + total + ' tok / ' + req + ' req' + mark;
        };
        tok.textContent = [fmt(t('champ.tokDev'), usage.developer), fmt(t('champ.tokRev'), usage.reviewer), fmt(t('champ.tokTotal'), usage.total)].join('  ·  ');
        wrap.appendChild(tok);
      }
      if (!assistantDiv) { showEmptyState(false); assistantDiv = addMessage('assistant', ''); }
      assistantDiv.querySelector('.content').innerHTML = '';
      assistantDiv.querySelector('.content').appendChild(wrap);
      await loadChampionState();
    }
  } catch (e) {
    if (e.name !== 'AbortError') setTaskStatus(t('champ.failPrefix') + e.message, '');
  } finally {
    isRunning = false;
    updateSendState();
    btnStop.disabled = true;
    setTaskStatus('', '');
  }
}

function renderChampModels() {
  const ds = champEl('champ-dev-model-select');
  const rs = champEl('champ-rev-model-select');
  const ab = champEl('champ-arb-model-select');
  if (!ds || !rs) return;
  const opts = modelsCache.map((m) => {
    const id = m.modelId || m.model || m.name;
    return `<option value="${esc(id)}">${esc(id)}</option>`;
  }).join('');
  if (!opts) return;
  ds.innerHTML = opts;
  rs.innerHTML = opts;
  if (ab) ab.innerHTML = opts;
  if (champion.devModel) ds.value = champion.devModel;
  if (champion.revModel) rs.value = champion.revModel;
  if (ab && champion.arbModel) ab.value = champion.arbModel;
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
  if (ab && !ab.dataset.bound) {
    ab.dataset.bound = '1';
    ab.addEventListener('change', async () => {
      champion.arbModel = ab.value;
      try { localStorage.setItem('feather-champ-arb-model', ab.value); } catch { /* ignore */ }
      renderChampionBar();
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
    if (d.independent === false) lines.push(t('champ.nonIndependent'));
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

async function requestArbitration() {
  const box = champEl('champ-arbiter-box');
  const bodyEl = champEl('champ-arbiter-body');
  if (box) box.hidden = false;
  renderArbitrationBody(null);

  const payload = {
    competitionId: champion.competitionId,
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
      if (b) submitChampVerdict(b.dataset.verdict, { reason: b.dataset.reason || b.textContent.trim() });
    });
  }
  const corr = champEl('champ-correct');
  if (corr) {
    corr.addEventListener('click', async () => {
      const last = champion.verdicts[champion.verdicts.length - 1];
      if (!last) { setTaskStatus(t('champ.noVerdictToCorrect'), ''); setTimeout(() => setTaskStatus('', ''), 2200); return; }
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
  const entryName0 = modelIndicatorText?.dataset.activeModel || '';
  const entry0 = modelsCache.find((m) => m.name === entryName0) || modelsCache[0] || {};
  const actId = entry0.modelId || entry0.model || entry0.name || '';
  try {
    champion.devModel = localStorage.getItem('feather-champ-dev-model') || champion.devModel || actId;
    champion.revModel = localStorage.getItem('feather-champ-rev-model') || champion.revModel || actId;
    champion.arbModel = localStorage.getItem('feather-champ-arb-model') || champion.arbModel || '';
  } catch {
    if (!champion.devModel) champion.devModel = actId;
    if (!champion.revModel) champion.revModel = actId;
  }
  renderChampModels();

  const remedToggle = champEl('champ-remediate-toggle');
  if (remedToggle) {
    try { remedToggle.checked = localStorage.getItem('feather-champ-remediate') === '1'; } catch { /* ignore */ }
    remedToggle.addEventListener('change', () => {
      champion.remediateExecutor = remedToggle.checked ? 'reviewer' : 'developer';
      try { localStorage.setItem('feather-champ-remediate', remedToggle.checked ? '1' : '0'); } catch { /* ignore */ }
      renderChampionBar();
    });
  }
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
  try {
    if (localStorage.getItem('feather-champion-mode') === '1') {
      champion.enabled = true;
      renderChampionBar();
      loadChampionState().then(renderChampionBar);
    }
  } catch { /* private mode */ }
  try {
    const wasAdaptive = localStorage.getItem('feather-adaptive-mode') === '1';
    setAdaptiveEnabled(wasAdaptive && !champion.enabled);
  } catch { /* private mode */ }
  renderChampionBar();
}

init();

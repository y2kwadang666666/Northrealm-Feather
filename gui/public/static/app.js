/**
 * 【做什么】Feather GUI 前端逻辑：三栏工作台（会话导航 / 对话 / 状态面板）+
 * SSE 流式对话 + 模型状态与健康监测展示 + 模型 CRUD + 中英双语 + 深浅主题。
 * 【为什么存在】 Premium Glass UI：把 GUI 做成可长期使用的 Agent 工作台，
 * 不重写 Agent 核心，不改后端契约。
 * 【如何实现】纯原生 JavaScript，零第三方依赖。所有数据来自 /api/*。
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

//  State
let currentSessionId = null;
let isRunning = false;
let lang = 'zh';
let modelStatusTimer = null;
let statusPanelTimer = null;
let currentAbort = null;
let modelsCache = [];
let previewOpen = null; // 右侧预览栏开合：null = 跟随视口默认（宽屏常驻 / 窄屏收起）

//  I18N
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
    taskRecovered: '模型服务已恢复，正在继续任务。',
    typeMsg: '输入消息…（Enter 发送，Shift+Enter 换行）',
    modelSettings: '设置', activeModel: '当前模型', testConn: '测试连接',
    testing: '检测中…', close: '关闭',
    thinking: '思考中…',
    models: '模型', preferences: '偏好', language: '语言', themeLabel: '主题',
    light: '浅色', dark: '深色', maxSteps: '最大步数',
    addModel: '+ 添加模型', editModel: '编辑模型', addModelTitle: '添加模型', editModelTitle: '编辑模型',
    modelSaved: '模型已保存', modelDeleted: '模型已删除',
    confirmDelete: '确定删除此模型？',
    save: '保存', cancel: '取消', delete: '删除',
    emptyTitle: '北境灵羽', emptySub: '输入消息开始对话。Enter 发送，Shift+Enter 换行。',
 // 状态面板
    panelStatus: '状态', panelModel: '模型', panelTask: '任务', panelContext: '上下文', panelRuntime: '运行',
    stModel: '当前模型', stConn: '连接', stBase: 'Base URL', stWindow: '上下文窗口',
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
    taskRecovered: 'Model service recovered, resuming task.',
    typeMsg: 'Type a message… (Enter to send, Shift+Enter for newline)',
    modelSettings: 'Settings', activeModel: 'Active', testConn: 'Test Connection',
    testing: 'Testing…', close: 'Close',
    thinking: 'Thinking…',
    models: 'Models', preferences: 'Preferences', language: 'Language', themeLabel: 'Theme',
    light: 'Light', dark: 'Dark', maxSteps: 'Max Steps',
    addModel: '+ Add Model', editModel: 'Edit Model', addModelTitle: 'Add Model', editModelTitle: 'Edit Model',
    modelSaved: 'Model saved', modelDeleted: 'Model deleted',
    confirmDelete: 'Delete this model?',
    save: 'Save', cancel: 'Cancel', delete: 'Delete',
    emptyTitle: 'Northrealm Feather', emptySub: 'Type a message to start. Enter to send, Shift+Enter for newline.',
 // Status panel
    panelStatus: 'Status', panelModel: 'Model', panelTask: 'Task', panelContext: 'Context', panelRuntime: 'Runtime',
    stModel: 'Model', stConn: 'Link', stBase: 'Base URL', stWindow: 'Window',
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
  },
};

//  DOM
const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const btnPause = $('#btn-pause');
const modelBadge = $('#model-badge');
const connStatus = $('#conn-status');
const connStatusMain = $('#conn-status-main');
const taskStatus = $('#task-status');
const emptyState = $('#empty-state');
const sessionTitle = $('#session-title');
const modelIndicator = $('#model-indicator');
const previewPanel = $('#preview-panel');
const statusBar = $('#status-bar');
const statusPopover = $('#status-popover');

//  i18n
function t(key) { return I18N[lang]?.[key] ?? I18N.zh[key] ?? key; }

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
  $('#model-settings-title').textContent = t('modelSettings');
  $('#active-model-label').textContent = t('activeModel');
  $('#btn-test-conn').textContent = t('testConn');
  $('#btn-close-settings').textContent = t('close');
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
 // Section titles（设置抽屉 3 段：模型 / 外观 / 运行）
  const secTitles = [t('models'), t('themeLabel') === '主题' ? '外观' : 'Appearance', t('panelRuntime')];
  document.querySelectorAll('.settings-section-title').forEach((el, i) => {
    if (secTitles[i]) el.textContent = secTitles[i];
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
 // Re-render sessions with i18n
  loadSessions();
}

//  Init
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

 // Apply i18n to static markup BEFORE first paint of dynamic content
  applyI18n();
  updateSendState(); // 初始无内容 → 发送按钮禁用

  await loadConfig();
  await loadSessions();
  setupEvents();
  setupDropZone(); // 附件拖放 + 粘贴
  updateModelStatus();
  modelStatusTimer = setInterval(updateModelStatus, 15000);

 // Create first session, or restore one from `?session=<id>` (shareable link / verification)
  const urlSession = new URLSearchParams(location.search).get('session');
  if (urlSession) {
    await selectSession(urlSession);
    await loadSessions();
  } else {
    await newSession();
  }

 // Verification helper: `?open=settings` opens the settings drawer.
 // Used by automated visual checks (headless screenshots cannot click).
 // Has no effect on normal usage.
  if (new URLSearchParams(location.search).get('open') === 'settings') {
    openSettings();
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
 * 宽屏 >1400px：默认常驻（挤压布局，右侧 340px）。
 * 窄屏 ≤1400px：默认收起，打开文件时以 .expanded 挤压展开。
 * 用户手动开合后 previewOpen 覆盖默认值（null = 跟随视口）。
 */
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
 // 箭头指向"当前可执行动作"：右栏可见时朝左（可收起），收起时朝右（可展开）
  const btn = $('#btn-toggle-panel');
  if (btn) btn.style.transform = open ? '' : 'rotate(180deg)';
 // 收起后把手需要改贴窗口右缘（见 .panel-handle 样式），用 body class 驱动
  document.body.classList.toggle('preview-collapsed', !open);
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
 */
function initSidebarDefault() {
  const sb = $('#sidebar');
  if (!sb) return;
  const narrow = window.matchMedia('(max-width: 900px)').matches;
  sb.classList.toggle('collapsed', narrow);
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
  syncSidebarState();
}

//  Config
async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    modelsCache = data.models || [];
    modelBadge.textContent = data.activeModel || t('noModel');
    const fm = $('#footer-model');
    if (fm) fm.textContent = data.activeModel || '';
    modelIndicator.textContent = data.activeModel || '';
    renderModelList(data);
    $('#pref-steps').value = data.maxSteps || 12;
    $('#pref-lang').value = lang;
 // 状态面板：模型名与上下文窗口（窗口来自配置，非推测）
    setStat('#st-model', data.activeModel || null);
    setBarText('#sb-model', data.activeModel || null);
    setStat('#st-window',
      typeof data.contextWindow === 'number' ? `${fmtTokens(data.contextWindow)} tok` : null);
 // 能力标识（来自配置字段，不靠模型名猜测）
    renderCapabilityBadges(data);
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

//  Sessions
async function loadSessions() {
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    const search = ($('#session-search')?.value || '').toLowerCase();
    sessionList.innerHTML = '';
    (data.sessions || []).forEach((s) => {
 // ：优先用后端提供的第一条用户消息标题（有辨识度）。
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
      sessionList.appendChild(div);
    });
  } catch (e) {
    console.error('loadSessions:', e);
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
    const data = await r.json();
    currentSessionId = data.id;
    chatMessages.innerHTML = '';
    showEmptyState(true);
    sessionTitle.textContent = t('newChat');
    highlightSession(data.id);
    loadSessions();
    chatInput.focus();
  } catch (e) {
    console.error('newSession:', e);
  }
}

async function selectSession(id) {
  currentSessionId = id;
  chatMessages.innerHTML = '';
  showEmptyState(true);
  highlightSession(id);
  sessionTitle.textContent = formatSessionLabel({ id });
  try {
    const r = await fetch('/api/sessions/' + id);
    if (!r.ok) return;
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
 // ：切换会话后立即刷新状态面板（不等 2.5s 轮询）
    refreshStatusPanel();
  } catch (e) {
    console.error('loadHistory:', e);
  }
}

async function deleteSession(id) {
  if (!confirm(t('confirmDelete'))) return;
  try {
    await fetch('/api/sessions/' + id, { method: 'DELETE' });
    if (currentSessionId === id) {
      currentSessionId = null;
      chatMessages.innerHTML = '';
      showEmptyState(true);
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
 // P1 修复：chatMessages.innerHTML = '' 会把 #empty-state 一起删除，
 // 导致 emptyState 引用脱离 DOM，后续 show 无效（页面中间空白）。
 // 改为每次按需重建，保证元素始终存在。
  let el = $('#empty-state');
  if (!el) {
    el = document.createElement('div');
    el.className = 'empty-state';
    el.id = 'empty-state';
    el.innerHTML = `
      <div class="empty-icon">F</div>
      <div class="empty-title">${esc(t('emptyTitle'))}</div>
      <div class="empty-sub">${esc(t('emptySub'))}</div>`;
    chatMessages.appendChild(el);
  }
  el.style.display = show ? 'flex' : 'none';
}

//  Model Status
// ：conn-status 结构改为 .led + .conn-text，统一走 setConnState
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
      const sbLed = $('#sb-led');
      if (sbLed && !sbLed.classList.contains('ok') && !sbLed.classList.contains('warn')
          && !sbLed.classList.contains('bad')) {
        sbLed.className = 'sb-led ' + (cls === 'online' ? 'ok' : cls === 'warn' ? 'warn' : 'bad');
      }
 // 状态面板的模型区（连接 + Base URL）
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
  } catch { /* 网络抖动不打断 UI */ }
}

function renderStatusPanel(s) {
 //  更新时刻
  const upd = $('#panel-updated');
  if (upd) upd.textContent = s.updatedAt ? fmtAgo(s.updatedAt) : '';

 //  模型区（模型名与窗口来自 config，由 loadConfig 写入；这里只补窗口）
 // st-model / st-window 的静态值在 loadConfig 里设置

 //  任务区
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

 //  上下文区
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

 //  运行时区
  const rt = s.runtime;
  setStat('#st-req', rt?.lastRequestAt ? fmtAgo(rt.lastRequestAt) : null);
  setStat('#st-ttft', typeof rt?.ttftMs === 'number' ? fmtMs(rt.ttftMs) : null);
  setStat('#st-resp', typeof rt?.lastDurationMs === 'number' ? fmtMs(rt.lastDurationMs) : null);
  setStat('#st-tokens', typeof rt?.totalTokens === 'number' ? fmtTokens(rt.totalTokens) : null);
  setStat('#st-reqs', typeof rt?.requests === 'number' ? fmtNum(rt.requests) : null);

 //  底部状态条（与详情浮层同源，压缩成一行）
  renderStatusBar(s);
}

/**
 * 底部状态条渲染。
 * 【做什么】把同一份 status 快照压成一行：KV 占用（含量条）、步骤、耗时、累计 token、状态灯。
 * 【为什么存在】原右栏 300px 承担这些数字；右栏改为内容预览后，这些关键数字仍需常驻可见，
 *           但不该再占用可观的宽度。
 * 【如何实现】数据源与详情浮层完全相同（GET /api/sessions/:id/status 快照），
 *           缺失一律 "—"，不推算不伪造（沿用详情面板同一约束）。
 */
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
  setBarText('#sb-step', hasStep ? `${stepIdx} / ${stepBudget} 步` : null);
  setBarText('#sb-dur', hasDur ? fmtMs(task.durationMs) : null);
  setBarText('#sb-token', hasTok ? `${fmtTokens(rt.totalTokens)} tok` : null);

 // 无数据的分组整组隐藏（含分隔符），避免一排 "—" 看起来像坏了
  const showGroup = (id, show) => { const g = $(id); if (g) g.hidden = !show; };
  showGroup('#grp-kv', hasCtx);
  showGroup('#grp-step', hasStep);
  showGroup('#grp-dur', hasDur);
  showGroup('#grp-token', hasTok);

 // 状态灯：优先反映任务状态，无任务时由连接状态（setConnState）决定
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
 // 2.5s 轮询：只读快照，服务端有 mtime 缓存，开销极低
  statusPanelTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshStatusPanel();
  }, 2500);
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
/** 预览栏已打开的文件标签：path -> { name } */
const openFiles = new Map();

/**
 * 在右侧预览栏打开文件（可同时开多个，用标签切换）。
 * 【做什么】把文件内容显示在 #preview-panel，对话永远留在中央区。
 * 【为什么存在】旧实现把文件开成中央区标签页，会顶掉对话视图——任务执行中想看
 *           文件就得在"对话 / 文件"之间来回切，等于用遮挡换可见。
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
  docPath.textContent = '';
  docContent.className = 'doc-content markdown-body';
  docContent.innerHTML = '<div class="doc-empty">左侧工作区选择文件，内容显示在这里；对话始终留在中间。</div>';
  syncPreviewChrome();
}

/** 根据是否有当前文件，同步标签条与操作条的显隐 */
function syncPreviewChrome() {
  const actions = $('#preview-actions');
  if (actions) actions.hidden = !currentDocPath;
}

/** 关闭预览：右栏收起（标签保留，重新打开文件时恢复） */
function closePreview() {
  previewOpen = false;
  applyPanelState();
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
 *   只显示内容而不能带走内容，等于只读不能取。
 * 【如何实现】复制走 navigator.clipboard（127.0.0.1 属安全上下文）；
 *   下载走 /api/file?download=1，由服务端设 Content-Disposition，前端不拼绝对路径。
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
    }
  } catch (err) {
    previewFeedback('操作失败：' + err.message);
  }
}

/** 图片扩展名：走二进制流（/api/file?raw=1）渲染为 <img>，不当文本解码 */
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;

async function loadDocContent(filePath) {
 // 加载反馈
  docContent.innerHTML = `<div class="doc-loading"><span class="doc-spinner"></span>${t('docLoading')}</div>`;
  docContent.className = 'doc-content';
  docPath.textContent = filePath;
  syncPreviewChrome();
  try {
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
    if (data.name.toLowerCase().endsWith('.md') || data.name.toLowerCase().endsWith('.markdown')) {
      docContent.innerHTML = renderMarkdown(data.content);
    } else {
 // 非 Markdown 文件：纯文本展示
      docContent.innerHTML = `<pre class="doc-plain-text">${esc(data.content)}</pre>`;
    }
    docContent.scrollTop = 0;
  } catch (e) {
    docContent.innerHTML = `<div class="doc-error-box"><div class="doc-error-icon">⚠</div><div class="doc-error-text">${esc(e.message)}</div></div>`;
    docContent.className = 'doc-content';
  }
}

//  原生 Markdown 渲染器（零依赖，安全：全部 HTML 转义）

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

//  工具气泡文件路径检测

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

// ── End of File Workspace ──

//  Task Status
function setTaskStatus(text, cls) {
  if (!taskStatus) return;
  taskStatus.textContent = text || '';
  taskStatus.className = 'task-status ' + (cls || '');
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

//  Chat
async function sendMessage() {
  const msg = chatInput.value.trim();
  const hasAtts = attachments.length > 0;
  if (!msg && !hasAtts) return;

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
 // ：运行期间不再禁用发送按钮。
 // 设计决策要求"执行期间仍允许用户追加指令"，sendMessage 已有 isRunning
 // 分支走 /api/inject 持久化；禁用按钮会让追加能力形同虚设。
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
            case 'delta':
              if (d.text) {
                showEmptyState(false);
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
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
              }
              break;
            case 'tool.result':
              {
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
                addMessage('tool', `&#128196; ${esc((d.content || '').slice(0, 300))}`, null,
                  resultFp ? { filePath: resultFp, displayName: resultFp.split('/').pop() } : null);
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
  refreshStatusPanel(); // 任务结束后刷新状态面板
  chatInput.focus();
}

/**
 * 发送按钮可用性：只看输入框是否为空，与任务是否在跑无关
 * （运行期间允许追加指令，见 runChatTask 注释）。
 */
function updateSendState() {
  btnSend.disabled = chatInput.value.trim().length === 0 && attachments.length === 0;
  btnStop.disabled = !isRunning;
  btnPause.style.display = isRunning ? '' : 'none';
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
  currentAbort = null;
  refreshStatusPanel();
}

/** §NRF-WO-010-B 暂停：请求服务端在安全边界暂停任务 */
async function pauseTask() {
  const sid = currentSessionId;
  if (!sid) return;
  setTaskStatus(t('pausing'), 'warn');
  try {
    await fetch('/api/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, message: '__pause__' }),
    });
  } catch (e) {
    console.error('pause:', e);
  }
}

/** §NRF-WO-010-B 恢复：继续已暂停的任务 */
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

//  Messages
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

 // 追加消息的意图徽章（问题/约束/改目标/任务）；历史回放同样显示
  if (intent && intent.kind) attachIntentBadge(div, intent.kind);

 // Tool bubbles are collapsible ( §P3.2: 工具调用应能够折叠展开)
  if (role === 'tool') {
    div.title = lang === 'zh' ? '点击展开/收起' : 'Click to expand/collapse';
    div.addEventListener('click', (e) => {
 // 如果点击的是"打开文件"按钮，不触发折叠
      if (e.target.classList.contains('file-open-btn')) return;
      div.classList.toggle('expanded');
    });

 // ：文件相关工具 → 显示"打开文件"按钮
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
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

//  Auto-resize textarea
function autoResize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
}

//  Settings Panel
function openSettings() {
  $('#settings-overlay').classList.remove('hidden');
  loadConfig();
}
function closeSettings() {
  $('#settings-overlay').classList.add('hidden');
}

//  Model Edit Modal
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
  } else {
    $('#model-edit-name').value = '';
    $('#model-edit-base').value = '';
    $('#model-edit-modelid').value = '';
    $('#model-edit-key').value = '';
    $('#model-edit-key').placeholder = '(optional)';
    $('#model-edit-ctx').value = 32768;
    $('#model-edit-out').value = 4096;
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
//       gui/server.mjs 的 POST /api/attachment 和 GET /api/sessions/attachments。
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

/**
 * 文件浏览：从 /api/directory 加载工作区文件列表，渲染到侧栏。
 * 点击文件 → 打开标签页；点击目录 → 进入子目录。
 */
let fileBrowsePath = '.';
async function loadFileBrowse(dirPath) {
  fileBrowsePath = dirPath;
  const listEl = $('#file-browse-list');
  const titleEl = $('#file-browse-title');
  if (!listEl) return;
  try {
    const r = await fetch(`/api/directory?path=${encodeURIComponent(dirPath)}`);
    if (!r.ok) { listEl.innerHTML = ''; return; }
    const data = await r.json();
    titleEl.textContent = data.path === '.' ? '工作区' : data.path;
    listEl.innerHTML = '';
    // 返回上级
    if (dirPath !== '.') {
      const up = document.createElement('div');
      up.className = 'file-browse-item';
      up.innerHTML = '<span class="file-icon">←</span><span class="file-name">..</span>';
      up.onclick = () => {
        const parent = dirPath.split('/').slice(0, -1).join('/') || '.';
        loadFileBrowse(parent);
      };
      listEl.appendChild(up);
    }
    for (const entry of data.entries) {
      const item = document.createElement('div');
      item.className = 'file-browse-item';
      const icon = entry.isDir ? '📁' : '📄';
      const size = entry.size != null ? ` ${entry.size > 1024 * 1024 ? (entry.size / 1024 / 1024).toFixed(1) + 'MB' : (entry.size / 1024).toFixed(0) + 'KB'}` : '';
      item.innerHTML = `<span class="file-icon">${icon}</span><span class="file-name">${esc(entry.name)}</span><span class="file-size">${size}</span>`;
      item.onclick = () => {
        const fullPath = dirPath === '.' ? entry.name : `${dirPath}/${entry.name}`;
        if (entry.isDir) {
          loadFileBrowse(fullPath);
        } else {
          openFileTab(fullPath);
        }
      };
      listEl.appendChild(item);
    }
  } catch (e) {
    console.error('file browse:', e);
  }
}

//  Event Wiring
function setupEvents() {
 // Send / Stop / Pause
  btnSend.onclick = sendMessage;
  btnStop.onclick = stopTask;
  btnPause.onclick = pauseTask;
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
 // 窄屏侧栏抽屉（菜单按钮）
  const btnMenu = $('#btn-menu');
  if (btnMenu) btnMenu.onclick = toggleSidebarDrawer;
 // 视口跨断点时重新应用面板状态
  window.addEventListener('resize', () => applyPanelState());

 // 文件工作区
 // 右侧预览栏（初始无内容：宽屏常驻空态，窄屏收起）
 // 收起入口只有分界线把手 #btn-toggle-panel 一处，避免同一动作两个按钮
  renderPreviewTabs();
  syncPreviewChrome();
  const pvActions = $('#preview-actions');
  if (pvActions) pvActions.onclick = handlePreviewAction;

 // 底部状态条：整条可点击展开详情
  if (statusBar) statusBar.onclick = toggleStatusPopover;
  const btnDocRefresh = $('#btn-doc-refresh');
  if (btnDocRefresh) btnDocRefresh.onclick = refreshCurrentDoc;

 // 文件浏览（侧栏工作区文件列表）
  const btnBrowse = $('#btn-browse-files');
  if (btnBrowse) {
    btnBrowse.onclick = () => loadFileBrowse('.');
  }
  loadFileBrowse('.');

 // Session search
  $('#session-search').oninput = loadSessions;

 // Collapse sidebar
  $('#btn-collapse').onclick = () => {
    $('#sidebar').classList.toggle('collapsed');
    syncSidebarState();
  };

 // Settings
  $('#btn-settings').onclick = openSettings;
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
    document.documentElement.dataset.theme = e.target.value;
    localStorage.setItem('feather-theme', e.target.value);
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

 // Add model
  $('#btn-add-model').onclick = () => openModelEdit(-1);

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

//  Utility
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s || '';
  return d.innerHTML;
}

init();

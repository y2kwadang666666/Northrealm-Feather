/**
 * 【做什么】Feather GUI 前端逻辑：三栏工作台（会话导航 / 对话 / 状态面板）+
 *   SSE 流式对话 + 模型状态与健康监测展示 + 模型 CRUD + 中英双语 + 深浅主题。
 * 【为什么存在】NRF-WO-009-C Premium Glass UI：把 GUI 做成可长期使用的 Agent 工作台，
 *   不重写 Agent 核心，不改后端契约。
 * 【如何实现】纯原生 JavaScript，零第三方依赖。所有数据来自 /api/*。
 *   右侧状态面板每 2.5s 轮询 GET /api/sessions/:id/status，只渲染后端返回的真实字段；
 *   字段为 null 时显示占位符，绝不编造数值。
 * 【与谁关联】gui/server.mjs（HTTP/SSE）、storage/session.mjs（statusOf/list）、
 *   core/loop.mjs（runTask 产生的 SSE 事件）。
 * 【不可破坏的约定】
 *   - 不引入任何第三方 JS 库或 CDN。
 *   - 不破坏 SSE 通信、任务状态机语义、模型配置契约。
 *   - API Key 永不回显明文。
 *   - 状态面板不推断、不伪造任何指标。
 */

// ── State ──
let currentSessionId = null;
let isRunning = false;
let lang = 'zh';
let modelStatusTimer = null;
let statusPanelTimer = null;
let currentAbort = null;
let modelsCache = [];
let panelExpanded = false; // 用户手动展开状态面板（窄屏默认收起）

// ── I18N ──
const I18N = {
  zh: {
    newChat: '新建对话', search: '搜索会话…', settings: '设置', theme: '切换主题',
    you: '你', feather: '灵羽', tool: '工具',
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
    // 状态面板（NRF-WO-009-C）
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
    pauseUnsupported: '当前版本没有"暂停"，请用停止',
    kindQuestion: '问题',
    kindConstraint: '约束',
    kindRedirect: '改目标',
    kindTask: '任务',
    kindCancel: '取消',
    kindPause: '暂停',
  },
  en: {
    newChat: 'New Chat', search: 'Search sessions…', settings: 'Settings', theme: 'Toggle Theme',
    you: 'You', feather: 'Feather', tool: 'Tool',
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
    // Status panel (NRF-WO-009-C)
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
    pauseUnsupported: 'Pause is not supported in this version — use Stop',
    kindQuestion: 'Question',
    kindConstraint: 'Constraint',
    kindRedirect: 'Redirect',
    kindTask: 'Task',
    kindCancel: 'Cancel',
    kindPause: 'Pause',
  },
};

// ── DOM ──
const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const modelBadge = $('#model-badge');
const connStatus = $('#conn-status');
const connStatusMain = $('#conn-status-main');
const taskStatus = $('#task-status');
const emptyState = $('#empty-state');
const sessionTitle = $('#session-title');
const modelIndicator = $('#model-indicator');
const statusPanel = $('#status-panel');

// ── i18n ──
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
  // Re-render sessions with i18n
  loadSessions();
}

// ── Init ──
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
  // Verification helper: `?panel=open` forces the status panel open (narrow viewports).
  if (new URLSearchParams(location.search).get('panel') === 'open') {
    panelExpanded = true;
  }

  // 状态面板轮询（NRF-WO-009-C）
  applyPanelState();
  startStatusPolling();
}

/**
 * 状态面板展开/收起（NRF-WO-009-C）。
 * 宽屏 >1400px：默认常驻展开，收起用 .collapsed。
 * 窄屏 ≤1400px：默认收起，展开为右侧浮层（.expanded）。
 * 初值由 initPanelDefault() 按视口设定。
 */
function applyPanelState() {
  if (!statusPanel) return;
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  let open;
  if (narrow) {
    statusPanel.classList.remove('collapsed');
    open = panelExpanded === true;
    statusPanel.classList.toggle('expanded', open);
  } else {
    statusPanel.classList.remove('expanded');
    open = panelExpanded !== false;
    statusPanel.classList.toggle('collapsed', !open);
  }
  // 按钮箭头方向指示"当前可执行的动作"：展开时朝右（可收起）
  const btn = $('#btn-toggle-panel');
  if (btn) btn.style.transform = open ? 'rotate(180deg)' : '';
}

function togglePanel() {
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  const isOpen = narrow
    ? statusPanel.classList.contains('expanded')
    : !statusPanel.classList.contains('collapsed');
  panelExpanded = !isOpen;
  applyPanelState();
  if (panelExpanded) refreshStatusPanel();
}

/** 按当前视口设定面板默认开合（用户未手动操作前） */
function initPanelDefault() {
  const narrow = window.matchMedia('(max-width: 1400px)').matches;
  panelExpanded = !narrow;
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
}

/** 窄屏切换侧栏抽屉 */
function toggleSidebarDrawer() {
  const sb = $('#sidebar');
  if (!sb) return;
  sb.classList.toggle('collapsed');
}

// ── Config ──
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

// ── Sessions ──
async function loadSessions() {
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    const search = ($('#session-search')?.value || '').toLowerCase();
    sessionList.innerHTML = '';
    (data.sessions || []).forEach((s) => {
      // NRF-WO-009-C：优先用后端提供的第一条用户消息标题（有辨识度）。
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
    // NRF-WO-009-C：切换会话后立即刷新状态面板（不等 2.5s 轮询）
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
  // NRF-WO-009-B P1 修复：chatMessages.innerHTML = '' 会把 #empty-state 一起删除，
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

// ── Model Status ──
// NRF-WO-009-C：conn-status 结构改为 .led + .conn-text，统一走 setConnState()
//   写状态，避免旧的 textContent 赋值把 LED 节点一并删掉。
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
// Status Panel（NRF-WO-009-C）
// 【规则】所有数值来自 GET /api/sessions/:id/status；
//   字段为 null 一律渲染 "—"，绝不推算、绝不编造。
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
  // ── 更新时刻 ──
  const upd = $('#panel-updated');
  if (upd) upd.textContent = s.updatedAt ? fmtAgo(s.updatedAt) : '';

  // ── 模型区（模型名与窗口来自 config，由 loadConfig 写入；这里只补窗口） ──
  // st-model / st-window 的静态值在 loadConfig() 里设置

  // ── 任务区 ──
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

  // ── 上下文区 ──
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

  // ── 运行时区 ──
  const rt = s.runtime;
  setStat('#st-req', rt?.lastRequestAt ? fmtAgo(rt.lastRequestAt) : null);
  setStat('#st-ttft', typeof rt?.ttftMs === 'number' ? fmtMs(rt.ttftMs) : null);
  setStat('#st-resp', typeof rt?.lastDurationMs === 'number' ? fmtMs(rt.lastDurationMs) : null);
  setStat('#st-tokens', typeof rt?.totalTokens === 'number' ? fmtTokens(rt.totalTokens) : null);
  setStat('#st-reqs', typeof rt?.requests === 'number' ? fmtNum(rt.requests) : null);
}

function startStatusPolling() {
  if (statusPanelTimer) clearInterval(statusPanelTimer);
  refreshStatusPanel();
  // 2.5s 轮询：只读快照，服务端有 mtime 缓存，开销极低
  statusPanelTimer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshStatusPanel();
  }, 2500);
}

// ── Task Status ──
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

// ── Chat ──
async function sendMessage() {
  const msg = chatInput.value.trim();
  if (!msg) return;

  addMessage('user', msg);
  showEmptyState(false);
  chatInput.value = '';
  autoResize();
  updateSendState();

  if (!isRunning) {
    await runChatTask(msg);
  } else {
    // 有任务运行中：交给服务端分类并按其结论调度（NRF-WO-009-C）。
    //   question → 优先回答（loop 下个 step 的 system 提示会要求先答）
    //   constraint / redirect / task → 追加进当前任务上下文
    //   cancel → 立即中止任务（control，不进入模型上下文）
    //   pause  → 如实告知本期不支持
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
      if (d.action === 'pause-unsupported') {
        flashTaskStatus(t('pauseUnsupported'));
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

async function runChatTask(message) {
  // NRF-WO-009-C：运行期间不再禁用发送按钮。
  //   工作令要求"执行期间仍允许用户追加指令"，sendMessage() 已有 isRunning
  //   分支走 /api/inject 持久化；禁用按钮会让追加能力形同虚设。
  btnStop.disabled = false;
  isRunning = true;
  updateSendState();
  setTaskStatus(t('running'), 'running');
  currentAbort = new AbortController();

  try {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: currentSessionId, message }),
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
              addMessage('tool', `&#128295; ${esc(d.name)}(${esc(JSON.stringify(d.arguments || {}).slice(0, 120))})`);
              break;
            case 'tool.result':
              addMessage('tool', `&#128196; ${esc((d.content || '').slice(0, 300))}`);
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
  refreshStatusPanel(); // NRF-WO-009-C：任务结束后刷新状态面板
  chatInput.focus();
}

/**
 * 发送按钮可用性：只看输入框是否为空，与任务是否在跑无关
 * （运行期间允许追加指令，见 runChatTask 注释）。
 */
function updateSendState() {
  btnSend.disabled = chatInput.value.trim().length === 0;
}

/**
 * 停止任务（NRF-WO-009-C）。
 * 【为什么先调 /api/cancel】此前只 abort 本地 fetch，那只是断开 SSE ——
 *   服务端 runTask 仍在执行、工具照常跑，停止按钮形同虚设。
 *   现在先请求服务端真实中止（它会 abort 传给 runTask 的 AbortController），
 *   再断开本地事件流。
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
  currentAbort = null;
  refreshStatusPanel();
}

// ── Messages ──
function addMessage(role, text, intent) {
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

  // Tool bubbles are collapsible (NRF-WO-009-A §P3.2: 工具调用应能够折叠展开)
  if (role === 'tool') {
    div.title = lang === 'zh' ? '点击展开/收起' : 'Click to expand/collapse';
    div.addEventListener('click', () => div.classList.toggle('expanded'));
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

// ── Auto-resize textarea ──
function autoResize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 200) + 'px';
}

// ── Settings Panel ──
function openSettings() {
  $('#settings-overlay').classList.remove('hidden');
  loadConfig();
}
function closeSettings() {
  $('#settings-overlay').classList.add('hidden');
}

// ── Model Edit Modal ──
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
  } else {
    $('#model-edit-name').value = '';
    $('#model-edit-base').value = '';
    $('#model-edit-modelid').value = '';
    $('#model-edit-key').value = '';
    $('#model-edit-key').placeholder = '(optional)';
    $('#model-edit-ctx').value = 32768;
    $('#model-edit-out').value = 4096;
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
    apiKey: $('#model-edit-key').value || '',
    contextWindow: parseInt($('#model-edit-ctx').value) || 32768,
    maxOutputTokens: parseInt($('#model-edit-out').value) || 4096,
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

// ── Event Wiring ──
function setupEvents() {
  // Send / Stop
  btnSend.onclick = sendMessage;
  btnStop.onclick = stopTask;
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

  // Status panel toggle（NRF-WO-009-C）
  const btnPanel = $('#btn-toggle-panel');
  if (btnPanel) btnPanel.onclick = togglePanel;
  // 窄屏侧栏抽屉（菜单按钮）
  const btnMenu = $('#btn-menu');
  if (btnMenu) btnMenu.onclick = toggleSidebarDrawer;
  // 视口跨断点时重新应用面板状态
  window.addEventListener('resize', () => applyPanelState());

  // Session search
  $('#session-search').oninput = loadSessions;

  // Collapse sidebar
  $('#btn-collapse').onclick = () => {
    $('#sidebar').classList.toggle('collapsed');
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
    }
  });
}

// ── Utility ──
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s || '';
  return d.innerHTML;
}

init();

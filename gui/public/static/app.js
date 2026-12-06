/**
 * 【做什么】Feather GUI 前端逻辑：会话管理 + 聊天 + SSE 流式 + 模型状态 + 设置面板 + 模型 CRUD。
 * 【为什么存在】NRF-WO-009-A P0：GUI 产品化——现代化 Agent 工作台，不重写 Agent 核心。
 * 【如何实现】纯原生 JavaScript，无框架依赖。所有 API 调用走 /api/* 端点。
 * 【与谁关联】gui/server.mjs（HTTP API）、core/loop.mjs（runTask）、storage/session.mjs。
 * 【不可破坏的约定】
 *   - 不引入任何第三方 JS 库。
 *   - 不破坏 SSE 通信、任务状态机、模型配置契约。
 *   - API Key 不显示明文。
 */

// ── State ──
let currentSessionId = null;
let isRunning = false;
let lang = 'zh';
let modelStatusTimer = null;
let currentAbort = null;
let modelsCache = [];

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
const brandModel = $('#brand-model');
const connStatus = $('#conn-status');
const connStatusMain = $('#conn-status-main');
const taskStatus = $('#task-status');
const emptyState = $('#empty-state');
const sessionTitle = $('#session-title');
const modelIndicator = $('#model-indicator');

// ── i18n ──
function t(key) { return I18N[lang]?.[key] ?? I18N.zh[key] ?? key; }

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
  // Section titles
  document.querySelectorAll('.settings-section-title').forEach((el, i) => {
    el.textContent = i === 0 ? t('models') : t('preferences');
  });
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

  // Apply i18n to static markup BEFORE first paint of dynamic content
  applyI18n();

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
}

// ── Config ──
async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    modelsCache = data.models || [];
    modelBadge.textContent = data.activeModel || t('noModel');
    brandModel.textContent = data.activeModel || '';
    modelIndicator.textContent = data.activeModel || '';
    renderModelList(data);
    $('#pref-steps').value = data.maxSteps || 12;
    $('#pref-lang').value = lang;
  } catch (e) {
    console.error('loadConfig:', e);
  }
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
      const label = s.goal?.slice(0, 50) || formatSessionLabel(s);
      if (search && !label.toLowerCase().includes(search) && !(s.id || '').includes(search)) return;
      const div = document.createElement('div');
      div.className = 'session-item' + (s.id === currentSessionId ? ' active' : '');
      div.dataset.id = s.id;
      div.innerHTML = `
        <span class="session-label">${esc(label)}</span>
        <button class="session-del" title="Delete">&times;</button>`;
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
      addMessage(m.role, m.content);
    }
    if (data.lastTask) {
      const s = data.lastTask.state;
      if (s === 'RUNNING') setTaskStatus(t('running'), 'running');
      else if (s === 'WAITING') setTaskStatus(t('waitingState'), 'waiting');
      else if (s === 'COMPLETED') setTaskStatus(t('completed'), 'done');
    }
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
      connStatus.textContent = text;
      connStatus.className = 'conn-status ' + cls;
      if (connStatusMain) {
        connStatusMain.textContent = text;
        connStatusMain.className = 'conn-status ' + cls;
      }
    })
    .catch(() => {
      connStatus.textContent = t('offline');
      connStatus.className = 'conn-status offline';
      if (connStatusMain) {
        connStatusMain.textContent = t('offline');
        connStatusMain.className = 'conn-status offline';
      }
    });
}

// ── Task Status ──
function setTaskStatus(text, cls) {
  if (!taskStatus) return;
  taskStatus.textContent = text || '';
  taskStatus.className = 'task-status ' + (cls || '');
}

// ── Chat ──
async function sendMessage() {
  const msg = chatInput.value.trim();
  if (!msg) return;

  addMessage('user', msg);
  showEmptyState(false);
  chatInput.value = '';
  autoResize();

  if (!isRunning) {
    await runChatTask(msg);
  } else {
    try {
      await fetch('/api/inject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: currentSessionId, message: msg }),
      });
    } catch (e) {
      console.error('inject:', e);
    }
  }
}

async function runChatTask(message) {
  btnSend.disabled = true;
  btnStop.disabled = false;
  isRunning = true;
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
  btnSend.disabled = false;
  btnStop.disabled = true;
  currentAbort = null;
  updateModelStatus();
  chatInput.focus();
}

function stopTask() {
  if (currentAbort) {
    currentAbort.abort();
    setTaskStatus('Cancelled', 'error');
    isRunning = false;
    btnSend.disabled = false;
    btnStop.disabled = true;
  }
}

// ── Messages ──
function addMessage(role, text) {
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

  // Tool bubbles are collapsible (NRF-WO-009-A §P3.2: 工具调用应能够折叠展开)
  if (role === 'tool') {
    div.title = lang === 'zh' ? '点击展开/收起' : 'Click to expand/collapse';
    div.addEventListener('click', () => div.classList.toggle('expanded'));
  }

  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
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
  chatInput.oninput = autoResize;

  // New session
  $('#btn-new-session').onclick = newSession;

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

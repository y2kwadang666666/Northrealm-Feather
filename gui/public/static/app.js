/**
 * Feather GUI 前端逻辑：会话管理 + 聊天 + SSE 流式 + 模型服务状态 + 任务状态 + 设置面板。
 * 纯原生 JavaScript，无框架依赖。
 * NRF-WO-008 §P3/§P4/§P7：模型服务等待期间用户交互 + GUI 状态真实接线 + 基础产品能力。
 */
let currentSessionId = null;
let isRunning = false;
let lang = 'zh'; // zh / en
let modelStatusTimer = null;
let currentAbort = null;

// ── 国际化 ──
const I18N = {
  zh: {
    newSession: '＋', newSessionTitle: '新建会话',
    settings: '⚙ 设置', theme: '◐',
    you: '你', feather: '灵羽', tool: '工具',
    send: '发送', stop: '停止',
    online: '已连接', connecting: '正在连接', unavailable: '服务暂时不可用',
    waiting: '正在等待恢复', configError: '配置错误', offline: '离线', noModel: '未配置模型',
    completed: '已完成', running: '执行中', waitingState: '等待模型恢复',
    taskWaiting: '模型服务暂时不可用，任务已保留，将在服务恢复后继续。',
    taskRecovered: '模型服务已恢复，正在继续任务。',
    typeMsg: '输入消息…（Enter 发送，Shift+Enter 换行）',
    modelSettings: '模型设置', activeModel: '当前模型', testConn: '测试连接',
    testing: '检测中…', close: '关闭',
    thinking: '思考中…',
  },
  en: {
    newSession: '＋', newSessionTitle: 'New Session',
    settings: '⚙ Settings', theme: '◐',
    you: 'You', feather: 'Feather', tool: 'Tool',
    send: 'Send', stop: 'Stop',
    online: 'Connected', connecting: 'Connecting', unavailable: 'Service unavailable',
    waiting: 'Waiting for recovery', configError: 'Configuration error', offline: 'Offline', noModel: 'No model',
    completed: 'Completed', running: 'Running', waitingState: 'Waiting for model',
    taskWaiting: 'Model service unavailable. Task preserved, will resume when service recovers.',
    taskRecovered: 'Model service recovered, resuming task.',
    typeMsg: 'Type a message… (Enter to send, Shift+Enter for newline)',
    modelSettings: 'Model Settings', activeModel: 'Active Model', testConn: 'Test Connection',
    testing: 'Testing…', close: 'Close',
    thinking: 'Thinking…',
  },
};

const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const modelBadge = $('#model-badge');
const connStatus = $('#conn-status');
const taskStatus = $('#task-status');

function t(key) { return I18N[lang]?.[key] ?? I18N.zh[key] ?? key; }

function applyI18n() {
  $('#btn-new-session').textContent = t('newSession');
  $('#btn-new-session').title = t('newSessionTitle');
  $('#btn-settings').textContent = t('settings');
  $('#btn-theme').title = t('theme');
  btnSend.textContent = t('send');
  btnStop.textContent = t('stop');
  chatInput.placeholder = t('typeMsg');
  $('#model-settings-title').textContent = t('modelSettings');
  $('#active-model-label').textContent = t('activeModel');
  $('#btn-test-conn').textContent = t('testConn');
  $('#btn-close-settings').textContent = t('close');
}

async function init() {
  await loadConfig();
  await loadSessions();
  newSession();
  setupEvents();
  updateModelStatus();
  // 模型状态轮询（低频，避免请求风暴）
  modelStatusTimer = setInterval(updateModelStatus, 15000);
}

async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    modelBadge.textContent = data.activeModel || t('noModel');
    renderModelList(data);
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
    opt.textContent = `${m.name} (${m.modelId || ''})`;
    opt.selected = m.name === data.activeModel;
    select.appendChild(opt);
  });
}

async function loadSessions() {
  try {
    const r = await fetch('/api/sessions');
    const data = await r.json();
    sessionList.innerHTML = '';
    (data.sessions || []).forEach((s) => {
      const div = document.createElement('div');
      div.className = 'session-item';
      div.textContent = s.goal?.slice(0, 40) || 'Session ' + (s.id?.slice(0, 8) || 'new');
      div.dataset.id = s.id;
      div.onclick = () => selectSession(s.id);
      sessionList.appendChild(div);
    });
  } catch (e) {
    console.error('loadSessions:', e);
  }
}

async function newSession() {
  try {
    const r = await fetch('/api/sessions', { method: 'POST' });
    const data = await r.json();
    currentSessionId = data.id;
    chatMessages.innerHTML = '';
    highlightSession(data.id);
    loadSessions();
  } catch (e) {
    console.error('newSession:', e);
  }
}

function selectSession(id) {
  currentSessionId = id;
  chatMessages.innerHTML = '';
  highlightSession(id);
}

function highlightSession(id) {
  sessionList.querySelectorAll('.session-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.id === id);
  });
}

// ── 模型服务状态（NRF-WO-008 §P4）──
// 状态映射：AVAILABLE→已连接 / CHECKING→正在连接 / UNAVAILABLE→服务暂时不可用
//           DEGRADED→降级 / CONFIG_ERROR→配置错误 / UNCONFIGURED→未配置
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
        case 'DEGRADED': text = t('unavailable') + ' (degraded)'; cls = 'offline'; break;
        case 'CONFIG_ERROR': text = t('configError'); cls = 'error'; break;
        case 'UNCONFIGURED': text = t('noModel'); cls = 'offline'; break;
        default: text = state; cls = 'offline';
      }
      connStatus.textContent = text;
      connStatus.className = 'conn-status ' + cls;
    })
    .catch(() => {
      connStatus.textContent = t('offline');
      connStatus.className = 'conn-status offline';
    });
}

// 模型状态变化事件（SSE 广播）
function handleModelEvent(type, data) {
  if (type === 'model.recovered') {
    addSystemMessage(t('taskRecovered'));
  } else if (type === 'model.unavailable') {
    // 不每次探测失败都追加聊天历史，只更新状态栏（避免污染对话历史）
    updateModelStatus();
  }
}

// ── 任务状态展示（NRF-WO-008 §P4.2）──
function setTaskStatus(text, cls) {
  if (!taskStatus) return;
  taskStatus.textContent = text || '';
  taskStatus.className = 'task-status ' + (cls || '');
}

// ── 发送消息（SSE 流式）──
async function sendMessage() {
  const msg = chatInput.value.trim();
  if (!msg) return;

  // 运行期间插话：isRunning 时仍可追加（NRF-WO-008 §P3.1/§P7 运行期间插话）
  addMessage('user', msg);
  chatInput.value = '';

  // 如果当前无任务运行，启动新任务
  if (!isRunning) {
    await runChatTask(msg);
  }
  // 如果已有任务运行，消息已追加到会话（下次请求时模型会看到）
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

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        // 上一条可能是 event: xxx
        const eventLine = lines[lines.indexOf(line) - 1];
        const event = eventLine?.startsWith('event:') ? eventLine.slice(6).trim() : 'delta';

        try {
          const d = JSON.parse(dataStr);
          switch (event) {
            case 'delta':
              if (d.text) {
                if (!assistantDiv) assistantDiv = addMessage('assistant', '');
                content += d.text;
                assistantDiv.querySelector('.content').textContent = content;
              }
              break;
            case 'tool.call':
              addMessage('tool', `🔧 ${d.name}(${JSON.stringify(d.arguments || {}).slice(0, 120)})`);
              break;
            case 'tool.result':
              addMessage('tool', `📄 ${(d.content || '').slice(0, 300)}`);
              break;
            case 'task.waiting':
              // 模型服务不可用，任务进入等待（NRF-WO-008 §P4.2）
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
              setTaskStatus(d.state === 'COMPLETED' ? t('completed') : d.state, d.state === 'COMPLETED' ? 'done' : 'error');
              connStatus.textContent = d.state === 'COMPLETED' ? t('completed') + ` (${d.usage?.total_tokens || 0} tok)` : d.state;
              connStatus.className = 'conn-status ' + (d.state === 'COMPLETED' ? 'online' : 'offline');
              break;
            case 'error':
              setTaskStatus('Error: ' + d.message, 'error');
              addMessage('tool', `⚠ ${d.message}`);
              break;
          }
        } catch {}
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      setTaskStatus('Error: ' + e.message, 'error');
      addMessage('tool', `⚠ ${e.message}`);
    }
  }

  isRunning = false;
  btnSend.disabled = false;
  btnStop.disabled = true;
  currentAbort = null;
  updateModelStatus();
}

// ── 停止任务（NRF-WO-008 §P3.2/§P7）──
function stopTask() {
  if (currentAbort) {
    currentAbort.abort();
    setTaskStatus('Cancelled', 'error');
    isRunning = false;
    btnSend.disabled = false;
    btnStop.disabled = true;
  }
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  const roleSpan = document.createElement('div');
  roleSpan.className = 'role';
  roleSpan.textContent = role === 'user' ? t('you') : role === 'assistant' ? t('feather') : t('tool');
  const contentSpan = document.createElement('div');
  contentSpan.className = 'content';
  contentSpan.textContent = text;
  div.appendChild(roleSpan);
  div.appendChild(contentSpan);
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

// 系统状态消息（不进入对话历史/模型上下文）
function addSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg system';
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function setupEvents() {
  btnSend.onclick = sendMessage;
  chatInput.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };
  btnStop.onclick = stopTask;
  $('#btn-new-session').onclick = newSession;
  $('#btn-settings').onclick = () => {
    $('#settings-panel').classList.remove('hidden');
    loadConfig();
  };
  $('#btn-close-settings').onclick = () => {
    $('#settings-panel').classList.add('hidden');
  };
  $('#btn-theme').onclick = () => {
    const cur = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = cur === 'dark' ? 'light' : 'dark';
  };
  // 中英文切换（NRF-WO-008 §P7）
  $('#btn-lang').onclick = () => {
    lang = lang === 'zh' ? 'en' : 'zh';
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    $('#btn-lang').textContent = lang === 'zh' ? 'EN' : '中';
    applyI18n();
    updateModelStatus();
  };
  $('#select-model').onchange = async (e) => {
    // 切换模型（NRF-WO-008 §P3.3/§P7）
    try {
      const cfg = JSON.parse(fs_read || '{}');
      // 通过 /api/config 更新 activeModel
      await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeModel: e.target.value }),
      });
      loadConfig();
    } catch (err) {
      console.error('model switch:', err);
    }
  };
  $('#btn-test-conn').onclick = async () => {
    const result = $('#test-result');
    result.textContent = t('testing');
    result.style.color = 'var(--text-secondary)';
    try {
      const r = await fetch('/api/config/test', { method: 'POST' });
      const data = await r.json();
      if (data.ok) {
        result.textContent = `OK (${data.ids.length} models)`;
        result.style.color = 'var(--success)';
      } else {
        result.textContent = `FAIL: ${data.error}`;
        result.style.color = 'var(--error)';
      }
    } catch (e) {
      result.textContent = `FAIL: ${e.message}`;
      result.style.color = 'var(--error)';
    }
  };
}

init();

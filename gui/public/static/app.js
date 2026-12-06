/**
 * Feather GUI 前端逻辑：会话管理 + 聊天 + SSE 流式 + 设置面板。
 * 纯原生 JavaScript，无框架依赖。
 */
let currentSessionId = null;
let isRunning = false;

const $ = (sel) => document.querySelector(sel);
const sessionList = $('#session-list');
const chatMessages = $('#chat-messages');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const btnStop = $('#btn-stop');
const modelBadge = $('#model-badge');
const connStatus = $('#conn-status');

async function init() {
  await loadConfig();
  await loadSessions();
  newSession();
  setupEvents();
  checkConnection();
}

async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    modelBadge.textContent = data.activeModel || 'no model';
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
    opt.textContent = `${m.name} (${m.modelId || 'no model'})`;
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

async function sendMessage() {
  const msg = chatInput.value.trim();
  if (!msg || isRunning) return;

  addMessage('user', msg);
  chatInput.value = '';
  btnSend.disabled = true;
  btnStop.disabled = false;
  isRunning = true;

  try {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: currentSessionId, message: msg }),
    });

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let assistantDiv = null;
    let content = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      const lines = buf.split('\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        if (!line.includes('data:')) continue;
        // SSE 格式: event: xxx\ndata: {...}\n\n
        // 简化解析：找 data: 后面的 JSON
        const dataMatch = line.match(/data: (.+)/);
        if (!dataMatch) continue;
        const dataStr = dataMatch[1];
        const eventMatch = line.match(/event: (.+)/) || (buf.match(/event: ([^\n]+)/) || [])[1];
        const event = eventMatch ? eventMatch.slice(0, eventMatch.indexOf(':')) : 'unknown';

        try {
          const d = JSON.parse(dataStr);
          if (event === 'delta' && d.text) {
            if (!assistantDiv) assistantDiv = addMessage('assistant', '');
            content += d.text;
            assistantDiv.querySelector('.content').textContent = content;
          } else if (event === 'tool.call') {
            addMessage('tool', `Tool: ${d.name}(${JSON.stringify(d.arguments || {}).slice(0, 100)})`);
          } else if (event === 'tool.result') {
            addMessage('tool', `Result: ${(d.content || '').slice(0, 200)}`);
          } else if (event === 'done') {
            connStatus.textContent = `COMPLETED (${d.usage?.total_tokens || 0} tok)`;
            connStatus.className = 'conn-status online';
          } else if (event === 'error') {
            addMessage('tool', `Error: ${d.message}`);
          }
        } catch {}
      }
    }
  } catch (e) {
    addMessage('tool', `Connection error: ${e.message}`);
  }

  isRunning = false;
  btnSend.disabled = false;
  btnStop.disabled = true;
  checkConnection();
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  const roleSpan = document.createElement('div');
  roleSpan.className = 'role';
  roleSpan.textContent = role === 'user' ? 'You' : role === 'assistant' ? 'Feather' : 'Tool';
  const contentSpan = document.createElement('div');
  contentSpan.className = 'content';
  contentSpan.textContent = text;
  div.appendChild(roleSpan);
  div.appendChild(contentSpan);
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

async function checkConnection() {
  try {
    const r = await fetch('/api/config');
    const data = await r.json();
    if (data.activeModel) {
      connStatus.textContent = 'Online';
      connStatus.className = 'conn-status online';
    } else {
      connStatus.textContent = 'No model';
      connStatus.className = 'conn-status offline';
    }
  } catch {
    connStatus.textContent = 'Offline';
    connStatus.className = 'conn-status offline';
  }
}

function setupEvents() {
  btnSend.onclick = sendMessage;
  chatInput.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };
  $('#btn-new-session').onclick = newSession;
  $('#btn-settings').onclick = () => {
    $('#settings-panel').classList.remove('hidden');
    loadConfig();
  };
  $('#btn-close-settings').onclick = () => {
    $('#settings-panel').classList.add('hidden');
  };
  $('#btn-theme').onclick = () => {
    const current = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = current === 'dark' ? 'light' : 'dark';
  };
  $('#btn-test-conn').onclick = async () => {
    const result = $('#test-result');
    result.textContent = 'Testing...';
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

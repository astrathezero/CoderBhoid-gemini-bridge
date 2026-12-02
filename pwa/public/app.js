'use strict';

/* Gemini Bridge control panel — talks to the local cli.js server. */

const els = {
  bridgePill: document.getElementById('bridgePill'),
  bridgePillText: document.getElementById('bridgePillText'),
  serverLine: document.getElementById('serverLine'),
  installBtn: document.getElementById('installBtn'),
  statPlatform: document.getElementById('statPlatform'),
  statModel: document.getElementById('statModel'),
  statSafety: document.getElementById('statSafety'),
  statUptime: document.getElementById('statUptime'),
  statFiles: document.getElementById('statFiles'),
  statQueue: document.getElementById('statQueue'),
  statSession: document.getElementById('statSession'),
  openTabBtn: document.getElementById('openTabBtn'),
  messages: document.getElementById('messages'),
  emptyState: document.getElementById('emptyState'),
  emptyPlatform: document.getElementById('emptyPlatform'),
  composer: document.getElementById('composer'),
  promptInput: document.getElementById('promptInput'),
  sendBtn: document.getElementById('sendBtn'),
  fileInput: document.getElementById('fileInput'),
  fileChip: document.getElementById('fileChip'),
  clearChat: document.getElementById('clearChat'),
  activityList: document.getElementById('activityList'),
  activityCount: document.getElementById('activityCount'),
  endpointBase: document.getElementById('endpointBase'),
  clock: document.getElementById('clock'),
  toast: document.getElementById('toast')
};

const state = {
  connected: false,
  platform: 'Gemini',
  model: 'gemini-web',
  safeMode: true,
  pending: false,
  queueDepth: 0,
  stagedFiles: [],
  session: null,
  extensionBackground: false,
  activitySeq: -1,
  busy: false,
  attachment: null,
  serverReachable: false
};

/* ---------------- helpers ---------------- */

function toast(message, bad) {
  els.toast.textContent = message;
  els.toast.classList.toggle('bad', !!bad);
  els.toast.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => els.toast.classList.remove('show'), 3200);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function relativeTime(ts) {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 1500) return 'just now';
  if (diff < 60000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
  return `${Math.round(diff / 3600000)}h ago`;
}

function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/* ---------------- status ---------------- */

function pillState() {
  if (!state.serverReachable) return ['down', 'server offline'];
  if (state.connected) return ['up', `bridge live · ${state.platform}`];
  return ['wait', 'waiting for tab'];
}

function renderStatus() {
  const [pill, label] = pillState();
  els.bridgePill.dataset.state = pill;
  els.bridgePillText.textContent = label;

  els.statPlatform.textContent = state.platform || '—';
  els.statModel.textContent = state.model || '—';
  els.statSafety.textContent = state.safeMode ? 'humanized' : 'fast';
  els.statUptime.textContent = formatDuration(state.uptimeMs || 0);
  els.statFiles.textContent = String(state.stagedFiles.length);
  els.statQueue.textContent = state.pending ? 'processing' : state.queueDepth > 0 ? `${state.queueDepth} waiting` : 'idle';

  els.emptyPlatform.textContent = state.platform || 'Gemini';

  const strip = els.statSession.parentElement;
  const session = state.session || {};
  if (!state.connected) {
    els.statSession.textContent = 'no webchat tab open';
    strip.dataset.state = 'out';
  } else if (session.signedIn === true) {
    els.statSession.textContent = `real Chrome profile${session.account ? ' · ' + session.account : ' · signed in'}`;
    strip.dataset.state = 'in';
  } else if (session.signedIn === false) {
    els.statSession.textContent = 'not signed in — sign in inside the Chrome tab';
    strip.dataset.state = 'out';
  } else {
    els.statSession.textContent = 'signed-in state unknown for this platform';
    strip.dataset.state = '';
  }

  els.openTabBtn.textContent = state.connected ? 'Focus webchat tab' : 'Open webchat tab';
  els.openTabBtn.disabled = !state.extensionBackground;
  els.endpointBase.textContent = `http://localhost:${state.port || 8765}/v1`;
  els.serverLine.textContent = state.connected
    ? `${state.platform} tab connected · ${state.model}`
    : state.serverReachable
      ? 'server online · open the webchat tab'
      : 'cannot reach the local server';
}

function applyStatus(data) {
  state.serverReachable = true;
  state.connected = !!data.connected;
  state.platform = data.platform || 'Gemini';
  state.model = data.model || 'gemini-web';
  state.safeMode = data.safeMode !== false;
  state.pending = !!data.pending;
  state.queueDepth = data.queueDepth || 0;
  state.stagedFiles = Array.isArray(data.stagedFiles) ? data.stagedFiles : [];
  state.session = data.session || null;
  state.extensionBackground = !!data.extensionBackground;
  state.port = data.port || 8765;
  state.uptimeMs = data.uptimeMs || 0;

  renderStatus();

  if (typeof data.activitySeq === 'number' && data.activitySeq !== state.activitySeq) {
    state.activitySeq = data.activitySeq;
    loadActivity();
  }
}

/* ---------------- streaming ---------------- */

function connect() {
  if (!('EventSource' in window)) {
    setInterval(pollStatus, 3000);
    pollStatus();
    return;
  }

  const source = new EventSource('/api/events');

  source.addEventListener('status', (event) => {
    try {
      applyStatus(JSON.parse(event.data));
    } catch (err) {
      /* ignore malformed frame */
    }
  });

  source.onopen = () => {
    state.serverReachable = true;
  };

  source.onerror = () => {
    state.serverReachable = false;
    state.connected = false;
    renderStatus();
    // EventSource reconnects on its own; this only reflects the UI state.
  };
}

async function pollStatus() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    applyStatus(await res.json());
  } catch (err) {
    state.serverReachable = false;
    state.connected = false;
    renderStatus();
  }
}

/* ---------------- chat ---------------- */

function appendMessage(role, text, meta) {
  if (els.emptyState) els.emptyState.remove();

  const wrap = el('div', `msg ${role}`);
  const head = el('div', 'meta');
  head.appendChild(el('span', '', role === 'user' ? 'You' : role === 'error' ? 'Bridge error' : state.platform || 'Bridge'));
  if (meta) head.appendChild(el('span', '', meta));

  const bubble = el('div', 'bubble', text);
  wrap.append(head, bubble);
  els.messages.appendChild(wrap);
  els.messages.scrollTop = els.messages.scrollHeight;
  return wrap;
}

function showTyping() {
  const wrap = el('div', 'msg agent');
  const head = el('div', 'meta');
  head.appendChild(el('span', '', `${state.platform || 'Bridge'} · working`));
  const bubble = el('div', 'bubble typing');
  bubble.append(el('i'), el('i'), el('i'));
  wrap.append(head, bubble);
  els.messages.appendChild(wrap);
  els.messages.scrollTop = els.messages.scrollHeight;
  return wrap;
}

function setBusy(busy) {
  state.busy = busy;
  els.sendBtn.disabled = busy;
  els.sendBtn.textContent = busy ? 'Working…' : 'Send';
}

function fileToPayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve({ name: file.name, type: file.type || 'application/octet-stream', data: base64 });
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

async function sendPrompt(text) {
  if (!text.trim() && !state.attachment) return;

  const label = state.attachment ? ` · 📎 ${state.attachment.name}` : '';
  appendMessage('user', text.trim() + label, new Date().toLocaleTimeString());

  const typing = showTyping();
  setBusy(true);

  try {
    const files = state.attachment ? [state.attachment] : [];
    const res = await fetch('/api/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.trim(), files })
    });
    const data = await res.json().catch(() => ({}));
    typing.remove();

    if (!res.ok) {
      const message = (data.error && data.error.message) || `Request failed (HTTP ${res.status})`;
      appendMessage('error', message);
      state.serverReachable = res.status !== 503;
    } else {
      appendMessage('agent', data.text || '(empty response)', `${((data.elapsedMs || 0) / 1000).toFixed(1)}s`);
    }
  } catch (err) {
    typing.remove();
    appendMessage('error', err.message || 'Network error');
    state.serverReachable = false;
  } finally {
    setBusy(false);
    clearAttachment();
    renderStatus();
    pollStatus();
  }
}
/* ---------------- activity ---------------- */

function activityItem(entry) {
  const item = el('li', 'activity-item');

  const top = el('div', 'activity-top');
  const tag = el('span', `tag ${entry.type || 'system'}`, entry.type || 'event');
  top.appendChild(tag);

  if (entry.source) top.appendChild(el('span', '', `via ${entry.source}`));
  top.appendChild(el('span', '', relativeTime(entry.at || Date.now())));

  const body = el('div', 'activity-body');

  let text = '';
  if (entry.type === 'error') text = entry.message || 'unknown error';
  else if (entry.response) text = `${entry.prompt ? entry.prompt + ' → ' : ''}${entry.response}`;
  else text = entry.prompt || entry.message || JSON.stringify(entry);

  if (entry.elapsedMs) {
    const top2 = el('span', 'mono tiny', ` ${(entry.elapsedMs / 1000).toFixed(1)}s`);
    body.appendChild(document.createTextNode(text));
    body.appendChild(top2);
  } else {
    body.textContent = text;
  }

  item.append(top, body);
  return item;
}

async function loadActivity() {
  try {
    const res = await fetch('/api/activity', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const entries = (data.entries || []).slice(0, 40);

    els.activityList.textContent = '';
    if (!entries.length) {
      els.activityList.appendChild(
        el('li', 'activity-empty', 'No traffic yet. SDK calls, uploads and console prompts show up here.')
      );
    } else {
      entries.forEach((entry) => els.activityList.appendChild(activityItem(entry)));
    }
    els.activityCount.textContent = `${entries.length} event${entries.length === 1 ? '' : 's'}`;
  } catch (err) {
    /* offline: keep the last render */
  }
}

/* ---------------- events ---------------- */

function clearAttachment() {
  state.attachment = null;
  els.fileInput.value = '';
  els.fileChip.hidden = true;
  els.fileChip.textContent = '';
}

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.busy) return;
  const text = els.promptInput.value;
  if (!text.trim() && !state.attachment) return;
  els.promptInput.value = '';
  sendPrompt(text);
});

els.promptInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

els.fileInput.addEventListener('change', async () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (!file) return clearAttachment();
  if (file.size > 20 * 1024 * 1024) {
    clearAttachment();
    toast('File is larger than 20 MB', true);
    return;
  }
  try {
    state.attachment = await fileToPayload(file);
    els.fileChip.hidden = false;
    els.fileChip.textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB`;
  } catch (err) {
    clearAttachment();
    toast('Could not read that file', true);
  }
});

els.openTabBtn.addEventListener('click', async () => {
  els.openTabBtn.disabled = true;
  try {
    const res = await fetch('/api/open-tab', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: state.platform })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      toast(data.platform ? `Bringing the ${data.platform} tab forward` : 'Tab requested');
    } else {
      toast(data.message || 'Extension background worker is not connected', true);
    }
  } catch (err) {
    toast('Cannot reach the local server', true);
  } finally {
    setTimeout(() => {
      els.openTabBtn.disabled = !state.extensionBackground;
    }, 2500);
  }
});

els.clearChat.addEventListener('click', () => {
  els.messages.textContent = '';
  const empty = el('div', 'empty');
  empty.id = 'emptyState';
  empty.append(el('p', '', 'Send a prompt to the webchat tab through the bridge.'));
  const hint = el('p', 'hint', 'The extension answers from the ');
  hint.appendChild(el('em', '', state.platform || 'Gemini'));
  hint.appendChild(document.createTextNode(' tab you keep signed in.'));
  empty.appendChild(hint);
  els.messages.appendChild(empty);
  els.emptyState = empty;
});

/* ---------------- install ---------------- */

let deferredInstall = null;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstall = event;
  els.installBtn.hidden = false;
});

els.installBtn.addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice.catch(() => null);
  deferredInstall = null;
  els.installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  els.installBtn.hidden = true;
  toast('Installed — it now opens as its own window');
});

/* ---------------- boot ---------------- */

function startClock() {
  const tick = () => {
    els.clock.textContent = new Date().toLocaleTimeString();
  };
  tick();
  setInterval(tick, 1000);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* served over plain http on a non-localhost host: no SW, app still works */
    });
  });
}

renderStatus();
connect();
pollStatus();
startClock();
setInterval(() => pollStatus(), 10000);
setInterval(() => {
  // Refresh "x ago" labels without refetching.
  if (state.activitySeq >= 0) loadActivity();
}, 30000);

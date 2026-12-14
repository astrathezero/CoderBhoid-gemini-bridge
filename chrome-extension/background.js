/* Gemini Bridge — background service worker (MV3).
 *
 * This is the part that keeps working when no webchat tab is open:
 *   - wakes every minute on chrome.alarms (the service worker itself sleeps in between)
 *   - polls the local cli.js server for bridge state
 *   - paints the toolbar badge: ON / IDLE / OFF
 *   - optionally reopens the webchat tab when it was closed
 *   - clicking the icon opens the installable control panel (PWA)
 */

const DEFAULTS = {
  port: 8765,
  autoReopen: false,
  platform: 'Gemini'
};

const CHECK_ALARM = 'bridge-health';
const CHECK_PERIOD_MINUTES = 1;
const REOPEN_COOLDOWN_MS = 5 * 60 * 1000;
const RECOVER_COOLDOWN_MS = 60 * 1000;

const WEBCHAT_URLS = {
  Gemini: 'https://gemini.google.com/app',
  'Gemini Enterprise': 'https://vertexaisearch.cloud.google/',
  ChatGPT: 'https://chatgpt.com/',
  Claude: 'https://claude.ai/new',
  'AI Pass': 'https://de.aipass.net/chat'
};

const PLATFORM_MATCHES = {
  Gemini: ['https://gemini.google.com/*'],
  'Gemini Enterprise': [
    'https://vertexaisearch.cloud.google/*',
    'https://*.vertexaisearch.cloud.google/*',
    'https://vertexaisearch.cloud.google.com/*'
  ],
  ChatGPT: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
  Claude: ['https://claude.ai/*'],
  'AI Pass': ['https://de.aipass.net/*']
};

const WEBCHAT_MATCHES = Object.values(PLATFORM_MATCHES).flat();

const ENTERPRISE_HOME_KEY = 'enterpriseHomeUrl';

function isEnterpriseHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'vertexaisearch.cloud.google' ||
    h.endsWith('.vertexaisearch.cloud.google') ||
    h === 'vertexaisearch.cloud.google.com' ||
    h.endsWith('.vertexaisearch.cloud.google.com')
  );
}

/** Normalizes to <origin>[/u/N][/us|/eu|/global]/home/cid/<cid> (no query, no /r/session/... suffix). */
function enterpriseHomeUrlFrom(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ''));
    if (!isEnterpriseHost(url.hostname)) return null;
    const match = url.pathname.match(/^((?:\/u\/\d+)?(?:\/(?:us|eu|global))?\/home\/cid\/[^/]+)(?:\/|$)/);
    return match ? `${url.origin}${match[1]}` : null;
  } catch {
    return null;
  }
}

async function resolveWebchatUrl(platform) {
  if (platform === 'Gemini Enterprise') {
    const stored = await chrome.storage.local.get({ [ENTERPRISE_HOME_KEY]: null });
    const remembered = enterpriseHomeUrlFrom(stored[ENTERPRISE_HOME_KEY]);
    if (remembered) return remembered;
  }
  return WEBCHAT_URLS[platform] || WEBCHAT_URLS.Gemini;
}

function isAuthRedirectUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ''));
    const host = url.hostname.toLowerCase();
    if (
      host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'login.microsoftonline.com' ||
      host.endsWith('.login.microsoftonline.com') ||
      host === 'auth0.com' ||
      host.endsWith('.auth0.com') ||
      host === 'aipass.go.th' ||
      host.endsWith('.aipass.go.th')
    ) {
      return true;
    }
    const pathname = url.pathname.toLowerCase();
    if (host === 'de.aipass.net' && pathname.includes('/sign-in')) return true;
    return pathname.includes('/signin') || pathname.includes('/login');
  } catch {
    return false;
  }
}

async function protectTab(tab) {
  if (!tab || !tab.id || tab.autoDiscardable === false) return false;
  try {
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  } catch {}
  return true;
}

async function protectWebchatTabs() {
  const tabs = await chrome.tabs.query({ url: WEBCHAT_MATCHES });
  let protectedCount = 0;
  for (const tab of tabs || []) {
    if (await protectTab(tab)) protectedCount++;
  }
  return protectedCount;
}

async function pingTab(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'BRIDGE_PING' });
    return !!(res && res.ok);
  } catch {
    return false;
  }
}

async function recoverStaleWebchatTabs(status) {
  if (!status || status.connected) return 0;
  const tabs = await chrome.tabs.query({ url: WEBCHAT_MATCHES });
  if (!tabs || tabs.length === 0) return 0;
  const { lastRecoverAt = 0 } = await chrome.storage.local.get({ lastRecoverAt: 0 });
  if (Date.now() - lastRecoverAt < RECOVER_COOLDOWN_MS) return 0;

  let recovered = 0;
  for (const tab of tabs) {
    if (!tab || !tab.id) continue;
    if (tab.status === 'loading') continue;
    if (isAuthRedirectUrl(tab.url)) continue;
    const needsRecovery = tab.discarded === true || !(await pingTab(tab.id));
    if (!needsRecovery) continue;

    await chrome.storage.local.set({ lastRecoverAt: Date.now() });

    let isEnterpriseBareRoot = false;
    try {
      const parsed = new URL(String(tab.url || ''));
      isEnterpriseBareRoot = isEnterpriseHost(parsed.hostname) && !enterpriseHomeUrlFrom(tab.url);
    } catch {
      isEnterpriseBareRoot = false;
    }

    let navigatedToHome = false;
    if (isEnterpriseBareRoot) {
      const homeUrl = await resolveWebchatUrl('Gemini Enterprise');
      if (homeUrl && homeUrl !== WEBCHAT_URLS['Gemini Enterprise'] && !enterpriseHomeUrlFrom(tab.url)) {
        try {
          await chrome.tabs.update(tab.id, { url: homeUrl, autoDiscardable: false }).catch(() => {});
        } catch {}
        navigatedToHome = true;
      }
    }

    if (!navigatedToHome) {
      try {
        await chrome.tabs.reload(tab.id).catch(() => {});
      } catch {}
      await protectTab(tab);
    }
    recovered++;
  }
  return recovered;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

function setBadge(text, color) {
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
}

async function checkHealth() {
  const { port } = await getSettings();

  try {
    const res = await fetch(`http://localhost:${port}/api/status`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const status = await res.json();

    await chrome.storage.local.set({
      lastStatus: status,
      lastCheckAt: Date.now(),
      lastCheckOk: true
    });

    if (status.connected) {
      setBadge('ON', '#10b981');
    } else {
      setBadge('IDLE', '#f59e0b');
    }

    return status;
  } catch (err) {
    await chrome.storage.local.set({
      lastStatus: null,
      lastCheckAt: Date.now(),
      lastCheckOk: false,
      lastError: String(err && err.message ? err.message : err)
    });
    setBadge('OFF', '#ef4444');
    return null;
  }
}

async function hasWebchatTab() {
  const tabs = await chrome.tabs.query({ url: WEBCHAT_MATCHES });
  return tabs.length > 0;
}

async function maybeReopenWebchat(status) {
  const settings = await getSettings();
  if (!settings.autoReopen) return;

  if (await hasWebchatTab()) return;

  const { lastReopenAt = 0 } = await chrome.storage.local.get({ lastReopenAt: 0 });
  if (Date.now() - lastReopenAt < REOPEN_COOLDOWN_MS) return;

  const platform = (status && status.platform) || settings.platform || 'Gemini';
  const url = await resolveWebchatUrl(platform);

  await chrome.storage.local.set({ lastReopenAt: Date.now() });
  const created = await chrome.tabs.create({ url, active: false });
  await protectTab(created);
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(CHECK_ALARM);
  if (!existing) {
    chrome.alarms.create(CHECK_ALARM, { periodInMinutes: CHECK_PERIOD_MINUTES });
  }
}

/* ---------- control channel ----------
 * Keeps a WebSocket to cli.js open so the control panel can ask for a tab
 * immediately instead of waiting for the next alarm tick.
 */

let controlSocket = null;
let controlRetryTimer = null;
let controlHeartbeatTimer = null;
// Chrome logs every refused WebSocket as an extension error and that cannot be
// silenced, so while cli.js is down retry less and less often (5 s up to 60 s).
let controlFailures = 0;

function stopControlHeartbeat() {
  if (controlHeartbeatTimer) {
    clearInterval(controlHeartbeatTimer);
    controlHeartbeatTimer = null;
  }
}

function startControlHeartbeat() {
  stopControlHeartbeat();
  controlHeartbeatTimer = setInterval(() => {
    if (controlSocket && controlSocket.readyState === 1) {
      try {
        controlSocket.send(JSON.stringify({ type: 'BG_PING' }));
      } catch {}
    }
  }, 20000);
}

function scheduleControlReconnect() {
  if (controlRetryTimer) return;
  const delay = Math.min(60000, 5000 * 2 ** Math.min(controlFailures, 4));
  controlFailures++;
  controlRetryTimer = setTimeout(() => {
    controlRetryTimer = null;
    ensureControlSocket();
  }, delay);
}

/* ---------- prompt tick relay ----------
 * While a prompt is in flight in a tab, wake its content script every
 * 500 ms with a BRIDGE_TICK message. Service-worker timers are not throttled
 * like hidden pages (whose setInterval can be squeezed to ~once a minute),
 * and the repeated chrome.* calls keep this worker alive while a prompt is
 * in flight. The content script starts/stops the relay on prompt
 * start/finish; closing the tab stops it too.
 */

const bridgeTickTimers = new Map(); // tabId -> interval id

function sendBridgeTick(tabId) {
  try {
    if (!chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') return;
    const sent = chrome.tabs.sendMessage(tabId, { type: 'BRIDGE_TICK' });
    if (sent && typeof sent.catch === 'function') sent.catch(() => {});
  } catch {}
}

function startBridgeTicks(tabId) {
  if (!tabId || bridgeTickTimers.has(tabId)) return;
  bridgeTickTimers.set(tabId, setInterval(() => sendBridgeTick(tabId), 500));
}

function stopBridgeTicks(tabId) {
  if (!bridgeTickTimers.has(tabId)) return;
  clearInterval(bridgeTickTimers.get(tabId));
  bridgeTickTimers.delete(tabId);
}

async function openOrFocusWebchat(platform) {
  const url = await resolveWebchatUrl(platform);
  const queryUrls = (platform && PLATFORM_MATCHES[platform]) || WEBCHAT_MATCHES;
  const tabs = await chrome.tabs.query({ url: queryUrls });

  if (tabs.length > 0) {
    const tab = tabs[0];
    // An existing tab sitting on the bare Enterprise root (a 404 when signed
    // in) should be moved to the remembered /home/cid/... URL, if we have one.
    if (
      platform === 'Gemini Enterprise' &&
      url !== WEBCHAT_URLS['Gemini Enterprise'] &&
      typeof tab.url === 'string' &&
      tab.url &&
      !enterpriseHomeUrlFrom(tab.url)
    ) {
      await chrome.tabs.update(tab.id, { url, active: true, autoDiscardable: false });
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
      return { opened: false, tabId: tab.id, url };
    }
    await chrome.tabs.update(tab.id, { active: true, autoDiscardable: false });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    return { opened: false, tabId: tab.id };
  }

  const created = await chrome.tabs.create({ url, active: true });
  return { opened: true, tabId: created.id, url };
}

// Reloading every webchat tab drops and reopens every bridge socket, so it
// must never happen twice in quick succession: an extension reload can reach
// this both via onInstalled and via the pendingTabReload flag, and back-to-back
// reloads look like the bridge flapping between tabs.
const TAB_RELOAD_COOLDOWN_MS = 30000;

async function reloadWebchatTabs() {
  const { lastTabReloadAt = 0 } = await chrome.storage.local.get({ lastTabReloadAt: 0 });
  const now = Date.now();
  if (now - lastTabReloadAt < TAB_RELOAD_COOLDOWN_MS) return 0;
  await chrome.storage.local.set({ lastTabReloadAt: now });
  const tabs = await chrome.tabs.query({ url: WEBCHAT_MATCHES });
  for (const tab of tabs) {
    if (tab.id) {
      await chrome.tabs.reload(tab.id).catch(() => {});
    }
  }
  return tabs.length;
}

async function handleCommand(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'OPEN_TAB') {
    try {
      await openOrFocusWebchat(message.platform);
    } catch (err) {
      await chrome.storage.local.set({ lastError: String(err && err.message ? err.message : err) });
    }
  } else if (message.type === 'RELOAD_TABS') {
    try {
      await reloadWebchatTabs();
    } catch {}
  } else if (message.type === 'RELOAD_EXTENSION') {
    await chrome.storage.local.set({ pendingTabReload: true }).catch(() => {});
    chrome.runtime.reload();
  }
}

async function ensureControlSocket() {
  const { port } = await getSettings();
  const url = `ws://localhost:${port}`;

  if (controlSocket && (controlSocket.readyState === 0 || controlSocket.readyState === 1)) return;

  try {
    controlSocket = new WebSocket(url);
  } catch (err) {
    controlSocket = null;
    scheduleControlReconnect();
    return;
  }

  controlSocket.onopen = () => {
    controlFailures = 0;
    controlSocket.send(JSON.stringify({ type: 'EXTENSION_BG', version: chrome.runtime.getManifest().version }));
    startControlHeartbeat();
  };

  controlSocket.onmessage = (event) => {
    try {
      handleCommand(JSON.parse(event.data));
    } catch (err) {
      /* ignore malformed frames */
    }
  };

  controlSocket.onclose = () => {
    stopControlHeartbeat();
    controlSocket = null;
    scheduleControlReconnect();
  };

  controlSocket.onerror = () => {
    /* onclose follows */
  };
}


async function tick() {
  const status = await checkHealth();
  await ensureControlSocket();
  await protectWebchatTabs().catch(() => {});
  if (status && !status.connected) {
    const recovered = await recoverStaleWebchatTabs(status);
    if (!recovered) {
      await maybeReopenWebchat(status);
    }
  } else if (!status) {
    await maybeReopenWebchat(status);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(DEFAULTS).then((stored) => {
    // Persist defaults once so the popup-less settings are discoverable.
    chrome.storage.local.set({ ...DEFAULTS, ...stored });
  });
  ensureAlarm();
  tick();
  reloadWebchatTabs();
});

chrome.storage.local.get({ pendingTabReload: false }).then(async ({ pendingTabReload }) => {
  if (pendingTabReload) {
    await chrome.storage.local.set({ pendingTabReload: false });
    await reloadWebchatTabs();
  }
}).catch(() => {});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  tick();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CHECK_ALARM) tick();
});

chrome.action.onClicked.addListener(async () => {
  const { port } = await getSettings();
  await chrome.tabs.create({ url: `http://localhost:${port}/` });
});

async function withDebugger(tabId, fn) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    return await fn(target);
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function trustedClickAt(tabId, x, y) {
  return withDebugger(tabId, async (target) => {
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
    return { ok: true };
  });
}

async function trustedPressEnter(tabId) {
  return withDebugger(tabId, async (target) => {
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
      type: 'char',
      text: '\r',
      unmodifiedText: '\r',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    return { ok: true };
  });
}

// Content script may ask for the last known state or trusted debugger input.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  // A content script asks for its own Chrome tab id (sent in HELLO so the
  // bridge can tell tabs apart across page loads).
  if (message.type === 'BRIDGE_WHOAMI') {
    sendResponse({ ok: true, tabId: sender && sender.tab ? sender.tab.id : null, windowId: sender && sender.tab ? sender.tab.windowId : null });
    return false;
  }

  if (message.type === 'ENTERPRISE_HOME_URL') {
    const normalized = [message.url, sender && sender.tab && sender.tab.url]
      .map((candidate) => enterpriseHomeUrlFrom(candidate))
      .find(Boolean);
    if (!normalized) {
      sendResponse({ ok: false, error: 'Not a Gemini Enterprise home URL' });
      return false;
    }
    Promise.resolve(chrome.storage.local.set({ [ENTERPRISE_HOME_KEY]: normalized }))
      .then(() => sendResponse({ ok: true, url: normalized }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (
    message.type === 'BRIDGE_PROMPT_START' ||
    message.type === 'PROMPT_START' ||
    message.type === 'BRIDGE_IN_FLIGHT_START'
  ) {
    const tabId = (sender && sender.tab && sender.tab.id) || message.tabId;
    if (!tabId) {
      sendResponse({ ok: false, error: 'Missing tabId' });
      return false;
    }
    startBridgeTicks(tabId);
    sendResponse({ ok: true });
    return false;
  }

  if (
    message.type === 'BRIDGE_PROMPT_FINISH' ||
    message.type === 'PROMPT_FINISH' ||
    message.type === 'BRIDGE_PROMPT_END' ||
    message.type === 'BRIDGE_IN_FLIGHT_FINISH'
  ) {
    const tabId = (sender && sender.tab && sender.tab.id) || message.tabId;
    if (tabId) stopBridgeTicks(tabId);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'BRIDGE_STATE') {
    chrome.storage.local
      .get({ lastStatus: null, lastCheckAt: 0, lastCheckOk: false })
      .then((state) => sendResponse(state))
      .catch(() => sendResponse({ lastStatus: null, lastCheckAt: 0, lastCheckOk: false }));
    return true;
  }

  if (message.type === 'TRUSTED_CLICK') {
    const tabId = sender && sender.tab && sender.tab.id;
    if (!tabId || typeof message.x !== 'number' || typeof message.y !== 'number') {
      sendResponse({ ok: false, error: 'Missing tabId or coordinates' });
      return false;
    }
    trustedClickAt(tabId, message.x, message.y)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (message.type === 'TRUSTED_KEY') {
    const tabId = sender && sender.tab && sender.tab.id;
    if (!tabId) {
      sendResponse({ ok: false, error: 'Missing tabId' });
      return false;
    }
    trustedPressEnter(tabId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  return false;
});

// A closed tab can no longer receive ticks; stop its relay right away.
if (chrome.tabs && chrome.tabs.onRemoved && typeof chrome.tabs.onRemoved.addListener === 'function') {
  chrome.tabs.onRemoved.addListener((tabId) => {
    stopBridgeTicks(tabId);
  });
}

// Supplementary: also remember the home URL when an Enterprise tab navigates
// there, in case the content-script report races a sleeping worker.
if (chrome.tabs && chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.addListener === 'function') {
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    const rawUrl = (changeInfo && changeInfo.url) || (tab && tab.url);
    const url = enterpriseHomeUrlFrom(rawUrl);
    if (url) {
      Promise.resolve(chrome.storage.local.set({ [ENTERPRISE_HOME_KEY]: url })).catch(() => {});
    }
    if (tab && tab.id && tab.autoDiscardable !== false && rawUrl) {
      let hostname = '';
      try {
        hostname = new URL(String(rawUrl)).hostname.toLowerCase();
      } catch {
        hostname = String(rawUrl).toLowerCase();
      }
      const isWebchatHost =
        hostname.includes('gemini.google.com') ||
        hostname.includes('vertexaisearch') ||
        hostname.includes('chatgpt.com') ||
        hostname.includes('chat.openai.com') ||
        hostname.includes('claude.ai');
      if (isWebchatHost) {
        protectTab(tab);
      }
    }
  });
}

ensureAlarm();
ensureControlSocket();

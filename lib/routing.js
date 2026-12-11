'use strict';

/**
 * Routes an OpenAI model id to the webchat platform (browser tab) that should
 * answer it. Pure functions only: cli.js owns the live tab registry and passes
 * snapshots of connected tabs in.
 *
 * Explicit ids name a platform and never fall back to another one:
 *   contains "enterprise" or "vertex"          -> Gemini Enterprise
 *   contains "claude" / "opus" / "sonnet" / "fable" -> Claude
 *   contains "gpt" / "chatgpt"                 -> ChatGPT
 * Everything else (gemini, hydrogen, argon, unknown ids, no id) goes to the
 * default platform: BRIDGE_DEFAULT_PLATFORM when connected, else the best
 * tab by the preference below, else any connected tab.
 *
 * Tab preference (within a platform, and for the default-platform choice):
 * idle before busy, visible before hidden, then most recently focused, then
 * most recently used. A busy visible tab loses to an idle hidden one: the
 * busy tab would reject the prompt, while the hidden one only answers more
 * slowly (and its timers are kept moving by the background tick relay).
 */

const PLATFORMS = ['Gemini', 'Gemini Enterprise', 'ChatGPT', 'Claude'];

// The one published model id per platform.
const PLATFORM_MODEL_IDS = {
  Gemini: 'gemini-web',
  'Gemini Enterprise': 'gemini-enterprise',
  ChatGPT: 'chatgpt-web',
  Claude: 'claude-web'
};

const PLATFORM_OPEN_HINTS = {
  Gemini: 'https://gemini.google.com/app',
  'Gemini Enterprise': 'https://vertexaisearch.cloud.google/<…>/home/cid/<cid>',
  ChatGPT: 'https://chatgpt.com/',
  Claude: 'https://claude.ai/new'
};

function normalizePlatformName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'gemini enterprise' ||
    lower === 'gemini-enterprise' ||
    lower === 'enterprise' ||
    lower === 'vertex' ||
    lower === 'vertex ai' ||
    lower === 'gemini vertex'
  ) {
    return 'Gemini Enterprise';
  }
  if (lower === 'gemini') return 'Gemini';
  if (lower === 'chatgpt') return 'ChatGPT';
  if (lower === 'claude') return 'Claude';
  return trimmed;
}

function platformForModelId(modelId) {
  if (typeof modelId !== 'string' || !modelId.trim()) return { platform: null, explicit: false };
  const id = modelId.toLowerCase();
  if (id.includes('enterprise') || id.includes('vertex')) return { platform: 'Gemini Enterprise', explicit: true };
  if (id.includes('claude') || id.includes('opus') || id.includes('sonnet') || id.includes('fable')) {
    return { platform: 'Claude', explicit: true };
  }
  if (id.includes('gpt') || id.includes('chatgpt')) return { platform: 'ChatGPT', explicit: true };
  return { platform: null, explicit: false };
}

function modelIdForPlatform(platform) {
  const canonical = normalizePlatformName(platform);
  return (canonical && PLATFORM_MODEL_IDS[canonical]) || null;
}

function missingTabMessage(platform) {
  const canonical = normalizePlatformName(platform) || String(platform || 'webchat');
  const hint = PLATFORM_OPEN_HINTS[canonical];
  if (hint) return `no ${canonical} tab connected; open ${hint} in Chrome (keep that tab open)`;
  return `no ${canonical} tab connected; open that webchat tab in Chrome (keep it open)`;
}

function activityScore(tab) {
  return Math.max(Number(tab.lastUsedAt) || 0, Number(tab.lastFocusedAt) || 0);
}

function tabBusy(tab) {
  return Boolean(tab && (tab.busy || tab.isBusy || tab.inFlight || tab.pending));
}

function tabVisible(tab) {
  if (!tab) return false;
  if (typeof tab.visibilityState === 'string') {
    const state = tab.visibilityState.toLowerCase();
    if (state === 'visible') return true;
    if (state === 'hidden' || state === 'prerender' || state === 'unloaded') return false;
  }
  if (typeof tab.visible === 'boolean') return tab.visible;
  if (typeof tab.hidden === 'boolean') return !tab.hidden;
  if (typeof tab.visibility === 'string') return tab.visibility.toLowerCase() === 'visible';
  return false;
}

/** Negative when `a` should be picked over `b`. */
function compareTabs(a, b) {
  const busyDiff = Number(tabBusy(a)) - Number(tabBusy(b));
  if (busyDiff) return busyDiff;
  const visibleDiff = Number(tabVisible(b)) - Number(tabVisible(a));
  if (visibleDiff) return visibleDiff;
  const focusedDiff = (Number(b.lastFocusedAt) || 0) - (Number(a.lastFocusedAt) || 0);
  if (focusedDiff) return focusedDiff;
  const focusedNowDiff = Number(Boolean(b.focused)) - Number(Boolean(a.focused));
  if (focusedNowDiff) return focusedNowDiff;
  const usedDiff = (Number(b.lastUsedAt) || 0) - (Number(a.lastUsedAt) || 0);
  if (usedDiff) return usedDiff;
  return (Number(b.lastSeenAt) || 0) - (Number(a.lastSeenAt) || 0);
}

function pickBestTab(tabs) {
  let best = null;
  for (const tab of tabs) {
    if (!best || compareTabs(tab, best) < 0) best = tab;
  }
  return best;
}

/**
 * Picks the tab for a request.
 * tabs: live tab records { platform, lastUsedAt, lastFocusedAt, lastSeenAt, ... }
 * Returns { platform, tab, explicit, via } where tab is null (and platform set)
 * when an explicitly named platform has no connected tab.
 */
function selectPlatform({ modelId, platformHint, tabs = [], defaultPlatformEnv = '' } = {}) {
  const live = (Array.isArray(tabs) ? tabs : []).filter((t) => t && t.platform);

  const bestFor = (platform) => {
    const wanted = normalizePlatformName(platform);
    return pickBestTab(live.filter((tab) => normalizePlatformName(tab.platform) === wanted));
  };

  const hint = normalizePlatformName(platformHint);
  if (hint) {
    const tab = bestFor(hint);
    return { platform: hint, tab: tab || null, explicit: true, via: tab ? 'platform-hint' : 'missing' };
  }

  const named = platformForModelId(modelId);
  if (named.explicit) {
    const tab = bestFor(named.platform);
    return { platform: named.platform, tab: tab || null, explicit: true, via: tab ? 'model-id' : 'missing' };
  }

  const envPlatform = normalizePlatformName(defaultPlatformEnv);
  if (envPlatform) {
    const tab = bestFor(envPlatform);
    if (tab) return { platform: envPlatform, tab, explicit: false, via: 'env' };
  }

  const best = pickBestTab(live);
  if (best) {
    const via = live.some((tab) => activityScore(tab) > 0) ? 'used-or-focused' : 'any-connected';
    return { platform: normalizePlatformName(best.platform), tab: best, explicit: false, via };
  }

  return { platform: null, tab: null, explicit: false, via: 'none' };
}

module.exports = {
  PLATFORMS,
  PLATFORM_MODEL_IDS,
  PLATFORM_OPEN_HINTS,
  normalizePlatformName,
  platformForModelId,
  modelIdForPlatform,
  missingTabMessage,
  selectPlatform,
  tabBusy,
  tabVisible
};

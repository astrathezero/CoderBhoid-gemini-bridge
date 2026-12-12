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
 *
 * Gemini Enterprise variant ids (`gemini-enterprise-<variant>`, also
 * `vertex-<variant>`) additionally name the model inside the Enterprise tab:
 * neon/carbon/hydrogen/argon/flash/3.8-flash/3.5-flash/3.1-pro/auto. The
 * plain ids (`gemini-enterprise`, `vertex`) name no variant and leave the
 * tab's current selection alone. See parseEnterpriseVariant().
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

/* ---------- Gemini Enterprise model variants ---------- */

// The Enterprise variants published in /v1/models (plain id plus these).
const ENTERPRISE_MODEL_VARIANTS = [
  { id: 'gemini-enterprise-neon', variant: 'neon', label: 'Gemini 4 Neon' },
  { id: 'gemini-enterprise-carbon', variant: 'carbon', label: 'Gemini 4 Carbon' },
  { id: 'gemini-enterprise-hydrogen', variant: 'hydrogen', label: 'Gemini 4 Hydrogen' },
  { id: 'gemini-enterprise-argon', variant: 'argon', label: 'Gemini 4 Argon' },
  { id: 'gemini-enterprise-auto', variant: 'auto', label: 'Auto' }
];

// Every variant the Enterprise menu can be asked for, with the label shown
// in the tab. `flash` alone means the 3.8 Flash item (see parse below).
const ENTERPRISE_VARIANT_LABELS = {
  neon: 'Gemini 4 Neon',
  carbon: 'Gemini 4 Carbon',
  hydrogen: 'Gemini 4 Hydrogen',
  argon: 'Gemini 4 Argon',
  auto: 'Auto',
  flash: 'Gemini 3.8 Flash',
  '3.8-flash': 'Gemini 3.8 Flash',
  '3.5-flash': 'Gemini 3.5 Flash',
  '3.1-pro': 'Gemini 3.1 Pro · Preview'
};

/**
 * Loose normalisation of a variant token (or a display label such as
 * "Gemini 4 Neon", or a full routing id) to a canonical variant key:
 * lowercase, separators unified, "gemini"/enterprise prefixes stripped,
 * digits/dots kept for flash/pro. Unknown tokens come back as their
 * normalised selves so callers can still report them. '' stays ''.
 */
function normalizeEnterpriseVariantToken(raw) {
  if (raw === null || raw === undefined) return '';
  let t = String(raw).trim().toLowerCase();
  if (!t) return '';
  // An object form ({ variant } / { label } / { id }) is accepted too.
  if (typeof raw === 'object') {
    t = String(raw.variant || raw.id || raw.label || raw.name || raw.model || '').trim().toLowerCase();
    if (!t) return '';
  }
  // Drop a trailing "· Preview"-style tail from display labels.
  t = t.replace(/·.*$/, '');
  t = t.replace(/_/g, '-').replace(/\s+/g, '-');
  t = t.replace(/-preview$/, '');
  // A full routing id: drop everything up to and including the enterprise /
  // vertex prefix ("gemini-enterprise-carbon", "vertex-ai-neon", ...).
  const prefix = t.match(/^(?:gemini-)?(?:enterprise|vertex(?:-ai|-aisearch)?|vertexaisearch)(?:-+)(.+)$/);
  if (prefix) t = prefix[1];
  t = t.replace(/^-+|-+$/g, '');
  // "gemini-4-neon" / "gemini4neon" / "gemini-3.8-flash" -> bare variant.
  t = t.replace(/^gemini-?4-/, (m) => (/(?:neon|carbon|hydrogen|argon)/.test(t) ? '' : m));
  t = t.replace(/^gemini-/, '');
  t = t.replace(/^gemini4(?=[a-z])/, '');
  t = t.replace(/-+$/g, '');
  if (!t) return '';
  // Compact / separator variants of the versioned models.
  const compact = {
    '3.8flash': '3.8-flash',
    '3-8-flash': '3.8-flash',
    '38-flash': '3.8-flash',
    '3.5flash': '3.5-flash',
    '3-5-flash': '3.5-flash',
    '35-flash': '3.5-flash',
    '3.1pro': '3.1-pro',
    '3-1-pro': '3.1-pro',
    '31-pro': '3.1-pro',
    pro: '3.1-pro'
  };
  if (Object.prototype.hasOwnProperty.call(compact, t)) return compact[t];
  // Hydrogen effort suffixes have no separate Enterprise menu item.
  t = t.replace(/^hydrogen-(?:low|medium|high)$/, 'hydrogen');
  // A bare "4-neon" style token.
  t = t.replace(/^4-(neon|carbon|hydrogen|argon)$/, '$1');
  return t;
}

/**
 * Parses the Enterprise variant named by a model id.
 * Returns null for plain Enterprise ids (`gemini-enterprise`, `vertex`, …)
 * and for ids that do not route to Gemini Enterprise at all. Otherwise
 * returns { variant, requested, label, known } where `variant` is the
 * canonical key passed to the extension as desiredModel, `requested` is the
 * raw suffix from the id (for logs), and `label` is the menu name when the
 * variant is a known one (null when unknown — the extension then fails the
 * prompt listing the models the page actually offers).
 */
function parseEnterpriseVariant(modelId) {
  if (typeof modelId !== 'string' || !modelId.trim()) return null;
  const id = modelId.trim().toLowerCase();
  if (!id.includes('enterprise') && !id.includes('vertex')) return null;
  const match =
    id.match(/(?:gemini-enterprise|enterprise|gemini-vertex|vertex(?:-ai|-aisearch)?|vertexaisearch)[-_ ]+(.+)$/) ||
    id.match(/(?:gemini-enterprise|enterprise|gemini-vertex|vertex(?:-ai|-aisearch)?|vertexaisearch)$/);
  if (!match) return null;
  const requestedRaw = (match[1] || '').trim();
  if (!requestedRaw) return null; // plain gemini-enterprise / vertex = no change
  const requested = requestedRaw.replace(/_/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
  const variant = normalizeEnterpriseVariantToken(requestedRaw);
  if (!variant || variant === 'search' || variant === 'ai-search' || variant === 'ai') return null;
  const known = Object.prototype.hasOwnProperty.call(ENTERPRISE_VARIANT_LABELS, variant);
  return {
    variant,
    requested,
    label: known ? ENTERPRISE_VARIANT_LABELS[variant] : null,
    known
  };
}

/**
 * The desiredModel string for a model id: the canonical variant key for
 * Enterprise variant ids, else null (plain Enterprise, other platforms).
 */
function enterpriseDesiredModel(modelId) {
  const parsed = parseEnterpriseVariant(modelId);
  return parsed ? parsed.variant : null;
}

/**
 * Resolves a caller-supplied desiredModel (string, label, routing id or
 * { variant } object) plus an optional model id to the same shape
 * parseEnterpriseVariant returns. An explicit desiredModel wins.
 */
function resolveEnterpriseVariant({ modelId, desiredModel } = {}) {
  if (desiredModel !== undefined && desiredModel !== null && String(desiredModel instanceof Object ? desiredModel.variant || desiredModel.label || desiredModel.id || '' : desiredModel).trim()) {
    const raw =
      desiredModel && typeof desiredModel === 'object'
        ? String(desiredModel.variant || desiredModel.id || desiredModel.label || desiredModel.name || '')
        : String(desiredModel);
    const variant = normalizeEnterpriseVariantToken(raw);
    if (variant) {
      const known = Object.prototype.hasOwnProperty.call(ENTERPRISE_VARIANT_LABELS, variant);
      return {
        variant,
        requested: raw.trim().toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-'),
        label: known ? ENTERPRISE_VARIANT_LABELS[variant] : null,
        known
      };
    }
    return null;
  }
  return parseEnterpriseVariant(modelId);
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
  ENTERPRISE_MODEL_VARIANTS,
  ENTERPRISE_VARIANT_LABELS,
  normalizePlatformName,
  platformForModelId,
  modelIdForPlatform,
  parseEnterpriseVariant,
  enterpriseVariantForModelId: parseEnterpriseVariant,
  enterpriseDesiredModel,
  desiredModelForModelId: enterpriseDesiredModel,
  normalizeEnterpriseVariantToken,
  resolveEnterpriseVariant,
  missingTabMessage,
  selectPlatform,
  compareTabs,
  tabBusy,
  tabVisible
};

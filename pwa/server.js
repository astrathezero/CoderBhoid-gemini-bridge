'use strict';

/**
 * PWA control panel for Gemini Bridge.
 *
 * Serves an installable dashboard from the same origin as the OpenAI proxy
 * (http://localhost:<port>/), so the browser sees one app:
 *   - the page is the screen (PWA, installable, offline shell)
 *   - cli.js + the Chrome extension stay the workers
 *
 * Routes:
 *   GET  /                     -> dashboard (index.html)
 *   GET  /sw.js                -> service worker at root scope
 *   GET  /manifest.webmanifest -> web app manifest
 *   GET  /api/status           -> live bridge state
 *   GET  /api/activity         -> recent activity entries
 *   GET  /api/events           -> server-sent events (status + activity)
 *   POST /api/prompt           -> send a prompt through the bridge
 *   POST /api/activity/clear   -> clear the activity feed
 */

const fs = require('fs');
const path = require('path');

const PUBLIC_DIR = path.join(__dirname, 'public');
const STARTED_AT = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const STATIC_ROUTES = {
  '/': 'index.html',
  '/app': 'index.html',
  '/app/': 'index.html',
  '/sw.js': 'sw.js',
  '/manifest.webmanifest': 'manifest.webmanifest'
};

let ctx = null;
const sseClients = new Set();

function attach(context) {
  ctx = context;
}

function json(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function snapshot() {
  if (!ctx) return { ok: false };
  const state = ctx.getState();
  return {
    ok: true,
    connected: !!state.connected,
    tabs: state.tabs || [],
    defaultPlatform: state.defaultPlatform || null,
    platform: state.platform,
    model: state.model,
    safeMode: !!state.safeMode,
    pending: !!state.pending,
    queueDepth: typeof state.queueDepth === 'number' ? state.queueDepth : 0,
    stagedFiles: state.stagedFiles || [],
    port: state.port,
    session: state.session || null,
    extensionBackground: !!state.extensionBackground,
    extensionVersion: state.extensionVersion || null,
    capabilities: state.capabilities || [],
    visibilityState: state.visibilityState || null,
    focused: !!state.focused,
    threadMode: state.threadMode || null,
    threads: state.threads || [],
    inFlight: state.inFlight || null,
    extensionLog: state.extensionLog || [],
    quota: state.quota || {},
    uptimeMs: Date.now() - STARTED_AT,
    activitySeq: state.activitySeq || 0,
    serverTime: Date.now()
  };
}

function sendEvent(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (err) {
    /* client vanished; cleanup happens on close */
  }
}

function serveStatic(res, relPath, cacheControl) {
  const full = path.resolve(PUBLIC_DIR, relPath);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return false;

  let body;
  try {
    body = fs.readFileSync(full);
  } catch (err) {
    return false;
  }

  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': cacheControl || 'no-cache'
  });
  res.end(body);
  return true;
}

function readBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handlePrompt(req, res) {
  let payload;
  try {
    payload = JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    return json(res, 400, { error: { message: err.message } });
  }

  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!text) return json(res, 400, { error: { message: 'text is required' } });

  const state = ctx.getState();
  if (!state.connected) {
    ctx.logActivity('error', { source: 'pwa', prompt: text, message: `Webchat tab not connected (${state.platform})` });
    return json(res, 503, {
      error: {
        message: `Browser extension is not connected. Open ${state.platform} in Chrome and keep the extension enabled.`
      }
    });
  }

  const started = Date.now();
  try {
    const responseText = await ctx.sendPrompt(text, payload.files || [], { platform: payload.platform, modelId: payload.model });
    const elapsedMs = Date.now() - started;
    ctx.logActivity('prompt', {
      source: 'pwa',
      prompt: text,
      response: responseText,
      elapsedMs
    });
    return json(res, 200, { text: responseText, elapsedMs, model: state.model, platform: state.platform });
  } catch (err) {
    ctx.logActivity('error', { source: 'pwa', prompt: text, message: err.message });
    return json(res, err.status || 502, { error: { message: err.message } });
  }
}

async function handleOpenTab(req, res) {
  let payload = {};
  try {
    payload = JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    payload = {};
  }

  const state = ctx.getState();
  const platform = payload.platform || state.platform || 'Gemini';
  const sent = ctx.openTab(platform);

  if (!sent) {
    return json(res, 409, {
      sent: false,
      message: 'The extension background worker is not connected. Reload the extension on chrome://extensions.'
    });
  }

  ctx.logActivity('system', { message: `Asked the extension to open the ${platform} tab` });
  return json(res, 200, { sent: true, platform });
}

function handleEvents(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 3000\n\n');
  sseClients.add(res);

  sendEvent(res, 'status', snapshot());

  const timer = setInterval(() => {
    sendEvent(res, 'status', snapshot());
  }, 2000);

  const close = () => {
    clearInterval(timer);
    sseClients.delete(res);
  };
  req.on('close', close);
  req.on('error', close);
}

function handle(req, res, pathname) {
  if (!ctx) return false;

  // API surface
  if (pathname === '/api/status' && req.method === 'GET') {
    json(res, 200, snapshot());
    return true;
  }

  if (pathname === '/api/prompt' && req.method === 'POST') {
    handlePrompt(req, res);
    return true;
  }

  if (pathname === '/api/open-tab' && req.method === 'POST') {
    handleOpenTab(req, res);
    return true;
  }

  if (pathname === '/api/reload-extension' && req.method === 'POST') {
    const sent = ctx.reloadExtension();
    if (sent) {
      ctx.logActivity('system', { message: 'Asked the extension to reload itself' });
      json(res, 200, { sent: true });
    } else {
      json(res, 409, { sent: false, message: 'The extension background worker is not connected.' });
    }
    return true;
  }

  if (pathname === '/api/activity' && req.method === 'GET') {
    json(res, 200, {
      seq: ctx.getState().activitySeq || 0,
      entries: ctx.getActivity()
    });
    return true;
  }

  if (pathname === '/api/activity/clear' && req.method === 'POST') {
    ctx.clearActivity();
    json(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    handleEvents(req, res);
    return true;
  }

  if (pathname === '/api/diag' && req.method === 'GET' && typeof ctx.getDiag === 'function') {
    ctx.getDiag()
      .then((diag) => json(res, 200, { ok: true, diag }))
      .catch((err) => json(res, 503, { ok: false, error: { message: err.message } }));
    return true;
  }

  if (pathname.startsWith('/api/')) return false;

  // Static app shell
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const route = STATIC_ROUTES[pathname];
  if (route) {
    // The service worker must never be served from the HTTP cache.
    const cacheControl = pathname === '/sw.js' ? 'no-cache, max-age=0' : 'no-cache';
    if (serveStatic(res, route, cacheControl)) return true;
  }

  if (pathname.startsWith('/app/') || pathname.startsWith('/assets/')) {
    const rel = pathname.replace(/^\/(app|assets)\//, '');
    if (serveStatic(res, rel, 'public, max-age=60')) return true;
  }

  // Any unknown path that is not an API call falls through to cli.js (404 JSON).
  return false;
}

module.exports = { attach, handle, snapshot };

/**
 * Universal Webchat Agent Bridge - Content Script
 * Supports: Gemini (gemini.google.com), ChatGPT (chatgpt.com, chat.openai.com), Claude (claude.ai)
 * Connects to local CLI orchestrator via ws://localhost:8765
 */

(() => {
  const WS_URL = 'ws://localhost:8765';
  let socket = null;
  let isGenerating = false;
  let safeModeActive = true;
  const reconnectInterval = 2000;
  let reconnectFailures = 0;
  // 2 s, doubling up to 10 s while cli.js is down; back to 2 s once connected.
  const nextReconnectDelay = () => Math.min(10000, reconnectInterval * 2 ** Math.min(reconnectFailures++, 3));
  let lastReportedModel = '';

  // 1. Platform Detection
  function getPlatform() {
    const host = window.location.hostname;
    if (host.includes('gemini.google.com')) return 'Gemini';
    if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) return 'ChatGPT';
    if (host.includes('claude.ai')) return 'Claude';
    return 'WebChat';
  }

  const platform = getPlatform();

  // 1b. Session detection: the tab runs inside the real Chrome profile, so it
  // answers with whatever account is signed in there. We only report the
  // signed-in state and a masked account label, never cookies or tokens.
  function getSessionState() {
    try {
      const host = window.location.hostname;

      if (host.includes('gemini.google.com')) {
        // Signed out pages render a ServiceLogin anchor in the header.
        if (document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/signin"]')) {
          return { signedIn: false, account: null };
        }

        // Signed in pages: the account menu link points to SignOutOptions
        // (language-independent href); its aria-label is localized.
        const accountEl = document.querySelector('a[href*="SignOutOptions"]');
        if (accountEl) {
          const raw = accountEl.getAttribute('aria-label') || '';
          return { signedIn: true, account: raw ? maskAccount(raw) : null };
        }

        return { signedIn: null, account: null };
      }

      if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) {
        const signIn = document.querySelector('a[href*="/auth/login"], button[data-testid="login-button"]');
        const profile = document.querySelector('[data-testid="profile-button"], button[aria-label*="account" i]');
        if (signIn) return { signedIn: false, account: null };
        return { signedIn: profile ? true : null, account: null };
      }

      if (host.includes('claude.ai')) {
        const signIn = document.querySelector('a[href*="/login"], button[data-testid="login-with-google"]');
        const userMenu = document.querySelector('[data-testid="user-menu"], button[aria-label*="settings" i], [data-testid="avatar"]');
        if (signIn) return { signedIn: false, account: null };
        return { signedIn: userMenu ? true : null, account: null };
      }
    } catch (err) {
      /* DOM changed: report unknown rather than a wrong state */
    }
    return { signedIn: null, account: null };
  }

  function maskAccount(label) {
    const text = String(label).trim();
    const match = text.match(/[\w.+-]+@[\w.-]+/);
    const email = match ? match[0] : '';
    const at = email.indexOf('@');
    if (at < 1) return text.slice(0, 24);
    const name = email.slice(0, at);
    const domain = email.slice(at + 1);
    return `${name.slice(0, 2)}***@${domain}`;
  }


  // Reply text as markdown with code fences restored (see markdown.js); innerText as a fallback.
  function readReply(el) {
    if (!el) return '';
    const md = globalThis.__geminiBridgeMarkdown;
    if (md && typeof md.domToMarkdown === 'function') {
      try {
        const out = md.domToMarkdown(el);
        if (out) return out;
      } catch (err) {
        console.warn('[Agent Bridge] markdown extraction failed, using innerText', err);
      }
    }
    return (el.innerText || el.textContent || '').trim();
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function firstVisible(selectors) {
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  // 2. Modular Platform DOM Adapters
  const Adapters = {
    Gemini: {
      getModelName() {
        // 1. Direct search for any button or label showing Hydrogen (Low/Medium/High) or Argon in the input container or header
        const allButtonsAndChips = document.querySelectorAll(
          'button, [role="button"], span.model-title, [data-test-id*="model"], .mat-mdc-menu-trigger'
        );
        for (const el of allButtonsAndChips) {
          const text = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim();
          if (/hydrogen\s*(low|medium|high)/i.test(text)) {
            const match = text.match(/hydrogen\s*(low|medium|high)/i);
            const level = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
            return `Hydrogen ${level}`;
          }
          if (/hydrogen/i.test(text) && text.length < 35) {
            return text.split('\n')[0].trim() || 'Gemini 4 Hydrogen';
          }
          if (/argon/i.test(text) && text.length < 35) {
            return text.split('\n')[0].trim() || 'Gemini 4 Argon';
          }
        }

        const candidateSelectors = [
          'button[data-test-id="model-selector-button"]',
          'button[data-test-id="bard-mode-menu-button"]',
          'button[aria-label*="Hydrogen" i]',
          'button[aria-label*="Argon" i]',
          'button[aria-label*="model" i]',
          '[data-test-id*="model-selector"]',
          '[data-test-id="selected-model-name"]',
          '.model-pill',
          'button span.model-title',
          'bard-mode-switcher button',
          'model-switcher button',
          'header button[aria-haspopup="menu"]',
          'nav button[aria-haspopup="menu"]',
          '.mat-mdc-menu-trigger'
        ];

        for (const selector of candidateSelectors) {
          const el = document.querySelector(selector);
          if (el) {
            const rawText = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim();
            if (/hydrogen|ไฮโดรเจน/i.test(rawText)) {
              return 'Gemini 4 Hydrogen';
            }
            if (/argon|อาร์กอน/i.test(rawText)) {
              return 'Gemini 4 Argon';
            }
            if (rawText) {
              const firstLine = rawText.split('\n')[0].trim();
              const notAModel = /^(switch|select|choose|menu|settings|การตั้งค่า|sign in|get app|images|library|new chat|help|feedback|upgrade|account)/i;
              if (firstLine && !notAModel.test(firstLine)) {
                return firstLine;
              }
            }
          }
        }

        // Header and top-bar inspection for Chrome PWA and standalone windows
        const headerElements = document.querySelectorAll(
          'header, [role="banner"], .top-bar, nav, bard-mode-switcher, bard-mode-menu, [data-test-id="top-bar"]'
        );
        for (const container of headerElements) {
          const text = (container.innerText || container.textContent || '').trim();
          if (/gemini\s*4\s*hydrogen|hydrogen|ไฮโดรเจน/i.test(text)) {
            return 'Gemini 4 Hydrogen';
          }
          if (/gemini\s*4\s*argon|argon|อาร์กอน/i.test(text)) {
            return 'Gemini 4 Argon';
          }
        }

        // Inspection across top-level buttons or chips in header
        const topButtons = document.querySelectorAll('header button, nav button, [role="banner"] button, div[role="button"]');
        for (const btn of topButtons) {
          const label = (btn.getAttribute('aria-label') || btn.innerText || '').trim();
          if (/hydrogen|ไฮโดรเจน/i.test(label)) {
            return 'Gemini 4 Hydrogen';
          }
          if (/argon|อาร์กอน/i.test(label)) {
            return 'Gemini 4 Argon';
          }
        }
        return 'Gemini Web';
      },
      findInputBox() {
        return (
          document.querySelector('rich-textarea div[role="textbox"]') ||
          document.querySelector('div[role="textbox"][contenteditable="true"]') ||
          document.querySelector('.ql-editor[contenteditable="true"]') ||
          document.querySelector('rich-textarea [contenteditable="true"]') ||
          document.querySelector('textarea')
        );
      },
      findSendButton() {
        return (
          document.querySelector('.send-button-container button') ||
          document.querySelector('button.send-button') ||
          document.querySelector('button[data-test-id*="send"]') ||
          document.querySelector('button:has(mat-icon[fonticon="send"])') ||
          document.querySelector('button:has(mat-icon[data-mat-icon-name="send"])') ||
          document.querySelector('button:has(span[data-test-id*="send"])') ||
          document.querySelector('button[aria-label*="Send" i]:not([aria-label*="feedback" i])') ||
          document.querySelector('button[aria-label*="ส่ง" i]:not([aria-label*="ความคิดเห็น" i])') ||
          document.querySelector('div[role="button"][aria-label*="Send" i]:not([aria-label*="feedback" i])') ||
          document.querySelector('div[role="button"][aria-label*="ส่ง" i]:not([aria-label*="ความคิดเห็น" i])')
        );
      },
      findStopButton() {
        return (
          document.querySelector('button[aria-label*="Stop" i]') ||
          document.querySelector('button[aria-label*="หยุด" i]') ||
          document.querySelector('button.stop-button') ||
          document.querySelector('.stop-button-container button') ||
          document.querySelector('button:has(mat-icon[fonticon="stop"])')
        );
      },
      getResponseNodes() {
        const responses = document.querySelectorAll('model-response');
        if (responses.length > 0) return responses;
        return document.querySelectorAll('.model-response-text, message-content, [data-message-id], model-turn');
      },
      getLatestResponseText() {
        const responses = this.getResponseNodes();
        if (responses.length > 0) {
          const last = responses[responses.length - 1];
          // The answer, not the "show thinking" panel that also renders markdown.
          const body =
            last.querySelector('message-content .markdown') ||
            last.querySelector('.markdown:not(model-thoughts .markdown)') ||
            last.querySelector('message-content') ||
            last;
          return readReply(body);
        }
        const markdowns = document.querySelectorAll('.markdown');
        return markdowns.length > 0 ? readReply(markdowns[markdowns.length - 1]) : '';
      },
      getResponseCount() {
        return this.getResponseNodes().length;
      },
      findNewChatButton() {
        return firstVisible([
          'side-nav-action-button[data-test-id="new-chat-button"] button',
          '[data-test-id="new-chat-button"] button',
          'button[data-test-id="new-chat-button"]',
          'a[data-test-id="new-chat-button"]',
          'button[aria-label="New chat"]',
          'a[aria-label="New chat"]',
          'button[aria-label="แชทใหม่"]',
          'a[aria-label="แชทใหม่"]'
        ]);
      },
      newChatUrl() {
        const account = (location.pathname.match(/^\/u\/\d+/) || [''])[0];
        const gem = location.pathname.match(/^(?:\/u\/\d+)?\/gem\/([^/]+)/);
        return `${location.origin}${account}${gem ? `/gem/${gem[1]}` : '/app'}`;
      },
      isConversationPath(path) {
        return /^(?:\/u\/\d+)?\/(?:app|gem\/[^/]+)\/[\w-]+/.test(path);
      }
    },

    ChatGPT: {
      getModelName() {
        const modelBtn =
          document.querySelector('button[data-testid="model-switcher-dropdown-button"]') ||
          document.querySelector('button[aria-haspopup="menu"] span') ||
          document.querySelector('div[data-testid="model-switcher"]');
        if (modelBtn) {
          const text = (modelBtn.innerText || modelBtn.textContent || '').trim();
          if (text) return text.split('\n')[0].trim();
        }
        return 'ChatGPT';
      },
      findInputBox() {
        return (
          document.querySelector('#prompt-textarea') ||
          document.querySelector('textarea[data-id="root"]') ||
          document.querySelector('div#prompt-textarea[contenteditable="true"]') ||
          document.querySelector('textarea')
        );
      },
      findSendButton() {
        return (
          document.querySelector('button[data-testid="send-button"]') ||
          document.querySelector('button[data-testid="fruitjuice-send-button"]') ||
          document.querySelector('button[aria-label*="Send prompt"]') ||
          document.querySelector('button[aria-label*="Send"]')
        );
      },
      findStopButton() {
        return (
          document.querySelector('button[data-testid="stop-button"]') ||
          document.querySelector('button[aria-label*="Stop generating"]') ||
          document.querySelector('button[aria-label*="Stop"]')
        );
      },
      getResponseNodes() {
        const assistants = document.querySelectorAll('[data-message-author-role="assistant"]');
        return assistants.length > 0 ? assistants : document.querySelectorAll('.agent-turn');
      },
      getLatestResponseText() {
        const assistants = this.getResponseNodes();
        if (assistants.length > 0) {
          const last = assistants[assistants.length - 1];
          return readReply(last.querySelector('.markdown') || last);
        }
        return '';
      },
      getResponseCount() {
        return this.getResponseNodes().length;
      },
      findNewChatButton() {
        return firstVisible([
          'a[data-testid="create-new-chat-button"]',
          'button[data-testid="create-new-chat-button"]',
          'a[aria-label="New chat"]',
          'button[aria-label="New chat"]'
        ]);
      },
      newChatUrl() {
        return `${location.origin}/`;
      },
      isConversationPath(path) {
        return /\/c\/[\w-]+/.test(path);
      }
    },

    Claude: {
      getModelName() {
        const selector =
          document.querySelector('button[aria-haspopup="menu"] [data-testid*="model"]') ||
          document.querySelector('button[data-testid="model-selector-dropdown"]') ||
          document.querySelector('button[aria-haspopup="menu"]');
        if (selector) {
          const text = (selector.innerText || selector.textContent || '').trim();
          if (text && (text.includes('Claude') || text.includes('Sonnet') || text.includes('Opus') || text.includes('Haiku'))) {
            return text.split('\n')[0].trim();
          }
        }
        return 'Claude 3.7 Sonnet';
      },
      findInputBox() {
        return (
          document.querySelector('div[contenteditable="true"].ProseMirror') ||
          document.querySelector('fieldset div[contenteditable="true"]') ||
          document.querySelector('div[contenteditable="true"]')
        );
      },
      findSendButton() {
        return (
          document.querySelector('button[aria-label*="Send Message"]') ||
          document.querySelector('button[aria-label*="Send"]') ||
          document.querySelector('button[data-testid="send-button"]')
        );
      },
      findStopButton() {
        return (
          document.querySelector('button[aria-label*="Stop responding"]') ||
          document.querySelector('button[aria-label*="Stop Response"]') ||
          document.querySelector('button[aria-label*="Stop"]')
        );
      },
      getResponseNodes() {
        return document.querySelectorAll('.font-claude-message, .font-claude-response, [data-testid="chat-message-assistant"]');
      },
      getLatestResponseText() {
        const messages = this.getResponseNodes();
        if (messages.length > 0) return readReply(messages[messages.length - 1]);
        const prose = document.querySelectorAll('.prose');
        return prose.length > 0 ? readReply(prose[prose.length - 1]) : '';
      },
      getResponseCount() {
        return this.getResponseNodes().length;
      },
      findNewChatButton() {
        return firstVisible(['a[href="/new"]', 'button[aria-label="New chat"]', 'a[aria-label="New chat"]']);
      },
      newChatUrl() {
        return `${location.origin}/new`;
      },
      isConversationPath(path) {
        return /^\/chat\/[\w-]+/.test(path);
      }
    }
  };

  const currentAdapter = Adapters[platform] || Adapters.Gemini;

  // 3. Floating Status Badge
  const badge = document.createElement('div');
  badge.id = 'gemini-agent-bridge-badge';
  badge.style.position = 'fixed';
  badge.style.bottom = '16px';
  badge.style.left = '16px';
  badge.style.zIndex = '999999';
  badge.style.display = 'flex';
  badge.style.alignItems = 'center';
  badge.style.gap = '8px';
  badge.style.padding = '8px 14px';
  badge.style.backgroundColor = '#0f172a';
  badge.style.color = '#f8fafc';
  badge.style.fontFamily = 'system-ui, -apple-system, sans-serif';
  badge.style.fontSize = '12px';
  badge.style.fontWeight = '600';
  badge.style.borderRadius = '9999px';
  badge.style.boxShadow = '0 4px 16px rgba(0, 0, 0, 0.35)';
  badge.style.border = '1px solid rgba(255, 255, 255, 0.15)';
  badge.style.userSelect = 'none';
  badge.style.transition = 'all 0.2s ease-in-out';

  const dot = document.createElement('span');
  dot.style.width = '8px';
  dot.style.height = '8px';
  dot.style.borderRadius = '50%';
  dot.style.backgroundColor = '#ef4444';
  dot.style.display = 'inline-block';

  const textLabel = document.createElement('span');
  textLabel.textContent = 'Agent Bridge: Disconnected';

  badge.appendChild(dot);
  badge.appendChild(textLabel);
  document.body.appendChild(badge);

  function setStatus(status) {
    const activeModel = currentAdapter.getModelName();
    const modeLabel = safeModeActive ? 'Safe Mode' : 'Fast Mode';
    if (status === 'connected' || status === 'ready') {
      dot.style.backgroundColor = '#10b981';
      textLabel.textContent = `Agent Bridge: Ready [${platform}: ${activeModel} | ${modeLabel}]`;
    } else if (status === 'busy') {
      dot.style.backgroundColor = '#f59e0b';
      textLabel.textContent = `Agent Bridge: Busy [${platform}: ${activeModel} | ${modeLabel}]`;
    } else {
      dot.style.backgroundColor = '#ef4444';
      textLabel.textContent = 'Agent Bridge: Disconnected';
    }
  }

  // 4. Human-like Simulated Pointer Events
  function simulateHumanClick(element) {
    if (!element) return false;

    const rect = element.getBoundingClientRect();
    const offsetX = rect.width * (0.35 + Math.random() * 0.3);
    const offsetY = rect.height * (0.35 + Math.random() * 0.3);
    const clientX = Math.round(rect.left + offsetX);
    const clientY = Math.round(rect.top + offsetY);
    const screenX = Math.round(window.screenX + clientX);
    const screenY = Math.round(window.screenY + clientY);

    const baseEventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      detail: 1,
      clientX,
      clientY,
      screenX,
      screenY,
      button: 0
    };

    const downInit = {
      ...baseEventInit,
      buttons: 1
    };

    const upInit = {
      ...baseEventInit,
      buttons: 0
    };

    const pointerDownInit = {
      ...downInit,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      width: 1,
      height: 1,
      pressure: 0.5
    };

    const pointerUpInit = {
      ...upInit,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      width: 1,
      height: 1,
      pressure: 0
    };

    if (typeof PointerEvent === 'function') {
      element.dispatchEvent(new PointerEvent('pointerdown', pointerDownInit));
    }
    element.dispatchEvent(new MouseEvent('mousedown', downInit));

    if (typeof PointerEvent === 'function') {
      element.dispatchEvent(new PointerEvent('pointerup', pointerUpInit));
    }
    element.dispatchEvent(new MouseEvent('mouseup', upInit));
    element.dispatchEvent(new MouseEvent('click', upInit));

    return true;
  }

  // 5. Universal Binary & Media File Attachment Engine
  function parseIncomingFile(item, index) {
    let name = `upload_${Date.now()}_${index}`;
    let type = 'application/octet-stream';
    let base64 = '';

    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.startsWith('data:')) {
        const match = trimmed.match(/^data:([^;]+);base64,(.*)$/s);
        if (match) {
          type = match[1];
          base64 = match[2];
        } else {
          const comma = trimmed.indexOf(',');
          if (comma !== -1) {
            const m = trimmed.slice(0, comma).match(/:(.*?);/);
            if (m) type = m[1];
            base64 = trimmed.slice(comma + 1);
          }
        }
      } else {
        base64 = trimmed;
      }
    } else if (item && typeof item === 'object') {
      name = item.name || item.filename || name;
      type = item.type || item.mime || item.mimeType || type;
      base64 = item.data || item.base64 || item.content || '';
      if (typeof base64 === 'string' && base64.startsWith('data:')) {
        const m = base64.match(/^data:([^;]+);base64,(.*)$/s);
        if (m) {
          if (!item.type && !item.mime) type = m[1];
          base64 = m[2];
        }
      }
    }

    if (!base64 || typeof base64 !== 'string') return null;

    if (!name.includes('.')) {
      const extMap = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'image/svg+xml': 'svg',
        'application/pdf': 'pdf',
        'text/plain': 'txt',
        'text/markdown': 'md',
        'text/csv': 'csv',
        'application/json': 'json',
        'application/zip': 'zip',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
        'audio/mpeg': 'mp3',
        'audio/wav': 'wav',
        'video/mp4': 'mp4'
      };
      const ext = extMap[type] || 'bin';
      name = `${name}.${ext}`;
    }

    try {
      const cleanBase64 = base64.replace(/[\r\n\s]/g, '');
      const binaryStr = atob(cleanBase64);
      const len = binaryStr.length;
      const u8arr = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        u8arr[i] = binaryStr.charCodeAt(i);
      }
      return new File([u8arr], name, { type, lastModified: Date.now() });
    } catch (e) {
      console.error('[Agent Bridge] Failed to decode base64 file:', e);
      return null;
    }
  }

  function hasAttachmentInDOM() {
    return !!(
      document.querySelector('uploader-file-preview') ||
      document.querySelector('gem-attachment') ||
      document.querySelector('gem-media-attachment') ||
      document.querySelector('.attachment-preview-wrapper') ||
      document.querySelector('.file-preview-chip') ||
      document.querySelector('bard-attachment-card') ||
      document.querySelector('[data-test-id*="attachment"]') ||
      document.querySelector('[data-testid*="attachment"]') ||
      document.querySelector('.attachment-card') ||
      document.querySelector('.file-preview') ||
      document.querySelector('[data-test-id*="file"]') ||
      document.querySelector('mat-chip') ||
      document.querySelector('button[aria-label*="Remove" i]') ||
      document.querySelector('button[aria-label*="ลบ" i]') ||
      document.querySelector('img[src*="blob:"]')
    );
  }

  function isUploadInProgress() {
    const scope =
      document.querySelector('input-container') ||
      document.querySelector('.input-area-container') ||
      document.querySelector('main') ||
      document;
    return !!(
      scope.querySelector('.gem-attachment-loading-container') ||
      scope.querySelector('.gem-attachment-content.loading') ||
      scope.querySelector('uploader-file-preview mat-progress-bar') ||
      scope.querySelector('uploader-file-preview [role="progressbar"]') ||
      scope.querySelector('.attachment-preview-wrapper mat-progress-bar') ||
      scope.querySelector('.attachment-preview-wrapper [role="progressbar"]') ||
      scope.querySelector('.upload-progress') ||
      scope.querySelector('[data-testid*="uploading"]')
    );
  }

  function findAttachButton() {
    return (
      document.querySelector('button:has(mat-icon[fonticon="plus"])') ||
      document.querySelector('button:has(mat-icon[data-mat-icon-name="plus"])') ||
      document.querySelector('gem-icon-button.gem-menu-button button') ||
      document.querySelector('gem-icon-button.menu-button button') ||
      document.querySelector('button[aria-label*="เครื่องมือ" i]') ||
      document.querySelector('button[aria-label*="Upload" i]') ||
      document.querySelector('button[aria-label*="tools" i]') ||
      document.querySelector('button[aria-label*="Attach" i]') ||
      document.querySelector('button[aria-label*="Add" i]') ||
      document.querySelector('button[aria-label*="แนบ" i]') ||
      document.querySelector('button[aria-label*="อัปโหลด" i]') ||
      document.querySelector('button[aria-label*="เพิ่ม" i]') ||
      document.querySelector('button[data-testid*="attach"]') ||
      document.querySelector('button[data-test-id*="uploader"]') ||
      document.querySelector('button:has(mat-icon[fonticon="add"])') ||
      document.querySelector('button:has(mat-icon[fonticon="attach_file"])') ||
      document.querySelector('button:has(mat-icon[fonticon="upload"])') ||
      document.querySelector('button.file-uploader') ||
      document.querySelector('bard-file-uploader button')
    );
  }

  function pickBestFileInput(fileInputs, file) {
    if (!fileInputs || fileInputs.length === 0) return null;
    const isMedia = file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/');
    const ext = '.' + file.name.split('.').pop().toLowerCase();

    if (isMedia) {
      const mediaInput = fileInputs.find((i) => i.accept && (i.accept.includes('image') || i.accept.includes('video') || i.accept.includes('audio')));
      if (mediaInput) return mediaInput;
    } else {
      const extInput = fileInputs.find((i) => i.accept && i.accept.toLowerCase().includes(ext));
      if (extInput) return extInput;

      const docInput = fileInputs.find(
        (i) => i.accept && !i.accept.startsWith('image/') && (i.accept.includes('.pdf') || i.accept.includes('.txt') || i.accept.includes('*/*') || i.accept.includes('.doc') || i.accept.includes('.zip'))
      );
      if (docInput) return docInput;
    }

    const genericInput = fileInputs.find((i) => !i.accept || i.accept === '*' || i.accept === '*/*');
    if (genericInput) return genericInput;

    return fileInputs[0];
  }

  function dispatchFileInput(inputElement, file) {
    const dt = new DataTransfer();
    dt.items.add(file);

    if (inputElement._valueTracker) {
      try {
        inputElement._valueTracker.setValue('');
      } catch {}
    }

    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
    if (desc && desc.set) {
      try {
        desc.set.call(inputElement, dt.files);
      } catch {}
    }
    try {
      inputElement.files = dt.files;
    } catch {}

    inputElement.dispatchEvent(new Event('input', { bubbles: true, cancelable: true, composed: true }));
    inputElement.dispatchEvent(new Event('change', { bubbles: true, cancelable: true, composed: true }));
  }

  function dispatchDragAndDrop(file) {
    const targets = [
      currentAdapter.findInputBox(),
      document.querySelector('rich-textarea'),
      document.querySelector('bard-file-drop-target'),
      document.querySelector('#prompt-textarea'),
      document.querySelector('div[contenteditable="true"].ProseMirror'),
      document.querySelector('form'),
      document.querySelector('main'),
      document.body
    ].filter(Boolean);

    const dt = new DataTransfer();
    dt.items.add(file);

    for (const target of targets) {
      try {
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt }));
        if (hasAttachmentInDOM()) break;
      } catch {}
    }
  }

  function dispatchClipboardPaste(file) {
    const input = currentAdapter.findInputBox();
    if (!input) return;
    try {
      input.focus();
      const dt = new DataTransfer();
      dt.items.add(file);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: dt
      });
      input.dispatchEvent(pasteEvent);
    } catch {}
  }

  async function closeUploadMenuIfOpen() {
    const menu = document.querySelector('.mat-mdc-menu-panel, [role="menu"], .cdk-overlay-pane');
    if (menu) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      const backdrop = document.querySelector('.cdk-overlay-backdrop');
      if (backdrop) {
        try { backdrop.click(); } catch {}
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function attachFiles(filesList) {
    if (!Array.isArray(filesList) || filesList.length === 0) return true;

    for (let i = 0; i < filesList.length; i++) {
      const item = filesList[i];
      if (!item) continue;
      const file = parseIncomingFile(item, i + 1);
      if (!file) continue;

      try {
        if (socket && socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              type: 'STATUS',
              log: `Attaching file ${i + 1}/${filesList.length}: ${file.name} (${file.type}, ${file.size} bytes)...`
            })
          );
        }

        // Method 1: Find or open native File Input
        let fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));

        if (fileInputs.length === 0) {
          const menuOpen = document.querySelector('.mat-mdc-menu-panel, [role="menu"]');
          if (!menuOpen) {
            const attachBtn = findAttachButton();
            if (attachBtn) {
              attachBtn.click();
              await new Promise((r) => setTimeout(r, 500));
              fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
            }
          } else {
            fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
          }
        }

        let assigned = false;
        if (fileInputs.length > 0) {
          const targetInput = pickBestFileInput(fileInputs, file);
          if (targetInput) {
            dispatchFileInput(targetInput, file);
            assigned = true;
          }
        }

        // Close menu if opened so input and buttons remain accessible
        await closeUploadMenuIfOpen();

        // Verification pause
        await new Promise((r) => setTimeout(r, 800));

        // Method 2: Drag & drop fallback if not visible in DOM
        if (!hasAttachmentInDOM()) {
          dispatchDragAndDrop(file);
          await new Promise((r) => setTimeout(r, 600));
        }

        // Method 3: Clipboard paste fallback for images
        if (!hasAttachmentInDOM() && file.type.startsWith('image/')) {
          dispatchClipboardPaste(file);
          await new Promise((r) => setTimeout(r, 600));
        }

        // Method 4: Wait for upload progress to settle
        const uploadStart = Date.now();
        while (Date.now() - uploadStart < 25000) {
          if (hasAttachmentInDOM() && !isUploadInProgress()) {
            await new Promise((r) => setTimeout(r, 500));
            break;
          }
          await new Promise((r) => setTimeout(r, 300));
        }

        if (socket && socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              type: 'STATUS',
              log: `File ready: ${file.name} (${file.type}, ${file.size} bytes)`
            })
          );
        }
      } catch (err) {
        console.error('[Agent Bridge] File attachment error:', err);
        if (socket && socket.readyState === 1) {
          socket.send(JSON.stringify({ type: 'STATUS', log: `Failed to attach ${file.name}: ${err.message}` }));
        }
      }
    }

    // Safety settle delay for input box
    await new Promise((resolve) => setTimeout(resolve, 800));
    return true;
  }

  const FAST_INJECT_LINES = 40;
  const FAST_INJECT_CHARS = 4000;

  function countLines(text) {
    let n = 1;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
    return n;
  }

  /** Replaces the editor content with one <p> per line and puts the caret at the end. */
  function fillParagraphs(input, text) {
    const frag = document.createDocumentFragment();
    for (const line of text.split('\n')) {
      const p = document.createElement('p');
      if (line) p.textContent = line;
      else p.appendChild(document.createElement('br'));
      frag.appendChild(p);
    }
    input.replaceChildren(frag);
    try {
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function injectPrompt(text) {
    const input = currentAdapter.findInputBox();
    if (!input) {
      console.error(`[Agent Bridge] Input element not found on ${platform}`);
      return false;
    }

    input.focus();
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('focus', { bubbles: true }));

    if (input.tagName.toLowerCase() === 'textarea') {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    // Long prompts (agent harnesses send whole tool catalogues) are built in one
    // DOM update. execCommand('insertText') slows down roughly quadratically with
    // the line count and blocks the page while it runs: 2,000 lines took ~13 s in
    // a bare contenteditable, and far longer in the webchat editors.
    const lineCount = countLines(text);
    if (lineCount > FAST_INJECT_LINES || text.length > FAST_INJECT_CHARS) {
      const t0 = Date.now();
      fillParagraphs(input, text);
      input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      sendToServer({
        type: 'STATUS',
        log: `injectPrompt: ${text.length} chars / ${lineCount} lines as paragraphs in ${Date.now() - t0}ms`
      });
      return true;
    }

    // Rich contenteditable / ProseMirror elements (Gemini / Claude / ChatGPT)
    let p = input.querySelector('p');
    if (!p) {
      p = document.createElement('p');
      input.appendChild(p);
    }
    p.textContent = text;

    // Trigger Angular / Quill input listeners
    input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true, composed: true }));
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

    try {
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, text);
    } catch {}

    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
          resolve({ ok: false, error: 'runtime unavailable' });
          return;
        }
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(res || { ok: false, error: 'empty response' });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
  }

  function collectDiagnostics() {
    const input = currentAdapter.findInputBox();
    const sendBtn = currentAdapter.findSendButton();
    const stopBtn = currentAdapter.findStopButton();
    const allSendMatches = Array.from(
      document.querySelectorAll(
        '.send-button-container button, button.send-button, button[data-test-id*="send"], button:has(mat-icon[fonticon="send"]), button:has(mat-icon[data-mat-icon-name="send"]), button[aria-label*="Send" i], button[aria-label*="ส่ง" i]'
      )
    ).map((b) => {
      const r = b.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const topEl = r.width > 0 && r.height > 0 ? document.elementFromPoint(cx, cy) : null;
      return {
        tag: b.tagName,
        ariaLabel: b.getAttribute('aria-label'),
        disabled: b.disabled,
        ariaDisabled: b.getAttribute('aria-disabled'),
        type: b.type,
        hasForm: !!b.form,
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        elementAtCenter: topEl ? `${topEl.tagName}.${String(topEl.className || '').slice(0, 60)}` : null,
        centerInsideBtn: topEl ? b.contains(topEl) : false,
        outerHTML: b.outerHTML.slice(0, 350)
      };
    });
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((i) => ({
      accept: i.accept,
      multiple: i.multiple,
      id: i.id,
      className: i.className
    }));
    const attachBtn = findAttachButton();
    const overlays = Array.from(document.querySelectorAll('.cdk-overlay-pane, .cdk-overlay-backdrop, [role="menu"], .mat-mdc-menu-panel')).map((o) => ({
      tag: o.tagName,
      className: o.className,
      visible: o.offsetParent !== null
    }));
    return {
      platform,
      url: location.href,
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      input: input
        ? {
            tag: input.tagName,
            className: input.className,
            contentEditable: input.isContentEditable,
            html: input.innerHTML.slice(0, 200)
          }
        : null,
      selectedSendBtn: sendBtn
        ? {
            ariaLabel: sendBtn.getAttribute('aria-label'),
            disabled: sendBtn.disabled,
            ariaDisabled: sendBtn.getAttribute('aria-disabled'),
            outerHTML: sendBtn.outerHTML.slice(0, 350)
          }
        : null,
      allSendMatches,
      stopBtn: stopBtn ? stopBtn.outerHTML.slice(0, 200) : null,
      attachBtn: attachBtn ? { ariaLabel: attachBtn.getAttribute('aria-label'), outerHTML: attachBtn.outerHTML.slice(0, 250) } : null,
      fileInputs,
      overlays,
      hasAttachmentInDOM: hasAttachmentInDOM(),
      isUploadInProgress: isUploadInProgress()
    };
  }

  async function submitPrompt(baselineText) {
    const logStatus = (msg) => {
      if (socket && socket.readyState === 1) {
        socket.send(JSON.stringify({ type: 'STATUS', log: msg }));
      }
    };

    const didSubmissionStart = () => {
      if (currentAdapter.findStopButton()) return true;
      const curInput = currentAdapter.findInputBox();
      const curText = curInput
        ? (curInput.tagName.toLowerCase() === 'textarea' ? curInput.value : curInput.innerText || curInput.textContent || '').trim()
        : '';
      if (curText === '') return true;
      if (typeof baselineText === 'string') {
        const latest = currentAdapter.getLatestResponseText();
        if (latest !== baselineText && latest.length > 0) return true;
      }
      return false;
    };

    logStatus('submitPrompt: waiting for send button...');
    const waitForSendButton = async (timeoutMs) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const btn = currentAdapter.findSendButton();
        if (btn) {
          logStatus(`submitPrompt: sendBtn found (${btn.getAttribute('aria-label') || btn.className}), disabled=${btn.disabled}, aria-disabled=${btn.getAttribute('aria-disabled')}`);
          if (btn.getAttribute('aria-disabled') !== 'true' && !btn.disabled) {
            return btn;
          }
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      const btn = currentAdapter.findSendButton();
      logStatus(`submitPrompt: timeout. sendBtn=${!!btn}, disabled=${btn && btn.disabled}, aria=${btn && btn.getAttribute('aria-disabled')}`);
      return btn;
    };

    const sendBtn = await waitForSendButton(12000);
    if (sendBtn) {
      if (sendBtn.getAttribute('aria-disabled') === 'true') {
        sendBtn.setAttribute('aria-disabled', 'false');
      }
      sendBtn.disabled = false;
      logStatus(`submitPrompt: sendBtn type=${sendBtn.type} form=${!!sendBtn.form} tag=${sendBtn.tagName}`);
      const input = currentAdapter.findInputBox();
      if (input) input.focus();

      // 1. Simulated human pointer click
      logStatus('submitPrompt: clicking send button');
      simulateHumanClick(sendBtn);
      await new Promise((r) => setTimeout(r, 1200));
      if (didSubmissionStart()) {
        logStatus('submitPrompt: started after simulateHumanClick');
        return true;
      }

      // 2. Native .click() / form.requestSubmit
      try {
        sendBtn.click();
      } catch (e) {
        logStatus('submitPrompt: click threw ' + (e && e.message));
      }
      await new Promise((r) => setTimeout(r, 1000));
      if (didSubmissionStart()) {
        logStatus('submitPrompt: started after sendBtn.click()');
        return true;
      }

      if (sendBtn.form && typeof sendBtn.form.requestSubmit === 'function') {
        try {
          sendBtn.form.requestSubmit(sendBtn);
          await new Promise((r) => setTimeout(r, 1000));
          if (didSubmissionStart()) {
            logStatus('submitPrompt: started after form.requestSubmit');
            return true;
          }
        } catch {}
      }

      // 3. Trusted debugger click (real Blink Input.dispatchMouseEvent)
      try {
        sendBtn.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((r) => setTimeout(r, 80));
        const rect = sendBtn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const x = Math.round(rect.left + rect.width / 2);
          const y = Math.round(rect.top + rect.height / 2);
          logStatus(`submitPrompt: trying trusted click at (${x}, ${y})`);
          const clickRes = await sendRuntimeMessage({ type: 'TRUSTED_CLICK', x, y });
          logStatus(`submitPrompt: trusted click result=${JSON.stringify(clickRes)}`);
          await new Promise((r) => setTimeout(r, 1200));
          if (didSubmissionStart()) {
            logStatus('submitPrompt: started after trusted click');
            return true;
          }
        }
      } catch (e) {
        logStatus('submitPrompt: trusted click error ' + (e && e.message));
      }
    }

    // 4. Trusted Enter key via debugger, then synthetic Enter fallback
    const input = currentAdapter.findInputBox();
    if (input) {
      input.focus();
      logStatus('submitPrompt: trying trusted Enter key');
      const keyRes = await sendRuntimeMessage({ type: 'TRUSTED_KEY' });
      logStatus(`submitPrompt: trusted Enter result=${JSON.stringify(keyRes)}`);
      await new Promise((r) => setTimeout(r, 1200));
      if (didSubmissionStart()) {
        logStatus('submitPrompt: started after trusted Enter');
        return true;
      }

      logStatus('submitPrompt: trying synthetic Enter');
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })
      );
      input.dispatchEvent(
        new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })
      );
      input.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })
      );
      return true;
    }

    logStatus('submitPrompt: no input found, giving up');
    return false;
  }

  // 6. Response Monitor
  // Resolves { ok: true, text } once a new reply has stopped changing, or
  // { ok: false, error } — never the previous reply, never a half-written one.
  function monitorResponse(initialText, initialCount, opts = {}) {
    const startTimeoutMs = opts.startTimeoutMs || 60000;
    const maxWaitMs = opts.maxWaitMs || 600000;
    const settleMs = 2000;

    return new Promise((resolve) => {
      const t0 = Date.now();
      let started = false;
      let lastText = null;
      let lastChange = Date.now();

      const finish = (result) => {
        clearInterval(timer);
        resolve(result);
      };

      const timer = setInterval(() => {
        const now = Date.now();
        const stopBtn = currentAdapter.findStopButton();
        const text = currentAdapter.getLatestResponseText();
        const count = currentAdapter.getResponseCount();
        const isNew = count > initialCount || (text.length > 0 && text !== initialText);

        if (now - t0 > maxWaitMs) {
          finish({
            ok: false,
            error: started
              ? `${platform} was still answering after ${Math.round(maxWaitMs / 1000)}s; the partial reply was not used.`
              : `${platform} did not answer within ${Math.round(maxWaitMs / 1000)}s.`
          });
          return;
        }

        if (!started) {
          if (stopBtn || isNew) {
            started = true;
            lastText = text;
            lastChange = now;
            setStatus('busy');
          } else if (now - t0 > startTimeoutMs) {
            finish({
              ok: false,
              error: `${platform} did not start answering within ${Math.round(startTimeoutMs / 1000)}s (the prompt may not have been sent).`
            });
          }
          return;
        }

        if (stopBtn || text !== lastText) {
          lastText = text;
          lastChange = now;
          return;
        }

        if (now - lastChange < settleMs) return;
        if (isNew) {
          finish({ ok: true, text });
        } else if (now - lastChange >= settleMs * 5) {
          finish({ ok: false, error: `${platform} stopped without a new reply (the page may be showing an error).` });
        }
      }, 400);
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(check, timeoutMs, intervalMs = 250) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        const value = check();
        if (value) return value;
      } catch {}
      await sleep(intervalMs);
    }
    return null;
  }

  /** Waits until value() stops changing for quietMs (lazy-loaded chat history). */
  async function waitStable(value, quietMs, timeoutMs) {
    const t0 = Date.now();
    let last = value();
    let since = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      await sleep(250);
      const v = value();
      if (v !== last) {
        last = v;
        since = Date.now();
      } else if (Date.now() - since >= quietMs) {
        return true;
      }
    }
    return false;
  }

  // 6b. Conversation selection: the bridge maps each harness conversation to
  // one webchat conversation and tells us to open a new one or go back to it.
  const PENDING_KEY = 'geminiBridge.pendingPrompt';
  const NAVIGATING = 'navigating';

  function samePath(a, b) {
    try {
      const ua = new URL(a, location.origin);
      const ub = new URL(b, location.origin);
      return ua.origin === ub.origin && ua.pathname.replace(/\/+$/, '') === ub.pathname.replace(/\/+$/, '');
    } catch {
      return false;
    }
  }

  function isBlankChat() {
    return currentAdapter.getResponseCount() === 0 && !currentAdapter.isConversationPath(location.pathname);
  }

  function findConversationLink(url) {
    let path;
    try {
      path = new URL(url, location.origin).pathname.replace(/\/+$/, '');
    } catch {
      return null;
    }
    for (const a of document.querySelectorAll('a[href]')) {
      try {
        if (new URL(a.getAttribute('href'), location.origin).pathname.replace(/\/+$/, '') === path) return a;
      } catch {}
    }
    return null;
  }

  // Full page loads end this script, so the prompt rides along in sessionStorage
  // (same tab, same origin) and resumes when the new page connects.
  function navigateFor(msg, url) {
    const hops = (msg.__hops || 0) + 1;
    if (hops > 2) throw new Error(`Gave up after navigating twice to ${url}`);
    const target = msg.thread && msg.thread.mode === 'resume' ? msg.thread.target : msg.thread;
    try {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify({ at: Date.now(), msg: { ...msg, thread: { mode: 'resume', target }, __hops: hops } }));
    } catch (err) {
      throw new Error(`Could not keep the prompt across page navigation: ${err.message}`);
    }
    sendToServer({ type: 'STATUS', log: `navigating to ${url} for prompt ${msg.id || ''}` });
    location.href = url;
    return NAVIGATING;
  }

  async function ensureConversation(msg) {
    const thread = msg.thread || { mode: 'current' };

    if (thread.mode === 'resume') {
      const target = thread.target || {};
      await waitFor(() => currentAdapter.findInputBox(), 20000);
      if (target.mode === 'new') {
        await sleep(800);
        if (!isBlankChat()) throw new Error(`Could not open a new ${platform} chat.`);
      } else if (target.mode === 'continue' && target.url) {
        if (!samePath(location.href, target.url)) throw new Error(`Could not reopen the ${platform} conversation ${target.url}`);
        await waitFor(() => currentAdapter.getResponseCount() > 0, 15000);
        await waitStable(() => currentAdapter.getResponseCount(), 1200, 8000);
      }
      return 'ok';
    }

    if (thread.mode === 'new') {
      if (isBlankChat()) return 'ok';
      const btn = currentAdapter.findNewChatButton();
      if (btn) {
        btn.click();
        if (await waitFor(() => isBlankChat() && currentAdapter.findInputBox(), 6000)) {
          await sleep(600);
          return 'ok';
        }
      }
      return navigateFor(msg, currentAdapter.newChatUrl());
    }

    if (thread.mode === 'continue' && thread.url) {
      if (samePath(location.href, thread.url)) return 'ok';
      const link = findConversationLink(thread.url);
      if (link) {
        link.click();
        if (await waitFor(() => samePath(location.href, thread.url) && currentAdapter.getResponseCount() > 0, 8000)) {
          await waitStable(() => currentAdapter.getResponseCount(), 1200, 8000);
          return 'ok';
        }
      }
      return navigateFor(msg, thread.url);
    }

    return 'ok';
  }

  async function handlePrompt(msg) {
    const id = msg.id || null;
    if (msg.safeMode !== undefined) safeModeActive = Boolean(msg.safeMode);

    if (isGenerating) {
      sendToServer({ type: 'ERROR', id, message: `${platform} is currently busy processing another turn.` });
      return;
    }

    isGenerating = true;
    setStatus('busy');
    try {
      if ((await ensureConversation(msg)) === NAVIGATING) return;
      if (!(await waitFor(() => currentAdapter.findInputBox(), 20000))) {
        throw new Error(`The ${platform} input box did not appear.`);
      }

      // 1. Attach any binary files, documents, or media first
      const filesToAttach = msg.files || msg.images;
      const hasFiles = Array.isArray(filesToAttach) && filesToAttach.length > 0;
      if (hasFiles) await attachFiles(filesToAttach);

      const baselineText = currentAdapter.getLatestResponseText();
      const baselineCount = currentAdapter.getResponseCount();
      const promptText = msg.text && msg.text.trim() ? msg.text : hasFiles ? 'Please inspect and analyze the attached file.' : '';
      if (!injectPrompt(promptText)) throw new Error(`Failed to inject prompt into ${platform} input element.`);

      // Humanized jitter delay: longer when an attachment is still settling
      const delayMs = safeModeActive
        ? Math.floor((hasFiles ? 2500 : 1200) + Math.random() * 1200)
        : hasFiles
        ? 1200
        : 300;
      await sleep(delayMs);

      if (!(await submitPrompt(baselineText))) {
        throw new Error(`Could not submit the prompt on ${platform}.`);
      }
      const result = await monitorResponse(baselineText, baselineCount, {
        startTimeoutMs: msg.startTimeoutMs,
        maxWaitMs: msg.maxWaitMs
      });
      if (!result.ok) throw new Error(result.error);
      sendToServer({ type: 'RESPONSE', id, text: result.text, url: location.href });
    } catch (err) {
      sendToServer({ type: 'ERROR', id, message: String(err && err.message ? err.message : err), url: location.href });
    } finally {
      isGenerating = false;
      setStatus('ready');
    }
  }

  let resumeChecked = false;
  function resumePendingPrompt() {
    if (resumeChecked) return;
    resumeChecked = true;
    let raw = null;
    try {
      raw = sessionStorage.getItem(PENDING_KEY);
      sessionStorage.removeItem(PENDING_KEY);
    } catch {}
    if (!raw) return;
    try {
      const { at, msg } = JSON.parse(raw);
      if (msg && Date.now() - at < 3 * 60 * 1000) handlePrompt(msg);
    } catch {}
  }

  // 7. WebSocket Lifecycle
  // Replies wait here if the socket drops mid-answer and go out on reconnect.
  const outbox = [];
  function sendToServer(payload) {
    const data = JSON.stringify(payload);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(data);
      return;
    }
    if (payload.type === 'RESPONSE' || payload.type === 'ERROR') {
      outbox.push(data);
      if (outbox.length > 10) outbox.shift();
    }
  }

  function flushOutbox() {
    while (outbox.length && socket && socket.readyState === WebSocket.OPEN) socket.send(outbox.shift());
  }

  function isExtensionAlive() {
    try {
      return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function connect() {
    if (!isExtensionAlive()) {
      setStatus('disconnected');
      return;
    }
    try {
      socket = new WebSocket(WS_URL);
    } catch {
      setStatus('disconnected');
      setTimeout(connect, nextReconnectDelay());
      return;
    }

    socket.onopen = () => {
      reconnectFailures = 0;
      const activeModel = currentAdapter.getModelName();
      lastReportedModel = activeModel;
      console.log(`[Agent Bridge] Connected to CLI orchestrator on ${platform} (${activeModel}) [Safe Mode: ${safeModeActive}]`);
      setStatus(isGenerating ? 'busy' : 'ready');

      socket.send(
        JSON.stringify({
          type: 'HELLO',
          version: '2.1.0-threads',
          capabilities: ['threads', 'prompt-ids'],
          platform,
          model: activeModel,
          safeMode: safeModeActive,
          url: window.location.href,
          ...getSessionState()
        })
      );
      flushOutbox();
      resumePendingPrompt();
    };

    socket.onclose = () => {
      console.log('[Agent Bridge] Disconnected from CLI orchestrator, retrying...');
      setStatus('disconnected');
      socket = null;
      setTimeout(connect, nextReconnectDelay());
    };

    socket.onerror = () => {
      setStatus('disconnected');
    };

    socket.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === 'DIAG') {
          socket.send(JSON.stringify({ type: 'DIAG_RESULT', id: msg.id || null, data: collectDiagnostics() }));
          return;
        }

        if (msg.type === 'CONFIG') {
          if (msg.safeMode !== undefined) {
            safeModeActive = Boolean(msg.safeMode);
          }
          setStatus(isGenerating ? 'busy' : 'ready');
          return;
        }

        if (msg.type === 'PROMPT') {
          await handlePrompt(msg);
        }
      } catch (err) {
        console.error('[Agent Bridge] Message processing error:', err);
      }
    };
  }

  // Periodic model check to notify CLI if model changes dynamically
  let lastSessionSignature = '';
  const statusTimer = setInterval(() => {
    if (!isExtensionAlive()) {
      clearInterval(statusTimer);
      try { if (socket) socket.close(); } catch {}
      setStatus('disconnected');
      return;
    }
    if (socket && socket.readyState === WebSocket.OPEN) {
      const currentModel = currentAdapter.getModelName();
      const session = getSessionState();
      const sessionSignature = `${session.signedIn}|${session.account || ''}`;
      if (currentModel !== lastReportedModel || sessionSignature !== lastSessionSignature) {
        lastReportedModel = currentModel;
        lastSessionSignature = sessionSignature;
        setStatus('ready');
        socket.send(
          JSON.stringify({
            type: 'STATUS',
            platform,
            model: currentModel,
            safeMode: safeModeActive,
            ...session
          })
        );
      }
    }
  }, 3000);

  // Also avoid double-injecting if reloaded cleanly
  if (window.__geminiBridgeCleanup) {
    try { window.__geminiBridgeCleanup(); } catch {}
  }
  window.__geminiBridgeCleanup = () => {
    clearInterval(statusTimer);
    try { if (socket) socket.close(); } catch {}
    try { badge.remove(); } catch {}
  };

  connect();
})();

/**
 * Gemini Bridge - rendered reply -> markdown.
 *
 * `innerText` of a rendered reply drops code fences and the escapes markdown
 * already consumed, which breaks tool-call JSON. This walks the DOM instead:
 * code blocks are read raw from their <code> element and wrapped in a fence
 * again, with the language taken from the code class or the block's header.
 *
 * Loaded as a content script before content.js (shares its isolated world) and
 * as a CommonJS module by the Node tests. Uses only childNodes / parentNode /
 * tagName / getAttribute / nodeValue so a tiny fake DOM is enough to test it.
 */
(function (root) {
  'use strict';

  const SKIP_TAGS = new Set([
    'BUTTON',
    'SVG',
    'MAT-ICON',
    'MD-ICON',
    'STYLE',
    'SCRIPT',
    'NOSCRIPT',
    'TEMPLATE',
    'TEXTAREA',
    'INPUT',
    'MODEL-THOUGHTS',
    'UCS-THINKING',
    'UCS-REASONING',
    'UCS-THOUGHTS',
    'UCS-ACTIVITY-TIMELINE',
    'UCS-ANSWER-FOOTER',
    'UCS-SUMMARY-ATTACHMENTS',
    'UCS-SUGGESTIONS',
    'SOURCES-CAROUSEL-INLINE',
    'SOURCE-FOOTNOTE'
  ]);
  const SKIP_CLASSES = [
    'code-block-decoration',
    'cdk-visually-hidden',
    'sr-only',
    'screen-reader-only',
    'thoughts-container',
    'thinking-group',
    'suggestions-wrapper',
    'question-block',
    'summary-attachments',
    'answer-footer',
    'material-icons',
    'material-symbols-outlined',
    'material-symbols-rounded',
    'google-symbols'
  ];
  const BLOCK_TAGS = new Set([
    'P',
    'DIV',
    'SECTION',
    'ARTICLE',
    'HEADER',
    'FOOTER',
    'UL',
    'OL',
    'LI',
    'TABLE',
    'THEAD',
    'TBODY',
    'TR',
    'BLOCKQUOTE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HR',
    'FIGURE',
    'RESPONSE-ELEMENT'
  ]);

  function tag(node) {
    return node && node.tagName ? String(node.tagName).toUpperCase() : '';
  }

  function attr(node, name) {
    return node && typeof node.getAttribute === 'function' ? node.getAttribute(name) : null;
  }

  function classOf(node) {
    const c = attr(node, 'class');
    return typeof c === 'string' ? c : '';
  }

  function hasClass(node, name) {
    return (' ' + classOf(node) + ' ').indexOf(' ' + name + ' ') !== -1;
  }

  function children(node) {
    if (!node) return [];
    if (tag(node) === 'SLOT' && typeof node.assignedNodes === 'function') {
      const assigned = node.assignedNodes({ flatten: true });
      if (assigned && assigned.length) return Array.prototype.slice.call(assigned);
    }
    if (node.shadowRoot && node.shadowRoot.childNodes) {
      return Array.prototype.slice.call(node.shadowRoot.childNodes);
    }
    return node.childNodes ? Array.prototype.slice.call(node.childNodes) : [];
  }

  function rawText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return '';
    if (tag(node) === 'BR') return '\n';
    return children(node).map(rawText).join('');
  }

  function findDescendant(node, predicate) {
    for (const child of children(node)) {
      if (child.nodeType !== 1) continue;
      if (predicate(child)) return child;
      const found = findDescendant(child, predicate);
      if (found) return found;
    }
    return null;
  }

  // Icon-font ligature words (underscore names are not prose) and the
  // per-part "Gemini replied" header Enterprise puts around each answer part.
  const LIGATURE_ONLY_RE =
    /^(keyboard_arrow_up|keyboard_arrow_down|arrow_circle_down|arrow_circle_up|arrow_upward|arrow_downward|content_copy|thumb_up|thumb_down|open_in_new|more_vert|more_horiz)$/i;

  function leafText(node) {
    const kids = children(node);
    if (!kids.length || kids.some((k) => k.nodeType !== 3)) return '';
    return rawText(node).trim();
  }

  function isSkipped(node) {
    if (SKIP_TAGS.has(tag(node))) return true;
    if (attr(node, 'aria-hidden') === 'true' && !findDescendant(node, (n) => tag(n) === 'PRE' || tag(n) === 'CODE')) return true;
    if (SKIP_CLASSES.some((c) => hasClass(node, c))) return true;
    // Accessibility label appended to links ("opens in a new tab"): keep the link text, drop the label.
    if (tag(node) === 'SPAN') {
      const quick = (typeof node.textContent === 'string' ? node.textContent : rawText(node)).trim();
      if (quick.length <= 32 && /^\(?opens in a new tab\)?$/i.test(quick)) return true;
    }
    if (tag(node) !== 'CODE' && tag(node) !== 'PRE') {
      const quickLeaf = leafText(node);
      if (quickLeaf && quickLeaf.length <= 32) {
        if (/^gemini replied[:\s]*$/i.test(quickLeaf)) return true;
        if (LIGATURE_ONLY_RE.test(quickLeaf)) return true;
      }
    }
    return false;
  }

  function cleanLanguage(label) {
    const first = String(label || '').trim().split('\n')[0].trim().toLowerCase();
    return /^[\w.+#-]{1,32}$/.test(first) ? first : '';
  }

  /** Language from class="language-x", data-language, or the header row of the code block. */
  function codeLanguage(container, code) {
    for (const el of [code, container]) {
      const m = classOf(el).match(/(?:^|\s)(?:language|lang)-([\w.+#-]+)/);
      if (m) return m[1].toLowerCase();
      const data = attr(el, 'data-language') || attr(el, 'data-lang');
      if (data) return cleanLanguage(data);
    }
    // Gemini: <code-block> holds a .code-block-decoration header with the language name.
    let scope = container;
    for (let depth = 0; scope && depth < 4; depth++) {
      const header = findDescendant(scope, (n) => hasClass(n, 'code-block-decoration'));
      if (header) return cleanLanguage(labelText(header));
      scope = scope.parentNode || scope.host;
    }
    return '';
  }

  /** Header text without its buttons and icons (icon fonts put words like "content_copy" in the DOM). */
  function labelText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    if (SKIP_TAGS.has(tag(node)) || attr(node, 'role') === 'button') return '';
    return children(node).map(labelText).join(' ').replace(/\s+/g, ' ').trim();
  }

  function fenceFor(code) {
    let longest = 2;
    const runs = code.match(/^[ \t]*(`{3,})/gm) || [];
    for (const r of runs) longest = Math.max(longest, r.trim().length);
    return '`'.repeat(longest + 1);
  }

  function codeBlock(container) {
    const code = tag(container) === 'CODE' ? container : findDescendant(container, (n) => tag(n) === 'CODE') || container;
    const text = rawText(code).replace(/\n$/, '');
    const fence = fenceFor(text);
    return `\n\n${fence}${codeLanguage(container, code)}\n${text}\n${fence}\n\n`;
  }

  function isCodeBlock(node) {
    const t = tag(node);
    if (t === 'PRE' || t === 'CODE-BLOCK' || t.endsWith('CODE-BLOCK')) return true;
    return false;
  }

  function inlineWrap(marker, inner) {
    const trimmed = inner.trim();
    if (!trimmed) return inner;
    const lead = inner.match(/^\s*/)[0];
    const trail = inner.match(/\s*$/)[0];
    return `${lead}${marker}${trimmed}${marker}${trail}`;
  }

  function table(node) {
    const rows = [];
    const collect = (n) => {
      for (const c of children(n)) {
        if (tag(c) === 'TR') rows.push(c);
        else if (c.nodeType === 1) collect(c);
      }
    };
    collect(node);
    if (!rows.length) return '';
    const lines = rows.map((r) => {
      const cells = children(r).filter((c) => tag(c) === 'TD' || tag(c) === 'TH');
      return '| ' + cells.map((c) => walk(c).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim()).join(' | ') + ' |';
    });
    const width = children(rows[0]).filter((c) => tag(c) === 'TD' || tag(c) === 'TH').length;
    lines.splice(1, 0, '| ' + Array(width).fill('---').join(' | ') + ' |');
    return `\n\n${lines.join('\n')}\n\n`;
  }

  function walk(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    if (isSkipped(node)) return '';
    if (isCodeBlock(node)) return codeBlock(node);

    const t = tag(node);
    if (t === 'BR') return '\n';
    if (t === 'HR') return '\n\n---\n\n';
    if (t === 'TABLE') return table(node);
    if (t === 'CODE') return inlineWrap('`', rawText(node));

    const inner = children(node).map(walk).join('');
    if (t === 'STRONG' || t === 'B') return inlineWrap('**', inner);
    if (t === 'EM' || t === 'I') return inlineWrap('*', inner);
    if (t === 'A') {
      const href = attr(node, 'href');
      const cleanInner = inner.replace(/\s*\(?opens in a new tab\)?\s*/gi, ' ').trim();
      return href && /^https?:/i.test(href) && cleanInner && cleanInner !== href ? `[${cleanInner}](${href})` : inner;
    }
    const heading = t.match(/^H([1-6])$/);
    if (heading) return `\n\n${'#'.repeat(Number(heading[1]))} ${inner.trim()}\n\n`;
    if (t === 'LI') {
      const parent = node.parentNode;
      let marker = '- ';
      if (tag(parent) === 'OL') {
        const items = children(parent).filter((c) => tag(c) === 'LI');
        const startAt = parseInt(attr(parent, 'start') || '1', 10) || 1;
        marker = `${startAt + items.indexOf(node)}. `;
      }
      const body = inner.trim().replace(/\n/g, '\n   ');
      return `\n${marker}${body}`;
    }
    if (t === 'BLOCKQUOTE') {
      return '\n\n' + inner.trim().split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
    }
    if (t === 'P') return `\n\n${inner}\n\n`;
    if (BLOCK_TAGS.has(t)) return `\n${inner}\n`;
    return inner;
  }

  function tidy(text) {
    return text
      .replace(/ /g, ' ')
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** Markdown for a rendered reply element. Code blocks keep their exact text and get their fences back. */
  function domToMarkdown(node) {
    if (!node) return '';
    if (isCodeBlock(node)) return tidy(codeBlock(node));
    return tidy(children(node).map(walk).join(''));
  }

  const api = { domToMarkdown, rawText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.__geminiBridgeMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// Margin Pro enhancements: interactive task checkboxes, GitHub callouts, code copy badges,
// heading anchors, Find & Replace (Ctrl+F/H), smart Enter/Tab/shortcuts, Outline TOC, Table insert, HTML export.
(() => {
  const editor = document.getElementById('editor');
  const preview = document.getElementById('preview');
  const toolbar = document.querySelector('.toolbar');
  const statusbar = document.querySelector('.statusbar');
  if (!editor || !preview) return;

  const slugify = text => String(text || '').toLowerCase().trim()
    .replace(/[^\w\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-') || 'section';

  const CALLOUT_LABELS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

  // ── 1. Rich Preview Post-Processing (anchors, callouts, interactive checkboxes, code copy) ──
  let enhancing = false;
  function enhancePreview() {
    if (enhancing) return;
    enhancing = true;
    try {
      // Heading anchor IDs
      const used = new Map();
      for (const h of preview.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
        const base = slugify(h.textContent);
        const n = used.get(base) || 0;
        used.set(base, n + 1);
        h.id = n ? base + '-' + n : base;
      }

      // GitHub Callouts: > [!NOTE] ...
      for (const bq of preview.querySelectorAll('blockquote')) {
        if (bq.classList.contains('md-callout')) continue;
        const firstP = bq.querySelector('p');
        if (!firstP) continue;
        const m = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(firstP.textContent || '');
        if (!m) continue;
        const kind = m[1].toLowerCase();
        bq.classList.add('md-callout');
        bq.dataset.callout = kind;
        firstP.innerHTML = firstP.innerHTML.replace(/^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:<br\s*\/?>\s*)?/i, '');
        if (!firstP.textContent.trim()) firstP.remove();
        const title = document.createElement('div');
        title.className = 'md-callout-title';
        title.textContent = CALLOUT_LABELS[kind] || kind;
        bq.prepend(title);
      }

      // Interactive Task List Checkboxes
      const boxes = preview.querySelectorAll('input[type="checkbox"]');
      boxes.forEach((box, idx) => {
        box.disabled = false;
        box.dataset.taskIndex = String(idx);
      });

      // Code Block Language Badge + Copy Button
      for (const pre of preview.querySelectorAll('pre')) {
        if (pre.parentElement?.classList.contains('md-code-wrap')) continue;
        const code = pre.querySelector('code');
        if (!code) continue;
        const wrap = document.createElement('div');
        wrap.className = 'md-code-wrap';
        pre.parentNode.insertBefore(wrap, pre);
        wrap.appendChild(pre);
        const bar = document.createElement('div');
        bar.className = 'md-code-bar';
        const langMatch = /language-([a-z0-9_+-]+)/i.exec(code.className || '');
        if (langMatch) {
          const badge = document.createElement('span');
          badge.className = 'md-code-lang';
          badge.textContent = langMatch[1];
          bar.appendChild(badge);
        }
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'md-code-copy';
        copy.textContent = 'Copy';
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(code.textContent || '');
            copy.textContent = 'Copied';
            setTimeout(() => { copy.textContent = 'Copy'; }, 1400);
          } catch {}
        });
        bar.appendChild(copy);
        wrap.appendChild(bar);
      }
    } finally {
      enhancing = false;
    }
  }

  new MutationObserver(() => enhancePreview()).observe(preview, { childList: true, subtree: true });
  enhancePreview();

  // Toggle Nth task checkbox in source when clicked in preview
  preview.addEventListener('change', event => {
    const box = event.target?.closest?.('input[type="checkbox"][data-task-index]');
    if (!box) return;
    const targetIdx = Number(box.dataset.taskIndex);
    let seen = 0;
    const next = editor.value.replace(/^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/gm, (full, pre, mark, post) => {
      if (seen++ !== targetIdx) return full;
      return pre + (box.checked ? 'x' : ' ') + post;
    });
    if (next !== editor.value) {
      editor.value = next;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  // In-document #anchor link navigation (capture phase, before margin-embedded intercepts)
  preview.addEventListener('click', event => {
    const link = event.target?.closest?.('a[href^="#"]');
    if (!link) return;
    const id = decodeURIComponent(link.getAttribute('href').slice(1));
    const target = id && document.getElementById(id);
    if (target) {
      event.preventDefault();
      event.stopImmediatePropagation();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, true);

  // ── 2. Status Bar Reading Time & Cursor Ln/Col ──
  let statNode = null;
  if (statusbar) {
    statNode = document.createElement('span');
    statNode.className = 'md-pro-stat';
    statusbar.appendChild(statNode);
  }
  function updateCursorStats() {
    if (!statNode) return;
    const text = editor.value || '';
    const before = text.slice(0, editor.selectionStart || 0);
    const lines = before.split('\n');
    const ln = lines.length;
    const col = lines[lines.length - 1].length + 1;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const mins = Math.max(1, Math.ceil(words / 220));
    statNode.textContent = `Ln ${ln}, Col ${col} · ~${mins} min read`;
  }
  editor.addEventListener('input', updateCursorStats);
  editor.addEventListener('keyup', updateCursorStats);
  editor.addEventListener('click', updateCursorStats);
  updateCursorStats();

  // ── 3. Find & Replace Bar (Ctrl+F / Ctrl+H) ──
  const findBar = document.createElement('div');
  findBar.className = 'md-find-bar';
  findBar.hidden = true;
  findBar.innerHTML = [
    '<input id="md-find-q" type="text" placeholder="Find…">',
    '<span class="md-find-count" id="md-find-count">0 / 0</span>',
    '<button type="button" id="md-find-prev" title="Previous">Prev</button>',
    '<button type="button" id="md-find-next" title="Next">Next</button>',
    '<button type="button" id="md-find-case" aria-pressed="false" title="Match case">Aa</button>',
    '<input id="md-rep-q" type="text" placeholder="Replace…">',
    '<button type="button" id="md-rep-one">Replace</button>',
    '<button type="button" id="md-rep-all">All</button>',
    '<button type="button" id="md-find-close" aria-label="Close find">×</button>'
  ].join('');
  editor.parentNode.insertBefore(findBar, editor);

  const findInput = findBar.querySelector('#md-find-q');
  const repInput = findBar.querySelector('#md-rep-q');
  const countNode = findBar.querySelector('#md-find-count');
  const caseBtn = findBar.querySelector('#md-find-case');
  let matches = [];
  let matchIdx = -1;

  function computeMatches() {
    const q = findInput.value;
    matches = [];
    if (!q) { countNode.textContent = '0 / 0'; matchIdx = -1; return; }
    const cs = caseBtn.getAttribute('aria-pressed') === 'true';
    const hay = cs ? editor.value : editor.value.toLowerCase();
    const needle = cs ? q : q.toLowerCase();
    let pos = 0;
    while ((pos = hay.indexOf(needle, pos)) !== -1) {
      matches.push([pos, pos + needle.length]);
      pos += Math.max(1, needle.length);
    }
    if (!matches.length) { countNode.textContent = '0 / 0'; matchIdx = -1; return; }
    if (matchIdx < 0 || matchIdx >= matches.length) matchIdx = 0;
    countNode.textContent = `${matchIdx + 1} / ${matches.length}`;
  }
  function jumpMatch(delta = 0) {
    computeMatches();
    if (!matches.length) return;
    matchIdx = (matchIdx + delta + matches.length) % matches.length;
    countNode.textContent = `${matchIdx + 1} / ${matches.length}`;
    const [s, e] = matches[matchIdx];
    editor.focus();
    editor.setSelectionRange(s, e);
  }
  function openFind(withReplace = false) {
    findBar.hidden = false;
    repInput.hidden = !withReplace;
    findBar.querySelector('#md-rep-one').hidden = !withReplace;
    findBar.querySelector('#md-rep-all').hidden = !withReplace;
    const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    if (sel && !sel.includes('\n')) findInput.value = sel;
    computeMatches();
    findInput.focus();
    findInput.select();
  }
  findInput.addEventListener('input', () => { matchIdx = 0; computeMatches(); });
  findInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); jumpMatch(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { findBar.hidden = true; editor.focus(); }
  });
  findBar.querySelector('#md-find-prev').addEventListener('click', () => jumpMatch(-1));
  findBar.querySelector('#md-find-next').addEventListener('click', () => jumpMatch(1));
  caseBtn.addEventListener('click', () => {
    caseBtn.setAttribute('aria-pressed', String(caseBtn.getAttribute('aria-pressed') !== 'true'));
    matchIdx = 0;
    computeMatches();
  });
  findBar.querySelector('#md-rep-one').addEventListener('click', () => {
    if (matchIdx < 0 || !matches[matchIdx]) return;
    const [s, e] = matches[matchIdx];
    editor.setRangeText(repInput.value, s, e, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    jumpMatch(0);
  });
  findBar.querySelector('#md-rep-all').addEventListener('click', () => {
    computeMatches();
    if (!matches.length) return;
    const q = findInput.value;
    const cs = caseBtn.getAttribute('aria-pressed') === 'true';
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi');
    editor.value = editor.value.replace(re, () => repInput.value);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    computeMatches();
  });
  findBar.querySelector('#md-find-close').addEventListener('click', () => { findBar.hidden = true; editor.focus(); });

  // ── 4. Smart Enter, Tab/Shift+Tab, and Keyboard Shortcuts ──
  function wrapSelection(before, after = before, placeholder = '') {
    const s = editor.selectionStart, e = editor.selectionEnd;
    const sel = editor.value.slice(s, e) || placeholder;
    editor.setRangeText(before + sel + after, s, e, 'select');
    editor.setSelectionRange(s + before.length, s + before.length + sel.length);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  editor.addEventListener('keydown', event => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'f') { event.preventDefault(); openFind(false); return; }
    if (mod && event.key.toLowerCase() === 'h') { event.preventDefault(); openFind(true); return; }
    if (mod && event.key.toLowerCase() === 'k') { event.preventDefault(); wrapSelection('[', '](https://)', 'link text'); return; }
    if (mod && event.key === '`') { event.preventDefault(); wrapSelection('`', '`', 'code'); return; }
    if (mod && event.shiftKey && event.key.toLowerCase() === 'x') { event.preventDefault(); wrapSelection('~~', '~~', 'text'); return; }
    if (mod && /^[1-6]$/.test(event.key)) {
      event.preventDefault();
      const s = editor.selectionStart;
      const lineStart = editor.value.lastIndexOf('\n', s - 1) + 1;
      const lineEnd = editor.value.indexOf('\n', s);
      const end = lineEnd === -1 ? editor.value.length : lineEnd;
      const line = editor.value.slice(lineStart, end).replace(/^#{1,6}\s+/, '');
      const prefix = '#'.repeat(Number(event.key)) + ' ';
      editor.setRangeText(prefix + line, lineStart, end, 'end');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    // Multi-line Tab / Shift+Tab indent & outdent (capture before upstream Tab handler)
    if (event.key === 'Tab') {
      const s = editor.selectionStart, e = editor.selectionEnd;
      const hasMulti = s !== e && editor.value.slice(s, e).includes('\n');
      if (event.shiftKey || hasMulti) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const lineStart = editor.value.lastIndexOf('\n', s - 1) + 1;
        const block = editor.value.slice(lineStart, e);
        const updated = event.shiftKey
          ? block.replace(/^(?: {1,2}|\t)/gm, '')
          : block.replace(/^/gm, '  ');
        editor.setRangeText(updated, lineStart, e, 'select');
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    // Smart Enter list & blockquote continuation
    if (event.key === 'Enter' && !event.shiftKey && !mod && editor.selectionStart === editor.selectionEnd) {
      const pos = editor.selectionStart;
      const lineStart = editor.value.lastIndexOf('\n', pos - 1) + 1;
      const line = editor.value.slice(lineStart, pos);
      const task = /^(\s*(?:[-*+])\s+\[)[ xX](\]\s+)(.*)$/.exec(line);
      const bullet = /^(\s*(?:[-*+])\s+)(.*)$/.exec(line);
      const ordered = /^(\s*)(\d+)(\.\s+)(.*)$/.exec(line);
      const quote = /^(\s*>\s+)(.*)$/.exec(line);
      if (task || bullet || ordered || quote) {
        event.preventDefault();
        const content = task ? task[3] : bullet ? bullet[2] : ordered ? ordered[4] : quote[2];
        if (!content.trim()) {
          // Empty list/quote item: exit cleanly
          editor.setRangeText('', lineStart, pos, 'end');
        } else {
          const nextPrefix = task ? task[1] + ' ' + task[2]
            : bullet ? bullet[1]
            : ordered ? ordered[1] + (Number(ordered[2]) + 1) + ordered[3]
            : quote[1];
          editor.setRangeText('\n' + nextPrefix, pos, pos, 'end');
        }
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  }, true);

  // ── 5. Toolbar Extras: Outline TOC, Table Insert, Find, Export HTML ──
  if (toolbar) {
    const outlinePop = document.createElement('div');
    outlinePop.className = 'md-outline-pop';
    outlinePop.hidden = true;
    document.body.appendChild(outlinePop);

    const makeBtn = (label, title, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', onClick);
      return b;
    };

    const outlineBtn = makeBtn('Outline', 'Document heading outline', () => {
      if (!outlinePop.hidden) { outlinePop.hidden = true; return; }
      outlinePop.replaceChildren();
      const headings = [...preview.querySelectorAll('h1,h2,h3,h4')];
      if (!headings.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'font-size:12px;opacity:.65;padding:6px;';
        empty.textContent = 'No headings in document.';
        outlinePop.appendChild(empty);
      } else {
        for (const h of headings) {
          const level = Number(h.tagName[1]) - 1;
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'md-outline-item';
          item.style.paddingLeft = (8 + level * 12) + 'px';
          item.textContent = h.textContent;
          item.addEventListener('click', () => {
            outlinePop.hidden = true;
            h.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
          outlinePop.appendChild(item);
        }
      }
      const r = outlineBtn.getBoundingClientRect();
      outlinePop.style.top = (r.bottom + 6) + 'px';
      outlinePop.style.left = Math.max(8, Math.min(window.innerWidth - 270, r.left)) + 'px';
      outlinePop.hidden = false;
    });

    const tableBtn = makeBtn('Table', 'Insert Markdown table', () => {
      const pos = editor.selectionStart;
      const snippet = '\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Value 1 | Value 2 | Value 3 |\n';
      editor.setRangeText(snippet, pos, editor.selectionEnd, 'end');
      editor.focus();
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const findBtn = makeBtn('Find', 'Find & Replace (Ctrl+F)', () => openFind(true));

    const htmlBtn = makeBtn('Copy HTML', 'Copy rendered HTML to clipboard', async () => {
      try {
        await navigator.clipboard.writeText(preview.innerHTML);
        htmlBtn.textContent = 'Copied';
        setTimeout(() => { htmlBtn.textContent = 'Copy HTML'; }, 1400);
      } catch {}
    });

    toolbar.append(outlineBtn, tableBtn, findBtn, htmlBtn);
    document.addEventListener('click', e => {
      if (!outlinePop.hidden && !outlinePop.contains(e.target) && e.target !== outlineBtn) outlinePop.hidden = true;
    });
  }

  // ── 6. Resizable Split-Pane Divider (persisted in localStorage, double-click resets to 50/50) ──
  const workspace = document.querySelector('.workspace');
  const panes = workspace ? [...workspace.children].filter(el => el.nodeType === 1) : [];
  if (workspace && panes.length === 2) {
    const handle = document.createElement('div');
    handle.className = 'md-split-handle';
    handle.title = 'Drag to resize split view (double-click to reset)';
    workspace.insertBefore(handle, panes[1]);
    const KEY = 'margin-split-ratio';
    const applyRatio = pct => {
      const clamped = Math.max(22, Math.min(78, Number(pct) || 50));
      workspace.style.gridTemplateColumns = `${clamped}fr 6px ${100 - clamped}fr`;
      try { localStorage.setItem(KEY, String(Math.round(clamped))); } catch {}
    };
    const savedRatio = Number(localStorage.getItem(KEY));
    if (savedRatio >= 22 && savedRatio <= 78 && document.body.dataset.view === 'split') applyRatio(savedRatio);
    handle.addEventListener('dblclick', () => {
      workspace.style.gridTemplateColumns = '';
      try { localStorage.removeItem(KEY); } catch {}
    });
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      const rect = workspace.getBoundingClientRect();
      const onMove = ev => {
        if (rect.width <= 0) return;
        applyRatio(((ev.clientX - rect.left) / rect.width) * 100);
      };
      const onUp = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  }
})();

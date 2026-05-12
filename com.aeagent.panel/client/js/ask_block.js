/* ============================================================
   AE-AI-Agent · Ask Block
   Vanilla JS, ES5-compatible, IIFE
   API:
     window.AEAgentAskBlock.render(container, config)
   Config:
     {
       type: 'single' | 'multi' | 'rank',  // multi/rank — TODO
       title: string,
       options: [{ id, label }],
       allowOther: boolean,        // default true
       otherPlaceholder: string,   // default 'Something else'
       onSubmit: function(answer), // {type, value, other}
       onSkip: function(),
       onClose: function()
     }
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- tiny helpers ---------- */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k.indexOf('on') === 0 && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (v === true) {
          node.setAttribute(k, '');
        } else if (v !== false && v != null) {
          node.setAttribute(k, v);
        }
      }
    }
    if (children) {
      for (var i = 0; i < children.length; i++) {
        var c = children[i];
        if (c == null) continue;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  /* ---------- icons ---------- */
  function iconClose() {
    return svg(14, 14,
      '<line x1="5" y1="5" x2="13" y2="13"></line>' +
      '<line x1="13" y1="5" x2="5" y2="13"></line>',
      'stroke-width="1.6"');
  }
  function iconPencil() {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('width', '14');
    s.setAttribute('height', '14');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'currentColor');
    s.innerHTML =
      '<path d="M22.987,5.452c-.028-.177-.312-1.767-1.464-2.928-1.157-1.132-2.753-1.412-2.931-1.44-.237-.039-.479,.011-.682,.137-.071,.044-1.114,.697-3.173,2.438,1.059,.374,2.428,1.023,3.538,2.109,1.114,1.09,1.78,2.431,2.162,3.471,1.72-2.01,2.367-3.028,2.41-3.098,.128-.205,.178-.45,.14-.689Z"/>' +
      '<path d="M12.95,5.223c-1.073,.968-2.322,2.144-3.752,3.564C3.135,14.807,1.545,17.214,1.48,17.313c-.091,.14-.146,.301-.159,.467l-.319,4.071c-.022,.292,.083,.578,.29,.785,.188,.188,.443,.293,.708,.293,.025,0,.051,0,.077-.003l4.101-.316c.165-.013,.324-.066,.463-.155,.1-.064,2.523-1.643,8.585-7.662,1.462-1.452,2.668-2.716,3.655-3.797-.151-.649-.678-2.501-2.005-3.798-1.346-1.317-3.283-1.833-3.927-1.975Z"/>';
    return s;
  }
  function iconCornerEnter() {
    /* placeholder — empty span, no visible marker */
    return document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  }
  function iconCheck() {
    return svg(10, 10,
      '<polyline points="3 7 6 10 11 4"></polyline>',
      'stroke-width="2" stroke-linejoin="round"');
  }
  function iconHandle() {
    return svg(28, 28,
      '<line x1="9" y1="13" x2="23" y2="13"></line>' +
      '<line x1="9" y1="19" x2="23" y2="19"></line>',
      'stroke-width="2"');
  }
  function svg(w, h, inner, extra) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('width', w);
    s.setAttribute('height', h);
    s.setAttribute('viewBox', extra && extra.indexOf('viewBox-override') >= 0
      ? extra.match(/viewBox-override="([^"]+)"/)[1]
      : '0 0 ' + (w + 4) + ' ' + (h + 4));
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-linecap', 'round');
    if (extra) {
      var attrs = extra.replace(/viewBox-override="[^"]+"/, '').trim();
      var re = /([a-z-]+)="([^"]*)"/gi;
      var m;
      while ((m = re.exec(attrs))) s.setAttribute(m[1], m[2]);
    }
    s.innerHTML = inner;
    return s;
  }

  /* ---------- Tabs ---------- */
  function buildTabs(tabs, activeId, onChange) {
    var pill = el('div', { 'class': 'ask-tabs__pill' });
    var bar = el('div', { 'class': 'ask-tabs', 'role': 'tablist' }, [pill]);
    var btns = [];

    function movePill(targetBtn) {
      if (!targetBtn) return;
      // measure relative to bar
      var x = targetBtn.offsetLeft;
      var w = targetBtn.offsetWidth;
      pill.style.width = w + 'px';
      pill.style.transform = 'translateX(' + x + 'px)';
      pill.classList.add('is-ready');
    }

    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        var btn = el('button', {
          'class': 'ask-tab' + (tab.id === activeId ? ' is-active' : ''),
          'type': 'button',
          'role': 'tab',
          'data-tab-id': tab.id,
          text: tab.label
        });
        btn.addEventListener('click', function () {
          if (btn.classList.contains('is-active')) return;
          for (var j = 0; j < btns.length; j++) {
            btns[j].classList.toggle('is-active', btns[j] === btn);
          }
          movePill(btn);
          if (onChange) onChange(tab.id);
        });
        btns.push(btn);
        bar.appendChild(btn);
      })(tabs[i]);
    }

    // initial pill placement after layout
    requestAnimationFrame(function () {
      var active = bar.querySelector('.ask-tab.is-active') || btns[0];
      // disable transition for initial jump
      var prev = pill.style.transition;
      pill.style.transition = 'none';
      movePill(active);
      // force reflow then restore transition
      void pill.offsetWidth;
      pill.style.transition = prev;
    });

    return { bar: bar, buttons: btns, pill: pill, movePill: movePill };
  }

  /* ---------- Common scaffold ---------- */
  function buildShell(cfg) {
    var closeBtn = el('button', {
      'class': 'ask-block__close',
      'type': 'button',
      // i18n: aria-label — нужно будет менять под язык юзера.
      'aria-label': 'Закрыть'
    }, [iconClose()]);
    closeBtn.addEventListener('click', function () {
      if (cfg.onClose) cfg.onClose();
    });

    // Header: tabs (or title) on the left, close on the right. Title gets
    // pushed out of the header into the root via appendChild move semantics
    // when the same node is referenced again in rootChildren below — that's
    // how the original design lays the title on its own row under the header.
    var header;
    var tabsApi = null;
    var titleEl = null;
    if (cfg.tabs && cfg.tabs.length) {
      tabsApi = buildTabs(cfg.tabs, cfg.activeTab || cfg.tabs[0].id, function (id) {
        if (cfg.onTabChange) cfg.onTabChange(id);
      });
      header = el('div', { 'class': 'ask-block__header' }, [tabsApi.bar, closeBtn]);
      titleEl = el('h3', { 'class': 'ask-block__title ask-block__title--sub', text: cfg.title || '' });
    } else {
      titleEl = el('h3', { 'class': 'ask-block__title', text: cfg.title || '' });
      header = el('div', { 'class': 'ask-block__header' }, [titleEl, closeBtn]);
    }

    // Body slot — content (single/multi/rank or empty placeholder)
    var bodySlot = el('div', { 'class': 'ask-block__body' });

    var optionsSlot = el('div', { 'class': 'ask-block__options', 'role': 'listbox' });

    /* footer: other + send */
    var allowOther = cfg.allowOther !== false;
    var otherInput = null;
    var otherWrap = null;
    if (allowOther) {
      otherInput = el('input', {
        'class': 'ask-other__input',
        'type': 'text',
        // i18n: placeholder text — нужно будет менять под язык юзера.
        'placeholder': cfg.otherPlaceholder || 'Свой вариант'
      });
      otherWrap = el('label', { 'class': 'ask-other' }, [
        el('span', { 'class': 'ask-other__icon' }, [iconPencil()]),
        otherInput
      ]);
    }

    var sendBtn = el('button', {
      'class': 'ask-skip',
      'type': 'button',
      'disabled': true,
      text: 'Отправить'
    });

    var footer = el('div', { 'class': 'ask-block__footer' },
      [otherWrap, sendBtn].filter(Boolean));

    // No-tabs: title lives INSIDE the header next to close (single top row).
    // Tabs: tabs + close in the header, title sits on its own row below.
    var rootChildren = (cfg.tabs && cfg.tabs.length)
      ? [header, titleEl, bodySlot, footer]
      : [header, bodySlot, footer];
    var root = el('div', { 'class': 'ask-block ask-block--' + (cfg.type || 'tabs') },
      rootChildren.filter(Boolean));

    bodySlot.appendChild(optionsSlot);

    return {
      root: root,
      titleEl: titleEl,
      bodySlot: bodySlot,
      optionsSlot: optionsSlot,
      otherInput: otherInput,
      skipBtn: sendBtn,                 // legacy field name kept for callers
      tabs: tabsApi,
      // Populated by per-type renderers; default returns no answer.
      getAnswer: function () { return null; },
      updateFooter: function () {}      // installed by attachFooter
    };
  }

  /* ============================================================
     Renderer: SINGLE — populates an existing options slot
     ============================================================ */
  function populateSingle(shell, cfg) {
    var selectedId = null;
    var rows = [];

    // The renderer only tracks selection state; the actual submission
    // happens when the user clicks the Send button (wired in attachFooter).
    shell.getAnswer = function () {
      var otherText = shell.otherInput ? shell.otherInput.value.trim() : '';
      if (otherText) return { type: 'single', value: null, other: otherText };
      if (selectedId !== null) return { type: 'single', value: selectedId, other: '' };
      return null;
    };

    // Called by the footer when the user types in "Other" — clears tile
    // selection so the visual state matches what the answer will be.
    shell.clearVisualSelection = function () {
      selectedId = null;
      for (var i = 0; i < rows.length; i++) rows[i].classList.remove('is-selected');
    };

    function commitSelection(id, rowEl) {
      // Selecting a tile clears the "Other" text — exclusive choice.
      if (shell.otherInput && shell.otherInput.value) shell.otherInput.value = '';
      selectedId = id;
      for (var i = 0; i < rows.length; i++) {
        rows[i].classList.toggle('is-selected', rows[i].dataset.id === id);
      }
      if (rowEl) {
        rowEl.classList.remove('is-pulsing');
        void rowEl.offsetWidth;
        rowEl.classList.add('is-pulsing');
        setTimeout(function () { rowEl.classList.remove('is-pulsing'); }, 260);
      }
      shell.updateFooter();
    }

    var opts = cfg.options || [];
    for (var i = 0; i < opts.length; i++) {
      (function (opt, idx) {
        var num = el('span', { 'class': 'ask-option__num', text: String(idx + 1) });

        // Label row: text + optional "★" recommended marker (icon only).
        var labelText = el('span', { 'class': 'ask-option__label', text: opt.label });
        var labelRowChildren = [labelText];
        if (opt.recommended) {
          // Reuse the panel's existing tooltip pattern (.tt-wrap / .tt, with
          // .tt-left to make the bubble pop out on the LEFT of the star).
          // i18n: tooltip text — нужно будет менять под язык юзера.
          labelRowChildren.push(el('span', { 'class': 'tt-wrap tt-left' }, [
            el('span', {
              'class': 'ask-option__rec',
              'aria-label': 'Рекомендовано',
              text: '★'
            }),
            el('span', { 'class': 'tt', text: 'Рекомендовано' })
          ]));
        }
        var labelRow = el('span', { 'class': 'ask-option__labelrow' }, labelRowChildren);

        // Main column: label row + optional description below.
        var mainChildren = [labelRow];
        if (opt.description) {
          mainChildren.push(el('span', {
            'class': 'ask-option__desc',
            text: opt.description
          }));
        }
        var main = el('span', { 'class': 'ask-option__main' }, mainChildren);

        var enter = el('span', { 'class': 'ask-option__enter' }, [iconCornerEnter()]);

        var row = el('button', {
          'class': 'ask-option',
          'type': 'button',
          'role': 'option',
          'data-id': opt.id
        }, [num, main, enter]);

        row.addEventListener('click', function () { commitSelection(opt.id, row); });

        rows.push(row);
        if (idx > 0) {
          shell.optionsSlot.appendChild(el('div', { 'class': 'ask-divider' }));
        }
        shell.optionsSlot.appendChild(row);
        if (idx === opts.length - 1) {
          shell.optionsSlot.appendChild(el('div', { 'class': 'ask-divider' }));
        }
      })(opts[i], i);
    }

    /* digit shortcuts — but not while user is typing in an input */
    shell.root.addEventListener('keydown', function (e) {
      var t = e.target;
      var tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
      var n = parseInt(e.key, 10);
      if (!isNaN(n) && n >= 1 && n <= rows.length) {
        rows[n - 1].click();
        rows[n - 1].focus();
      }
    });

    // Sync button state on (re)populate.
    shell.updateFooter();
  }

  /* ============================================================
     Renderer: MULTI — checkboxes, multiple selection allowed.
     "Other" coexists with checkbox picks (both are submitted).
     ============================================================ */
  function populateMulti(shell, cfg) {
    var selectedIds = [];
    var rows = [];

    shell.getAnswer = function () {
      var otherText = shell.otherInput ? shell.otherInput.value.trim() : '';
      if (!selectedIds.length && !otherText) return null;
      return {
        type: 'multi',
        values: selectedIds.slice(),
        other: otherText
      };
    };

    // Multi: typing in "other" does NOT clear checkboxes — they coexist.
    shell.clearVisualSelection = function () {};

    function toggleSelection(id, rowEl) {
      var i = selectedIds.indexOf(id);
      if (i >= 0) {
        selectedIds.splice(i, 1);
        rowEl.classList.remove('is-selected');
      } else {
        selectedIds.push(id);
        rowEl.classList.add('is-selected');
      }
      rowEl.classList.remove('is-pulsing');
      void rowEl.offsetWidth;
      rowEl.classList.add('is-pulsing');
      setTimeout(function () { rowEl.classList.remove('is-pulsing'); }, 260);
      shell.updateFooter();
    }

    var opts = cfg.options || [];
    for (var i = 0; i < opts.length; i++) {
      (function (opt, idx) {
        var box = el('span', { 'class': 'ask-option__check' }, [iconCheck()]);

        var labelText = el('span', { 'class': 'ask-option__label', text: opt.label });
        var labelRowChildren = [labelText];
        if (opt.recommended) {
          labelRowChildren.push(el('span', { 'class': 'tt-wrap tt-left' }, [
            el('span', {
              'class': 'ask-option__rec',
              'aria-label': 'Рекомендовано',
              text: '★'
            }),
            el('span', { 'class': 'tt', text: 'Рекомендовано' })
          ]));
        }
        var labelRow = el('span', { 'class': 'ask-option__labelrow' }, labelRowChildren);

        var mainChildren = [labelRow];
        if (opt.description) {
          mainChildren.push(el('span', {
            'class': 'ask-option__desc',
            text: opt.description
          }));
        }
        var main = el('span', { 'class': 'ask-option__main' }, mainChildren);

        var row = el('button', {
          'class': 'ask-option ask-option--multi',
          'type': 'button',
          'role': 'option',
          'aria-pressed': 'false',
          'data-id': opt.id
        }, [box, main]);

        row.addEventListener('click', function () {
          toggleSelection(opt.id, row);
          row.setAttribute('aria-pressed', row.classList.contains('is-selected') ? 'true' : 'false');
        });

        rows.push(row);
        if (idx > 0) {
          shell.optionsSlot.appendChild(el('div', { 'class': 'ask-divider' }));
        }
        shell.optionsSlot.appendChild(row);
        if (idx === opts.length - 1) {
          shell.optionsSlot.appendChild(el('div', { 'class': 'ask-divider' }));
        }
      })(opts[i], i);
    }

    /* digit shortcuts → toggle, but not while typing in an input */
    shell.root.addEventListener('keydown', function (e) {
      var t = e.target;
      var tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
      var n = parseInt(e.key, 10);
      if (!isNaN(n) && n >= 1 && n <= rows.length) {
        rows[n - 1].click();
        rows[n - 1].focus();
      }
    });

    shell.updateFooter();
  }

  /* ============================================================
     Renderer: RANK — drag-to-reorder list with grip handles.
     Numbers on the left are dynamic (reflect current position).
     "Other" is mutually exclusive with rank order: typing in other
     wins; dragging clears other.
     ============================================================ */
  function populateRank(shell, cfg) {
    var rowsById = {};
    var currentOrder = [];
    var mode = 'rank';            // 'rank' | 'other'
    var draggedId = null;
    var startClientY = 0;
    var startVisualTop = 0;
    var currentClientY = 0;
    var pointerId = null;
    var isDragging = false;       // becomes true once threshold is passed
    var DRAG_THRESHOLD = 3;

    var opts = cfg.options || [];
    for (var i = 0; i < opts.length; i++) currentOrder.push(opts[i].id);

    shell.getAnswer = function () {
      var otherText = shell.otherInput ? shell.otherInput.value.trim() : '';
      if (mode === 'other' && otherText) {
        return { type: 'rank', values: null, other: otherText };
      }
      return { type: 'rank', values: currentOrder.slice(), other: '' };
    };
    // Other-input typing → switch to "other" mode (rank order ignored).
    shell.clearVisualSelection = function () { mode = 'other'; };

    function refreshNumbers() {
      for (var i = 0; i < currentOrder.length; i++) {
        var row = rowsById[currentOrder[i]];
        if (!row) continue;
        var num = row.querySelector('.ask-option__rank-num');
        if (num) num.textContent = String(i + 1);
      }
    }

    // FLIP: reorder DOM, then animate displaced rows from old → new pos.
    function applyOrder(newOrder) {
      var oldTops = {};
      for (var k in rowsById) {
        if (Object.prototype.hasOwnProperty.call(rowsById, k)) {
          oldTops[k] = rowsById[k].getBoundingClientRect().top;
        }
      }
      for (var i = 0; i < newOrder.length; i++) {
        shell.optionsSlot.appendChild(rowsById[newOrder[i]]);
      }
      currentOrder = newOrder;
      refreshNumbers();
      for (var k2 in rowsById) {
        if (!Object.prototype.hasOwnProperty.call(rowsById, k2)) continue;
        if (k2 === draggedId) continue;
        var row = rowsById[k2];
        var newTop = row.getBoundingClientRect().top;
        var delta = oldTops[k2] - newTop;
        if (delta !== 0) {
          row.style.transition = 'none';
          row.style.transform = 'translateY(' + delta + 'px)';
          void row.offsetWidth;
          row.style.transition = 'transform 200ms ease';
          row.style.transform = '';
        }
      }
      // Re-anchor the dragged row visually to where the cursor still is.
      updateDragVisual(currentClientY);
    }

    function updateDragVisual(clientY) {
      if (!draggedId) return;
      var row = rowsById[draggedId];
      var visualTop = startVisualTop + (clientY - startClientY);
      var rect = row.getBoundingClientRect();
      var current = 0;
      var m = (row.style.transform || '').match(/translateY\(([-\d.]+)px\)/);
      if (m) current = parseFloat(m[1]) || 0;
      var naturalTop = rect.top - current;
      row.style.transform = 'translateY(' + (visualTop - naturalTop) + 'px)';
    }

    function checkSwap() {
      var dragRow = rowsById[draggedId];
      var dragRect = dragRow.getBoundingClientRect();
      var dragCenter = dragRect.top + dragRect.height / 2;
      var dragIdx = currentOrder.indexOf(draggedId);

      if (dragIdx > 0) {
        var aboveId = currentOrder[dragIdx - 1];
        var aboveRect = rowsById[aboveId].getBoundingClientRect();
        if (dragCenter < aboveRect.top + aboveRect.height / 2) {
          var nu = currentOrder.slice();
          nu[dragIdx - 1] = draggedId;
          nu[dragIdx] = aboveId;
          applyOrder(nu);
          return;
        }
      }
      if (dragIdx < currentOrder.length - 1) {
        var belowId = currentOrder[dragIdx + 1];
        var belowRect = rowsById[belowId].getBoundingClientRect();
        if (dragCenter > belowRect.top + belowRect.height / 2) {
          var nu2 = currentOrder.slice();
          nu2[dragIdx + 1] = draggedId;
          nu2[dragIdx] = belowId;
          applyOrder(nu2);
        }
      }
    }

    // Pointerdown is recorded but visual drag only starts after the cursor
    // moves > DRAG_THRESHOLD pixels — a plain click on the row stays a click.
    function startDrag(row, id, ev) {
      draggedId = id;
      pointerId = ev.pointerId;
      startClientY = ev.clientY;
      currentClientY = ev.clientY;
      startVisualTop = row.getBoundingClientRect().top;
      isDragging = false;
      try { row.setPointerCapture(ev.pointerId); } catch (e) {}
    }
    function activateDrag() {
      var row = rowsById[draggedId];
      if (!row) return;
      isDragging = true;
      mode = 'rank';
      if (shell.otherInput && shell.otherInput.value) shell.otherInput.value = '';
      row.classList.add('is-dragging');
      row.style.transition = 'none';
      row.style.zIndex = '10';
      shell.optionsSlot.classList.add('is-rank-dragging');
      document.body.classList.add('ask-rank-dragging');
    }
    function moveDrag(ev) {
      if (!draggedId || ev.pointerId !== pointerId) return;
      currentClientY = ev.clientY;
      if (!isDragging) {
        if (Math.abs(currentClientY - startClientY) < DRAG_THRESHOLD) return;
        activateDrag();
        ev.preventDefault();
      }
      updateDragVisual(currentClientY);
      checkSwap();
    }
    function endDrag(ev) {
      if (!draggedId) return;
      if (ev && ev.pointerId !== pointerId) return;
      var row = rowsById[draggedId];
      if (isDragging) {
        row.style.transition = 'transform 200ms ease';
        row.style.transform = '';
        row.classList.remove('is-dragging');
        setTimeout(function () {
          row.style.transition = '';
          row.style.zIndex = '';
        }, 220);
        shell.optionsSlot.classList.remove('is-rank-dragging');
        document.body.classList.remove('ask-rank-dragging');
        shell.updateFooter();
      }
      draggedId = null;
      pointerId = null;
      isDragging = false;
    }

    for (var i2 = 0; i2 < opts.length; i2++) {
      (function (opt) {
        var num = el('span', { 'class': 'ask-option__rank-num', text: '0' });
        var labelText = el('span', { 'class': 'ask-option__label', text: opt.label });
        var labelRow = el('span', { 'class': 'ask-option__labelrow' }, [labelText]);
        var mainChildren = [labelRow];
        if (opt.description) {
          mainChildren.push(el('span', {
            'class': 'ask-option__desc',
            text: opt.description
          }));
        }
        var main = el('span', { 'class': 'ask-option__main' }, mainChildren);

        var handle = el('span', {
          'class': 'ask-option__handle',
          'aria-hidden': 'true'
        }, [iconHandle()]);

        var row = el('div', {
          'class': 'ask-option ask-option--rank',
          'role': 'option',
          'data-id': opt.id
        }, [num, main, handle]);

        row.addEventListener('pointerdown', function (e) { startDrag(row, opt.id, e); });
        row.addEventListener('pointermove', moveDrag);
        row.addEventListener('pointerup', endDrag);
        row.addEventListener('pointercancel', endDrag);

        rowsById[opt.id] = row;
        shell.optionsSlot.appendChild(row);
      })(opts[i2]);
    }

    refreshNumbers();
    shell.updateFooter();
  }

  /* ============================================================
     Renderer: empty placeholder (unknown type)
     ============================================================ */
  function populateEmpty(shell, cfg) {
    var msg = el('div', {
      'class': 'ask-block__empty',
      text: 'Дизайн этого типа вопросов ещё не готов. Используйте поле ниже.'
    });
    shell.optionsSlot.appendChild(msg);
    // Until a real renderer ships, the only way to answer is via "Other" text.
    shell.getAnswer = function () {
      var otherText = shell.otherInput ? shell.otherInput.value.trim() : '';
      if (otherText) return { type: cfg.type || 'unknown', value: null, other: otherText };
      return null;
    };
    shell.updateFooter();
  }

  /* ============================================================
     Public API
     ============================================================ */
  function render(container, cfg) {
    cfg = cfg || {};

    // ---- Tabs mode: switches between sub-renderers ----
    if (cfg.tabs && cfg.tabs.length) {
      var activeId = cfg.activeTab || cfg.tabs[0].id;

      function getTabCfg(tabId) {
        for (var i = 0; i < cfg.tabs.length; i++) {
          if (cfg.tabs[i].id === tabId) return cfg.tabs[i];
        }
        return cfg.tabs[0];
      }
      function mergedFor(tabId) {
        var tabCfg = getTabCfg(tabId);
        var merged = {};
        for (var k in cfg) {
          if (Object.prototype.hasOwnProperty.call(cfg, k)) merged[k] = cfg[k];
        }
        for (var k2 in tabCfg) {
          if (Object.prototype.hasOwnProperty.call(tabCfg, k2)) merged[k2] = tabCfg[k2];
        }
        return merged;
      }

      // Build shell once. We then build all tab bodies up front and toggle
      // their visibility on tab change — that way each tab keeps its own
      // selection state across switches (no resetting).
      var pendingSwitch = null;
      var firstMerged = mergedFor(activeId);
      firstMerged.onTabChange = function (id) {
        if (pendingSwitch) pendingSwitch(id);
      };
      var shell = buildShell(firstMerged);
      if (shell.titleEl) shell.titleEl.textContent = firstMerged.title || '';

      // The shell's default optionsSlot is unused in tabs mode — replace with
      // per-tab bodies.
      while (shell.bodySlot.firstChild) shell.bodySlot.removeChild(shell.bodySlot.firstChild);

      attachFooter(shell, firstMerged);

      var tabBodies = {};
      var tabGetters = {};
      var tabClearVis = {};
      for (var ti = 0; ti < cfg.tabs.length; ti++) {
        (function (tabIndex) {
          var tabId = cfg.tabs[tabIndex].id;
          var tabCfg = mergedFor(tabId);
          var body = el('div', { 'class': 'ask-block__options', 'role': 'listbox' });
          body.setAttribute('data-tab-body', tabId);
          var miniShell = {
            root: shell.root,
            optionsSlot: body,
            otherInput: shell.otherInput,
            skipBtn: shell.skipBtn,
            getAnswer: function () { return null; },
            clearVisualSelection: function () {},
            updateFooter: function () { shell.updateFooter(); }
          };
          var tabType = tabCfg.type || 'single';
          if (tabType === 'single') populateSingle(miniShell, tabCfg);
          else if (tabType === 'multi') populateMulti(miniShell, tabCfg);
          else if (tabType === 'rank') populateRank(miniShell, tabCfg);
          else populateEmpty(miniShell, tabCfg);
          tabBodies[tabId] = body;
          tabGetters[tabId] = miniShell.getAnswer;
          tabClearVis[tabId] = miniShell.clearVisualSelection || function () {};
          if (tabId !== activeId) body.style.display = 'none';
          shell.bodySlot.appendChild(body);
        })(ti);
      }

      // Aggregate answers across all tabs — Send button enables only when
      // every tab has a valid answer.
      shell.getAnswer = function () {
        var answers = [];
        for (var i = 0; i < cfg.tabs.length; i++) {
          var ans = tabGetters[cfg.tabs[i].id]();
          if (!ans) return null;
          answers.push({ tabId: cfg.tabs[i].id, answer: ans });
        }
        return { type: 'batch', answers: answers };
      };
      // Other-input typing → clear active tab's tile selection.
      shell.clearVisualSelection = function () {
        if (cfg.activeTab && tabClearVis[cfg.activeTab]) tabClearVis[cfg.activeTab]();
      };

      pendingSwitch = function (id) {
        var oldId = cfg.activeTab;
        if (oldId === id) return;
        var oldIdx = -1, newIdx = -1;
        for (var qi = 0; qi < cfg.tabs.length; qi++) {
          if (cfg.tabs[qi].id === oldId) oldIdx = qi;
          if (cfg.tabs[qi].id === id)    newIdx = qi;
        }
        var dir = (newIdx > oldIdx) ? 'right' : 'left';

        cfg.activeTab = id;
        var m = mergedFor(id);
        if (shell.titleEl) shell.titleEl.textContent = m.title || '';

        // Old height before swapping — for height transition.
        var oldH = shell.bodySlot.offsetHeight;

        // Swap visibility (old vanishes instantly; new will slide+fade in).
        for (var k in tabBodies) {
          if (Object.prototype.hasOwnProperty.call(tabBodies, k)) {
            tabBodies[k].style.display = (k === id) ? '' : 'none';
          }
        }

        // Restart enter-animation on the new body.
        var newBody = tabBodies[id];
        if (newBody) {
          newBody.classList.remove('ask-tab-body--enter-right', 'ask-tab-body--enter-left');
          void newBody.offsetWidth;
          newBody.classList.add('ask-tab-body--enter-' + dir);
        }

        // Inline height transition + clip overflow during the swap so the
        // sliding body doesn't visually leak past the block.
        var newH = shell.bodySlot.scrollHeight;
        shell.bodySlot.classList.add('is-transitioning');
        var SLIDE_MS = 200;
        var done = false;
        function finish() {
          if (done) return;
          done = true;
          shell.bodySlot.style.height = '';
          shell.bodySlot.style.transition = '';
          shell.bodySlot.classList.remove('is-transitioning');
          shell.bodySlot.removeEventListener('transitionend', onEnd);
        }
        function onEnd(e) {
          if (e.propertyName !== 'height') return;
          finish();
        }
        if (oldH !== newH) {
          shell.bodySlot.style.height = oldH + 'px';
          void shell.bodySlot.offsetHeight;
          shell.bodySlot.style.transition = 'height ' + SLIDE_MS + 'ms ease';
          shell.bodySlot.style.height = newH + 'px';
          shell.bodySlot.addEventListener('transitionend', onEnd);
          // Safety net — if transitionend doesn't fire (interrupted), clean up.
          setTimeout(finish, SLIDE_MS + 80);
        } else {
          // Heights equal — still clear is-transitioning after the slide anim.
          setTimeout(finish, SLIDE_MS + 20);
        }
      };

      shell.updateFooter();
      container.appendChild(shell.root);
      return shell.root;
    }

    // ---- No tabs: legacy single render ----
    var shell2 = buildShell(cfg);
    attachFooter(shell2, cfg);
    var t = cfg.type || 'single';
    if (t === 'single') populateSingle(shell2, cfg);
    else if (t === 'multi') populateMulti(shell2, cfg);
    else if (t === 'rank') populateRank(shell2, cfg);
    else populateEmpty(shell2, cfg);
    container.appendChild(shell2.root);
    return shell2.root;
  }

  /* shared footer wiring */
  function attachFooter(shell, cfg) {
    function refresh() {
      var ans = shell.getAnswer();
      var ready = !!ans;
      shell.skipBtn.classList.toggle('is-submit', ready);
      shell.skipBtn.disabled = !ready;
    }
    shell.updateFooter = refresh;

    if (shell.otherInput) {
      shell.otherInput.addEventListener('input', function () {
        // Typing in "other" overrides any tile selection — clear the visual
        // pick so the UI matches what will be submitted.
        if (shell.otherInput.value.trim() && shell.clearVisualSelection) {
          shell.clearVisualSelection();
        }
        refresh();
      });
      shell.otherInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !shell.skipBtn.disabled) {
          e.preventDefault();
          shell.skipBtn.click();
        }
      });
    }

    shell.skipBtn.addEventListener('click', function () {
      if (shell.skipBtn.disabled) return;
      var ans = shell.getAnswer();
      if (ans && cfg.onSubmit) cfg.onSubmit(ans);
    });

    refresh();
  }

  global.AEAgentAskBlock = { render: render };
})(window);

// Chat UI driven by ChatStore. All messages persist to localStorage; switching
// between chats reloads their messages from the store. Single live status-line
// per turn updates as Claude calls tools, then freezes in history.
(function (global) {
  'use strict';

  var Cli      = global.AEAgentCli;
  var Labels   = global.AEAgentToolLabels;
  var Composer = global.AEAgentComposer;
  var Store    = global.AEAgentChatStore;
  var Waiting  = global.AEAgentWaitingPlayer;
  var Markdown = global.AEAgentMarkdown;
  var Cs       = global.AEAgentCs;

  var els = {};
  var mcpConfigPath = null;
  var currentAssistantBubble = null;
  var currentTurn = null;          // { el, headerEl, bodyEl, events:[], persisted:bool }
  var pendingTools = {};
  var sending = false;
  // True between stop() and the next send(). Used to swallow the spurious
  // onError that fires when we kill the CLI process intentionally — Claude
  // exits with code null and would otherwise pollute the bubble with
  // "[ошибка: claude exited with code null]".
  var userAborted = false;

  // "Создаю солид…" + 3  →  "Создаю солид 3…"   (preserves trailing ellipsis)
  // "Солид создан"  + 3  →  "Солид создан 3"
  function decorateLabelWithIndex(label, n) {
    if (/…$/.test(label)) return label.slice(0, -1) + ' ' + n + '…';
    return label + ' ' + n;
  }

  // Count how many events in a turn use the same toolName.
  function countSameTool(events, toolName) {
    var n = 0;
    for (var i = 0; i < events.length; i++) {
      if (events[i].toolName === toolName) n++;
    }
    return n;
  }

  // SVG glyphs for the finalized header marker (check/cross). Stroke colour
  // comes from the surrounding `currentColor`, set by .status-marker.icon.*.
  var CHECK_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
      '<polyline points="20 6 9 17 4 12"/>' +
    '</svg>';
  var CROSS_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
      '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
    '</svg>';
  // Filled square — "stop" glyph for the user-cancelled turn header.
  var STOP_SVG =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">' +
      '<rect x="6" y="6" width="12" height="12" rx="1.5"/>' +
    '</svg>';

  function init(opts) {
    els = opts;
    mcpConfigPath = opts.mcpConfigPath || null;

    Composer.init({
      input:       els.input,
      placeholder: els.placeholder,
      sendBtn:     els.sendBtn,
      pill:        els.pill,
      pillLabel:   els.pillLabel,
      dot:         els.dot,
      right:       els.right,
      left:        els.left,
      plusBtn:     els.plusBtn,
      onClearChat: clearCurrentChat
    });

    els.input.addEventListener('keydown', onKeyDown);
    els.sendBtn.addEventListener('click', onSendBtnClick);

    // Links inside markdown-rendered assistant bubbles open in the system
    // browser via CEP — plain target="_blank" doesn't work in CEF panels.
    if (els.messages) {
      els.messages.addEventListener('click', function (e) {
        var a = e.target && e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        e.preventDefault();
        var url = a.getAttribute('href');
        if (Cs && Cs.csInterface && url) Cs.csInterface.openURLInDefaultBrowser(url);
      });
    }

    if (Waiting) Waiting.init('./assets/plugin_loops.json');

    // Always start a fresh chat on panel open / AE restart. Previous chats
    // stay accessible from the sidebar; user opens them explicitly.
    Store.createChat();
    rerenderFromStore();
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!sending) send();
      return;
    }
    // Shift+Enter inserts a literal '\n'. Without this, browsers insert <br>
    // or <div> wrappers — textContent then loses the newline on send.
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '\n');
    }
  }
  function onSendBtnClick() {
    if (sending) stop();
    else send();
  }

  function stop() {
    userAborted = true;
    Cli.abort();
    if (currentTurn) {
      if (currentTurn.events.length === 0) {
        // Stopped during the "Думаю…" phase, before any tool fired. Nothing
        // to keep — drop the live row entirely (it isn't in the store yet).
        if (Waiting) { Waiting.detach(); Waiting.reset(); }
        try { currentTurn.el.remove(); } catch (e) {}
      } else {
        var active = lastActiveEvent();
        if (active) {
          // A tool was actually running — mark it cancelled.
          active.state = 'cancelled';
          active.errorText = null;
          if (currentTurn.persisted) {
            Store.updateLastEventInLastTurn(Store.getActive().id, {
              state: 'cancelled', errorText: null
            });
          }
        } else {
          // No active tool: Claude had finished its tool calls and was
          // writing the text response (or between calls). Append a synthetic
          // cancellation marker so the chain ends with one and the header
          // reflects "Запрос был остановлен".
          var cancelEv = {
            toolName: '_user_cancel',
            args: null,
            state: 'cancelled',
            activeLabel: 'Процесс прерван',
            doneLabel:   'Процесс прерван',
            errorText: null,
            indexInGroup: 1
          };
          currentTurn.events.push(cancelEv);
          if (currentTurn.persisted) {
            Store.addEventToLastTurn(Store.getActive().id, cancelEv);
          }
        }
        finalizeTurn();
      }
    }
    // Subtle gray "Процесс прерван" line — shown on every Stop regardless of
    // whether the turn-row exists, so the user always sees a clear acknowledge.
    addInterruptRow();
    var chat0 = Store.getActive();
    if (chat0) Store.addMessage(chat0.id, { role: 'interrupt' });
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    els.input.focus();
  }

  // Subtle gray "Процесс прерван" line — VS Code Claude-extension style.
  // Appears once after stop(); persisted to chat history.
  function addInterruptRow() {
    if (!els.messages) return;
    var row = document.createElement('div');
    row.className = 'chat-interrupt';
    row.textContent = 'Процесс прерван';
    els.messages.appendChild(row);
    scrollToBottom();
  }

  function setSending(v) {
    sending = v;
    els.input.contentEditable = v ? 'false' : 'true';
    Composer.setSending(v);
    var composerEl = els.input && els.input.closest('.composer');
    if (composerEl) composerEl.classList.toggle('is-streaming', v);
  }

  function send() {
    var text = (els.input.innerText || '').trim();
    if (!text) return;

    var chat = Store.getActive();
    if (!chat) {
      chat = Store.createChat();
    }

    clearEmptyState();
    Store.addMessage(chat.id, { role: 'user', text: text });
    addUserBubble(text);
    Composer.clearText();
    setSending(true);

    currentAssistantBubble = null;
    currentTurn = null;
    pendingTools = {};
    userAborted = false;

    // Show an immediate "Думаю…" indicator so the user sees the panel is
    // working. The turn is NOT persisted to the store until the first tool
    // fires, so a pure-text response never leaves a stranded "Думаю…" row.
    currentTurn = createTurn('Думаю…');

    var opts = {
      userText:      text,
      mcpConfigPath: mcpConfigPath,
      model:         Composer.getModelId(),
      effort:        Composer.getEffort(),
      sessionId:     chat.sessionId
    };

    try {
      Cli.runTurn(opts, {
        onSessionId: function (sid) {
          Store.setSessionId(chat.id, sid);
        },
        onText: function (delta) {
          if (Waiting) Waiting.setState('thinking');
          if (!currentAssistantBubble) {
            currentAssistantBubble = addAssistantBubble('');
            Store.addMessage(chat.id, { role: 'asst', text: '' });
          }
          appendToBubble(currentAssistantBubble, delta);
          Store.appendToLastAssistant(chat.id, delta);
        },
        onToolUse: function (tool) {
          if (Waiting) {
            var meta = global.AEAgentToolsByName && global.AEAgentToolsByName[tool.name];
            Waiting.setState((meta && meta.waitingState) || 'working');
          }
          pendingTools[tool.id] = { name: tool.name, args: tool.input };
          var activeLabel = Labels.active(tool.name, tool.input);
          var doneLabel   = Labels.done(tool.name, tool.input);

          // If the previous event is still 'active' (no result came), implicitly
          // mark it 'done' before starting a new one.
          var prev = lastActiveEvent();
          if (prev) {
            prev.state = 'done';
            if (currentTurn.persisted) {
              Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
            }
          }

          // Number this occurrence within its tool group. The first call
          // gets indexInGroup=1 even though we don't *display* a number
          // until a second call of the same tool arrives — at which point
          // renderBody re-decorates all rows in the group.
          var indexInGroup = countSameTool(currentTurn.events, tool.name) + 1;
          var ev = {
            toolName: tool.name,
            args: tool.input,
            state: 'active',
            activeLabel: activeLabel,         // base label, no number baked in
            doneLabel: doneLabel,
            errorText: null,
            indexInGroup: indexInGroup
          };
          currentTurn.events.push(ev);
          if (!currentTurn.persisted) {
            Store.startTurn(chat.id, ev);
            currentTurn.persisted = true;
          } else {
            Store.addEventToLastTurn(chat.id, ev);
          }
          // Header reflects the *current* tool. If this is the 2nd+ call of
          // the same tool, decorate with its index.
          var headerText = (indexInGroup > 1)
            ? decorateLabelWithIndex(activeLabel, indexInGroup)
            : activeLabel;
          setHeaderLive(headerText);
          renderBody();
        },
        onToolResult: function (res) {
          if (!currentTurn) return;
          var active = lastActiveEvent();
          if (!active) return;
          if (res.is_error) {
            if (Waiting) Waiting.setState('recovering');
            active.state = 'error';
            active.errorText = extractToolResultText(res.content) || 'Ошибка';
            if (currentTurn.persisted) {
              Store.updateLastEventInLastTurn(chat.id, {
                state: 'error', errorText: active.errorText
              });
            }
          } else {
            // Tool succeeded — stay in 'working' state. Switching to
            // 'thinking' between tools causes visible enter/exit flipping
            // when the next tool fires moments later. The dot keeps
            // 'working' until either the next tool fires (still working),
            // an error occurs (recovering), or the turn ends (detach).
            active.state = 'done';
            if (currentTurn.persisted) {
              Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
            }
          }
          // Body re-renders to show the new state. Header text is left alone
          // here — it stays on the just-finished tool's active label until
          // the next tool starts (onToolUse) or finalizeTurn replaces it.
          renderBody();
        },
        onAssistantDone: function () {},
        onResult: function (evt) {
          if (currentTurn) {
            // Any still-active event becomes done at result time.
            var active = lastActiveEvent();
            if (active) {
              active.state = 'done';
              if (currentTurn.persisted) {
                Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
              }
            }
            if (currentTurn.events.length === 0) {
              // Pure-text response. Drop the live "Думаю…" turn entirely.
              if (Waiting) { Waiting.detach(); Waiting.reset(); }
              try { currentTurn.el.remove(); } catch (e) {}
              if (currentTurn.persisted) Store.removeLastTurn(chat.id);
              currentTurn = null;
            } else {
              finalizeTurn();
            }
          }
          if (evt && evt.is_error && !currentTurn) {
            // CLI-level error with no turn yet — synthesize a single-event
            // turn so the user sees what happened.
            currentTurn = createTurn('Ошибка');
            var errEv = {
              toolName: 'cli',
              args: null,
              state: 'error',
              activeLabel: 'Ошибка',
              doneLabel: 'Ошибка',
              errorText: 'Ошибка: ' + (evt.result || 'unknown')
            };
            currentTurn.events.push(errEv);
            Store.startTurn(chat.id, errEv);
            currentTurn.persisted = true;
            finalizeTurn();
          }
        },
        onError: function (err) {
          // Swallow the CLI's exit-code-null error that fires when stop()
          // killed the process — stop() already handled the user-facing
          // bookkeeping (turn marked as cancelled, "[остановлено]" appended).
          if (userAborted) return;
          if (!currentAssistantBubble) {
            currentAssistantBubble = addAssistantBubble('');
            Store.addMessage(chat.id, { role: 'asst', text: '', error: true });
          }
          appendToBubble(currentAssistantBubble, '\n\n[ошибка: ' + (err.message || err) + ']');
          markBubbleError(currentAssistantBubble);
          Store.appendToLastAssistant(chat.id, '\n\n[ошибка: ' + (err.message || err) + ']');
          if (currentTurn) {
            var active = lastActiveEvent();
            if (active) {
              active.state = 'error';
              active.errorText = err.message || String(err);
              if (currentTurn.persisted) {
                Store.updateLastEventInLastTurn(chat.id, {
                  state: 'error', errorText: active.errorText
                });
              }
            }
            finalizeTurn();
          }
        },
        onExit: function () {
          setSending(false);
          if (currentAssistantBubble) {
            var t = currentAssistantBubble.querySelector('.bubble.asst');
            if (t && !t.textContent.trim()) {
              try { currentAssistantBubble.remove(); } catch (e) {}
            }
          }
          currentAssistantBubble = null;
          currentTurn = null;
          els.input.focus();
        }
      });
    } catch (e) {
      addAssistantBubble('[ошибка спавна: ' + (e.message || e) + ']').classList.add('bubble--error');
      setSending(false);
      currentAssistantBubble = null;
      currentTurn = null;
    }
  }

  // ── Bubbles ────────────────────────────────────────────
  function addUserBubble(text) {
    var row = document.createElement('div');
    row.className = 'msg-row user';
    var b = document.createElement('div');
    b.className = 'bubble user';
    b.textContent = text;
    row.appendChild(b);
    els.messages.appendChild(row);
    scrollToBottom();
    return row;
  }

  function addAssistantBubble(text) {
    var row = document.createElement('div');
    row.className = 'msg-row asst';
    var ic = document.createElement('div');
    ic.className = 'asst-ic';
    ic.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 L14.4 8.9 L21.5 8.9 L15.7 13.2 L17.9 20.1 L12 15.9 L6.1 20.1 L8.3 13.2 L2.5 8.9 L9.6 8.9 Z"/></svg>';
    var b = document.createElement('div');
    b.className = 'bubble asst';
    // Raw markdown source kept on the node so deltas can append and re-render
    // the full string (innerHTML wipes the source).
    b.dataset.raw = text || '';
    b.innerHTML = text ? Markdown.render(text) : '';
    row.appendChild(ic);
    row.appendChild(b);
    els.messages.appendChild(row);
    scrollToBottom();
    return row;
  }

  function appendToBubble(row, text) {
    if (!row) return;
    var t = row.querySelector('.bubble');
    if (t) {
      t.dataset.raw = (t.dataset.raw || '') + text;
      t.innerHTML = Markdown.render(t.dataset.raw);
      scrollToBottom();
    }
  }

  function markBubbleError(row) {
    var t = row && row.querySelector('.bubble');
    if (t) t.classList.add('error');
  }

  // ── Status line (turn-based: header + collapsible event chain) ──────────
  // One row per assistant turn. While running it shows the active tool in
  // the header. After the turn finalizes, the header summarises the request
  // outcome ("Запрос выполнен успешно" / "Не удалось выполнить запрос"),
  // appending a "| ● N" error pill if any tool failed. Clicking expands the
  // body to show every event.
  //
  // Public state: currentTurn = { el, headerEl, bodyEl, events, persisted }.
  // Events: { toolName, args, state: 'active'|'done'|'error',
  //           activeLabel, doneLabel, errorText? }.

  function createTurn(initialText) {
    var el = document.createElement('div');
    el.className = 'status-line live';

    var head = document.createElement('div');
    head.className = 'status-line__head';

    var marker = document.createElement('span');
    marker.className = 'status-marker live';
    if (Waiting) {
      Waiting.attachTo(marker);
      Waiting.setState('thinking');
    }

    var txt = document.createElement('span');
    txt.className = 'status-text';
    txt.textContent = initialText || 'Думаю…';

    var chev = document.createElement('span');
    chev.className = 'status-chevron';
    chev.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
        '<polyline points="6 9 12 15 18 9"/>' +
      '</svg>';

    head.appendChild(marker);
    head.appendChild(txt);
    head.appendChild(chev);

    var body = document.createElement('div');
    body.className = 'status-line__body';

    el.appendChild(head);
    el.appendChild(body);
    head.addEventListener('click', function () {
      if (el.classList.contains('has-events')) el.classList.toggle('expanded');
    });

    els.messages.appendChild(el);
    scrollToBottom();
    return {
      el: el, headerEl: head, bodyEl: body, markerEl: marker, textEl: txt,
      events: [], persisted: false
    };
  }

  function lastActiveEvent() {
    if (!currentTurn) return null;
    var evs = currentTurn.events;
    for (var i = evs.length - 1; i >= 0; i--) {
      if (evs[i].state === 'active') return evs[i];
    }
    return null;
  }

  // Header is updated only by callers (setHeaderLive / setHeaderFinal). Body
  // is re-rendered on every event change to reflect the full chain.
  function setHeaderLive(label) {
    if (!currentTurn) return;
    currentTurn.markerEl.className = 'status-marker live';
    currentTurn.textEl.innerHTML = '';
    currentTurn.textEl.textContent = label || 'Думаю…';
  }

  // Final header is a request-level outcome, not per-tool.
  //   - User-cancelled   → "Запрос был остановлен"          + stop icon
  //   - All success      → "Запрос выполнен успешно"        + green check
  //   - All errors       → "Не удалось выполнить запрос"    + red cross
  //   - Mixed (any ok)   → "Запрос выполнен успешно"        + green check
  // Cancellation takes precedence over error/success — once the user clicks
  // Stop, errors mid-chain become irrelevant context. When any *errors*
  // (not cancellations) remain, an "| ● N" pill is appended on the right.
  function setHeaderFinal(turn) {
    turn = turn || currentTurn;
    if (!turn) return;
    var evs = turn.events;
    var nDone = 0, nError = 0, nCancelled = 0;
    for (var i = 0; i < evs.length; i++) {
      if      (evs[i].state === 'done')      nDone++;
      else if (evs[i].state === 'error')     nError++;
      else if (evs[i].state === 'cancelled') nCancelled++;
    }
    var head   = turn.headerEl;
    var marker = turn.markerEl;
    var text   = turn.textEl;

    marker.className = 'status-marker';
    marker.innerHTML = '';
    text.innerHTML = '';
    var prior = head.querySelector('.status-error-count');
    if (prior) prior.remove();

    if (nDone === 0 && nError === 0 && nCancelled === 0) {
      marker.classList.add('done');
      text.textContent = 'Готово';
      return;
    }

    if (nCancelled > 0) {
      marker.classList.add('icon', 'cancelled');
      marker.innerHTML = STOP_SVG;
      text.textContent = 'Запрос был остановлен';
      return; // no error pill — cancellation is the dominant story
    }

    var totalFail = (nDone === 0 && nError > 0);
    if (totalFail) {
      marker.classList.add('icon', 'error');
      marker.innerHTML = CROSS_SVG;
      text.textContent = 'Не удалось выполнить запрос';
    } else {
      marker.classList.add('icon', 'done');
      marker.innerHTML = CHECK_SVG;
      text.textContent = 'Запрос выполнен успешно';
    }

    if (nError > 0) {
      var pill = document.createElement('span');
      pill.className = 'status-error-count';
      var sep = document.createElement('span');
      sep.className = 'status-error-count__sep';
      sep.textContent = '|';
      var dot = document.createElement('span');
      dot.className = 'status-marker error';
      var num = document.createElement('span');
      num.className = 'status-error-count__num';
      num.textContent = String(nError);
      pill.appendChild(sep);
      pill.appendChild(dot);
      pill.appendChild(num);
      var chev = head.querySelector('.status-chevron');
      if (chev) head.insertBefore(pill, chev);
      else      head.appendChild(pill);
    }
  }

  function renderBody() {
    if (!currentTurn) return;
    var evs = currentTurn.events;
    var body = currentTurn.bodyEl;
    body.innerHTML = '';
    for (var k = 0; k < evs.length; k++) {
      body.appendChild(renderEventRow(evs[k], evs));
    }
    updateChevronVisibility();
    scrollToBottom();
  }

  function renderEventRow(ev, allEvents) {
    var row = document.createElement('div');
    row.className = 'status-event ' + ev.state;

    var d = document.createElement('span');
    var dotKind = ev.state === 'error'     ? 'error'
                : ev.state === 'done'      ? 'done'
                : ev.state === 'cancelled' ? 'cancelled'
                : 'active';
    d.className = 'status-marker ' + dotKind;
    row.appendChild(d);

    var lbl = document.createElement('div');
    lbl.className = 'status-event__label';

    if (ev.state === 'error') {
      var line = document.createElement('div');
      line.className = 'status-event__line';
      line.textContent = 'Ошибка';
      lbl.appendChild(line);
      if (ev.errorText) {
        var details = document.createElement('div');
        details.className = 'status-event__details';
        details.textContent = ev.errorText;
        lbl.appendChild(details);
      }
    } else if (ev.state === 'cancelled') {
      lbl.textContent = 'Процесс прерван';
    } else {
      var base = (ev.state === 'done') ? ev.doneLabel : ev.activeLabel;
      // If this tool fires more than once in the turn, decorate every row
      // in the group with its 1-based index so the chain reads as
      // "Создаю солид 1", "Создаю солид 2", ...
      var totalSame = countSameTool(allEvents || [], ev.toolName);
      if (totalSame > 1 && ev.indexInGroup) {
        base = decorateLabelWithIndex(base, ev.indexInGroup);
      }
      lbl.textContent = base;
    }

    row.appendChild(lbl);
    return row;
  }

  // Chevron shows whenever any tool fired in this turn — the header always
  // says a generic "Запрос выполнен успешно" / etc., so even a single tool
  // benefits from being expandable to see what specifically happened.
  function updateChevronVisibility() {
    if (!currentTurn) return;
    var evs = currentTurn.events;
    if (evs.length >= 1) {
      currentTurn.el.classList.add('has-events');
    } else {
      currentTurn.el.classList.remove('has-events');
      currentTurn.el.classList.remove('expanded');
    }
  }

  function finalizeTurn() {
    if (!currentTurn) return;
    var thisTurn = currentTurn;
    thisTurn.el.classList.remove('live');
    thisTurn.el.classList.add('finalized');
    renderBody();
    // Marker swap (Lottie → final SVG icon) waits for the current state's
    // _exit segment to finish playing — visually graceful close. If no
    // animation is running, closeGracefully fires the cb synchronously.
    if (Waiting) {
      Waiting.closeGracefully(function () {
        Waiting.detach();
        setHeaderFinal(thisTurn);
      });
    } else {
      setHeaderFinal(thisTurn);
    }
  }

  function extractToolResultText(content) {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(function (b) {
        if (typeof b === 'string') return b;
        if (b && b.type === 'text') return b.text || '';
        return JSON.stringify(b);
      }).join('\n');
    }
    return JSON.stringify(content);
  }

  // ── Re-render messages from the store ─────────────────
  function rerenderFromStore() {
    if (!els.messages) return;
    els.messages.innerHTML = '';
    var chat = Store.getActive();
    if (!chat || chat.messages.length === 0) {
      renderEmptyState();
      return;
    }

    chat.messages.forEach(function (m) {
      if (m.role === 'user') {
        addUserBubble(m.text || '');
      } else if (m.role === 'asst') {
        var row = addAssistantBubble(m.text || '');
        if (m.error) markBubbleError(row);
      } else if (m.role === 'interrupt') {
        addInterruptRow();
      } else if (m.role === 'turn') {
        var saved = currentTurn;
        currentTurn = createTurn('');
        currentTurn.persisted = true;
        currentTurn.events = (m.events || []).map(function (ev) {
          return {
            toolName:     ev.toolName,
            args:         ev.args,
            state:        ev.state || 'done',
            activeLabel:  ev.activeLabel || '',
            doneLabel:    ev.doneLabel   || ev.activeLabel || '',
            errorText:    ev.errorText   || null,
            indexInGroup: ev.indexInGroup || 0
          };
        });
        finalizeTurn();
        currentTurn = saved;
      } else if (m.role === 'status') {
        // Legacy single-row status format from older chat history.
        var saved2 = currentTurn;
        currentTurn = createTurn(m.label || '');
        currentTurn.persisted = true;
        if (m.state === 'done' || m.state === 'error') {
          currentTurn.events = [{
            toolName: 'legacy',
            args: null,
            state: m.state,
            activeLabel: m.label || '',
            doneLabel:   m.label || (m.state === 'done' ? 'Готово' : 'Ошибка'),
            errorText:   m.errorDetails || null
          }];
          finalizeTurn();
        }
        currentTurn = saved2;
      }
    });
    scrollToBottom();
  }

  // ── Empty state ───────────────────────────────────────
  function renderEmptyState() {
    if (!els.messages) return;
    if (els.messages.querySelector('.empty')) return;
    var html =
      '<div class="empty">' +
        '<div class="empty-ic">' +
          '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
          '</svg>' +
        '</div>' +
        '<h2 class="empty-h">Добро пожаловать</h2>' +
        '<p class="empty-sub">Спросите что-нибудь о вашем проекте</p>' +
        '<div class="chips">' +
          '<button class="chip" data-prompt="Создай красный солид «TEST»">Создай красный солид «TEST»</button>' +
          '<button class="chip" data-prompt="Расскажи что в моём проекте">Расскажи что в моём проекте</button>' +
          '<button class="chip" data-prompt="Применить wiggle на позицию активного слоя">Применить wiggle на позицию активного слоя</button>' +
        '</div>' +
      '</div>';
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    var emptyEl = wrap.firstChild;
    els.messages.appendChild(emptyEl);

    emptyEl.querySelectorAll('.chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        els.input.textContent = chip.dataset.prompt;
        els.input.dispatchEvent(new Event('input'));
        els.input.focus();
        // Place caret at end of inserted text.
        var range = document.createRange();
        range.selectNodeContents(els.input);
        range.collapse(false);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      });
    });
  }

  function clearEmptyState() {
    if (!els.messages) return;
    var empty = els.messages.querySelector('.empty');
    if (empty) empty.remove();
  }

  function scrollToBottom() {
    if (els.messages) els.messages.scrollTop = els.messages.scrollHeight;
  }

  // ── Public API ────────────────────────────────────────
  function startNewChat() {
    if (sending) Cli.abort();
    Store.createChat();
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    rerenderFromStore();
    if (els.input) els.input.focus();
  }

  function switchChat(id) {
    if (sending) Cli.abort();
    Store.setActive(id);
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    rerenderFromStore();
    if (els.input) els.input.focus();
  }

  function deleteChat(id) {
    var target = Store.getChat(id);
    var label = (target && target.title) ? '«' + target.title + '»' : 'этот чат';
    if (!window.confirm('Удалить ' + label + '?')) return;
    if (sending) Cli.abort();
    var wasActive = (Store.getActive() && Store.getActive().id === id);
    Store.deleteChat(id);
    if (wasActive) {
      Store.createChat();
      setSending(false);
      currentAssistantBubble = null;
      currentTurn = null;
      rerenderFromStore();
    }
  }

  function clearCurrentChat() {
    var chat = Store.getActive();
    if (!chat) return;
    if (!window.confirm('Очистить текущий чат? Все сообщения будут удалены.')) return;
    if (sending) Cli.abort();
    Store.clearMessages(chat.id);
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    rerenderFromStore();
  }

  function focusInput() {
    setTimeout(function () { if (els.input) els.input.focus(); }, 50);
  }

  function setMcpConfigPath(p) { mcpConfigPath = p; }

  global.AEAgentChat = {
    init: init,
    focusInput: focusInput,
    setMcpConfigPath: setMcpConfigPath,
    startNewChat: startNewChat,
    switchChat: switchChat,
    deleteChat: deleteChat,
    clearCurrentChat: clearCurrentChat,
    // Back-compat shim used by main.js logout flow.
    resetChat: function () { startNewChat(); }
  };
})(window);

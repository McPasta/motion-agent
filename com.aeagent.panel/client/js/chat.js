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
  var currentPendingAsk = null;
  var askAwayTimer = null;
  var ASK_AWAY_TIMEOUT_MS = 5 * 60 * 1000;
  var sending = false;
  // Chat the active CLI was spawned for. Used to decide whether a chat-mgmt
  // action (switch/delete/etc) needs to kill the CLI or can let it run.
  var processingChatId = null;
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
      attachBtn:   els.attachBtn,
      slashBtn:    els.slashBtn,
      visionBtn:   els.visionBtn,
      visionTip:   els.visionTip,
      fileInput:   els.fileInput,
      attachments: els.attachments,
      dropOverlay: els.dropOverlay,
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

    // Lock overlay: clicking the CTA jumps to the chat that's currently being
    // processed by the CLI. Only one CLI turn runs at a time, so this is the
    // only way to interact while another chat is busy.
    var goBtn = document.getElementById('chatLockGoActive');
    if (goBtn) {
      goBtn.addEventListener('click', function () {
        if (processingChatId) switchChat(processingChatId);
      });
    }

    // Subscribe to ask-bus. Each Bus.emit corresponds to ONE ae_ask_user call
    // from Claude carrying an array of 1-3 typed questions. The ask belongs
    // to the chat whose CLI turn produced it — never to whatever chat the
    // user is looking at right now (they may be browsing another chat behind
    // the lock overlay).
    if (global.AEAgentAskBus) {
      global.AEAgentAskBus.on(function (payload) {
        if (!processingChatId) return;
        var msg = {
          role: 'ask',
          askId: payload.id,
          questions: (payload.questions || []).map(function (q) {
            return {
              type: q.type || 'single',
              question: q.question || '',
              options: q.options || []
            };
          }),
          answer: null
        };
        Store.addMessage(processingChatId, msg);
        renderAskBlock(msg, processingChatId);
      });

      // On active-chat change: hide ask rows belonging to other chats, show
      // ones for the new chat. If user navigated AWAY from a chat with a
      // pending ask — start a 5-min timer; if they don't return by then,
      // force-close the ask.
      var lastActiveId = null;
      Store.subscribe(function () {
        var act = Store.getActive();
        var newId = act ? act.id : null;
        if (newId === lastActiveId) return;
        lastActiveId = newId;
        updateLockOverlay();
        syncComposerForActiveChat();
        // Any DOM tagged via markChatScoped() — show only the ones for this
        // chat. New chat-scoped UIs (future ask blocks, file previews, etc.)
        // automatically participate without modifying this handler.
        var scoped = document.querySelectorAll('.chat-scoped[data-chat-id]');
        for (var i = 0; i < scoped.length; i++) {
          scoped[i].style.display = (scoped[i].dataset.chatId === newId) ? '' : 'none';
        }
        if (currentPendingAsk) {
          if (currentPendingAsk.chatId === newId) {
            if (askAwayTimer) { clearTimeout(askAwayTimer); askAwayTimer = null; }
          } else {
            if (askAwayTimer) clearTimeout(askAwayTimer);
            askAwayTimer = setTimeout(function () {
              askAwayTimer = null;
              if (currentPendingAsk) currentPendingAsk.forceClose();
            }, ASK_AWAY_TIMEOUT_MS);
          }
        }
      });
    }

    // Cancel any orphan active events from a previous session (panel/AE
    // closed mid-turn, ae_ask_user left unanswered) before any rendering.
    if (Store.cleanupActiveOnBoot) Store.cleanupActiveOnBoot();

    // Always start a fresh chat on panel open / AE restart. Previous chats
    // stay accessible from the sidebar; user opens them explicitly.
    Store.createChat();
    rerenderFromStore();
  }

  function onKeyDown(e) {
    // When the @-mention picker is open it owns navigation keys (arrows /
    // Enter / Esc). Let it consume them before our Enter→send fires.
    if (Composer.isMentionOpen && Composer.isMentionOpen()) {
      if (Composer.handleMentionKey(e)) {
        e.preventDefault();
        return;
      }
    }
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
    // If a pending ae_ask_user is showing, remove its row + resolve Bus —
    // stop = "abandon, do not answer". Same effect as the X close button.
    if (currentPendingAsk && currentPendingAsk.removeFromUI) {
      currentPendingAsk.removeFromUI();
    }
    // Always write back to the chat that was actually being processed —
    // not the one the user happens to be looking at right now.
    var targetChatId = processingChatId || (Store.getActive() && Store.getActive().id);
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
          if (currentTurn.persisted && targetChatId) {
            Store.updateLastEventInLastTurn(targetChatId, {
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
          if (currentTurn.persisted && targetChatId) {
            Store.addEventToLastTurn(targetChatId, cancelEv);
          }
        }
        finalizeTurn();
      }
    }
    // Subtle gray "Процесс прерван" line — persisted to the processing chat,
    // and shown in DOM only if the user is currently viewing that chat.
    if (targetChatId) Store.addMessage(targetChatId, { role: 'interrupt' });
    var nowActive = Store.getActive();
    if (nowActive && nowActive.id === targetChatId) addInterruptRow();
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    els.input.focus();
  }

  // Subtle gray system-info line — VS Code Claude-extension style. Used for
  // both "Процесс прерван" (stop) and "Все вопросы были завершены" (ask
  // timeout). Persisted to chat history via role: 'interrupt' + text.
  function addInterruptRow(text) {
    if (!els.messages) return;
    var row = document.createElement('div');
    row.className = 'chat-interrupt';
    row.textContent = text || 'Процесс прерван';
    els.messages.appendChild(row);
    scrollToBottom();
  }

  function setSending(v) {
    sending = v;
    syncComposerForActiveChat();
    updateLockOverlay();
  }

  // True when the user is currently looking at the chat the CLI is processing.
  // Module state (sending, currentTurn, currentAssistantBubble) lives on a
  // single panel, but only matters when the user's view matches.
  function isViewingProcessingChat() {
    var act = Store.getActive();
    return !!(act && processingChatId && act.id === processingChatId);
  }

  // Composer streaming visuals (stop-icon, is-streaming, read-only input) only
  // apply when the user is in the processing chat. In any other chat the
  // composer behaves like idle — it doesn't belong to that turn.
  function syncComposerForActiveChat() {
    var inProc = isViewingProcessingChat() && sending;
    if (els.input) els.input.contentEditable = inProc ? 'false' : 'true';
    Composer.setSending(inProc);
    var composerEl = els.input && els.input.closest('.composer');
    if (composerEl) composerEl.classList.toggle('is-streaming', inProc);
  }

  // Mark a DOM element as belonging to one specific chat. The Store.subscribe
  // handler hides/shows every '.chat-scoped[data-chat-id]' on chat switch —
  // so any future pinned UI (file previews, attachments, etc.) just calls
  // this once and gets the correct visibility for free.
  function markChatScoped(el, chatId) {
    if (!el || !chatId) return;
    el.classList.add('chat-scoped');
    el.dataset.chatId = chatId;
    var act = Store.getActive();
    if (!act || act.id !== chatId) el.style.display = 'none';
  }

  // Open turn = last 'turn' message after the most recent user message.
  // Returns its events array, or [] if there's no open turn.
  function getOpenTurnEvents(chatId) {
    var c = Store.getChat(chatId);
    if (!c) return [];
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') return c.messages[i].events || [];
      if (c.messages[i].role === 'user') return [];
    }
    return [];
  }

  // Show the lock overlay in any chat that isn't currently being processed.
  // Hidden when nothing is running OR the user is in the processing chat.
  function updateLockOverlay() {
    var overlay = document.getElementById('chatLockOverlay');
    if (!overlay) return;
    var act = Store.getActive();
    var locked = sending && processingChatId && act && act.id !== processingChatId;
    overlay.hidden = !locked;
  }

  function send() {
    // Two flavors of the user's input:
    //   displayText   — what the user sees, with @-mention chips kept as
    //                   their visible "@Comp::Layer" label. Stored in chat
    //                   history and shown in the user bubble.
    //   structuredText — chips expanded into full reference strings carrying
    //                    compIndex / layerIndex / layerId / propertyPath. Sent
    //                    to Claude so it can call mutation tools immediately
    //                    without first calling ae_get_comp_info etc.
    var displayText    = (typeof Composer.getDisplayText    === 'function')
      ? Composer.getDisplayText().trim()
      : (els.input.innerText || '').trim();
    var structuredText = (typeof Composer.getStructuredText === 'function')
      ? Composer.getStructuredText().trim()
      : displayText;
    // Read BEFORE Composer.clearText() — chips are gone from the DOM after.
    var hasMentions = (typeof Composer.hasMentions === 'function')
      ? Composer.hasMentions() : false;

    var pendingAttachments = (typeof Composer.getAttachments === 'function')
      ? Composer.getAttachments() : [];
    // Empty send (no text AND no attachments) is a no-op.
    if (!displayText && pendingAttachments.length === 0) return;

    var chat = Store.getActive();
    if (!chat) {
      chat = Store.createChat();
    }

    clearEmptyState();
    // Per-message id, also used as the folder name on disk:
    //   <PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/<filename>
    var msgId = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

    // Async dance: copy attachments to disk first, THEN store the message
    // with their disk paths, THEN spawn the CLI. Keeps a single render path
    // (always reads from disk) — no transient/persisted swap needed.
    var persistPromise = pendingAttachments.length > 0 && global.AEAgentAttachments
      ? global.AEAgentAttachments.persist(chat.id, msgId, pendingAttachments)
      : Promise.resolve([]);

    persistPromise.then(function (metaArr) {
      var userMsg = { id: msgId, role: 'user', text: displayText };
      if (metaArr && metaArr.length) userMsg.attachments = metaArr;
      Store.addMessage(chat.id, userMsg);
      addUserBubble(displayText, metaArr);
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      _continueSend(chat, structuredText, pendingAttachments, hasMentions);
    }).catch(function (e) {
      console.warn('[chat] attachments persist failed:', e && e.message);
      // Continue anyway — message goes through without persisted thumbnails.
      Store.addMessage(chat.id, { id: msgId, role: 'user', text: displayText });
      addUserBubble(displayText, []);
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      _continueSend(chat, structuredText, pendingAttachments, hasMentions);
    });
  }

  function _continueSend(chat, text, pendingAttachments, hasMentions) {
    processingChatId = chat.id;
    setSending(true);

    currentAssistantBubble = null;
    currentTurn = null;
    pendingTools = {};
    userAborted = false;

    // Show an immediate "Думаю…" indicator so the user sees the panel is
    // working. Persist the (empty) turn into store right away so that
    // switching chats and coming back can rebuild a live turn from history.
    // Empty turns (pure-text responses) get pruned in onResult/onExit.
    currentTurn = createTurn('Думаю…');
    Store.startTurn(chat.id, null);
    currentTurn.persisted = true;

    var opts = {
      userText:      text,
      attachments:   pendingAttachments,
      mcpConfigPath: mcpConfigPath,
      model:         Composer.getModelId(),
      effort:        Composer.getEffort(),
      sessionId:     chat.sessionId,
      hasMentions:   !!hasMentions
    };

    try {
      Cli.runTurn(opts, {
        onSessionId: function (sid) {
          Store.setSessionId(chat.id, sid);
        },
        onText: function (delta) {
          // Store: appendToLastAssistant creates a fresh asst row when the
          // last persisted msg isn't 'asst' — no manual addMessage needed.
          Store.appendToLastAssistant(chat.id, delta);
          // DOM only when the user is actually viewing this chat.
          if (!isViewingProcessingChat()) return;
          if (Waiting) Waiting.setState('thinking');
          if (!currentAssistantBubble) {
            currentAssistantBubble = addAssistantBubble('');
          }
          appendToBubble(currentAssistantBubble, delta);
        },
        onToolUse: function (tool) {
          pendingTools[tool.id] = { name: tool.name, args: tool.input };
          var activeLabel = Labels.active(tool.name, tool.input);
          var doneLabel   = Labels.done(tool.name, tool.input);

          // Compute indexInGroup from store events so it stays correct even
          // when the user is in another chat and currentTurn is null.
          var storeEvents = getOpenTurnEvents(chat.id);
          var hasActivePrev = storeEvents.length > 0 &&
                              storeEvents[storeEvents.length - 1].state === 'active';
          if (hasActivePrev) {
            Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
          }
          var same = 0;
          for (var i = 0; i < storeEvents.length; i++) {
            if (storeEvents[i].toolName === tool.name) same++;
          }
          var indexInGroup = same + 1;

          var ev = {
            toolName: tool.name,
            args: tool.input,
            state: 'active',
            activeLabel: activeLabel,
            doneLabel: doneLabel,
            errorText: null,
            indexInGroup: indexInGroup
          };
          Store.addEventToLastTurn(chat.id, ev);

          // DOM/Lottie/header only when viewing.
          if (!isViewingProcessingChat()) return;
          if (Waiting) {
            // tool.name comes prefixed (mcp__aebridge__ae_…) — strip it before
            // looking up the catalog entry, otherwise waitingState falls back
            // to 'working' even for asking/vision tools.
            var lookupKey = (Labels && Labels.stripPrefix) ? Labels.stripPrefix(tool.name) : tool.name;
            var meta = global.AEAgentToolsByName && global.AEAgentToolsByName[lookupKey];
            Waiting.setState((meta && meta.waitingState) || 'working');
          }
          if (currentTurn) {
            var prev = lastActiveEvent();
            if (prev) prev.state = 'done';
            currentTurn.events.push(ev);
            var headerText = (indexInGroup > 1)
              ? decorateLabelWithIndex(activeLabel, indexInGroup)
              : activeLabel;
            setHeaderLive(headerText);
            renderBody();
          }
        },
        onToolResult: function (res) {
          var pt = pendingTools[res.tool_use_id];
          if (pt && pt.name && pt.name.indexOf('ae_ask_user') >= 0 && currentPendingAsk) {
            try { currentPendingAsk.forceClose(); } catch (e) {}
          }
          // Store: update last active event regardless of view.
          var storeEvents = getOpenTurnEvents(chat.id);
          var hasActive = storeEvents.length > 0 &&
                          storeEvents[storeEvents.length - 1].state === 'active';
          if (!hasActive) return;
          var errText = res.is_error ? (extractToolResultText(res.content) || 'Ошибка') : null;
          Store.updateLastEventInLastTurn(chat.id, res.is_error
            ? { state: 'error', errorText: errText }
            : { state: 'done' });
          // DOM only when viewing.
          if (!isViewingProcessingChat() || !currentTurn) return;
          if (res.is_error && Waiting) Waiting.setState('recovering');
          var active = lastActiveEvent();
          if (active) {
            active.state = res.is_error ? 'error' : 'done';
            active.errorText = errText;
          }
          renderBody();
        },
        onAssistantDone: function () {},
        onResult: function (evt) {
          // Token accounting — aggregate-per-turn from CLI's `result` event.
          // Stored on the chat object; surfaces in the plus-menu "Контекст" row.
          if (evt && evt.usage) Store.addUsage(chat.id, evt.usage);

          // Store: mark any still-active event done; drop the empty turn
          // (pure-text response). All of this runs regardless of view.
          var storeEvents = getOpenTurnEvents(chat.id);
          var hasActive = storeEvents.length > 0 &&
                          storeEvents[storeEvents.length - 1].state === 'active';
          if (hasActive) {
            Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
          }
          var emptyTurn = storeEvents.length === 0;
          if (emptyTurn) Store.removeLastTurn(chat.id);

          // DOM finalization only when viewing.
          var viewing = isViewingProcessingChat();
          if (currentTurn && viewing) {
            // Mirror the store state into in-memory currentTurn.events.
            var act = lastActiveEvent();
            if (act) act.state = 'done';
            if (currentTurn.events.length === 0) {
              if (Waiting) { Waiting.detach(); Waiting.reset(); }
              try { currentTurn.el.remove(); } catch (e) {}
              currentTurn = null;
            } else {
              finalizeTurn();
            }
          } else if (currentTurn && !viewing) {
            // Drop the orphan DOM ref — its parent was wiped on chat switch.
            currentTurn = null;
          }

          if (evt && evt.is_error) {
            // CLI-level error — surface as a single-event turn.
            var errEv = {
              toolName: 'cli',
              args: null,
              state: 'error',
              activeLabel: 'Ошибка',
              doneLabel: 'Ошибка',
              errorText: 'Ошибка: ' + (evt.result || 'unknown')
            };
            // Append into store (open turn was just removed if empty — start a fresh one).
            if (emptyTurn) {
              Store.startTurn(chat.id, errEv);
            } else {
              Store.addEventToLastTurn(chat.id, errEv);
            }
            if (viewing) {
              if (!currentTurn) {
                currentTurn = createTurn('Ошибка');
                currentTurn.persisted = true;
              }
              currentTurn.events.push(errEv);
              finalizeTurn();
            }
          }
        },
        onError: function (err) {
          // Swallow the CLI's exit-code-null error that fires when stop()
          // killed the process — stop() already handled the user-facing
          // bookkeeping (turn marked as cancelled, "Процесс прерван" appended).
          if (userAborted) return;
          var msg = '\n\n[ошибка: ' + (err.message || err) + ']';
          // Store always: append asst error text + mark active event errored.
          Store.appendToLastAssistant(chat.id, msg);
          // Tag the asst message as errored (Store has no setter — patch in place).
          var c = Store.getChat(chat.id);
          if (c) {
            var last = c.messages[c.messages.length - 1];
            if (last && last.role === 'asst') last.error = true;
          }
          var storeEvents = getOpenTurnEvents(chat.id);
          var hasActive = storeEvents.length > 0 &&
                          storeEvents[storeEvents.length - 1].state === 'active';
          if (hasActive) {
            Store.updateLastEventInLastTurn(chat.id, {
              state: 'error', errorText: err.message || String(err)
            });
          }
          // DOM only when viewing.
          if (!isViewingProcessingChat()) return;
          if (!currentAssistantBubble) {
            currentAssistantBubble = addAssistantBubble('');
          }
          appendToBubble(currentAssistantBubble, msg);
          markBubbleError(currentAssistantBubble);
          if (currentTurn) {
            var active = lastActiveEvent();
            if (active) {
              active.state = 'error';
              active.errorText = err.message || String(err);
            }
            finalizeTurn();
          }
        },
        onExit: function () {
          processingChatId = null;
          setSending(false);
          // Drop a stranded empty bubble if Claude exited mid-stream with no text.
          if (currentAssistantBubble) {
            var t = currentAssistantBubble.querySelector('.bubble.asst');
            if (t && !t.textContent.trim()) {
              try { currentAssistantBubble.remove(); } catch (e) {}
            }
          }
          currentAssistantBubble = null;
          currentTurn = null;
          if (els.input && document.activeElement !== els.input) els.input.focus();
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
  function addUserBubble(text, attachments) {
    var row = document.createElement('div');
    row.className = 'msg-row user';
    var b = document.createElement('div');
    b.className = 'bubble user';
    // Attachments first (top of bubble), then text below.
    if (attachments && attachments.length) {
      b.appendChild(renderAttachments(attachments));
    }
    if (text) {
      // Text lives in its own div so we can clamp it to 6 lines + add
      // a "show more" button without affecting the attachments above.
      var txt = document.createElement('div');
      txt.className = 'bubble__text';
      txt.textContent = text;
      b.appendChild(txt);
    }
    row.appendChild(b);
    els.messages.appendChild(row);
    // Defer height-check to next frame — DOM needs to flush before scrollHeight
    // is correct.
    requestAnimationFrame(function () { maybeCollapseBubble(b); });
    scrollToBottom();
    return row;
  }

  // If the text inside a user bubble exceeds 6 lines, clamp it and append a
  // hover-visible button. Click toggles between collapsed/expanded state:
  //   collapsed → "Показать все", positioned over the gradient at bottom-right
  //   expanded  → "Скрыть все",  positioned below the full text (no overlap)
  function maybeCollapseBubble(bubble) {
    var txt = bubble.querySelector('.bubble__text');
    if (!txt) return;
    var cs = window.getComputedStyle(txt);
    var lh = parseFloat(cs.lineHeight);
    if (!lh || isNaN(lh)) return;
    var limit = Math.ceil(lh * 6);
    if (txt.scrollHeight <= limit + 2) return; // fits — no clamp needed
    bubble.classList.add('collapsed');
    txt.style.maxHeight = limit + 'px';
    var more = document.createElement('button');
    more.type = 'button';
    more.className = 'bubble__more';
    more.textContent = 'Показать все';
    more.addEventListener('click', function () {
      if (bubble.classList.contains('collapsed')) {
        bubble.classList.remove('collapsed');
        bubble.classList.add('expanded');
        txt.style.maxHeight = '';
        more.textContent = 'Скрыть все';
      } else {
        bubble.classList.remove('expanded');
        bubble.classList.add('collapsed');
        txt.style.maxHeight = limit + 'px';
        more.textContent = 'Показать все';
      }
    });
    bubble.appendChild(more);
  }

  // Build a DOM node displaying the attachments under a user bubble.
  // Same chip-style layout for all kinds (thumb / icon + name + meta). Single
  // click opens the preview (image lightbox, text viewer, PDF in system).
  function renderAttachments(attachments) {
    var wrap = document.createElement('div');
    wrap.className = 'bubble-attachments';
    attachments.forEach(function (att) {
      var tile = document.createElement('div');
      tile.className = 'att-tile ' + att.kind;
      tile.title = att.name;

      var thumb = document.createElement('div');
      thumb.className = 'att-tile__thumb';
      if (att.kind === 'image' && (att.thumb || att.path)) {
        thumb.style.backgroundImage = 'url(' +
          (att.thumb || ('file:///' + String(att.path || '').replace(/\\/g, '/'))) +
        ')';
      } else {
        thumb.textContent = att.kind === 'pdf' ? 'PDF' : 'TXT';
      }
      tile.appendChild(thumb);

      var nm = document.createElement('span');
      nm.className = 'att-tile__name';
      nm.textContent = att.name;
      tile.appendChild(nm);

      // Just the filename — no meta (size/dimensions) by user request.

      tile.addEventListener('click', function () { openAttachment(att); });
      wrap.appendChild(tile);
    });
    return wrap;
  }

  function openAttachment(att) {
    if (global.AEAgentAttachments) global.AEAgentAttachments.openPreview(att);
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

  // ── Ask block (диалог с юзером посреди задачи) ──────────────────────────
  // Lives in #askArea (pinned just above the composer, not in the message
  // scroll). On submit/close, the row is removed from DOM — replay from
  // store skips 'ask' messages, so they don't reappear.
  function renderAskBlock(msg, chatId) {
    var area = document.getElementById('askArea');
    if (!area) return null;
    var questions = msg.questions || [];
    if (!questions.length) return null;

    var askChatId = chatId || (Store.getActive() && Store.getActive().id) || null;

    var row = document.createElement('div');
    row.className = 'ask-block-row';
    markChatScoped(row, askChatId);
    area.appendChild(row);
    var isReadOnly = false;

    // Per-question option mapping: synthetic ids let us recover labels later.
    function mapOptions(opts) {
      var out = [];
      for (var i = 0; i < (opts || []).length; i++) {
        out.push({
          id: 'opt_' + i,
          label: opts[i].label,
          description: opts[i].description || '',
          recommended: !!opts[i].recommended,
          _origLabel: opts[i].label
        });
      }
      return out;
    }

    // Single askId for the whole batch — Bus.emit returned ONE Promise for
    // the whole tool call. submitAll resolves it with a combined text.
    var submitted = false;
    function submitAll(perQuestionTexts, isForced) {
      if (submitted || isReadOnly) return;
      submitted = true;
      var combined = perQuestionTexts.map(function (txt, idx) {
        var q = questions[idx];
        return 'Вопрос ' + (idx + 1) + ' (' + (q.type || 'single') + ') «' +
               (q.question || '') + '» → ' + txt;
      }).join('\n');
      if (askChatId) Store.updateAskAnswer(askChatId, msg.askId, combined);
      if (global.AEAgentAskBus) global.AEAgentAskBus.answer(msg.askId, combined);
      row.classList.add('is-submitted');
      setTimeout(function () { try { row.remove(); } catch (e) {} }, 180);
      if (isForced) {
        var notice = 'Все вопросы были завершены по истечению времени';
        if (askChatId) Store.addMessage(askChatId, { role: 'interrupt', text: notice });
        var nowActive = Store.getActive();
        if (nowActive && askChatId && nowActive.id === askChatId) {
          addInterruptRow(notice);
        }
      }
      if (currentPendingAsk && currentPendingAsk.askId === msg.askId) {
        currentPendingAsk = null;
        if (askAwayTimer) { clearTimeout(askAwayTimer); askAwayTimer = null; }
      }
    }
    // Drop the ask row from DOM + resolve Bus with [cancelled]. Used by
    // both X-close and stop()'s pending-ask cleanup. Does NOT abort the
    // turn — caller decides whether to do that.
    function removeAskFromUI() {
      if (submitted || isReadOnly) return;
      submitted = true;
      try { row.remove(); } catch (e) {}
      if (global.AEAgentAskBus) global.AEAgentAskBus.answer(msg.askId, '[cancelled]');
      if (currentPendingAsk && currentPendingAsk.askId === msg.askId) {
        currentPendingAsk = null;
        if (askAwayTimer) { clearTimeout(askAwayTimer); askAwayTimer = null; }
      }
    }

    currentPendingAsk = {
      askId: msg.askId,
      chatId: askChatId,
      forceClose: function () {
        submitAll(questions.map(function () { return '[нет ответа]'; }), true);
      },
      removeFromUI: removeAskFromUI
    };

    // Close (X) button: behave like the Stop button — abort the whole turn,
    // mark it cancelled, drop "Процесс прерван" into chat. Claude doesn't
    // continue. Different from submitAll, which would resolve Bus and let
    // Claude proceed with the answer.
    function closeAsk() {
      removeAskFromUI();
      stop();
    }
    function answerToText(a, mappedOpts) {
      if (!a) return '[пусто]';
      if (a.type === 'multi') {
        var parts = [];
        var ids = a.values || [];
        for (var k = 0; k < ids.length; k++) {
          for (var j = 0; j < mappedOpts.length; j++) {
            if (mappedOpts[j].id === ids[k]) { parts.push(mappedOpts[j]._origLabel); break; }
          }
        }
        if (a.other) parts.push('Другое: ' + a.other);
        return parts.length ? parts.join(' + ') : '[пусто]';
      }
      if (a.type === 'rank') {
        if (a.other) return 'Другое: ' + a.other;
        var ranked = [];
        var rids = a.values || [];
        for (var ri = 0; ri < rids.length; ri++) {
          for (var rj = 0; rj < mappedOpts.length; rj++) {
            if (mappedOpts[rj].id === rids[ri]) {
              ranked.push((ri + 1) + '. ' + mappedOpts[rj]._origLabel);
              break;
            }
          }
        }
        return ranked.length ? ranked.join('; ') : '[пусто]';
      }
      if (a.other) return 'Другое: ' + a.other;
      if (a.value) {
        for (var i = 0; i < mappedOpts.length; i++) {
          if (mappedOpts[i].id === a.value) return mappedOpts[i]._origLabel;
        }
      }
      return '[пусто]';
    }

    if (typeof window.AEAgentAskBlock === 'undefined') {
      row.textContent = '[ask-block module not loaded]';
      scrollToBottom();
      return row;
    }

    if (questions.length === 1) {
      // Single question: no tabs.
      var q = questions[0];
      var mapped = mapOptions(q.options);
      window.AEAgentAskBlock.render(row, {
        type: q.type || 'single',
        title: q.question || '',
        options: mapped,
        allowOther: true,
        // i18n: placeholder text — нужно будет менять под язык юзера.
        otherPlaceholder: 'Свой вариант',
        onSubmit: function (a) { submitAll([answerToText(a, mapped)]); },
        onSkip:   function ()  { submitAll(['[skipped]']); },
        onClose:  function ()  { closeAsk(); }
      });
    } else {
      // Multi-question batch: render with tabs. Each tab uses synthetic id
      // 'q_<idx>' so we can map answers back to questions in order.
      var mappedByTabId = {};
      var tabsCfg = questions.map(function (q, idx) {
        var m = mapOptions(q.options);
        var tabId = 'q_' + idx;
        mappedByTabId[tabId] = m;
        return {
          id: tabId,
          // i18n: tab label — нужно будет менять под язык юзера.
          label: 'Вопрос ' + (idx + 1),
          type: q.type || 'single',
          title: q.question || '',
          options: m
        };
      });
      window.AEAgentAskBlock.render(row, {
        tabs: tabsCfg,
        activeTab: tabsCfg[0].id,
        title: tabsCfg[0].title,
        allowOther: true,
        // i18n: placeholder text — нужно будет менять под язык юзера.
        otherPlaceholder: 'Свой вариант',
        onSubmit: function (a) {
          // Batch payload: a.answers is [{tabId, answer:{value,other,type}}].
          if (!a || a.type !== 'batch' || !a.answers) return;
          var byId = {};
          for (var i = 0; i < a.answers.length; i++) byId[a.answers[i].tabId] = a.answers[i].answer;
          var ordered = tabsCfg.map(function (t) {
            return answerToText(byId[t.id], mappedByTabId[t.id] || []);
          });
          submitAll(ordered);
        },
        onClose: function () { closeAsk(); }
      });
    }

    scrollToBottom();
    return row;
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

  // Build a status-line that's already final — used by rerenderFromStore
  // for historical turns. Skips Lottie entirely (no "Думаю…" flash, no
  // graceful exit), since these turns are frozen state, not live processes.
  function renderFinalizedTurn(events) {
    var el = document.createElement('div');
    el.className = 'status-line finalized';

    var head = document.createElement('div');
    head.className = 'status-line__head';

    var marker = document.createElement('span');
    marker.className = 'status-marker';

    var txt = document.createElement('span');
    txt.className = 'status-text';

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

    var turn = {
      el: el, headerEl: head, bodyEl: body, markerEl: marker, textEl: txt,
      events: (events || []).slice(),
      persisted: true
    };

    // renderBody / updateChevronVisibility read currentTurn — temporary swap.
    var saved = currentTurn;
    currentTurn = turn;
    renderBody();
    updateChevronVisibility();
    currentTurn = saved;
    setHeaderFinal(turn);

    return turn;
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
    // Reset orphan refs — their DOM was just wiped.
    currentTurn = null;
    currentAssistantBubble = null;

    var chat = Store.getActive();
    if (!chat || chat.messages.length === 0) {
      renderEmptyState();
      return;
    }

    // If we're entering the chat that the CLI is currently processing, the
    // last 'turn' message in the chain represents an OPEN turn — render it
    // as live (Lottie + setHeaderLive), not finalized. Compute its index
    // up-front so the forEach below can branch on it.
    var openTurnIdx = -1;
    if (sending && processingChatId === chat.id) {
      for (var i = chat.messages.length - 1; i >= 0; i--) {
        if (chat.messages[i].role === 'user') break;
        if (chat.messages[i].role === 'turn') { openTurnIdx = i; break; }
      }
    }

    chat.messages.forEach(function (m, idx) {
      if (m.role === 'user') {
        addUserBubble(m.text || '', m.attachments || []);
      } else if (m.role === 'asst') {
        var row = addAssistantBubble(m.text || '');
        if (m.error) markBubbleError(row);
      } else if (m.role === 'interrupt') {
        addInterruptRow(m.text);
      } else if (m.role === 'ask') {
        // Asks are transient UI surface (live above composer). They don't
        // get replayed into the scrolling history — the chat just continues
        // on whatever Claude did with the answer.
      } else if (m.role === 'turn') {
        var events = (m.events || []).map(function (ev) {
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
        if (idx === openTurnIdx) {
          rebuildLiveTurn(events);
        } else {
          renderFinalizedTurn(events);
        }
      } else if (m.role === 'status') {
        // Legacy single-row status format from older chat history.
        if (m.state === 'done' || m.state === 'error') {
          renderFinalizedTurn([{
            toolName: 'legacy',
            args: null,
            state: m.state,
            activeLabel: m.label || '',
            doneLabel:   m.label || (m.state === 'done' ? 'Готово' : 'Ошибка'),
            errorText:   m.errorDetails || null
          }]);
        } else {
          // Active legacy status from a previous session — show as cancelled.
          renderFinalizedTurn([{
            toolName: '_user_cancel',
            args: null,
            state: 'cancelled',
            activeLabel: 'Процесс прерван',
            doneLabel:   'Процесс прерван',
            errorText:   null
          }]);
        }
      }
    });

    // If Claude was mid-text-streaming when the user switched chats and is
    // back now, hook the most recent asst bubble so subsequent onText
    // deltas extend it instead of creating a new one.
    if (sending && processingChatId === chat.id) {
      var lastMsg = chat.messages[chat.messages.length - 1];
      if (lastMsg && lastMsg.role === 'asst') {
        var bubbles = els.messages.querySelectorAll('.bubble.asst');
        var lastBubble = bubbles[bubbles.length - 1];
        if (lastBubble) {
          currentAssistantBubble = lastBubble.closest('.row') || lastBubble;
        }
      }
    }

    scrollToBottom();
  }

  // Build a live (in-progress) status-line from stored events. Mirrors the
  // shape createTurn produces but seeds events from history and drives the
  // header label off the events' state, so rejoining a running turn shows
  // the correct "Думаю…" / "Работаю…" / per-tool active label + Lottie.
  function rebuildLiveTurn(events) {
    var label;
    if (currentPendingAsk) {
      label = 'Задаю вопрос…';
    } else if (events.length === 0) {
      label = 'Думаю…';
    } else {
      var last = events[events.length - 1];
      if (last.state === 'active') {
        label = (last.indexInGroup > 1)
          ? decorateLabelWithIndex(last.activeLabel, last.indexInGroup)
          : last.activeLabel;
      } else {
        label = 'Работаю…';
      }
    }
    currentTurn = createTurn(label);
    currentTurn.persisted = true;
    currentTurn.events = events;
    if (Waiting) {
      var lottieState = currentPendingAsk ? 'asking'
                      : (events.length === 0) ? 'thinking'
                      : 'working';
      Waiting.setState(lottieState);
    }
    renderBody();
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

  // Silent kill — used when the user destroys the chat that owns the
  // currently-running CLI (delete/clear of THE processing chat). Suppresses
  // the CLI's spurious "exit code null" error and resets module state.
  function killCli() {
    if (!sending) return;
    var chatId = processingChatId;
    userAborted = true;
    Cli.abort();
    setSending(false);
    currentAssistantBubble = null;
    currentTurn = null;
    processingChatId = null;
    if (askAwayTimer) { clearTimeout(askAwayTimer); askAwayTimer = null; }
    if (currentPendingAsk) {
      if (global.AEAgentAskBus) global.AEAgentAskBus.answer(currentPendingAsk.askId, '[cancelled]');
      currentPendingAsk = null;
    }
    if (chatId) {
      // Sweep any chat-scoped pinned UI belonging to the killed chat — ask
      // blocks today, future overlays automatically once they use markChatScoped.
      var scoped = document.querySelectorAll('.chat-scoped[data-chat-id="' + chatId + '"]');
      for (var i = 0; i < scoped.length; i++) {
        try { scoped[i].remove(); } catch (e) {}
      }
    }
  }

  // ── Public API ────────────────────────────────────────
  // None of these kill the CLI by default — pending asks and in-flight
  // turns survive chat switches and stay reachable from their owning chat.
  // Composer remains blocked everywhere while ANY CLI is running (one CLI
  // at a time). Only deleting/clearing the chat that owns the CLI kills it.
  function startNewChat() {
    Store.createChat();
    rerenderFromStore();
    if (els.input) els.input.focus();
  }

  function switchChat(id) {
    Store.setActive(id);
    rerenderFromStore();
    if (els.input) els.input.focus();
  }

  function deleteChat(id) {
    var target = Store.getChat(id);
    var label = (target && target.title) ? '«' + target.title + '»' : 'этот чат';
    if (!window.confirm('Удалить ' + label + '?')) return;
    if (sending && processingChatId === id) killCli();
    var wasActive = (Store.getActive() && Store.getActive().id === id);
    Store.deleteChat(id);
    // Remove the chat's attachment folder on disk along with the store entry.
    if (global.AEAgentAttachments) global.AEAgentAttachments.cleanupChat(id);
    if (wasActive) {
      Store.createChat();
      rerenderFromStore();
    }
  }

  function renameChat(id, newTitle) {
    Store.renameChat(id, newTitle);
  }

  function clearCurrentChat() {
    var chat = Store.getActive();
    if (!chat) return;
    if (!window.confirm('Очистить текущий чат? Все сообщения будут удалены.')) return;
    if (sending && processingChatId === chat.id) killCli();
    var clearedId = chat.id;
    Store.clearMessages(clearedId);
    if (global.AEAgentAttachments) global.AEAgentAttachments.cleanupChat(clearedId);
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
    renameChat: renameChat,
    clearCurrentChat: clearCurrentChat,
    // Back-compat shim used by main.js logout flow.
    resetChat: function () { startNewChat(); }
  };
})(window);

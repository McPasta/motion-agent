// Chat UI driven by ChatStore. All messages persist to localStorage; switching
// between chats reloads their messages from the store.
//
// Layout model (v1.1.2):
//   Each assistant turn lives in a single `.asst-block` container. Inside,
//   `.asst-steps` is a vertical timeline of steps in chronological order:
//     - text-step: marker + markdown content, populated by a typewriter as
//       the stream chunks arrive (smooth char-by-char reveal).
//     - tool-step: a chip with a green check + label. Appears ONLY after the
//       tool successfully completes. Failed tool calls are not rendered in
//       the feed (the user sees only successes — "look, the agent did things",
//       not "the agent fumbled and retried"). The store keeps error events
//       for diagnostics.
//   Below `.asst-steps` sits `.asst-status-tail`: a small line with the
//   waiting-player Lottie + active tool label. Visible while the turn is
//   live, hidden once finalized. After finalization, all done tool-steps
//   collapse into ONE summary chip "Успешно выполнено N действий".
(function (global) {
  'use strict';

  var Cli        = global.AEAgentCli;
  var Labels     = global.AEAgentToolLabels;
  var Composer   = global.AEAgentComposer;
  var Store      = global.AEAgentChatStore;
  var Waiting    = global.AEAgentWaitingPlayer;
  var Markdown   = global.AEAgentMarkdown;
  var Typewriter = global.AEAgentTypewriter;
  var Cs         = global.AEAgentCs;

  var els = {};
  var mcpConfigPath = null;
  // The active assistant-block for the running turn. Holds DOM refs, the
  // current typewriter, the open tool-cluster (set of consecutive tool
  // chips sharing one marker), and the live status-tail.
  //   { el, stepsEl, statusTailEl, statusTailIconEl, statusTailTextEl,
  //     activeTypewriter, activeCluster, pendingChip,
  //     persisted, finalized }
  var currentBlock = null;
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
  // exits with code null and would otherwise pollute the block with
  // "[ошибка: claude exited with code null]".
  var userAborted = false;

  var CHECK_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
      '<polyline points="20 6 9 17 4 12"/>' +
    '</svg>';
  var CROSS_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
      '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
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
    var targetChatId = processingChatId || (Store.getActive() && Store.getActive().id);
    if (currentBlock) {
      var lastActiveTool = lastActiveToolEvent(targetChatId);
      if (lastActiveTool) {
        if (targetChatId) {
          Store.updateLastEventInLastTurn(targetChatId, {
            state: 'cancelled', errorText: null
          });
        }
      }
      finalizeBlock(currentBlock, { cancelled: true });
    }
    if (targetChatId) Store.addMessage(targetChatId, { role: 'interrupt' });
    var nowActive = Store.getActive();
    if (nowActive && nowActive.id === targetChatId) addInterruptRow();
    setSending(false);
    currentBlock = null;
    els.input.focus();
  }

  // Walk turn events backwards to find the most recent tool event in 'active'
  // state. Text-events are skipped — they have no state and aren't "running".
  function lastActiveToolEvent(chatId) {
    var c = chatId ? Store.getChat(chatId) : Store.getActive();
    if (!c) return null;
    var msgs = c.messages || [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') return null;
      if (msgs[i].role !== 'turn') continue;
      var evs = msgs[i].events || [];
      for (var j = evs.length - 1; j >= 0; j--) {
        if (evs[j].kind === 'text') continue;
        return (evs[j].state === 'active') ? evs[j] : null;
      }
      return null;
    }
    return null;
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
  // Module state (sending, currentBlock) lives on a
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
    // Also block keyboard reach (Tab+Enter) to the lockable controls — the
    // dim overlay only stops the mouse. The stop-button lives in the input
    // row, outside .composer-bar, so it stays reachable. `inert` is a no-op
    // on Chromium <102 (mouse is still covered by the overlay there).
    var barEl = composerEl && composerEl.querySelector('.composer-bar');
    if (barEl) barEl.inert = inProc;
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

  // Whether the signed-in plan can run the agent. Claude Code needs Pro/Max;
  // on anything else a turn would just fail with a raw error, so we don't spawn
  // it — see blockSendNoPlan / finalizeMaybeSubscription below.
  var agentUnavailable = false;

  function openUpgrade() {
    var url = (global.AEAgentConfig && global.AEAgentConfig.CLAUDE_UPGRADE_URL) ||
              'https://claude.ai/settings/billing';
    if (Cs && Cs.csInterface && url) Cs.csInterface.openURLInDefaultBrowser(url);
  }

  // Re-evaluated on every entry into the chat state (per login). Force-fetches
  // the profile (bypasses the cache) so a re-login with a different account
  // isn't judged by the previous user's plan. Fail-open: the flag stays false
  // unless the profile EXPLICITLY reports no Pro AND no Max, so a transient
  // profile error never blocks a paying user.
  function refreshSubscriptionGate() {
    var U = global.AEAgentUsage;
    if (!U || !U.profile) return;
    U.profile(true).then(function (p) {
      var a = p && p.account;
      agentUnavailable = !!(a && a.has_claude_pro === false && a.has_claude_max === false);
    }).catch(function () {
      agentUnavailable = false;            // fail-open
    });
  }

  // Persisted in place of a real turn when the plan can't run the agent. On
  // reopen renderFinalizedBlock turns it into a "✕ Запрос был отменён" row.
  function subscriptionCancelMarker() {
    return {
      kind: 'tool', toolName: '_subscription_cancel', state: 'cancelled',
      activeLabel: 'Запрос был отменён', doneLabel: 'Запрос был отменён', errorText: null
    };
  }

  // The in-chat upgrade notice. EPHEMERAL: lives only in the open chat's DOM,
  // is never written to the store, and is never sent to Claude. On reopen the
  // chat rebuilds from the store, where the cancel marker above renders as
  // "✕ Запрос был отменён" in its place.
  function renderSubscriptionNotice() {
    if (!els.messages) return;
    var el = document.createElement('div');
    el.className = 'sub-notice';
    var msg = document.createElement('div');
    msg.className = 'sub-notice__msg';
    msg.textContent = 'Для использования этого агента с подпиской Anthropic нужен план не ниже чем Pro';
    var actions = document.createElement('div');
    actions.className = 'sub-notice__actions';
    var upgrade = document.createElement('button');
    upgrade.type = 'button';
    upgrade.className = 'btn btn--primary sub-notice__btn';
    upgrade.textContent = 'Улучшить план';
    upgrade.addEventListener('click', openUpgrade);
    actions.appendChild(upgrade);
    // FUTURE: when other backends are added (e.g. OpenAI, or Claude via a raw
    // API key instead of the subscription), add a second button here next to
    // "Улучшить план" — "Сменить провайдера" — so the user can switch backend
    // instead of upgrading.
    el.appendChild(msg);
    el.appendChild(actions);
    els.messages.appendChild(el);
    scrollToBottom();
  }

  // Send attempted on a plan that can't run the agent. The user message is
  // already saved; we do NOT spawn the CLI (so Claude never sees this turn).
  // Persist the cancel marker and show the ephemeral upgrade notice.
  function blockSendNoPlan(chat) {
    Store.startTurn(chat.id, subscriptionCancelMarker());
    renderSubscriptionNotice();
  }

  function proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions) {
    if (agentUnavailable) { blockSendNoPlan(chat); return; }
    _continueSend(chat, structuredText, pendingAttachments, hasMentions);
  }

  // Reactive guard: a turn failed. Re-check the plan (force-fresh) to tell a
  // lapsed subscription apart from a genuine error. Plan gone → finalize quietly
  // (no red) + persist the cancel marker + show the ephemeral notice. Otherwise
  // run onRed() (the caller's normal red-error finalize). Callers wrap in
  // withTypewriterDone; this does not.
  function finalizeMaybeSubscription(block, chatId, onRed) {
    var U = global.AEAgentUsage;
    if (!U || !U.profile) { onRed(); return; }
    U.profile(true).then(function (p) {
      var a = p && p.account;
      var noPlan = !!(a && a.has_claude_pro === false && a.has_claude_max === false);
      if (noPlan) {
        agentUnavailable = true;
        finalizeBlock(block);
        if (chatId) Store.addEventToLastTurn(chatId, subscriptionCancelMarker());
        renderSubscriptionNotice();
      } else {
        onRed();
      }
    }).catch(onRed);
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

    // Local command: "/usage" shows subscription limits in-panel instead of
    // sending anything to Claude. Handled entirely client-side.
    if (displayText.toLowerCase() === '/usage') {
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      showUsage();
      return;
    }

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

    // Remember the chat we last messaged so the empty-state "return to last
    // session" button can jump straight back to it (persists across reload).
    if (global.AEAgentSettings) global.AEAgentSettings.set('lastActiveChatId', chat.id);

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
      proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions);
    }).catch(function (e) {
      console.warn('[chat] attachments persist failed:', e && e.message);
      // Continue anyway — message goes through without persisted thumbnails.
      Store.addMessage(chat.id, { id: msgId, role: 'user', text: displayText });
      addUserBubble(displayText, []);
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions);
    });
  }

  function _continueSend(chat, text, pendingAttachments, hasMentions) {
    processingChatId = chat.id;
    setSending(true);

    currentBlock = null;
    pendingTools = {};
    userAborted = false;

    // Show an immediate "Думаю…" indicator so the user sees the panel is
    // working. Persist the (empty) turn into store right away so that
    // switching chats and coming back can rebuild a live block from history.
    // Empty turns (pure-text responses) get pruned in onResult/onExit.
    currentBlock = addAssistantBlock();
    setStatusTail(currentBlock, 'Думаю…', 'thinking');
    Store.startTurn(chat.id, null);
    currentBlock.persisted = true;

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
          // Store: text-events get appended onto the open turn alongside
          // tool events (chronological mix).
          Store.appendTextToLastTurn(chat.id, delta);
          if (!isViewingProcessingChat()) return;
          if (Waiting) Waiting.setState('thinking');
          if (!currentBlock) currentBlock = addAssistantBlock();
          appendTextStepDelta(currentBlock, delta);
        },
        onToolUse: function (tool) {
          pendingTools[tool.id] = { name: tool.name, args: tool.input };
          var activeLabel = Labels.active(tool.name, tool.input);
          var doneLabel   = Labels.done(tool.name, tool.input);

          var storeEvents = getOpenTurnEvents(chat.id);
          if (lastEventIsActiveTool(storeEvents)) {
            Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
          }
          var ev = {
            kind: 'tool',
            toolName: tool.name,
            args: tool.input,
            state: 'active',
            activeLabel: activeLabel,
            doneLabel: doneLabel,
            errorText: null
          };
          Store.addEventToLastTurn(chat.id, ev);

          if (!isViewingProcessingChat()) return;
          if (Waiting) {
            var lookupKey = (Labels && Labels.stripPrefix) ? Labels.stripPrefix(tool.name) : tool.name;
            var meta = global.AEAgentToolsByName && global.AEAgentToolsByName[lookupKey];
            Waiting.setState((meta && meta.waitingState) || 'working');
          }
          if (currentBlock) {
            addPendingToolStep(currentBlock, ev);
            setStatusTailText(currentBlock, activeLabel);
          }
        },
        onToolResult: function (res) {
          var pt = pendingTools[res.tool_use_id];
          if (pt && pt.name && pt.name.indexOf('ae_ask_user') >= 0 && currentPendingAsk) {
            try { currentPendingAsk.forceClose(); } catch (e) {}
          }
          var storeEvents = getOpenTurnEvents(chat.id);
          if (!lastEventIsActiveTool(storeEvents)) return;
          var errText = res.is_error ? (extractToolResultText(res.content) || 'Ошибка') : null;
          Store.updateLastEventInLastTurn(chat.id, res.is_error
            ? { state: 'error', errorText: errText }
            : { state: 'done' });
          if (!isViewingProcessingChat() || !currentBlock) return;
          if (res.is_error && Waiting) Waiting.setState('recovering');
          if (res.is_error) {
            removePendingToolStep(currentBlock);
          } else {
            revealPendingToolStep(currentBlock);
            // Tool done — drop its label and return to the "thinking" phase, so
            // the status reflects the gap before the next action rather than the
            // action that just finished.
            setStatusTail(currentBlock, 'Думаю…', 'thinking');
          }
        },
        onAssistantDone: function () {},
        onResult: function (evt) {
          if (evt && evt.usage) Store.addUsage(chat.id, evt.usage);

          // Close out any tool still marked active (no error result came —
          // treat as done).
          var storeEvents = getOpenTurnEvents(chat.id);
          if (lastEventIsActiveTool(storeEvents)) {
            Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
          }

          // CLI-level failure (process/model crashed): record an event so
          // history can replay it, and force the red end-chip.
          var cliError = !!(evt && evt.is_error);
          if (cliError) {
            var errEv = {
              kind: 'tool', toolName: 'cli', args: null, state: 'error',
              activeLabel: 'Ошибка', doneLabel: 'Ошибка',
              errorText: 'Ошибка: ' + (evt.result || 'unknown')
            };
            if (storeEvents.length === 0) Store.startTurn(chat.id, errEv);
            else                           Store.addEventToLastTurn(chat.id, errEv);
          }

          // Re-read after the updates above, then classify the outcome.
          storeEvents = getOpenTurnEvents(chat.id);
          var emptyTurn = storeEvents.length === 0;
          var toolCount = 0, doneCount = 0, lastErr = null;
          for (var i = 0; i < storeEvents.length; i++) {
            var se = storeEvents[i];
            if (se.kind === 'tool') {
              toolCount++;
              if (se.state === 'done') doneCount++;
              else if (se.errorText) lastErr = se.errorText;
            }
          }
          // Failure = a critical end the user should see: CLI crashed, or the
          // agent attempted tools and none succeeded (it gave up). Mid-turn
          // tool errors that the agent recovered from (doneCount > 0) are NOT
          // a failure — those stay hidden by design.
          var failed = cliError || (toolCount > 0 && doneCount === 0);

          if (emptyTurn) Store.removeLastTurn(chat.id);

          var viewing = isViewingProcessingChat();
          if (!viewing) { currentBlock = null; return; }

          if (emptyTurn && !failed) {
            if (currentBlock) { destroyBlock(currentBlock); currentBlock = null; }
            return;
          }

          if (!currentBlock) currentBlock = addAssistantBlock();
          var block = currentBlock;
          var errText = cliError ? ('Ошибка: ' + (evt.result || 'unknown'))
                      : (failed ? (lastErr || 'Не удалось выполнить запрос') : null);
          withTypewriterDone(block, function () {
            if (errText) finalizeMaybeSubscription(block, chat.id, function () {
              finalizeBlock(block, { forceErrorChip: errText });
            });
            else finalizeBlock(block);
          });
        },
        onError: function (err) {
          if (userAborted) return;
          var storeEvents = getOpenTurnEvents(chat.id);
          if (lastEventIsActiveTool(storeEvents)) {
            Store.updateLastEventInLastTurn(chat.id, {
              state: 'error', errorText: err.message || String(err)
            });
          }
          if (!isViewingProcessingChat()) return;
          if (!currentBlock) currentBlock = addAssistantBlock();
          var blk = currentBlock;
          var errMsg = err.message || String(err);
          // Red path is deferred into a callback so a subscription lapse
          // (detected async) doesn't leave an "[ошибка…]" line behind.
          var showRed = function () {
            var msg = '\n\n[ошибка: ' + errMsg + ']';
            Store.appendTextToLastTurn(chat.id, msg, { forceNew: true, error: true });
            appendTextStepDelta(blk, msg, { forceNew: true, error: true });
            finalizeBlock(blk, { forceErrorChip: errMsg });
          };
          withTypewriterDone(blk, function () {
            finalizeMaybeSubscription(blk, chat.id, showRed);
          });
        },
        onExit: function () {
          // Defer "turn finished" UI (release the stop button, etc.) until
          // the typewriter has drained — see status-tail policy above.
          var blockAtExit = currentBlock;
          withTypewriterDone(blockAtExit, function () {
            processingChatId = null;
            setSending(false);
            currentBlock = null;
            if (els.input && document.activeElement !== els.input) els.input.focus();
          });
        }
      });
    } catch (e) {
      var failBlock = addAssistantBlock();
      finalizeBlock(failBlock, { forceErrorChip: 'Ошибка спавна: ' + (e.message || e) });
      setSending(false);
      currentBlock = null;
    }
  }

  // Helper — true only if the latest non-text event is a tool in 'active' state.
  function lastEventIsActiveTool(events) {
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i].kind === 'text') continue;
      return events[i].state === 'active';
    }
    return false;
  }

  // Defer cb until the block's active typewriter has finished draining its
  // queue. Tells the typewriter no more chunks will arrive (.done()), then
  // hooks cb to fire once the last character is shown. Used by onResult /
  // onExit so the "turn finished" UI (statusTail removal, setSending(false))
  // doesn't kick in while the agent's prose is still mid-print.
  // If there's no active typewriter, cb fires synchronously.
  function withTypewriterDone(block, cb) {
    if (!block || !block.activeTypewriter || block.activeTypewriter.isDone()) {
      cb();
      return;
    }
    block.activeTypewriter.setOnDone(cb);
    block.activeTypewriter.done();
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

  // ── /usage — subscription limits, shown as a floating modal over the chat.
  // Reuses the shared #modal/#modalBackdrop window (same as Контекст/Диагностика).
  function showUsage() {
    var backdrop = document.getElementById('modalBackdrop');
    var modal    = document.getElementById('modal');
    if (!backdrop || !modal) return;

    modal.innerHTML =
      '<div class="modal-head">' +
        '<span class="modal-title">Лимиты Claude</span>' +
        '<button class="icon-btn sm" data-action="close" aria-label="Закрыть">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
          '</svg>' +
        '</button>' +
      '</div>' +
      '<div class="modal-body"><div class="usage-card" id="usageBody">Загружаю лимиты…</div></div>';

    function closeUsage() { backdrop.hidden = true; modal.hidden = true; }
    modal.querySelector('[data-action="close"]').addEventListener('click', closeUsage);
    backdrop.addEventListener('click', closeUsage, { once: true });
    backdrop.hidden = false;
    modal.hidden = false;

    var body = modal.querySelector('#usageBody');
    if (!global.AEAgentUsage) { body.textContent = 'Модуль usage не подключён.'; return; }
    global.AEAgentUsage.fetch().then(function (u) {
      renderUsageInto(body, u);
    }).catch(function (e) {
      body.textContent = 'Лимиты не получить: ' + (e && e.message || e);
    });
  }

  function hasSeg(seg) { return seg && typeof seg.utilization === 'number'; }

  function renderUsageInto(card, u) {
    card.textContent = '';
    if (!u) { card.textContent = 'Данных по лимитам нет.'; return; }
    var added = false;

    // Current session (5h) — reset shown to the minute.
    if (hasSeg(u.five_hour)) {
      card.appendChild(usageRow('Текущая сессия', u.five_hour, global.AEAgentUsage.fmtResetIn));
      added = true;
    }

    // Weekly limits — grouped under a sub-header.
    var weekly = [];
    if (hasSeg(u.seven_day))        weekly.push(['Все модели',    u.seven_day]);
    if (hasSeg(u.seven_day_sonnet)) weekly.push(['Только Sonnet', u.seven_day_sonnet]);
    if (weekly.length) {
      var hdr = document.createElement('div');
      hdr.className = 'usage-section';
      hdr.textContent = 'Недельные лимиты';
      card.appendChild(hdr);
      for (var i = 0; i < weekly.length; i++) {
        card.appendChild(usageRow(weekly[i][0], weekly[i][1], global.AEAgentUsage.fmtResetWeekly));
        added = true;
      }
    }

    if (!added) card.textContent = 'Данных по лимитам нет.';
  }

  function usageRow(label, seg, fmtReset) {
    var pct = Math.max(0, Math.min(100, Math.round(seg.utilization)));
    var wrap = document.createElement('div');
    wrap.className = 'usage-row';
    var head = document.createElement('div');
    head.className = 'usage-row__head';
    var l = document.createElement('span'); l.textContent = label;
    var v = document.createElement('span'); v.className = 'usage-row__pct'; v.textContent = pct + '%';
    head.appendChild(l); head.appendChild(v);
    var bar = document.createElement('div'); bar.className = 'usage-bar';
    var fill = document.createElement('div'); fill.className = 'usage-bar__fill';
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    wrap.appendChild(head); wrap.appendChild(bar);
    if (seg.resets_at) {
      var r = document.createElement('div'); r.className = 'usage-row__reset';
      r.textContent = fmtReset(seg.resets_at);
      wrap.appendChild(r);
    }
    return wrap;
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

  // ── Assistant block (timeline of text + tool steps) ─────────────────────
  //
  // One block per turn lives in #messages. Inside, .asst-steps holds the
  // chronological list of steps; .asst-status-tail at the bottom hosts the
  // live indicator (Lottie + current action label). Once the turn is
  // finalised, the status-tail is removed and all done tool-steps collapse
  // into one summary chip with "Успешно выполнено N действий".
  //
  // block = {
  //   el, stepsEl, statusTailEl, statusTailIconEl, statusTailTextEl,
  //   statusTyper,                // retype-animator for the status label text
  //   activeCluster,              // current open .asst-tool-cluster (or null)
  //   pendingChip,                // chip waiting for onToolResult to reveal/remove
  //   activeTypewriter,           // streamer for the last text-step (null if last step is tool)
  //   persisted, finalized
  // }

  // live (default true) builds the live status tail and binds the shared
  // Lottie player. Finalized/history blocks pass live=false: they're static,
  // so they get no tail and must NOT touch the singleton player — doing so
  // used to leave its state machine on a stray frame that the next live block
  // inherited (the "frozen circle").
  function addAssistantBlock(live) {
    if (live === undefined) live = true;
    var el = document.createElement('div');
    el.className = 'asst-block';
    var steps = document.createElement('div');
    steps.className = 'asst-steps';
    el.appendChild(steps);

    var tail = null, tailIcon = null, tailText = null, statusTyper = null;
    if (live) {
      tail = document.createElement('div');
      tail.className = 'asst-status-tail';
      tailIcon = document.createElement('span');
      tailIcon.className = 'asst-status-tail__icon';
      tailText = document.createElement('span');
      tailText.className = 'asst-status-tail__text';
      tail.appendChild(tailIcon);
      tail.appendChild(tailText);
      el.appendChild(tail);

      if (Waiting) {
        Waiting.attachTo(tailIcon);
        Waiting.setState('thinking');
      }
      statusTyper = createStatusTyper(tailText);
    }

    els.messages.appendChild(el);
    scrollToBottom();
    var block = {
      el: el,
      stepsEl: steps,
      statusTailEl: tail,
      statusTailIconEl: tailIcon,
      statusTailTextEl: tailText,
      statusTyper: statusTyper,
      activeCluster: null,
      pendingChip: null,
      activeTypewriter: null,
      persisted: false,
      finalized: false
    };
    if (statusTyper) statusTyper.setText(normalizeTailText('Думаю…'));
    return block;
  }

  // Some display fonts (e.g. Advent Pro) render the single ellipsis glyph
  // (U+2026 "…") tiny and barely visible. Expanding it to three ASCII dots
  // makes the trailing dots actually readable in the live status line.
  function normalizeTailText(text) {
    return String(text || '').replace(/…/g, '...');
  }
  function setStatusTail(block, text, lottieState) {
    if (!block) return;
    if (block.statusTyper) block.statusTyper.setText(normalizeTailText(text));
    if (Waiting && lottieState) Waiting.setState(lottieState);
  }
  function setStatusTailText(block, text) {
    if (block && block.statusTyper) block.statusTyper.setText(normalizeTailText(text));
  }

  // VS-Code-style status retype: when the status word changes, delete the
  // tail back to the longest prefix shared with the new word, then type the
  // rest out. A blinking caret sits at the end the whole time the tail is
  // live. Self-correcting — if setText() lands mid-animation, the loop just
  // re-aims at the new target on its next tick.
  function createStatusTyper(el) {
    var shown = '';
    var target = '';
    var timer = null;
    var destroyed = false;
    var DELETE_MS = 22;
    var TYPE_MS = 45;
    var delMs = DELETE_MS;   // per-char delete delay; eraseOver() overrides it

    function esc(s) {
      return s.replace(/[&<>]/g, function (c) {
        return c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;';
      });
    }
    function render() {
      el.innerHTML = esc(shown) + '<span class="asst-status-cursor" aria-hidden="true"></span>';
    }
    function commonPrefix(a, b) {
      var n = Math.min(a.length, b.length), i = 0;
      while (i < n && a.charAt(i) === b.charAt(i)) i++;
      return i;
    }
    function tick() {
      timer = null;
      if (destroyed) return;
      if (shown === target) { render(); return; }
      var cpl = commonPrefix(shown, target);
      var delay;
      if (shown.length > cpl) {           // delete one char down toward the shared prefix
        shown = shown.slice(0, -1);
        delay = delMs;
      } else {                            // type one char of the new tail
        shown = target.slice(0, shown.length + 1);
        delay = TYPE_MS;
      }
      render();
      timer = setTimeout(tick, delay);
    }
    function kick() {
      if (timer || destroyed) return;
      timer = setTimeout(tick, TYPE_MS);
    }
    render();
    return {
      setText: function (next) {
        next = String(next == null ? '' : next);
        if (next === target) return;
        delMs = DELETE_MS;       // normal retypes use the default delete speed
        target = next;
        kick();
      },
      // Erase the current word down to empty, paced so it finishes in ~`ms`.
      // Used at finalize so the word disappears in step with the Lottie
      // exit animation (which also takes a variable amount of time).
      eraseOver: function (ms) {
        target = '';
        var n = shown.length;
        if (destroyed || n === 0) { return; }
        if (!(ms > 0)) {                       // no time budget → clear at once
          shown = '';
          render();
          return;
        }
        delMs = Math.max(0, Math.floor(ms / n));
        kick();
      },
      destroy: function () {
        destroyed = true;
        if (timer) { clearTimeout(timer); timer = null; }
      }
    };
  }

  // Stream delta into the current text-step. If the last DOM step isn't a
  // text-step (we just had a tool), start a fresh text-step + typewriter
  // so chronology is preserved.
  function appendTextStepDelta(block, delta, opts) {
    if (!block || !delta) return;
    var forceNew = !!(opts && opts.forceNew);
    var isError  = !!(opts && opts.error);
    if (!block.activeTypewriter || forceNew) {
      if (block.activeTypewriter) block.activeTypewriter.flush();
      // A new text-step closes the currently-open tool-cluster — any
      // future tool will start a fresh cluster with its own marker.
      block.activeCluster = null;
      var step = document.createElement('div');
      step.className = 'asst-step asst-step--text';
      if (isError) step.classList.add('error');
      var marker = document.createElement('span');
      marker.className = 'asst-step__marker';
      var content = document.createElement('div');
      content.className = 'asst-step__content';
      step.appendChild(marker);
      step.appendChild(content);
      block.stepsEl.appendChild(step);
      block.activeTypewriter = Typewriter.create(content, {
        cps: 120,
        pauseSentenceMs: 50,
        pauseParaMs: 75,
        onUpdate: scrollToBottom
      });
    }
    block.activeTypewriter.push(delta);
    scrollToBottom();
  }

  // Build a chip for the just-started tool and keep it as an orphan DOM
  // element in memory. It only enters the DOM (and creates a cluster +
  // marker if needed) when onToolResult reports success. On error the
  // ref is just dropped — nothing was ever shown, so the marker doesn't
  // flicker for failed attempts.
  function addPendingToolStep(block, ev) {
    if (!block) return;
    if (block.activeTypewriter) {
      block.activeTypewriter.done();
      block.activeTypewriter = null;
    }
    block.pendingChip = makeToolChip(ev);
  }

  function revealPendingToolStep(block) {
    if (!block || !block.pendingChip) return;
    if (!block.activeCluster) {
      block.activeCluster = createToolCluster();
      block.stepsEl.appendChild(block.activeCluster);
    }
    block.activeCluster.querySelector('.asst-tool-cluster__chips').appendChild(block.pendingChip);
    block.pendingChip = null;
    scrollToBottom();
  }

  function removePendingToolStep(block) {
    if (!block || !block.pendingChip) return;
    block.pendingChip = null;
  }

  function createToolCluster() {
    var cluster = document.createElement('div');
    cluster.className = 'asst-tool-cluster';
    var marker = document.createElement('span');
    marker.className = 'asst-tool-cluster__marker';
    var col = document.createElement('div');
    col.className = 'asst-tool-cluster__col';
    var chips = document.createElement('div');
    chips.className = 'asst-tool-cluster__chips';
    col.appendChild(chips);
    cluster.appendChild(marker);
    cluster.appendChild(col);
    return cluster;
  }

  function makeToolChip(ev) {
    var chip = document.createElement('span');
    chip.className = 'asst-tool-chip';
    var icon = document.createElement('span');
    icon.className = 'asst-tool-chip__icon';
    icon.innerHTML = CHECK_SVG;
    var label = document.createElement('span');
    label.className = 'asst-tool-chip__label';
    label.textContent = ev.doneLabel || ev.activeLabel || '';
    chip.appendChild(icon);
    chip.appendChild(label);
    return chip;
  }

  // Finalize the live block. opts:
  //   { cancelled?: bool, forceErrorChip?: string }
  // - cancelled: turn was stopped mid-flight; append "Запрос остановлен"
  //   row at the end of the timeline.
  // - forceErrorChip: shown when the whole turn failed (CLI error, all
  //   tools errored); append red error row.
  // - default: walk the timeline and group every CONTIGUOUS cluster of
  //   chips in each tool-cluster (2+) behind a collapsible summary at the
  //   position. Solo tool-steps stay as-is. Text-steps are untouched.
  function finalizeBlock(block, opts) {
    if (!block || block.finalized) return;
    block.finalized = true;
    opts = opts || {};

    if (block.activeTypewriter) {
      if (opts.cancelled) block.activeTypewriter.abort();
      else                block.activeTypewriter.done();
      block.activeTypewriter = null;
    }
    // Pending chip was kept in memory only — just drop the ref.
    block.pendingChip = null;
    block.activeCluster = null;

    collapseClusters(block.stepsEl);

    if (opts.cancelled) {
      block.stepsEl.appendChild(makeEndChip('cancelled', 'Запрос остановлен', null));
    } else if (opts.forceErrorChip) {
      block.stepsEl.appendChild(makeEndChip('error', 'Не удалось выполнить запрос', opts.forceErrorChip));
    }

    // Let Lottie play its current _exit segment to completion, then tear
    // down the entire tail (icon + label). If nothing is animating, the
    // callback fires synchronously.
    var detachAndRemove = function () {
      if (Waiting) Waiting.detach();
      if (block.statusTyper) { block.statusTyper.destroy(); block.statusTyper = null; }
      if (block.statusTailEl) {
        try { block.statusTailEl.remove(); } catch (e) {}
        block.statusTailEl = null;
        block.statusTailIconEl = null;
        block.statusTailTextEl = null;
      }
      scrollToBottom();
    };
    // Erase the status word in the LAST stretch of the Lottie close, not
    // across the whole thing (stretching it over a long window looked
    // sluggish). The wipe is quick — at most ERASE_MS — and we delay its
    // start so it finishes right as the indicator winds down.
    if (Waiting && block.statusTyper) {
      var ERASE_MS = 500;
      var closeMs = Waiting.estimateCloseMs();
      var eraseMs = Math.min(ERASE_MS, closeMs);
      var startDelay = Math.max(0, closeMs - eraseMs);
      var typer = block.statusTyper;
      if (startDelay <= 0) {
        typer.eraseOver(eraseMs);
      } else {
        setTimeout(function () {
          if (block.statusTyper === typer) typer.eraseOver(eraseMs);
        }, startDelay);
      }
    }
    if (Waiting) Waiting.closeGracefully(detachAndRemove);
    else         detachAndRemove();
  }

  // Walk every tool-cluster and, when it holds 2+ visible chips, collapse
  // it into a single summary chip (✓ N действий) with an expand toggle.
  // Clusters with one chip are left alone — there's nothing to collapse.
  function collapseClusters(stepsEl) {
    var clusters = stepsEl.querySelectorAll('.asst-tool-cluster');
    for (var i = 0; i < clusters.length; i++) {
      var cluster = clusters[i];
      var chipsEl = cluster.querySelector('.asst-tool-cluster__chips');
      if (!chipsEl) continue;
      var visibleChips = chipsEl.querySelectorAll('.asst-tool-chip:not(.pending)');
      if (visibleChips.length < 2) continue;

      var col = cluster.querySelector('.asst-tool-cluster__col');
      var summary = makeClusterSummary(visibleChips.length, cluster);
      col.insertBefore(summary, chipsEl);
      cluster.classList.add('collapsible', 'collapsed');
    }
  }

  function makeClusterSummary(count, cluster) {
    var summary = document.createElement('button');
    summary.type = 'button';
    summary.className = 'asst-tool-chip asst-tool-cluster__summary';

    var icon = document.createElement('span');
    icon.className = 'asst-tool-chip__icon';
    icon.innerHTML = CHECK_SVG;

    var label = document.createElement('span');
    label.className = 'asst-tool-chip__label';
    label.textContent = formatDoneSummary(count);

    var chev = document.createElement('span');
    chev.className = 'asst-tool-chip__chev';
    chev.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
        '<polyline points="6 9 12 15 18 9"/>' +
      '</svg>';

    summary.appendChild(icon);
    summary.appendChild(label);
    summary.appendChild(chev);

    summary.addEventListener('click', function () {
      cluster.classList.toggle('expanded');
      cluster.classList.toggle('collapsed');
    });
    return summary;
  }

  // Standalone end-of-block summary row — used for cancelled / fully-failed
  // turns where we want a single conclusive line rather than the per-group
  // collapse. Lives in the timeline as a normal step (marker + label).
  function makeEndChip(kind, text, errorDetails) {
    var step = document.createElement('div');
    step.className = 'asst-step asst-end-' + kind;
    var marker = document.createElement('span');
    marker.className = 'asst-step__marker';
    var chip = document.createElement('span');
    chip.className = 'asst-tool-chip';
    var icon = document.createElement('span');
    icon.className = 'asst-tool-chip__icon ' + kind;
    icon.innerHTML = (kind === 'error' || kind === 'cancelled') ? CROSS_SVG : CHECK_SVG;
    var label = document.createElement('span');
    label.className = 'asst-tool-chip__label';
    label.textContent = text;
    chip.appendChild(icon);
    chip.appendChild(label);
    step.appendChild(marker);
    step.appendChild(chip);
    if (kind === 'error') {
      // Stub for the future "quick report" button — visible now, wiring TBD.
      var reportBtn = document.createElement('button');
      reportBtn.type = 'button';
      reportBtn.className = 'asst-error-report';
      reportBtn.textContent = 'Отправить репорт';
      reportBtn.addEventListener('click', function () {
        try { console.warn('[asst-block] report stub:', errorDetails || text); } catch (e) {}
      });
      step.appendChild(reportBtn);
    }
    return step;
  }

  function destroyBlock(block) {
    if (!block) return;
    if (block.activeTypewriter) { block.activeTypewriter.destroy(); block.activeTypewriter = null; }
    if (block.statusTyper) { block.statusTyper.destroy(); block.statusTyper = null; }
    if (Waiting && block.statusTailEl) { Waiting.detach(); Waiting.reset(); }
    try { block.el.remove(); } catch (e) {}
  }

  function formatDoneSummary(n) {
    // 1 действие, 2-4 действия, 5+ действий — basic RU plural.
    var mod10 = n % 10, mod100 = n % 100;
    var word;
    if (mod10 === 1 && mod100 !== 11) word = 'действие';
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) word = 'действия';
    else word = 'действий';
    return 'Успешно выполнено ' + n + ' ' + word;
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

  // Replay a finalised assistant block from stored events. Text-events
  // render instantly via Markdown.render; consecutive done tool-events
  // accumulate into a single tool-cluster (one marker + chip list); then
  // collapseClusters folds clusters with 2+ chips behind a summary toggle.
  function renderFinalizedBlock(events) {
    var block = addAssistantBlock(false);   // static — no live tail, no player
    var openCluster = null;
    var hadAttempt = false;
    var anyDone = false;
    var cancelledLabel = null;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.kind === 'text') {
        if (!ev.text) continue;
        openCluster = null;        // text closes the active cluster
        var step = document.createElement('div');
        step.className = 'asst-step asst-step--text';
        if (ev.error) step.classList.add('error');
        var marker = document.createElement('span');
        marker.className = 'asst-step__marker';
        var content = document.createElement('div');
        content.className = 'asst-step__content';
        content.innerHTML = Markdown.render(ev.text);
        step.appendChild(marker);
        step.appendChild(content);
        block.stepsEl.appendChild(step);
      } else if (ev.kind === 'tool') {
        hadAttempt = true;
        if (ev.state === 'done') {
          anyDone = true;
          if (!openCluster) {
            openCluster = createToolCluster();
            block.stepsEl.appendChild(openCluster);
          }
          openCluster.querySelector('.asst-tool-cluster__chips').appendChild(makeToolChip(ev));
        } else if (ev.state === 'cancelled') {
          cancelledLabel = ev.doneLabel || ev.activeLabel || 'Запрос был отменён';
        }
        // failed (error) — not rendered (per design)
      }
    }
    collapseClusters(block.stepsEl);
    if (cancelledLabel) {
      block.stepsEl.appendChild(makeEndChip('cancelled', cancelledLabel, null));
    } else if (hadAttempt && !anyDone) {
      block.stepsEl.appendChild(makeEndChip('error', 'Не удалось выполнить запрос', null));
    }
    block.finalized = true;
    return block;
  }

  // Build a LIVE block from stored events when the user returns to a chat
  // whose turn is still being processed. Rebuilds the timeline instantly
  // (typewriters get flushed) and then re-attaches the status-tail so
  // subsequent stream deltas continue to animate into the latest text-step.
  function rebuildLiveBlock(events) {
    var block = addAssistantBlock();
    block.persisted = true;
    var lastTextStreamer = null;
    var pendingChipEl = null;
    var openCluster = null;
    // Find the index of the LAST text event — only that one stays as an
    // open streamer (subsequent stream chunks continue into it). All
    // earlier text-events are frozen (flush — no cursor).
    var lastTextIdx = -1;
    for (var ti = events.length - 1; ti >= 0; ti--) {
      if (events[ti].kind === 'text') { lastTextIdx = ti; break; }
    }
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.kind === 'text') {
        if (!ev.text) continue;
        openCluster = null;        // text closes the cluster
        var step = document.createElement('div');
        step.className = 'asst-step asst-step--text';
        if (ev.error) step.classList.add('error');
        var marker = document.createElement('span');
        marker.className = 'asst-step__marker';
        var content = document.createElement('div');
        content.className = 'asst-step__content';
        step.appendChild(marker);
        step.appendChild(content);
        block.stepsEl.appendChild(step);
        var streamer = Typewriter.create(content, { cps: 120, onUpdate: scrollToBottom });
        if (i === lastTextIdx) {
          streamer.seed(ev.text);
          lastTextStreamer = streamer;
        } else {
          streamer.push(ev.text);
          streamer.flush();
          lastTextStreamer = null;   // earlier text-events don't take new chunks
        }
      } else if (ev.kind === 'tool') {
        if (ev.state === 'done') {
          if (!openCluster) {
            openCluster = createToolCluster();
            block.stepsEl.appendChild(openCluster);
          }
          openCluster.querySelector('.asst-tool-cluster__chips').appendChild(makeToolChip(ev));
          lastTextStreamer = null;
        } else if (ev.state === 'active') {
          // The currently-running tool — keep its chip in memory only, no
          // DOM yet. When onToolResult fires on the live stream it either
          // reveals it into the active cluster (success) or drops it (error).
          pendingChipEl = makeToolChip(ev);
          lastTextStreamer = null;
        }
        // error / cancelled — not shown in feed
      }
    }
    block.activeTypewriter = lastTextStreamer;
    block.activeCluster = openCluster;
    block.pendingChip = pendingChipEl;
    // Drive the status-tail.
    if (currentPendingAsk) {
      setStatusTail(block, 'Задаю вопрос…', 'asking');
    } else if (events.length === 0) {
      setStatusTail(block, 'Думаю…', 'thinking');
    } else {
      var lastTool = null;
      for (var k = events.length - 1; k >= 0; k--) {
        if (events[k].kind === 'tool') { lastTool = events[k]; break; }
      }
      if (lastTool && lastTool.state === 'active') {
        setStatusTail(block, lastTool.activeLabel || 'Работаю…', 'working');
      } else {
        setStatusTail(block, 'Думаю…', 'thinking');
      }
    }
    return block;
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
    currentBlock = null;

    var chat = Store.getActive();
    if (!chat || chat.messages.length === 0) {
      renderEmptyState();
      return;
    }

    // If we're entering the chat the CLI is currently processing, the last
    // 'turn' is OPEN — rebuild as live so stream deltas continue into it.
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
      } else if (m.role === 'interrupt') {
        addInterruptRow(m.text);
      } else if (m.role === 'ask') {
        // Transient UI — not replayed into history scroll.
      } else if (m.role === 'turn') {
        var events = (m.events || []).map(function (ev) {
          if (ev.kind === 'text') {
            return { kind: 'text', text: ev.text || '', error: !!ev.error };
          }
          return {
            kind: 'tool',
            toolName:     ev.toolName,
            args:         ev.args,
            state:        ev.state || 'done',
            activeLabel:  ev.activeLabel || '',
            doneLabel:    ev.doneLabel   || ev.activeLabel || '',
            errorText:    ev.errorText   || null
          };
        });
        if (idx === openTurnIdx) {
          currentBlock = rebuildLiveBlock(events);
        } else {
          renderFinalizedBlock(events);
        }
      } else if (m.role === 'status') {
        // Legacy single-row status format from older chat history.
        if (m.state === 'done' || m.state === 'error') {
          renderFinalizedBlock([{
            kind: 'tool',
            toolName: 'legacy',
            args: null,
            state: m.state,
            activeLabel: m.label || '',
            doneLabel:   m.label || (m.state === 'done' ? 'Готово' : 'Ошибка'),
            errorText:   m.errorDetails || null
          }]);
        }
      }
    });

    scrollToBottom();
  }


  // ── Empty state ───────────────────────────────────────
  // Quick-action buttons are user-editable (title + the prompt they insert)
  // and persisted in Settings under 'quickActions'. Defaults seed the first run.
  var DEFAULT_QUICK_ACTIONS = [
    { title: 'Создать солид',     prompt: 'Создай красный солид «TEST»' },
    { title: 'Обзор проекта',     prompt: 'Расскажи, что находится в моём проекте' },
    { title: 'Wiggle на позицию', prompt: 'Применить выражение wiggle на позицию активного слоя' }
  ];
  // Pencil from assets/SVG-ico/SideBar-Chats/pencil-2.svg (fill-based, tinted
  // via currentColor) — same glyph the sidebar uses for "rename".
  var QA_PENCIL_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">' +
      '<path d="M22.987,5.451c-.028-.177-1.767-1.464-2.928-1.157-1.132-2.753-1.412-2.931-1.44-.237-.039-.479,.011-.682,.137-.118,.073-2.954,1.849-8.712,7.566C3.135,14.807,1.545,17.213,1.48,17.312c-.091,.14-.146,.301-.159,.467l-.319,4.071c-.022,.292,.083,.578,.29,.785,.188,.188,.443,.293,.708,.293,.025,0,.051,0,.077-.003l4.101-.316c.165-.013,.324-.066,.463-.155,.1-.064,2.523-1.643,8.585-7.662,5.759-5.718,7.548-8.535,7.622-8.652,.128-.205,.178-.45,.14-.689Zm-9.17,7.922c-4.93,4.895-7.394,6.78-8.064,7.263l-2.665,.206,.206-2.632c.492-.672,2.393-3.119,7.312-8.004,1.523-1.512,2.836-2.741,3.942-3.729,.01,.002,.02,.004,.031,.006,.012,.002,1.237,.214,2.021,.98,.772,.755,.989,1.93,.995,1.959,0,.004,.002,.007,.002,.011-.999,1.103-2.245,2.416-3.78,3.94Zm5.309-5.684c-.239-.534-.597-1.138-1.127-1.656-.524-.513-1.134-.861-1.674-1.093,1.139-.95,1.908-1.516,2.309-1.797,.419,.124,1.049,.377,1.481,.8,.453,.456,.695,1.081,.81,1.469-.285,.4-.851,1.159-1.798,2.278Z"/>' +
    '</svg>';

  function getQuickActions() {
    var qa = global.AEAgentSettings ? global.AEAgentSettings.get('quickActions', null) : null;
    if (Array.isArray(qa) && qa.length) {
      return qa.map(function (x) {
        return { title: String((x && x.title) || ''), prompt: String((x && x.prompt) || '') };
      });
    }
    return DEFAULT_QUICK_ACTIONS.map(function (x) { return { title: x.title, prompt: x.prompt }; });
  }
  function saveQuickActions(arr) {
    if (global.AEAgentSettings) global.AEAgentSettings.set('quickActions', arr);
  }

  // The chat we last messaged (tracked in send()), if it still exists, has
  // messages, and isn't the chat we're already in. Null → no button shown.
  function getLastSessionChat() {
    if (!global.AEAgentSettings) return null;
    var id = global.AEAgentSettings.get('lastActiveChatId', null);
    if (!id) return null;
    var act = Store.getActive();
    if (act && act.id === id) return null;
    var chat = Store.getChat(id);
    if (!chat || !chat.messages || chat.messages.length === 0) return null;
    return chat;
  }

  function insertPromptIntoComposer(text) {
    if (!els.input) return;
    els.input.textContent = text;
    els.input.dispatchEvent(new Event('input'));
    els.input.focus();
    var range = document.createRange();
    range.selectNodeContents(els.input);
    range.collapse(false);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Small modal: edit one quick-action's title + prompt. Self-contained
  // (own shade + card appended to body), saves to Settings, re-renders.
  function openQuickActionEditor(index) {
    var actions = getQuickActions();
    var item = actions[index] || { title: '', prompt: '' };

    var shade = document.createElement('div');
    shade.className = 'qa-edit-shade';
    var card = document.createElement('div');
    card.className = 'qa-edit';
    card.innerHTML =
      '<div class="qa-edit__head">Быстрое действие</div>' +
      '<label class="qa-edit__label">Название</label>' +
      '<input class="qa-edit__name" type="text" maxlength="80">' +
      '<label class="qa-edit__label">Запрос</label>' +
      '<textarea class="qa-edit__prompt" rows="4" maxlength="4000"></textarea>' +
      '<div class="qa-edit__actions">' +
        '<button class="qa-edit__btn qa-edit__cancel" type="button">Отмена</button>' +
        '<button class="qa-edit__btn qa-edit__save" type="button">Сохранить</button>' +
      '</div>';
    document.body.appendChild(shade);
    document.body.appendChild(card);

    var nameEl   = card.querySelector('.qa-edit__name');
    var promptEl = card.querySelector('.qa-edit__prompt');
    nameEl.value   = item.title  || '';
    promptEl.value = item.prompt || '';
    setTimeout(function () { nameEl.focus(); nameEl.select(); }, 0);

    // Grow the prompt field with its content up to a cap, then scroll — same
    // feel as the chat composer (no drag-resize handle).
    function autoGrowPrompt() {
      promptEl.style.height = 'auto';
      promptEl.style.height = Math.min(promptEl.scrollHeight, 160) + 'px';
    }
    promptEl.addEventListener('input', autoGrowPrompt);
    autoGrowPrompt();

    function close() {
      try { shade.remove(); } catch (e) {}
      try { card.remove(); } catch (e) {}
      document.removeEventListener('keydown', onKey, true);
    }
    function save() {
      var title  = nameEl.value.trim();
      var prompt = promptEl.value.trim();
      if (!title && !prompt) { close(); return; }   // both blank → leave as-is
      if (!title)  title  = prompt;                  // fall back so neither is empty
      if (!prompt) prompt = title;
      var arr = getQuickActions();
      while (arr.length <= index) arr.push({ title: '', prompt: '' });
      arr[index] = { title: title, prompt: prompt };
      saveQuickActions(arr);
      close();
      refreshEmptyState();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    }
    shade.addEventListener('click', close);
    card.querySelector('.qa-edit__cancel').addEventListener('click', close);
    card.querySelector('.qa-edit__save').addEventListener('click', save);
    document.addEventListener('keydown', onKey, true);
  }

  // Re-render the empty state in place (after editing a quick action).
  function refreshEmptyState() {
    if (!els.messages) return;
    var existing = els.messages.querySelector('.empty');
    if (!existing) return;
    existing.remove();
    renderEmptyState();
  }

  function renderEmptyState() {
    if (!els.messages) return;
    if (els.messages.querySelector('.empty')) return;

    var emptyEl = document.createElement('div');
    emptyEl.className = 'empty';
    emptyEl.innerHTML =
      '<div class="empty-ic">' +
        '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
        '</svg>' +
      '</div>' +
      '<h2 class="empty-h">Жду ваших указаний</h2>' +
      '<div class="chips"></div>';
    var chipsEl = emptyEl.querySelector('.chips');

    getQuickActions().forEach(function (act, i) {
      var chip = document.createElement('div');
      chip.className = 'chip';
      chip.dataset.prompt = act.prompt;

      var label = document.createElement('span');
      label.className = 'chip-label';
      label.textContent = act.title || act.prompt;
      chip.appendChild(label);

      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'chip-edit';
      edit.setAttribute('aria-label', 'Редактировать');
      edit.innerHTML = '<span class="chip-edit__ic" aria-hidden="true"></span>';
      chip.appendChild(edit);

      chip.addEventListener('click', function () {
        insertPromptIntoComposer(chip.dataset.prompt);
      });
      edit.addEventListener('click', function (e) {
        e.stopPropagation();
        openQuickActionEditor(i);
      });
      chipsEl.appendChild(chip);
    });

    // 4th, accent button — jump back to the last messaged chat.
    var last = getLastSessionChat();
    if (last) {
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'chip chip--accent';
      back.textContent = 'Вернуться к последней сессии';
      back.addEventListener('click', function () { switchChat(last.id); });
      chipsEl.appendChild(back);
    }

    els.messages.appendChild(emptyEl);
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
    currentBlock = null;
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
    showUsage: showUsage,
    refreshSubscriptionGate: refreshSubscriptionGate,
    // Back-compat shim used by main.js logout flow.
    resetChat: function () { startNewChat(); }
  };
})(window);

// Chat UI driven by ChatStore. All messages persist to localStorage; switching
// between chats reloads their messages from the store.
//
// Each assistant turn lives in one `.asst-block`. Inside, `.asst-steps` is a
// chronological timeline of text-steps (typewriter markdown) and tool-steps (a
// chip with a check). Tool-steps appear ONLY on success — failed calls are kept
// in the store for diagnostics but never shown. Below sits `.asst-status-tail`
// (Lottie + active label), live until finalize; on finalize done tool-steps
// collapse into one summary chip.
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
  var Guard      = global.AEAgentPromptGuard;

  var els = {};
  var mcpConfigPath = null;
  // Markdown render cache keyed on the ORIGINAL store event objects (stable in-memory refs).
  // WeakMap: GC-safe, never serialized. Keying on store originals (not .map() copies)
  // ensures hits persist across chat switches and rerenderFromStore calls.
  var mdCache = new WeakMap();
  // Auto-scroll only while the user sits at the bottom. Upward INTENT (wheel/touch)
  // disengages it instantly — before the next stream tick — so the start of a
  // scroll-up never gets yanked back. Our own programmatic scrolls are ignored via
  // a stored expected scrollTop; returning to the bottom zone re-arms it.
  var stickToBottom = true;
  var STICK_THRESHOLD_PX = 64;     // re-engage zone; wide enough that streaming line-growth won't trip it
  var expectedScrollTop = null;    // last scrollTop WE wrote — so our own scroll isn't read as user intent
  var lastScrollTop = 0;
  // The active assistant-block for the running turn (DOM refs, current
  // typewriter, open tool-cluster, live status-tail). Shape: see addAssistantBlock.
  var currentBlock = null;
  var pendingTools = {};
  // Latest `result`-event usage for the current turn; committed once on onExit
  // (the CLI may emit several result events per turn — summing double-counts).
  var lastTurnUsage = null;
  var currentPendingAsk = null;
  var askAwayTimer = null;
  var ASK_AWAY_TIMEOUT_MS = 5 * 60 * 1000;
  // Live status during a tool burst. The indicator stays on the tool animation and
  // settles back to "Думаю" only after a real idle gap (no text, no tool) of
  // SETTLE_IDLE_MS — the tiny gaps between back-to-back instant tools fall under it,
  // so the status doesn't snap to thinking between them and same-state tool
  // animations merge into one continuous play. The LABEL shows each tool name paced
  // for TEXT_SLICE_MS (readable) for up to BURST_NAME_MAX tools; a bigger burst
  // collapses to one generic line ("Работаю в проекте") so the text doesn't thrash.
  var SETTLE_IDLE_MS   = 1000;
  var TEXT_SLICE_MS    = 800;
  var BURST_NAME_MAX   = 1;  // 1 tool → show its name; 2+ in a row → one generic line
  var statusMode       = 'thinking'; // 'thinking' | 'typing' — both use the thinking lottie
  // "Думаю" becomes "Планирую" once a single uninterrupted think runs this long.
  var PLAN_AFTER_MS    = 10000;
  var planTimer        = null;
  var thinkingIsLong   = false;
  var burstCount       = 0;
  var burstLabels      = [];     // tool names collected this burst (≤max path)
  var burstIdx         = 0;      // which collected name is shown (paced)
  var burstGeneric     = false;  // burst exceeded BURST_NAME_MAX → showing generic line
  var burstPaceTimer   = null;   // paces through burstLabels while the tool phase is visible
  var burstSettleTimer = null;   // arms the return to "Думаю"
  var specialLabel     = '';     // label for a standalone phase (vision/asking) — kept out of the burst
  var sending = false;
  // Chat the active CLI was spawned for. Decides whether a chat-mgmt action
  // (switch/delete) must kill the CLI or can let it run.
  var processingChatId = null;
  // True between stop() and the next send(). Swallows the spurious onError from
  // an intentional kill (Claude exits code null → "[ошибка: ...code null]").
  var userAborted = false;
  // True between guardTrip() and the next send(). Halts stream-callback processing
  // for a turn the output guard already killed (set in onText before guardTrip).
  var guardTripped = false;
  // Carries the failed-classification from onResult to onExit so telemetry can
  // stamp the turn outcome (the CLI may emit several result events per turn).
  var turnFailed = false;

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

    // Stick-to-bottom while streaming, without fighting the user. Upward input
    // disengages on the FIRST event (beats the next stream tick); the scroll
    // listener only re-engages near the bottom and ignores our own scrolls.
    if (els.messages) {
      var msgs = els.messages;
      msgs.addEventListener('wheel', function (e) {
        if (e.deltaY < 0 && msgs.scrollHeight > msgs.clientHeight) stickToBottom = false;
      }, { passive: true });
      var touchY = 0;
      msgs.addEventListener('touchstart', function (e) {
        if (e.touches && e.touches.length) touchY = e.touches[0].clientY;
      }, { passive: true });
      msgs.addEventListener('touchmove', function (e) {
        if (e.touches && e.touches.length) {
          if (e.touches[0].clientY > touchY && msgs.scrollHeight > msgs.clientHeight) stickToBottom = false;
          touchY = e.touches[0].clientY;
        }
      }, { passive: true });
      msgs.addEventListener('scroll', function () {
        // Our own scrollToBottom write — not a user action.
        if (expectedScrollTop !== null && Math.abs(msgs.scrollTop - expectedScrollTop) <= 2) {
          expectedScrollTop = null;
          lastScrollTop = msgs.scrollTop;
          return;
        }
        var dist = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight;
        // Re-engage whenever we're at/near the bottom — even if scrollTop ticked
        // DOWN. A content shrink (long bubble collapsing to 6 lines, status tail
        // removed) clamps scrollTop and would otherwise read as a user scroll-up,
        // killing follow right after send. Disengage only on an upward move that
        // ALSO leaves the bottom zone (e.g. scrollbar drag up). Wheel/touch above
        // still disengage instantly — scrolling up mid-stream keeps working.
        if (dist <= STICK_THRESHOLD_PX) stickToBottom = true;
        else if (msgs.scrollTop < lastScrollTop) stickToBottom = false;
        lastScrollTop = msgs.scrollTop;
      }, { passive: true });
    }

    // Links open via CEP in the system browser — target="_blank" is a no-op in CEF panels.
    if (els.messages) {
      els.messages.addEventListener('click', function (e) {
        var a = e.target && e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        e.preventDefault();
        var url = a.getAttribute('href');
        if (Cs && Cs.csInterface && url) Cs.csInterface.openURLInDefaultBrowser(url);
      });
    }

    if (Waiting) {
      Waiting.init('./assets/plugin_loops.json');
      // Text follows the animation: set the status label when each lottie phase
      // actually starts, so the word and the circle never disagree.
      if (Waiting.onTransition) Waiting.onTransition(onStatusTransition);
    }

    // Lock overlay CTA jumps to the chat the CLI is processing (only one CLI
    // turn runs at a time).
    var goBtn = document.getElementById('chatLockGoActive');
    if (goBtn) {
      goBtn.addEventListener('click', function () {
        if (processingChatId) switchChat(processingChatId);
      });
    }

    // Subscribe to ask-bus. Each emit is ONE ae_ask_user call (1-3 typed
    // questions). The ask belongs to the chat whose CLI turn produced it, not
    // whatever chat the user is currently viewing behind the lock overlay.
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
        return true;   // claimed: ask was rendered for the processing chat
      });

      // On active-chat change: show only this chat's scoped UI. If the user
      // navigated away from a chat with a pending ask, start a 5-min timer to
      // force-close it if they don't return.
      var lastActiveId = null;
      Store.subscribe(function () {
        var act = Store.getActive();
        var newId = act ? act.id : null;
        if (newId === lastActiveId) return;
        lastActiveId = newId;
        updateLockOverlay();
        syncComposerForActiveChat();
        // Show only DOM tagged via markChatScoped() for this chat.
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

    // Cancel orphan active events from a previous session (panel/AE closed
    // mid-turn, ask left unanswered) before any rendering.
    if (Store.cleanupActiveOnBoot) Store.cleanupActiveOnBoot();

    // Always start a fresh chat on panel open; previous chats stay in the sidebar.
    Store.createChat();
    rerenderFromStore();
  }

  function onKeyDown(e) {
    // The open @-mention picker owns nav keys (arrows/Enter/Esc) — let it
    // consume them before our Enter→send fires.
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
    // Shift+Enter inserts a literal '\n'. Without this, the browser inserts
    // <br>/<div> wrappers and textContent loses the newline on send.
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
    // Pending ask showing → drop its row + resolve Bus; stop = "abandon, don't
    // answer" (same as the X close button).
    if (currentPendingAsk && currentPendingAsk.removeFromUI) {
      currentPendingAsk.removeFromUI();
    }
    var targetChatId = processingChatId || (Store.getActive() && Store.getActive().id);
    if (currentBlock) {
      if (targetChatId) {
        // Mark an interrupted tool cancelled (store integrity), then ALWAYS
        // record a stop marker so replay rebuilds the "Запрос остановлен" row.
        if (lastActiveToolEvent(targetChatId)) {
          Store.updateLastEventInLastTurn(targetChatId, { state: 'cancelled', errorText: null });
        }
        Store.addEventToLastTurn(targetChatId, userCancelMarker());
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

  // Most recent tool event in 'active' state, searching backwards. Text-events
  // are skipped (they have no state).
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

  // Subtle gray system-info line for "Процесс прерван" (stop) and ask-timeout.
  // Persisted to history via role: 'interrupt' + text.
  function addInterruptRow(text) {
    if (!els.messages) return;
    var row = document.createElement('div');
    row.className = 'chat-interrupt';
    row.textContent = text || AEAgentL10n.t('status.process_interrupted');
    els.messages.appendChild(row);
    scrollToBottom();
  }

  function setSending(v) {
    sending = v;
    syncComposerForActiveChat();
    updateLockOverlay();
  }

  // True when the user is viewing the chat the CLI is processing. Module state
  // (sending, currentBlock) only matters when the view matches.
  function isViewingProcessingChat() {
    var act = Store.getActive();
    return !!(act && processingChatId && act.id === processingChatId);
  }

  // Composer streaming visuals (stop-icon, is-streaming, read-only input) apply
  // only in the processing chat; elsewhere the composer behaves as idle.
  function syncComposerForActiveChat() {
    var inProc = isViewingProcessingChat() && sending;
    if (els.input) els.input.contentEditable = inProc ? 'false' : 'true';
    Composer.setSending(inProc);
    var composerEl = els.input && els.input.closest('.composer');
    if (composerEl) composerEl.classList.toggle('is-streaming', inProc);
    // Block keyboard reach (Tab+Enter) to lockable controls — the overlay only
    // stops the mouse. Stop-button sits outside .composer-bar so it stays
    // reachable. `inert` is a no-op on Chromium <102 (overlay still covers mouse).
    var barEl = composerEl && composerEl.querySelector('.composer-bar');
    if (barEl) barEl.inert = inProc;
  }

  // Tag a DOM element as belonging to one chat. The Store.subscribe handler
  // shows/hides every '.chat-scoped[data-chat-id]' on chat switch.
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

  // Start time of the open turn — origin for the live run-timer.
  function getOpenTurnStartedAt(chatId) {
    var c = Store.getChat(chatId);
    if (!c) return null;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') {
        return c.messages[i].startedAt != null ? c.messages[i].startedAt : null;
      }
      if (c.messages[i].role === 'user') return null;
    }
    return null;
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

  // Plan can't run the agent. Claude Code needs Pro/Max; otherwise a turn fails
  // with a raw error, so we don't spawn it (see blockSendNoPlan / finalizeMaybeSubscription).
  var agentUnavailable = false;

  function openUpgrade() {
    var url = (global.AEAgentConfig && global.AEAgentConfig.CLAUDE_UPGRADE_URL) ||
              'https://claude.ai/settings/billing';
    if (Cs && Cs.csInterface && url) Cs.csInterface.openURLInDefaultBrowser(url);
  }

  // Re-evaluated per login. Force-fetches the profile (bypass cache) so a
  // re-login with a different account isn't judged by the previous plan.
  // Fail-open: flag stays false unless profile EXPLICITLY reports no Pro AND no
  // Max, so a transient error never blocks a paying user.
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
  // reopen renderFinalizedBlock renders it as a "✕ Запрос был отменён" row.
  function subscriptionCancelMarker() {
    return {
      kind: 'tool', toolName: '_subscription_cancel', state: 'cancelled',
      labelKey: 'status.request_cancelled_alt',   // store the key, not the text → re-localizes on render
      activeLabel: AEAgentL10n.t('status.request_cancelled_alt'), doneLabel: AEAgentL10n.t('status.request_cancelled_alt'), errorText: null
    };
  }

  // User pressed Stop. Persisted so reopening the chat rebuilds the
  // "Запрос остановлен" row even if no tool was mid-flight at stop time.
  function userCancelMarker() {
    return {
      kind: 'tool', toolName: '_user_cancel', state: 'cancelled',
      labelKey: 'status.request_cancelled',   // store the key, not the text → re-localizes on render
      activeLabel: AEAgentL10n.t('status.request_cancelled'), doneLabel: AEAgentL10n.t('status.request_cancelled'), errorText: null
    };
  }

  // Output guard caught a near-verbatim leak. Mirrors userCancelMarker but tagged
  // so replay shows the refusal placard, not a failed turn.
  function guardCancelMarker() {
    return {
      kind: 'tool', toolName: '_guard_cancel', state: 'cancelled',
      labelKey: 'guard.cancelled',
      activeLabel: AEAgentL10n.t('guard.cancelled'), doneLabel: AEAgentL10n.t('guard.cancelled'), errorText: null
    };
  }

  // Output guard tripped: kill the turn, erase the leaked tail from store + DOM,
  // and replace it with a refusal placard. Mirrors stop(), with two differences:
  // the leaked trailing text is REMOVED (not flushed), and the typewriter is
  // destroy()ed (not aborted) so its final render never paints the leak.
  function guardTrip(chatId) {
    if (guardTripped) return;   // idempotent — onText already short-circuits, this is belt-and-suspenders
    guardTripped = true;
    userAborted = true;                 // suppress the spurious onError from the kill
    Cli.abort();
    if (currentPendingAsk && currentPendingAsk.removeFromUI) currentPendingAsk.removeFromUI();
    if (lastActiveToolEvent(chatId)) {
      Store.updateLastEventInLastTurn(chatId, { state: 'cancelled', errorText: null });
    }
    Store.removeTrailingTextEvent(chatId);                 // drop the leaked (partial) text
    Store.addEventToLastTurn(chatId, guardCancelMarker()); // closed as cancelled, not failed
    Store.addMessage(chatId, { role: 'interrupt', labelKey: 'guard.placard' });
    if (currentBlock && isViewingProcessingChat()) {
      if (currentBlock.activeTypewriter) {
        currentBlock.activeTypewriter.destroy();   // destroy, NOT abort — no final render of the leak
        currentBlock.activeTypewriter = null;
      }
      if (currentBlock.activeTextStepEl) {
        try { currentBlock.activeTextStepEl.remove(); } catch (e) {}
        currentBlock.activeTextStepEl = null;
      }
      finalizeBlock(currentBlock, { cancelled: true });   // endTurn happens inside (first-write-wins)
      addInterruptRow(AEAgentL10n.t('guard.placard'));
    }
    setSending(false);
    currentBlock = null;
  }

  // In-chat upgrade notice. EPHEMERAL: DOM-only, never stored or sent to Claude.
  // On reopen the cancel marker above renders in its place.
  function renderSubscriptionNotice() {
    if (!els.messages) return;
    var el = document.createElement('div');
    el.className = 'sub-notice';
    var msg = document.createElement('div');
    msg.className = 'sub-notice__msg';
    msg.textContent = AEAgentL10n.t('errors.subscription_required');
    var actions = document.createElement('div');
    actions.className = 'sub-notice__actions';
    var upgrade = document.createElement('button');
    upgrade.type = 'button';
    upgrade.className = 'btn btn--primary sub-notice__btn';
    upgrade.textContent = AEAgentL10n.t('status.upgrade_button');
    upgrade.addEventListener('click', openUpgrade);
    actions.appendChild(upgrade);
    el.appendChild(msg);
    el.appendChild(actions);
    els.messages.appendChild(el);
    scrollToBottom();
  }

  // Send on a plan that can't run the agent. User message is already saved; we
  // do NOT spawn the CLI. Persist the cancel marker, show the ephemeral notice.
  function blockSendNoPlan(chat) {
    Store.startTurn(chat.id, subscriptionCancelMarker());
    Store.addMessage(chat.id, { role: 'interrupt' });   // gray "Процесс прерван" — persists in place of the cancel cell
    renderSubscriptionNotice();
    addInterruptRow();                                   // show it live too (send happens in the active chat)
  }

  // Send while a usage window is already exhausted: don't spawn the CLI (it would
  // just fail). Persist a gray notice (invisible to the agent — chat history is
  // never sent back) in place of a turn; the user's message bubble stays.
  function blockSendLimit(chat, st) {
    var text = global.AEAgentUsage.limitText(st);
    Store.addMessage(chat.id, { role: 'interrupt', text: text });
    var act = Store.getActive();
    if (act && act.id === chat.id) addInterruptRow(text);
  }

  function proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions) {
    if (agentUnavailable) { blockSendNoPlan(chat); return; }
    var U = global.AEAgentUsage;
    var go = function () { _continueSend(chat, structuredText, pendingAttachments, hasMentions); };
    // Pre-send limit gate: cached usage is kept warm by the 1-min sidebar poll.
    // On any uncertainty we proceed and let the mid-turn catch handle a real limit.
    if (!U || !U.fetch || !U.limitState) { go(); return; }
    U.fetch().then(function (u) {
      var st = U.limitState(u);
      if (st) blockSendLimit(chat, st);
      else go();
    }).catch(go);
  }

  // A turn failed: re-check the plan (force-fresh) to tell a lapsed subscription
  // apart from a real error. Plan gone → finalize quietly + persist cancel
  // marker + ephemeral notice. Else run onRed (the normal red-error finalize).
  function finalizeMaybeSubscription(block, chatId, onRed) {
    var U = global.AEAgentUsage;
    if (!U || !U.profile) { onRed(); return; }
    U.profile(true).then(function (p) {
      var a = p && p.account;
      var noPlan = !!(a && a.has_claude_pro === false && a.has_claude_max === false);
      if (noPlan) {
        agentUnavailable = true;
        finalizeBlock(block, { chatId: chatId });
        if (chatId) {
          Store.addEventToLastTurn(chatId, subscriptionCancelMarker());
          Store.addMessage(chatId, { role: 'interrupt' });   // gray note in place of the cancel cell
        }
        renderSubscriptionNotice();
        var act = Store.getActive();
        if (act && act.id === chatId) addInterruptRow();      // show it live too
      } else {
        onRed();
      }
    }).catch(onRed);
  }

  // A turn failed. First check whether a usage limit caused it (→ gray notice,
  // no red error, invisible to the agent); else fall through to the
  // subscription/real-error path unchanged. Mirrors the subscription finalize.
  function finalizeFailure(block, chatId, onRed) {
    var U = global.AEAgentUsage;
    if (!U || !U.fetch || !U.limitState) { finalizeMaybeSubscription(block, chatId, onRed); return; }
    U.fetch(true).then(function (u) {
      var st = U.limitState(u);
      if (!st) { finalizeMaybeSubscription(block, chatId, onRed); return; }
      var text = U.limitText(st);
      finalizeBlock(block, { chatId: chatId });               // no red end-chip
      if (chatId) {
        Store.addEventToLastTurn(chatId, userCancelMarker()); // suppress red on replay
        Store.addMessage(chatId, { role: 'interrupt', text: text });
      }
      var act = Store.getActive();
      if (act && act.id === chatId) addInterruptRow(text);
    }).catch(function () { finalizeMaybeSubscription(block, chatId, onRed); });
  }

  function send() {
    // displayText: visible text with @-mention chips as "@Comp::Layer" labels
    //   (stored + shown in the bubble).
    // structuredText: chips expanded to full refs (compIndex/layerIndex/layerId/
    //   propertyPath), sent to Claude so it can call mutation tools without first
    //   calling ae_get_comp_info etc.
    var displayText    = (typeof Composer.getDisplayText    === 'function')
      ? Composer.getDisplayText().trim()
      : (els.input.innerText || '').trim();
    var structuredText = (typeof Composer.getStructuredText === 'function')
      ? Composer.getStructuredText().trim()
      : displayText;

    // "/usage" shows subscription limits in-panel, client-side only.
    if (displayText.toLowerCase() === '/usage') {
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      showUsage();
      return;
    }

    // Read BEFORE Composer.clearText() — chips are gone from the DOM after.
    var hasMentions = (typeof Composer.hasMentions === 'function')
      ? Composer.hasMentions() : false;
    // Chip labels for the sent bubble — read now (Composer.clearText() wipes them).
    var mentionLabels = (typeof Composer.getMentionLabels === 'function')
      ? Composer.getMentionLabels() : [];

    var pendingAttachments = (typeof Composer.getAttachments === 'function')
      ? Composer.getAttachments() : [];
    if (!displayText && pendingAttachments.length === 0) return;

    var chat = Store.getActive();
    if (!chat) {
      chat = Store.createChat();
    }

    // Remember last-messaged chat for the empty-state "return to last session" button.
    if (global.AEAgentSettings) global.AEAgentSettings.set('lastActiveChatId', chat.id);

    clearEmptyState();
    // Per-message id, also the on-disk folder name:
    //   <PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/<filename>
    var msgId = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

    // Copy attachments to disk first, THEN store the message with disk paths,
    // THEN spawn the CLI — one render path that always reads from disk.
    var persistPromise = pendingAttachments.length > 0 && global.AEAgentAttachments
      ? global.AEAgentAttachments.persist(chat.id, msgId, pendingAttachments)
      : Promise.resolve([]);

    persistPromise.then(function (metaArr) {
      var userMsg = { id: msgId, role: 'user', text: displayText };
      if (metaArr && metaArr.length) userMsg.attachments = metaArr;
      if (mentionLabels.length) userMsg.mentions = mentionLabels;
      Store.addMessage(chat.id, userMsg);
      addUserBubble(displayText, metaArr, mentionLabels);
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions);
    }).catch(function (e) {
      console.warn('[chat] attachments persist failed:', e && e.message);
      // Continue anyway — message goes through without persisted thumbnails.
      var failMsg = { id: msgId, role: 'user', text: displayText };
      if (mentionLabels.length) failMsg.mentions = mentionLabels;
      Store.addMessage(chat.id, failMsg);
      addUserBubble(displayText, [], mentionLabels);
      Composer.clearText();
      if (typeof Composer.clearAttachments === 'function') Composer.clearAttachments();
      proceedOrBlock(chat, structuredText, pendingAttachments, hasMentions);
    });
  }

  function _continueSend(chat, text, pendingAttachments, hasMentions) {
    processingChatId = chat.id;
    setSending(true);

    // Mentions rule is sticky per chat: once @-mentions appear, keep it on for
    // the rest of the chat. Otherwise the system prompt flip-flops turn to turn,
    // and every change busts the cached prefix → full transcript reprocess.
    if (hasMentions) Store.setMentionsLatched(chat.id);
    var mentionsActive = !!hasMentions || Store.getMentionsLatched(chat.id);

    currentBlock = null;
    pendingTools = {};
    lastTurnUsage = null;
    userAborted = false;
    guardTripped = false;
    turnFailed = false;
    if (Guard) Guard.beginTurn();
    if (global.AEAgentTelemetry) { try { global.AEAgentTelemetry.beginTurn(); } catch (e) {} }

    // Immediate "Думаю…" indicator. Persist the empty turn now so switching
    // away and back can rebuild a live block; empty turns get pruned in onResult.
    statusMode = 'thinking';
    cancelPlanLabel(); thinkingIsLong = false;   // new turn — restart the Думаю→Планирую watch
    resetBurst();
    // Persist the turn (with its start time) BEFORE building the block, so the
    // block reads startedAt from the open turn and the run-timer ticks from 0.
    Store.startTurn(chat.id, null, Date.now());
    currentBlock = addAssistantBlock();   // starts the thinking cycle + label + timer
    currentBlock.persisted = true;

    // Pin the system-prompt language at the first send. UI language can still
    // change later, but the agent-visible prompt stays fixed for this chat so
    // it can't flip mid-conversation (and bust the prompt cache).
    if (!chat.promptLang) Store.setPromptLang(chat.id, AEAgentL10n.getLang());

    var opts = {
      userText:      text,
      attachments:   pendingAttachments,
      mcpConfigPath: mcpConfigPath,
      model:         Composer.getModelId(),
      effort:        Composer.getEffort(),
      sessionId:     chat.sessionId,
      hasMentions:   mentionsActive,
      promptLang:    chat.promptLang
    };

    try {
      Cli.runTurn(opts, {
        onSessionId: function (sid) {
          Store.setSessionId(chat.id, sid);
        },
        onText: function (delta) {
          if (guardTripped) return;
          if (Guard && Guard.feed(delta)) { guardTrip(chat.id); return; }
          cancelPlanLabel();                    // text → leaving "Думаю"
          Store.appendTextToLastTurn(chat.id, delta);
          if (!isViewingProcessingChat()) return;
          statusMode = 'typing';                // visible text → "Печатаю"
          if (!currentBlock) currentBlock = addAssistantBlock();
          appendTextStepDelta(currentBlock, delta);
          // Enqueue the thinking phase (it plays after any pending tool cycle); the
          // transition sets "Печатаю". If thinking is already on screen, set it now.
          if (Waiting) {
            Waiting.play('thinking');
            if (Waiting.currentState() === 'thinking') {
              setStatusTailText(currentBlock, AEAgentL10n.t('status.typing_label'));
            }
          } else {
            setStatusTailText(currentBlock, AEAgentL10n.t('status.typing_label'));
          }
        },
        onToolUse: function (tool) {
          if (guardTripped) return;
          if (Guard) Guard.onBlockBoundary();
          cancelPlanLabel();                    // tool → leaving "Думаю"
          pendingTools[tool.id] = { name: tool.name, args: tool.input };
          if (global.AEAgentTelemetry) { try { global.AEAgentTelemetry.recordToolUse(tool.name); } catch (e) {} }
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
          cancelSettle();                       // a new tool cancels the pending settle to Думаю
          var toolState = toolLottieState(tool.name);
          if (Waiting) Waiting.play(toolState); // queued; always plays a full cycle
          if (currentBlock) {
            addPendingToolStep(currentBlock, ev);
            if (toolState === 'working') {
              collectTool(activeLabel);
              // Already on screen (merged burst)? refresh now; else shown on enter.
              if (Waiting && Waiting.currentState() === 'working') showBurst(currentBlock);
            } else {
              // Render/preview ('vision') and ask-user ('asking'): standalone phase,
              // its own animation + label, kept out of the working burst.
              specialLabel = activeLabel;
              if (Waiting && Waiting.currentState() === toolState) {
                setStatusTailText(currentBlock, activeLabel);
              }
            }
          }
        },
        onToolResult: function (res) {
          if (guardTripped) return;
          var pt = pendingTools[res.tool_use_id];
          if (pt && pt.name && pt.name.indexOf('ae_ask_user') >= 0 && currentPendingAsk) {
            try { currentPendingAsk.forceClose(); } catch (e) {}
          }
          var storeEvents = getOpenTurnEvents(chat.id);
          if (!lastEventIsActiveTool(storeEvents)) return;
          var errText = res.is_error ? (extractToolResultText(res.content) || AEAgentL10n.t('errors.error_generic')) : null;
          if (global.AEAgentTelemetry) {
            try {
              global.AEAgentTelemetry.recordToolResult(pt && pt.name, pt && pt.args, errText);
            } catch (e) {}
          }
          Store.updateLastEventInLastTurn(chat.id, res.is_error
            ? { state: 'error', errorText: errText }
            : { state: 'done' });
          if (!isViewingProcessingChat() || !currentBlock) return;
          cancelSettle();
          if (res.is_error) {
            if (Waiting) Waiting.play('recovering');
            removePendingToolStep(currentBlock);
            // Error → status reads "Анализирую"; set now if recovering is on screen.
            if (Waiting && Waiting.currentState() === 'recovering') {
              setStatusTailText(currentBlock, AEAgentL10n.t('status.analyzing'));
            }
          } else {
            revealPendingToolStep(currentBlock);
          }
          // Don't snap to "Думаю" now — the next tool usually follows within
          // milliseconds. Settle only after a real idle gap, so back-to-back
          // instant tools keep one continuous working animation.
          armSettle(currentBlock);
        },
        onAssistantDone: function () {},
        onResult: function (evt) {
          if (guardTripped) return;
          // Don't add per result event — the CLI can fire several result events
          // per turn, which would double-count tokens and inflate the request
          // count. Keep the latest; commit once in onExit.
          if (evt && evt.usage) lastTurnUsage = evt.usage;

          // Tool still active with no error result → treat as done.
          var storeEvents = getOpenTurnEvents(chat.id);
          if (lastEventIsActiveTool(storeEvents)) {
            Store.updateLastEventInLastTurn(chat.id, { state: 'done' });
          }

          // CLI-level failure (process/model crashed): record an event for
          // replay and force the red end-chip.
          var cliError = !!(evt && evt.is_error);
          if (cliError) {
            var errEv = {
              kind: 'tool', toolName: 'cli', args: null, state: 'error',
              activeLabel: AEAgentL10n.t('errors.error_generic'), doneLabel: AEAgentL10n.t('errors.error_generic'),
              errorText: AEAgentL10n.t('errors.error_prefix') + (evt.result || 'unknown')
            };
            if (storeEvents.length === 0) Store.startTurn(chat.id, errEv);
            else                           Store.addEventToLastTurn(chat.id, errEv);
          }

          // Re-read after the updates, then classify the outcome.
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
          // Failure (shown to user) = CLI crashed, or tools were attempted and
          // none succeeded. Recovered mid-turn errors (doneCount > 0) are NOT a
          // failure and stay hidden by design.
          var failed = cliError || (toolCount > 0 && doneCount === 0);
          // Carry to onExit for telemetry; OR across result events so a failure
          // in any snapshot sticks (the CLI may emit several per turn).
          if (failed) turnFailed = true;

          if (emptyTurn) Store.removeLastTurn(chat.id);

          var viewing = isViewingProcessingChat();
          if (!viewing) { currentBlock = null; return; }

          if (emptyTurn && !failed) {
            if (currentBlock) { destroyBlock(currentBlock); currentBlock = null; }
            return;
          }

          if (!currentBlock) currentBlock = addAssistantBlock();
          var block = currentBlock;
          var errText = cliError ? (AEAgentL10n.t('errors.error_prefix') + (evt.result || 'unknown'))
                      : (failed ? (lastErr || AEAgentL10n.t('errors.request_failed')) : null);
          withTypewriterDone(block, function () {
            if (errText) finalizeFailure(block, chat.id, function () {
              finalizeBlock(block, { forceErrorChip: errText, chatId: chat.id });
            });
            else finalizeBlock(block, { chatId: chat.id });
          });
        },
        onError: function (err) {
          if (userAborted) return;
          turnFailed = true;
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
          // Defer the red path so an async-detected subscription lapse doesn't
          // leave an "[ошибка…]" line behind.
          var showRed = function () {
            var msg = '\n\n' + AEAgentL10n.t('errors.error_bracket_prefix') + errMsg + ']';
            Store.appendTextToLastTurn(chat.id, msg, { forceNew: true, error: true });
            appendTextStepDelta(blk, msg, { forceNew: true, error: true });
            finalizeBlock(blk, { forceErrorChip: errMsg, chatId: chat.id });
          };
          withTypewriterDone(blk, function () {
            finalizeFailure(blk, chat.id, showRed);
          });
        },
        onExit: function () {
          // Flush the telemetry batch — turn is fully over. Outcome priority:
          // user-stop > failed > ok. extras: model + UI/prompt language.
          if (global.AEAgentTelemetry) {
            try {
              var outcome = userAborted ? 'aborted' : (turnFailed ? 'failed' : 'ok');
              var lang = chat.promptLang || AEAgentL10n.getLang();
              global.AEAgentTelemetry.endTurn(outcome, { model: Composer.getModelId(), lang: lang });
            } catch (e) {}
          }
          // The run-timer is closed by finalizeBlock (stamp + freeze together).
          // Only when the turn ends while the user is in ANOTHER chat is there no
          // in-view finalize — stamp the end here so the duration still persists.
          if (!isViewingProcessingChat()) Store.endTurn(chat.id, Date.now());
          // Commit this turn's token usage exactly once (latest result snapshot),
          // so "Запросов" counts turns and tokens aren't double-summed.
          if (lastTurnUsage) { Store.addUsage(chat.id, lastTurnUsage); lastTurnUsage = null; }
          // Defer "turn finished" UI (release stop button etc.) until the
          // typewriter has drained.
          var blockAtExit = currentBlock;
          withTypewriterDone(blockAtExit, function () {
            stopDurationTimer();   // safety net — finalize already froze the display
            processingChatId = null;
            setSending(false);
            currentBlock = null;
            if (els.input && document.activeElement !== els.input) els.input.focus();
          });
        }
      });
    } catch (e) {
      // Synchronous spawn failure → onExit never fires, but finalizeBlock closes
      // the run-timer (stamp + freeze) on its own. Finalize the block already on
      // screen (it owns the player/timer/typer) instead of orphaning it behind a
      // second one — that leaves the original "Думаю" tail + status-typer leaking.
      var failBlock = currentBlock || addAssistantBlock();
      finalizeBlock(failBlock, { forceErrorChip: AEAgentL10n.t('errors.spawn_error') + (e.message || e), chatId: chat.id });
      processingChatId = null;
      setSending(false);
      currentBlock = null;
    }
  }

  // True if the latest non-text event is a tool in 'active' state.
  function lastEventIsActiveTool(events) {
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i].kind === 'text') continue;
      return events[i].state === 'active';
    }
    return false;
  }

  // Run cb after the active typewriter drains (.done() then onDone), so the
  // "turn finished" UI doesn't kick in while prose is still mid-print. Fires
  // synchronously if there's no active typewriter.
  function withTypewriterDone(block, cb) {
    if (!block || !block.activeTypewriter || block.activeTypewriter.isDone()) {
      cb();
      return;
    }
    block.activeTypewriter.setOnDone(cb);
    block.activeTypewriter.done();
  }

  // ── Bubbles ────────────────────────────────────────────
  // Render bubble text, wrapping any stored @-mention labels in the same
  // .mention-chip the composer uses (visual only — display label, no payload).
  function appendTextWithMentions(container, text, mentions) {
    if (!mentions || !mentions.length) { container.appendChild(document.createTextNode(text)); return; }
    var labels = [];   // dedupe + longest-first so "@A\B" beats the "@A" prefix at a shared start
    for (var i = 0; i < mentions.length; i++) {
      if (mentions[i] && labels.indexOf(mentions[i]) === -1) labels.push(mentions[i]);
    }
    labels.sort(function (a, b) { return b.length - a.length; });
    var pos = 0;
    while (pos < text.length) {
      var bestAt = -1, bestLabel = null;
      for (var k = 0; k < labels.length; k++) {
        var at = text.indexOf(labels[k], pos);
        if (at !== -1 && (bestAt === -1 || at < bestAt)) { bestAt = at; bestLabel = labels[k]; }
      }
      if (bestAt === -1) { container.appendChild(document.createTextNode(text.slice(pos))); break; }
      if (bestAt > pos) container.appendChild(document.createTextNode(text.slice(pos, bestAt)));
      var chip = document.createElement('span');
      chip.className = 'mention-chip';
      chip.textContent = bestLabel;
      container.appendChild(chip);
      pos = bestAt + bestLabel.length;
    }
  }

  function addUserBubble(text, attachments, mentions) {
    stickToBottom = true;   // a new user message (send or replay) re-anchors to the bottom
    var row = document.createElement('div');
    row.className = 'msg-row user';
    var b = document.createElement('div');
    b.className = 'bubble user';
    if (attachments && attachments.length) {
      b.appendChild(renderAttachments(attachments));
    }
    if (text) {
      // Own div so it can be clamped to 6 lines + "show more" without touching
      // the attachments above.
      var txt = document.createElement('div');
      txt.className = 'bubble__text';
      appendTextWithMentions(txt, text, mentions);
      b.appendChild(txt);
    }
    row.appendChild(b);
    els.messages.appendChild(row);
    // Defer height-check a frame — DOM must flush before scrollHeight is correct.
    // Re-pin after the collapse: it shrinks the bubble a frame later, which would
    // otherwise leave the just-sent message clamped above the true bottom.
    requestAnimationFrame(function () { maybeCollapseBubble(b); scrollToBottom(); });
    scrollToBottom();
    return row;
  }

  // ── /usage — subscription limits in a floating modal.
  // Reuses the shared #modal/#modalBackdrop window.
  function showUsage() {
    var backdrop = document.getElementById('modalBackdrop');
    var modal    = document.getElementById('modal');
    if (!backdrop || !modal) return;

    modal.innerHTML =
      '<div class="modal-head">' +
        '<span class="modal-title">' + AEAgentL10n.t('status.limits_title') + '</span>' +
        '<button class="icon-btn sm" data-action="close" aria-label="' + AEAgentL10n.t('status.close_button') + '">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
          '</svg>' +
        '</button>' +
      '</div>' +
      '<div class="modal-body"><div class="usage-card" id="usageBody">' + AEAgentL10n.t('status.loading_limits') + '</div></div>';

    // Remove the backdrop listener on close too — the X button closes without
    // firing it, so {once:true} alone would leave it lingering on the shared
    // backdrop and later fire for unrelated composer modals.
    function closeUsage() {
      backdrop.removeEventListener('click', closeUsage);
      backdrop.hidden = true; modal.hidden = true;
    }
    modal.querySelector('[data-action="close"]').addEventListener('click', closeUsage);
    backdrop.addEventListener('click', closeUsage, { once: true });
    backdrop.hidden = false;
    modal.hidden = false;

    var body = modal.querySelector('#usageBody');
    if (!global.AEAgentUsage) { body.textContent = AEAgentL10n.t('errors.usage_module_not_loaded'); return; }
    if (global.AEAgentUsage.peek) { var snap = global.AEAgentUsage.peek(); if (snap) renderUsageInto(body, snap); }
    // Explicit "Лимиты" action → bypass the 1-min auto-throttle for a fresh pull.
    global.AEAgentUsage.fetch(true, true).then(function (u) {
      renderUsageInto(body, u);
    }).catch(function (e) {
      body.textContent = AEAgentL10n.t('errors.usage_fetch_error') + (e && e.message || e);
    });
  }

  function hasSeg(seg) { return seg && typeof seg.utilization === 'number'; }

  function renderUsageInto(card, u) {
    card.textContent = '';
    if (!u) { card.textContent = AEAgentL10n.t('status.no_usage_data'); return; }
    var added = false;

    if (hasSeg(u.five_hour)) {
      card.appendChild(usageRow(AEAgentL10n.t('status.current_session'), u.five_hour, global.AEAgentUsage.fmtResetIn));
      added = true;
    }

    var weekly = [];
    if (hasSeg(u.seven_day))        weekly.push([AEAgentL10n.t('status.all_models'),    u.seven_day]);
    if (hasSeg(u.seven_day_sonnet)) weekly.push([AEAgentL10n.t('status.sonnet_only'), u.seven_day_sonnet]);
    if (weekly.length) {
      var hdr = document.createElement('div');
      hdr.className = 'usage-section';
      hdr.textContent = AEAgentL10n.t('status.weekly_limits');
      card.appendChild(hdr);
      for (var i = 0; i < weekly.length; i++) {
        card.appendChild(usageRow(weekly[i][0], weekly[i][1], global.AEAgentUsage.fmtResetWeekly));
        added = true;
      }
    }

    if (!added) card.textContent = AEAgentL10n.t('status.no_usage_data');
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

  // If the bubble text exceeds 6 lines, clamp it and add a toggle button
  // ("Показать все" / "Скрыть все").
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
    more.textContent = AEAgentL10n.t('status.show_all');
    more.addEventListener('click', function () {
      if (bubble.classList.contains('collapsed')) {
        bubble.classList.remove('collapsed');
        bubble.classList.add('expanded');
        txt.style.maxHeight = '';
        more.textContent = AEAgentL10n.t('status.hide_all');
      } else {
        bubble.classList.remove('expanded');
        bubble.classList.add('collapsed');
        txt.style.maxHeight = limit + 'px';
        more.textContent = AEAgentL10n.t('status.show_all');
      }
    });
    bubble.appendChild(more);
  }

  // Attachment chips under a user bubble (thumb/icon + name). Click opens the
  // preview (image lightbox, text viewer).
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
        thumb.textContent = 'TXT';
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
  // block = {
  //   el, stepsEl, statusTailEl, statusTailIconEl, statusTailTextEl,
  //   statusTyper,                // retype-animator for the status label
  //   activeCluster,              // current open .asst-tool-cluster (or null)
  //   pendingChip,                // chip awaiting onToolResult to reveal/remove
  //   activeTypewriter,           // streamer for the last text-step (null if last step is tool)
  //   activeTextStepEl,           // DOM of the open text-step (for guard to remove a leaked tail)
  //   persisted, finalized
  // }

  // ── Run-timer ─────────────────────────────────────────
  // A muted line under the status-tail that ticks while the turn runs, then
  // freezes under the message as the final duration. The element lives on the
  // block (separate from the tail) so it survives finalize, when the tail is
  // removed. One timer at a time → module-level handle + target block.
  var durationTimer = null;
  var durationBlock = null;

  // "5с" / "1м 5с" / "1ч 2м 3с" (RU) — units come from L10n so it follows the
  // language; bigger units are dropped while zero ("не показывать лишнее").
  function formatDuration(ms) {
    var total = Math.floor((ms > 0 ? ms : 0) / 1000);
    var sec = total % 60;
    var min = Math.floor(total / 60) % 60;
    var hr  = Math.floor(total / 3600);
    var us = AEAgentL10n.t('status.unit_sec');
    var um = AEAgentL10n.t('status.unit_min');
    var uh = AEAgentL10n.t('status.unit_hour');
    if (hr > 0)  return hr + uh + ' ' + min + um + ' ' + sec + us;
    if (min > 0) return min + um + ' ' + sec + us;
    return sec + us;
  }
  function paintDuration(nowMs) {
    var b = durationBlock;
    if (b && b.durationEl && b.startedAt != null) {
      b.durationEl.textContent = formatDuration(nowMs - b.startedAt);
    }
  }
  function startDurationTimer(block) {
    stopDurationTimer();
    durationBlock = block;
    if (!block || !block.durationEl || block.startedAt == null) return;
    paintDuration(Date.now());
    durationTimer = setInterval(function () { paintDuration(Date.now()); }, 1000);
  }
  function stopDurationTimer() {
    if (durationTimer) { clearInterval(durationTimer); durationTimer = null; }
  }
  // Turn ended: stop ticking and freeze on the canonical end time so the shown
  // value matches what a later re-render computes from the stored timestamps.
  function freezeDuration(endedAt) {
    stopDurationTimer();
    paintDuration(endedAt);
  }
  // Static duration line for finalized/replayed blocks (no live timer).
  function appendDurationRow(block, ms) {
    var d = document.createElement('div');
    d.className = 'asst-duration';
    d.textContent = formatDuration(ms);
    block.el.appendChild(d);
  }

  // live=true builds the status tail and binds the shared Lottie player.
  // Finalized/history blocks pass live=false: static, no tail, and must NOT
  // touch the singleton player — doing so leaves its state machine on a stray
  // frame the next live block inherits (the "frozen circle").
  function addAssistantBlock(live) {
    if (live === undefined) live = true;
    var el = document.createElement('div');
    el.className = 'asst-block';
    var steps = document.createElement('div');
    steps.className = 'asst-steps';
    el.appendChild(steps);

    var tail = null, tailIcon = null, tailText = null, statusTyper = null, durationEl = null;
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
      // Run-timer line, after the tail so it stays put when the tail is removed.
      durationEl = document.createElement('div');
      durationEl.className = 'asst-duration';
      el.appendChild(durationEl);

      if (Waiting) {
        // Claim the singleton player for this block (finishing any prior teardown),
        // then start the thinking cycle. The text follows via onStatusTransition.
        Waiting.takeOver();
        Waiting.attachTo(tailIcon);
        Waiting.play('thinking');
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
      durationEl: durationEl,
      startedAt: null,
      activeCluster: null,
      pendingChip: null,
      activeTypewriter: null,
      activeTextStepEl: null,
      persisted: false,
      resizeObs: null,
      finalized: false
    };
    if (statusTyper) statusTyper.setText(normalizeTailText(
      statusMode === 'typing' ? AEAgentL10n.t('status.typing_label') : thinkingLabel()));
    // Bind the run-timer to this block: origin from the open turn (set in store
    // at startTurn) so it survives chat-switch and resumes on rebuild.
    if (live) {
      block.startedAt = getOpenTurnStartedAt(processingChatId);
      startDurationTimer(block);
      attachBlockAutoScroll(block);   // follow height growth (timer, status, text) while stuck to bottom
      if (statusMode === 'thinking') armPlanLabel(block);   // start the Думаю→Планирую watch
    }
    return block;
  }

  // Some display fonts (e.g. Advent Pro) render U+2026 "…" tiny; expand it to
  // three ASCII dots so the trailing dots stay readable.
  function normalizeTailText(text) {
    return String(text || '').replace(/…/g, '...');
  }
  function setStatusTail(block, text, lottieState) {
    if (!block) return;
    if (block.statusTyper) block.statusTyper.setText(normalizeTailText(text));
    if (Waiting && lottieState) Waiting.play(lottieState);
  }
  function setStatusTailText(block, text) {
    if (block && block.statusTyper) block.statusTyper.setText(normalizeTailText(text));
  }
  // Idle/reasoning label: starts as "Думаю"; armPlanLabel flips thinkingIsLong
  // after a continuous think passes PLAN_AFTER_MS, switching it to "Планирую".
  function thinkingLabel() {
    return AEAgentL10n.t(thinkingIsLong ? 'status.planning_label' : 'status.thinking_label');
  }
  function cancelPlanLabel() {
    if (planTimer) { clearTimeout(planTimer); planTimer = null; }
  }
  // (Re)start the watch on entering "Думаю": if the think runs past PLAN_AFTER_MS
  // with no tool/text, relabel to "Планирую". Reset on every re-entry so only a
  // CONTINUOUS think counts; cancelled the moment an action starts.
  function armPlanLabel(block) {
    cancelPlanLabel();
    thinkingIsLong = false;
    planTimer = setTimeout(function () {
      planTimer = null;
      if (!blockAlive(block) || statusMode !== 'thinking') return;
      thinkingIsLong = true;
      setStatusTailText(block, AEAgentL10n.t('status.planning_label'));
    }, PLAN_AFTER_MS);
  }

  function blockAlive(b) {
    return b && !b.finalized && currentBlock === b && isViewingProcessingChat();
  }
  // Lottie phase for a tool. Render/preview ('vision') and ask-user ('asking') are
  // standalone phases with their own animation + label; everything else is 'working'
  // and shares the burst logic.
  function toolLottieState(toolName) {
    var key = (Labels && Labels.stripPrefix) ? Labels.stripPrefix(toolName) : toolName;
    var meta = global.AEAgentToolsByName && global.AEAgentToolsByName[key];
    return (meta && meta.waitingState) || 'working';
  }

  function cancelSettle() {
    if (burstSettleTimer) { clearTimeout(burstSettleTimer); burstSettleTimer = null; }
  }
  function stopBurstPacing() {
    if (burstPaceTimer) { clearTimeout(burstPaceTimer); burstPaceTimer = null; }
  }
  // Full reset of the tool-burst state — call when the burst is over for good
  // (settled to Думаю, turn finalized, chat switched, new turn started).
  function resetBurst() {
    cancelSettle();
    stopBurstPacing();
    burstCount = 0; burstLabels.length = 0; burstIdx = 0; burstGeneric = false;
    specialLabel = '';
  }

  // onToolUse collects names into the current burst; the text is shown later, in
  // sync with the working animation (see showBurst). Up to BURST_NAME_MAX names
  // are kept individually; beyond that the whole burst collapses to one generic
  // line so the label doesn't thrash.
  function collectTool(label) {
    burstCount++;
    if (burstGeneric) return;
    if (burstCount > BURST_NAME_MAX) { burstGeneric = true; burstLabels.length = 0; return; }
    burstLabels.push(label);
  }
  function burstText() {
    if (burstGeneric) return AEAgentL10n.t('status.working_project');
    var l = burstLabels[Math.min(burstIdx, burstLabels.length - 1)];
    return l || AEAgentL10n.t('status.working_label');
  }
  // Called when the tool (working/vision/asking) lottie phase becomes visible, and
  // again when new tools arrive while it stays visible: show the current name and
  // pace through the rest. Pacing only runs while a tool phase is actually on screen.
  function showBurst(block) {
    if (!blockAlive(block)) return;
    setStatusTailText(block, burstText());
    pumpBurst(block);
  }
  function pumpBurst(block) {
    stopBurstPacing();
    if (burstGeneric) return;                          // generic line is static
    if (burstIdx >= burstLabels.length - 1) return;    // already on the last name
    burstPaceTimer = setTimeout(function () {
      burstPaceTimer = null;
      if (!blockAlive(block)) return;
      if (!(Waiting && Waiting.currentState && Waiting.currentState() === 'working')) return; // phase not on screen
      burstIdx++;
      setStatusTailText(block, burstText());
      pumpBurst(block);
    }, TEXT_SLICE_MS);
  }

  // After a tool result: settle back to "Думаю" once nothing else happens for
  // SETTLE_IDLE_MS. A new tool or text cancels it. This only enqueues the thinking
  // phase; the player still plays any pending tool cycle to the end first, and the
  // thinking transition then sets the text + resets the burst (see onStatusTransition).
  function armSettle(block) {
    cancelSettle();
    burstSettleTimer = setTimeout(function () {
      burstSettleTimer = null;
      if (!blockAlive(block)) return;
      statusMode = 'thinking';
      if (Waiting) Waiting.play('thinking');
      else { armPlanLabel(block); setStatusTailText(block, thinkingLabel()); resetBurst(); }
    }, SETTLE_IDLE_MS);
  }

  // Fired by the lottie player when a phase's _enter begins — keep the text in
  // sync with the circle. One live block at a time, so it targets currentBlock.
  function onStatusTransition(state) {
    var block = currentBlock;
    if (!blockAlive(block)) return;
    if (state !== 'thinking') cancelPlanLabel();        // any non-thinking phase → stop the watch
    if (state === 'working') {
      showBurst(block);                                // regular tools: burst (name / generic)
    } else if (state === 'vision' || state === 'asking') {
      if (specialLabel) setStatusTailText(block, specialLabel); // standalone phase: its own label
    } else if (state === 'recovering') {
      setStatusTailText(block, AEAgentL10n.t('status.analyzing')); // error → always "Анализирую"
    } else if (state === 'thinking') {
      resetBurst();                                    // the tool phase (if any) has exited
      if (statusMode === 'thinking') armPlanLabel(block);   // re-enter Думаю → restart the watch
      setStatusTailText(block, statusMode === 'typing'
        ? AEAgentL10n.t('status.typing_label') : thinkingLabel());
    }
    // 'recovering' and others: leave the current text as-is.
  }

  // VS-Code-style status retype: on word change, delete back to the longest
  // shared prefix, then type the rest, with a blinking caret. Self-correcting —
  // a setText() mid-animation just re-aims the target on the next tick.
  function createStatusTyper(el) {
    var shown = '';
    var target = '';
    var timer = null;
    var destroyed = false;
    var DELETE_MS = 22;
    var TYPE_MS = 45;
    var delMs = DELETE_MS;   // per-char delete delay; eraseOver() overrides it

    // Build DOM once: Text node for the label + persistent cursor span.
    // Updating nodeValue avoids innerHTML re-parse on every 22-45 ms tick.
    var textNode = document.createTextNode('');
    var cursorSpan = document.createElement('span');
    cursorSpan.className = 'asst-status-cursor';
    cursorSpan.setAttribute('aria-hidden', 'true');
    el.appendChild(textNode);
    el.appendChild(cursorSpan);

    function render() {
      textNode.nodeValue = shown;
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
      if (shown.length > cpl) {
        shown = shown.slice(0, -1);
        delay = delMs;
      } else {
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
      // Erase the word to empty, paced to finish in ~`ms` — used at finalize so
      // it disappears in step with the Lottie exit animation.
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

  // Stream delta into the current text-step. If the last step was a tool, start
  // a fresh text-step + typewriter to preserve chronology.
  function appendTextStepDelta(block, delta, opts) {
    if (!block || !delta) return;
    var forceNew = !!(opts && opts.forceNew);
    var isError  = !!(opts && opts.error);
    if (!block.activeTypewriter || forceNew) {
      if (block.activeTypewriter) block.activeTypewriter.flush();
      // A new text-step closes the open tool-cluster; the next tool starts a fresh one.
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
      block.activeTextStepEl = step;   // open text-step; guard removes it on a leaked tail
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

  // Build the chip for a just-started tool but keep it orphan in memory. It
  // enters the DOM (creating a cluster + marker) only when onToolResult reports
  // success; on error the ref is dropped, so failed attempts never flicker.
  function addPendingToolStep(block, ev) {
    if (!block) return;
    if (block.activeTypewriter) {
      block.activeTypewriter.done();
      block.activeTypewriter = null;
      block.activeTextStepEl = null;   // text-step is closed; no open tail to remove
    }
    block.pendingChip = makeToolChip(ev);
  }

  function revealPendingToolStep(block) {
    if (!block || !block.pendingChip) return;
    if (!block.activeCluster) {
      block.activeCluster = createToolCluster();
      block.stepsEl.appendChild(block.activeCluster);
    }
    appendToolChipMerged(block.activeCluster.querySelector('.asst-tool-cluster__chips'), block.pendingChip);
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
    // Re-derive the label from the tool name + args at render time so it follows
    // the current language; fall back to the stored text for legacy/unknown tools.
    var byName = global.AEAgentToolsByName || {};
    var known  = ev.toolName && byName[Labels.stripPrefix(ev.toolName)];
    label.textContent = (known ? Labels.done(ev.toolName, ev.args) : (ev.doneLabel || ev.activeLabel)) || '';
    chip.appendChild(icon);
    chip.appendChild(label);
    // Countable read-tools merge consecutive repeats into one chip + running
    // count; tag so appendToolChipMerged can find/extend a prior run of the same tool.
    if (ev.toolName && Labels.count && Labels.count(ev.toolName, 2) != null) {
      chip._countTool = ev.toolName;
      chip._count = 1;
      chip._countLabelEl = label;
    }
    return chip;
  }

  // Append a chip to a cluster's chips row, merging into the previous chip when
  // both are the same countable tool — so N identical reads collapse into one
  // "Изучено слоёв: N" chip instead of N identical rows. Mutations (no count
  // label) and a different tool break the run and get their own chip.
  function appendToolChipMerged(chipsEl, chip) {
    var last = chipsEl.lastElementChild;
    if (chip._countTool && last && last._countTool === chip._countTool) {
      last._count += (chip._count || 1);
      last._countLabelEl.textContent = Labels.count(last._countTool, last._count);
      return last;
    }
    chipsEl.appendChild(chip);
    return chip;
  }

  // Finalize the live block. opts: { cancelled?, forceErrorChip? }
  // - cancelled: append "Запрос остановлен" row.
  // - forceErrorChip: whole turn failed; append red error row.
  // - default: collapse each tool-cluster with 2+ chips behind a summary; a
  //   single-chip cluster is tagged .solo for the same container cell look.
  function finalizeBlock(block, opts) {
    if (!block || block.finalized) return;
    block.finalized = true;
    detachBlockAutoScroll(block);   // turn done — stop the live auto-follow
    cancelPlanLabel();
    opts = opts || {};
    // Chat this turn belongs to. Prefer the explicit id from the caller's turn
    // closure: processingChatId may already be nulled by onExit's deferred
    // callback by the time a deferred finalize runs (e.g. after a trailing text
    // finishes typing), which would otherwise lose both endTurn and the
    // failed-turn report pin.
    var cid = opts.chatId || processingChatId;
    // Close the run-timer at the VISIBLE end of the turn (here, as the indicator
    // winds down) — not at process-exit, which can precede the last typewriter
    // ticks. Stamp the end time (survives reload) + freeze the shown value on it.
    // endTurn is first-write-wins, so a trailing onExit won't move it.
    var endedAt = Date.now();
    if (cid) Store.endTurn(cid, endedAt);
    freezeDuration(endedAt);
    if (opts.cancelled) {
      // Stop pressed: drop pending so only the CURRENT animation finishes, and show
      // "Останавливаю" while it winds down (then it erases — see the close below).
      if (Waiting && Waiting.flushQueue) Waiting.flushQueue();
      setStatusTailText(block, AEAgentL10n.t('status.stopping'));
    } else if (opts.forceErrorChip) {
      if (Waiting && Waiting.flushQueue) Waiting.flushQueue();
    } else if (burstCount > 0) {
      // A tool cycle is still current/pending: keep its name on the label so it
      // shows during that final "working" play instead of a stale "Думаю".
      setStatusTailText(block, burstText());
    } else if (specialLabel) {
      // Same, for a standalone vision/asking phase still winding down.
      setStatusTailText(block, specialLabel);
    }
    resetBurst();

    if (block.activeTypewriter) {
      if (opts.cancelled) block.activeTypewriter.abort();
      else                block.activeTypewriter.done();
      block.activeTypewriter = null;
    }
    block.pendingChip = null;
    block.activeCluster = null;

    collapseClusters(block.stepsEl);

    // Cancelled turns get NO end-cell — the gray "Процесс прерван" note below the
    // block already conveys it. Only failed turns get the red end-chip.
    if (opts.forceErrorChip) {
      // Stable store turn for this failed block, so a sent report can pin it.
      var failedTurn = cid ? Store.lastTurnOf(cid) : null;
      var turnMeta = failedTurn ? { chatId: cid, turn: failedTurn } : null;
      block.stepsEl.appendChild(makeEndChip('error', AEAgentL10n.t('errors.request_failed'), opts.forceErrorChip, turnMeta));
    }

    // Nothing visible was produced (e.g. interrupted before the agent wrote a
    // word) → drop the run-timer; a lone "1с" over the gray note reads as junk.
    if (block.durationEl && block.stepsEl.children.length === 0) {
      try { block.durationEl.remove(); } catch (e) {}
      block.durationEl = null;
    }

    // Let Lottie finish its _exit segment, then tear down the whole tail. Fires
    // synchronously if nothing is animating.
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
    // Stop pressed: let the circle reach its end first, THEN run the default
    // word-erase and remove the tail (sequential, as requested).
    if (opts.cancelled && Waiting && block.statusTyper) {
      var typerC = block.statusTyper;
      Waiting.closeGracefully(function () {
        try { Waiting.detach(); } catch (e) {}
        if (block.statusTyper !== typerC) { detachAndRemove(); return; }
        typerC.eraseOver(450);
        setTimeout(function () {
          if (block.statusTyper === typerC) { typerC.destroy(); block.statusTyper = null; }
          if (block.statusTailEl) {
            try { block.statusTailEl.remove(); } catch (e) {}
            block.statusTailEl = null;
            block.statusTailIconEl = null;
            block.statusTailTextEl = null;
          }
          scrollToBottom();
        }, 530);
      });
      return;
    }
    // Wipe the word in the LAST stretch of the Lottie close (stretching it over
    // the whole window looked sluggish): quick (≤ERASE_MS), delayed so it ends
    // as the indicator winds down.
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

  // Collapse each tool-cluster with 2+ visible chips behind a summary chip
  // (✓ N действий) + expand toggle. Single-chip clusters are left alone.
  function collapseClusters(stepsEl) {
    var clusters = stepsEl.querySelectorAll('.asst-tool-cluster');
    for (var i = 0; i < clusters.length; i++) {
      var cluster = clusters[i];
      var chipsEl = cluster.querySelector('.asst-tool-cluster__chips');
      if (!chipsEl) continue;
      var visibleChips = chipsEl.querySelectorAll('.asst-tool-chip:not(.pending)');
      if (visibleChips.length < 2) {
        // Single step: same container cell as a collapsed group (just no toggle).
        if (visibleChips.length === 1) cluster.classList.add('solo');
        continue;
      }

      // Sum real action counts so a merged "Изучено слоёв: 4" chip contributes 4,
      // not 1, to the "N действий" summary.
      var realCount = 0;
      for (var j = 0; j < visibleChips.length; j++) realCount += (visibleChips[j]._count || 1);

      var col = cluster.querySelector('.asst-tool-cluster__col');
      var summary = makeClusterSummary(realCount, cluster);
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

  // Standalone end-of-block row for cancelled / fully-failed turns — one
  // conclusive line instead of the per-group collapse. A normal step (marker + label).
  // turnMeta (optional): { chatId, turn } — the stable store turn ref for this failed
  // block. Lets the Report button render inert once already reported and persist that
  // state on a successful send. Absent/undefined → original behaviour (always clickable).
  function makeEndChip(kind, text, errorDetails, turnMeta) {
    var step = document.createElement('div');
    step.className = 'asst-step asst-end-' + kind;
    var marker = document.createElement('span');
    marker.className = 'asst-step__marker';
    // Same container cell as a solo/group tool-step, so height + style match.
    var cell = document.createElement('div');
    cell.className = 'asst-end-cell';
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
    cell.appendChild(chip);
    step.appendChild(marker);
    step.appendChild(cell);
    if (kind === 'error') {
      // "Quick report" button — opens the report dialog. Lives INSIDE the cell so
      // cell + button read as one body and adapt to the window together.
      var reportBtn = document.createElement('button');
      reportBtn.type = 'button';
      reportBtn.className = 'asst-error-report';
      var turn = turnMeta && turnMeta.turn;

      // Flip the button to its inert "already reported" state (used both on
      // initial render of an already-reported turn and after a successful send).
      function markSent() {
        reportBtn.disabled = true;
        reportBtn.classList.add('is-sent');
        reportBtn.textContent = AEAgentL10n.t('report.btn_sent');
      }

      if (turn && turn.reported) {
        markSent();
      } else {
        reportBtn.textContent = AEAgentL10n.t('status.send_report');
        reportBtn.addEventListener('click', function () {
          // Guarded: a missing module must not break the chip.
          if (!(global.AEAgentReport && global.AEAgentReport.open)) return;
          global.AEAgentReport.open(errorDetails || text, {
            onSent: function () {
              // Persist the flag on the stable store turn (survives reload) and
              // disable the live button. markTurnReported is the SOLE setter of
              // `reported`: it sets the flag AND marks the chat dirty for flush —
              // pre-setting turn.reported here would make it bail before persisting.
              if (turn) {
                if (turnMeta.chatId) Store.markTurnReported(turnMeta.chatId, turn);
                else turn.reported = true;   // no chatId: in-memory only, cannot persist
              }
              markSent();
            }
          });
        });
      }
      cell.appendChild(reportBtn);
    }
    return step;
  }

  function destroyBlock(block) {
    if (!block) return;
    detachBlockAutoScroll(block);
    stopDurationTimer();   // empty turn → no duration row; kill its orphan ticker
    resetBurst();
    if (block.activeTypewriter) { block.activeTypewriter.destroy(); block.activeTypewriter = null; }
    if (Waiting && block.statusTailEl) {
      // Let the indicator play its exit, then detach + remove (no hard cut).
      Waiting.closeGracefully(function () {
        if (block.statusTyper) { block.statusTyper.destroy(); block.statusTyper = null; }
        try { Waiting.detach(); } catch (e) {}
        try { block.el.remove(); } catch (e) {}
      });
    } else {
      if (block.statusTyper) { block.statusTyper.destroy(); block.statusTyper = null; }
      try { block.el.remove(); } catch (e) {}
    }
  }

  function formatDoneSummary(n) {
    var word = AEAgentL10n.plural(n, {
      one:  AEAgentL10n.t('status.action_one'),
      few:  AEAgentL10n.t('status.action_few'),
      many: AEAgentL10n.t('status.action_many')
    });
    return AEAgentL10n.t('status.actions_completed', { count: n, word: word });
  }


  // ── Ask block (диалог с юзером посреди задачи) ──────────────────────────
  // Lives in #askArea (pinned above the composer). Removed from DOM on
  // submit/close; replay skips 'ask' messages so they don't reappear.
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

    // One askId per batch — Bus.emit returned ONE Promise for the tool call.
    // submitAll resolves it with combined text.
    var submitted = false;
    function submitAll(perQuestionTexts, isForced) {
      if (submitted || isReadOnly) return;
      submitted = true;
      var combined = perQuestionTexts.map(function (txt, idx) {
        var q = questions[idx];
        return AEAgentL10n.t('ask.question_label') + (idx + 1) + ' (' + (q.type || 'single') + ') «' +
               (q.question || '') + '» → ' + txt;
      }).join('\n');
      if (askChatId) Store.updateAskAnswer(askChatId, msg.askId, combined);
      if (global.AEAgentAskBus) global.AEAgentAskBus.answer(msg.askId, combined);
      row.classList.add('is-submitted');
      setTimeout(function () { try { row.remove(); } catch (e) {} }, 180);
      if (isForced) {
        var notice = AEAgentL10n.t('ask.ask_timeout');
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
    // Drop the ask row + resolve Bus with [cancelled]. Does NOT abort the turn —
    // caller decides. Used by X-close and stop()'s pending-ask cleanup.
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
        submitAll(questions.map(function () { return AEAgentL10n.t('ask.no_answer'); }), true);
      },
      removeFromUI: removeAskFromUI
    };

    // Close (X) = Stop: abort the turn, mark cancelled, "Процесс прерван".
    // Unlike submitAll, Claude does NOT continue with an answer.
    function closeAsk() {
      removeAskFromUI();
      stop();
    }
    function answerToText(a, mappedOpts) {
      if (!a) return AEAgentL10n.t('ask.empty');
      if (a.type === 'multi') {
        var parts = [];
        var ids = a.values || [];
        for (var k = 0; k < ids.length; k++) {
          for (var j = 0; j < mappedOpts.length; j++) {
            if (mappedOpts[j].id === ids[k]) { parts.push(mappedOpts[j]._origLabel); break; }
          }
        }
        if (a.other) parts.push(AEAgentL10n.t('ask.other_option') + a.other);
        return parts.length ? parts.join(' + ') : AEAgentL10n.t('ask.empty');
      }
      if (a.type === 'rank') {
        if (a.other) return AEAgentL10n.t('ask.other_option') + a.other;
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
        return ranked.length ? ranked.join('; ') : AEAgentL10n.t('ask.empty');
      }
      if (a.other) return AEAgentL10n.t('ask.other_option') + a.other;
      if (a.value) {
        for (var i = 0; i < mappedOpts.length; i++) {
          if (mappedOpts[i].id === a.value) return mappedOpts[i]._origLabel;
        }
      }
      return AEAgentL10n.t('ask.empty');
    }

    if (typeof window.AEAgentAskBlock === 'undefined') {
      row.textContent = '[ask-block module not loaded]';
      scrollToBottom();
      return row;
    }

    if (questions.length === 1) {
      var q = questions[0];
      var mapped = mapOptions(q.options);
      window.AEAgentAskBlock.render(row, {
        type: q.type || 'single',
        title: q.question || '',
        options: mapped,
        allowOther: true,
        otherPlaceholder: AEAgentL10n.t('ask.custom_option'),
        onSubmit: function (a) { submitAll([answerToText(a, mapped)]); },
        onClose:  function ()  { closeAsk(); }
      });
    } else {
      // Multi-question batch with tabs. Synthetic id 'q_<idx>' maps answers
      // back to questions in order.
      var mappedByTabId = {};
      var tabsCfg = questions.map(function (q, idx) {
        var m = mapOptions(q.options);
        var tabId = 'q_' + idx;
        mappedByTabId[tabId] = m;
        return {
          id: tabId,
          label: AEAgentL10n.t('ask.question_label') + (idx + 1),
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
        otherPlaceholder: AEAgentL10n.t('ask.custom_option'),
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

  // Replay a finalised block from stored events: text via Markdown.render,
  // consecutive done tools into one cluster, then collapseClusters.
  function renderFinalizedBlock(events, meta) {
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
        content.innerHTML = ev._html || Markdown.render(ev.text);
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
          appendToolChipMerged(openCluster.querySelector('.asst-tool-cluster__chips'), makeToolChip(ev));
        } else if (ev.state === 'cancelled') {
          cancelledLabel = ev.labelKey
            ? AEAgentL10n.t(ev.labelKey)
            : (ev.doneLabel || ev.activeLabel || AEAgentL10n.t('status.request_cancelled_alt'));
        }
        // failed (error) — not rendered (per design)
      }
    }
    collapseClusters(block.stepsEl);
    // No cancel end-cell on replay either — the persisted "Процесс прерван" note
    // carries it. cancelledLabel is still detected (above) only to keep a
    // cancelled turn from being mistaken for a failed one (red error chip).
    if (!cancelledLabel && hadAttempt && !anyDone) {
      // Stable turn (when replayed from a real 'turn' message) lets the error chip
      // honour a prior report + persist a new one. Legacy 'status' rows pass none.
      var turnMeta = (meta && meta.turn) ? { chatId: meta.chatId, turn: meta.turn } : null;
      block.stepsEl.appendChild(makeEndChip('error', AEAgentL10n.t('errors.request_failed'), null, turnMeta));
    }
    // Replayed run-duration: only when both timestamps survived (legacy turns
    // and turns that never closed cleanly have none → no row) AND the turn showed
    // something — an empty interrupted turn must not replay a lone "1с".
    if (meta && meta.startedAt != null && meta.endedAt != null && block.stepsEl.children.length > 0) {
      appendDurationRow(block, meta.endedAt - meta.startedAt);
    }
    block.finalized = true;
    return block;
  }

  // Build a LIVE block from stored events when the user returns to a chat whose
  // turn is still processing. Rebuilds the timeline instantly (typewriters
  // flushed) and re-attaches the status-tail so later deltas animate into the
  // latest text-step.
  function rebuildLiveBlock(events) {
    var block = addAssistantBlock();
    block.persisted = true;
    var lastTextStreamer = null;
    var lastTextStepEl = null;   // DOM of the open text-step, mirrors lastTextStreamer (for guard tail-removal)
    var pendingChipEl = null;
    var openCluster = null;
    // Only the LAST text event stays an open streamer (new chunks continue into
    // it); earlier ones are flushed (no cursor).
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
          lastTextStepEl = step;
        } else {
          streamer.push(ev.text);
          streamer.flush();
          lastTextStreamer = null;   // earlier text-events don't take new chunks
          lastTextStepEl = null;
        }
      } else if (ev.kind === 'tool') {
        if (ev.state === 'done') {
          if (!openCluster) {
            openCluster = createToolCluster();
            block.stepsEl.appendChild(openCluster);
          }
          appendToolChipMerged(openCluster.querySelector('.asst-tool-cluster__chips'), makeToolChip(ev));
          lastTextStreamer = null;
          lastTextStepEl = null;
        } else if (ev.state === 'active') {
          // Running tool: chip kept in memory only. Live onToolResult either
          // reveals it into the cluster (success) or drops it (error).
          pendingChipEl = makeToolChip(ev);
          lastTextStreamer = null;
          lastTextStepEl = null;
        }
        // error / cancelled — not shown in feed
      }
    }
    block.activeTypewriter = lastTextStreamer;
    block.activeTextStepEl = lastTextStepEl;
    block.activeCluster = openCluster;
    block.pendingChip = pendingChipEl;
    // Drive the status-tail (snapshot of the current state on switch-back).
    resetBurst();
    statusMode = 'thinking';
    cancelPlanLabel();   // re-derive the watch from the rebuilt state below
    if (currentPendingAsk) {
      specialLabel = AEAgentL10n.t('status.asking_label');
      setStatusTail(block, specialLabel, 'asking');
    } else if (events.length === 0) {
      armPlanLabel(block);
      setStatusTail(block, thinkingLabel(), 'thinking');
    } else {
      var lastTool = null;
      for (var k = events.length - 1; k >= 0; k--) {
        if (events[k].kind === 'tool') { lastTool = events[k]; break; }
      }
      if (lastTool && lastTool.state === 'active') {
        var lbl = lastTool.activeLabel || AEAgentL10n.t('status.working_label');
        var st = toolLottieState(lastTool.toolName);
        if (st === 'working') collectTool(lbl);   // seed the burst
        else                  specialLabel = lbl; // standalone phase label
        setStatusTail(block, lbl, st);
      } else {
        armPlanLabel(block);
        setStatusTail(block, thinkingLabel(), 'thinking');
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
    stickToBottom = true;  // switching/reloading a chat lands at the bottom
    resetBurst();
    stopDurationTimer();   // old block is gone; rebuildLiveBlock restarts it if open

    var chat = Store.getActive();
    if (!chat || chat.messages.length === 0) {
      renderEmptyState();
      return;
    }

    // Entering the chat the CLI is processing: the last 'turn' is OPEN — rebuild
    // it as live so stream deltas continue into it.
    var openTurnIdx = -1;
    if (sending && processingChatId === chat.id) {
      for (var i = chat.messages.length - 1; i >= 0; i--) {
        if (chat.messages[i].role === 'user') break;
        if (chat.messages[i].role === 'turn') { openTurnIdx = i; break; }
      }
    }

    chat.messages.forEach(function (m, idx) {
      if (m.role === 'user') {
        addUserBubble(m.text || '', m.attachments || [], m.mentions || []);
      } else if (m.role === 'interrupt') {
        addInterruptRow(m.labelKey ? AEAgentL10n.t(m.labelKey) : m.text);
      } else if (m.role === 'ask') {
        // Transient UI — not replayed into history scroll.
      } else if (m.role === 'turn') {
        var events = (m.events || []).map(function (ev) {
          if (ev.kind === 'text') {
            var copy = { kind: 'text', text: ev.text || '', error: !!ev.error };
            // Cache lookup on the store original (stable ref across rerenders).
            // Only finalized, non-empty text is cached; the copy is transient display-only.
            if (ev.text) {
              var cached = mdCache.get(ev);
              if (cached == null) { cached = Markdown.render(ev.text); mdCache.set(ev, cached); }
              copy._html = cached;
            }
            return copy;
          }
          return {
            kind: 'tool',
            toolName:     ev.toolName,
            args:         ev.args,
            state:        ev.state || 'done',
            labelKey:     ev.labelKey    || null,
            activeLabel:  ev.activeLabel || '',
            doneLabel:    ev.doneLabel   || ev.activeLabel || '',
            errorText:    ev.errorText   || null
          };
        });
        if (idx === openTurnIdx) {
          currentBlock = rebuildLiveBlock(events);
        } else {
          // Pass the stable store turn (m) + chat id so a replayed error chip can
          // render inert when already reported and persist a fresh send.
          renderFinalizedBlock(events, { startedAt: m.startedAt, endedAt: m.endedAt, chatId: chat.id, turn: m });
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
            doneLabel:   m.label || (m.state === 'done' ? AEAgentL10n.t('status.done_label') : AEAgentL10n.t('errors.error_generic')),
            errorText:   m.errorDetails || null
          }]);
        }
      }
    });

    scrollToBottom();
  }


  // ── Empty state ───────────────────────────────────────
  // Quick-action buttons (title + prompt) are user-editable, persisted in
  // Settings under 'quickActions'; defaults seed the first run.
  // Built fresh on each call so t() resolves at render time and follows language switches.
  function defaultQuickActions() {
    return [
      { title: AEAgentL10n.t('empty.quick_action_comp'),     prompt: AEAgentL10n.t('empty.quick_action_comp_prompt') },
      { title: AEAgentL10n.t('empty.quick_action_overview'), prompt: AEAgentL10n.t('empty.quick_action_overview_prompt') },
      { title: AEAgentL10n.t('empty.quick_action_help'),     prompt: AEAgentL10n.t('empty.quick_action_help_prompt') }
    ];
  }

  function getQuickActions() {
    var qa = global.AEAgentSettings ? global.AEAgentSettings.get('quickActions', null) : null;
    if (Array.isArray(qa) && qa.length) {
      return qa.map(function (x) {
        return { title: String((x && x.title) || ''), prompt: String((x && x.prompt) || '') };
      });
    }
    return defaultQuickActions();
  }
  function saveQuickActions(arr) {
    if (global.AEAgentSettings) global.AEAgentSettings.set('quickActions', arr);
  }

  // Last-messaged chat (from send()) if it still exists, has messages, and isn't
  // the active one. Null → no button.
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

  // Modal to edit one quick-action's title + prompt; saves to Settings, re-renders.
  function openQuickActionEditor(index) {
    var actions = getQuickActions();
    var item = actions[index] || { title: '', prompt: '' };

    var shade = document.createElement('div');
    shade.className = 'qa-edit-shade';
    var card = document.createElement('div');
    card.className = 'qa-edit';
    card.innerHTML =
      '<div class="qa-edit__head">' + AEAgentL10n.t('status.quick_action_title') + '</div>' +
      '<label class="qa-edit__label">' + AEAgentL10n.t('status.title_label') + '</label>' +
      '<input class="qa-edit__name" type="text" maxlength="80">' +
      '<label class="qa-edit__label">' + AEAgentL10n.t('status.prompt_label') + '</label>' +
      '<textarea class="qa-edit__prompt" rows="4" maxlength="4000"></textarea>' +
      '<div class="qa-edit__actions">' +
        '<button class="qa-edit__btn qa-edit__cancel" type="button">' + AEAgentL10n.t('status.cancel_button') + '</button>' +
        '<button class="qa-edit__btn qa-edit__save" type="button">' + AEAgentL10n.t('status.save_button') + '</button>' +
      '</div>';
    document.body.appendChild(shade);
    document.body.appendChild(card);

    var nameEl   = card.querySelector('.qa-edit__name');
    var promptEl = card.querySelector('.qa-edit__prompt');
    nameEl.value   = item.title  || '';
    promptEl.value = item.prompt || '';
    setTimeout(function () {
      nameEl.focus();
      var n = nameEl.value.length;
      try { nameEl.setSelectionRange(n, n); } catch (e) {}   // caret at end, no select-all highlight
    }, 0);

    // Grow the field with its content up to a cap, then scroll.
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
      '<h2 class="empty-h">' + AEAgentL10n.t('empty.empty_state_title') + '</h2>' +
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
      edit.setAttribute('aria-label', AEAgentL10n.t('status.edit_label'));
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

    var last = getLastSessionChat();
    if (last) {
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'chip chip--accent';
      back.textContent = AEAgentL10n.t('empty.return_to_last_session');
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
    if (!els.messages || !stickToBottom) return;
    var m = els.messages;
    m.scrollTop = m.scrollHeight - m.clientHeight;
    expectedScrollTop = m.scrollTop;   // clamped value — the matching scroll event is then ignored as our own
    lastScrollTop = m.scrollTop;
  }

  // The live answer block grows AFTER the initial scroll: the run-timer pops from
  // display:none to a line, the status retypes, then text streams. With
  // overflow-anchor:none the browser won't follow that growth and the discrete
  // scrollToBottom calls miss the gap — so observe the block and re-pin on every
  // size change. scrollToBottom early-returns unless stickToBottom, so this never
  // fights a user who scrolled up. Fail-open if ResizeObserver is unavailable.
  function attachBlockAutoScroll(block) {
    if (!block || !block.el || typeof ResizeObserver === 'undefined') return;
    try {
      block.resizeObs = new ResizeObserver(function () { scrollToBottom(); });
      block.resizeObs.observe(block.el);
    } catch (e) { block.resizeObs = null; }
  }
  function detachBlockAutoScroll(block) {
    if (block && block.resizeObs) {
      try { block.resizeObs.disconnect(); } catch (e) {}
      block.resizeObs = null;
    }
  }

  // Silent kill when the user destroys the chat that owns the running CLI
  // (delete/clear of THE processing chat). Suppresses the spurious "exit code
  // null" error and resets module state.
  function killCli() {
    if (!sending) return;
    var chatId = processingChatId;
    userAborted = true;
    Cli.abort();
    setSending(false);
    detachBlockAutoScroll(currentBlock);
    cancelPlanLabel();
    currentBlock = null;
    processingChatId = null;
    stopDurationTimer();
    if (askAwayTimer) { clearTimeout(askAwayTimer); askAwayTimer = null; }
    if (currentPendingAsk) {
      if (global.AEAgentAskBus) global.AEAgentAskBus.answer(currentPendingAsk.askId, '[cancelled]');
      currentPendingAsk = null;
    }
    if (chatId) {
      // Sweep chat-scoped pinned UI belonging to the killed chat.
      var scoped = document.querySelectorAll('.chat-scoped[data-chat-id="' + chatId + '"]');
      for (var i = 0; i < scoped.length; i++) {
        try { scoped[i].remove(); } catch (e) {}
      }
    }
  }

  // ── Public API ────────────────────────────────────────
  // None of these kill the CLI by default — pending asks and in-flight turns
  // survive chat switches. One CLI at a time; only deleting/clearing the owning
  // chat kills it.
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
    var label = (target && target.title) ? '«' + target.title + '»' : AEAgentL10n.t('confirm.this_chat');
    if (!window.confirm(AEAgentL10n.t('confirm.delete_chat_confirm') + label + '?')) return;
    if (sending && processingChatId === id) killCli();
    var wasActive = (Store.getActive() && Store.getActive().id === id);
    Store.deleteChat(id);
    if (global.AEAgentAttachments) global.AEAgentAttachments.cleanupChat(id);
    if (wasActive) {
      Store.createChat();
      rerenderFromStore();
    } else if (els.messages && els.messages.querySelector('.empty')) {
      // On the empty state: its "return to last session" button may have pointed
      // at the just-deleted chat — rebuild so it re-checks existence and drops it.
      clearEmptyState();
      renderEmptyState();
    }
  }

  function renameChat(id, newTitle) {
    Store.renameChat(id, newTitle);
  }

  function clearCurrentChat() {
    var chat = Store.getActive();
    if (!chat) return;
    if (!window.confirm(AEAgentL10n.t('confirm.clear_chat_confirm'))) return;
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
    // Re-render the empty state in the active language (no-op if a chat is open).
    refreshLang: rerenderFromStore,
    // Back-compat shim used by main.js logout flow.
    resetChat: function () { startNewChat(); }
  };
})(window);

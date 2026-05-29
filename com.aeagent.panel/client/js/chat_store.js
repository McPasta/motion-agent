// Chat persistence layer. Stores list of chats in localStorage. Each chat
// holds its message history, generated title, and the Claude CLI sessionId
// (for `--resume`). Single global list — not per-project. Survives panel
// reload and AE restart.
(function (global) {
  'use strict';

  var STORAGE_KEY = 'ae_chats_v1';
  var chats = [];
  var activeId = null;
  var listeners = [];

  function genId() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.chats)) {
          chats = parsed.chats;
          for (var i = 0; i < chats.length; i++) {
            chats[i].messages = migrateMessages(chats[i].messages || []);
          }
          activeId = parsed.activeId || (chats[0] ? chats[0].id : null);
          save();
        }
      }
    } catch (e) {}
  }

  // One-time migration of legacy chat format. Pre-1.1.2 stored assistant prose
  // as standalone `'asst'` messages alongside `'turn'` messages with tool
  // events — text and tools couldn't be interleaved chronologically. New
  // schema folds everything into the turn's `events` array, where each event
  // has `kind: 'text' | 'tool'`. Migration walks each chat and:
  //   - tags every legacy turn event with `kind: 'tool'`
  //   - appends every `'asst'` text as a `kind: 'text'` event onto the most
  //     recent open turn (creating one if needed)
  //   - drops the `'asst'` messages from the chain
  function migrateMessages(messages) {
    var out = [];
    var lastTurn = null;
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.role === 'user') {
        lastTurn = null;
        out.push(m);
      } else if (m.role === 'turn') {
        var events = (m.events || []).map(function (ev) {
          if (!ev.kind) ev.kind = 'tool';
          return ev;
        });
        var nt = { role: 'turn', events: events };
        out.push(nt);
        lastTurn = nt;
      } else if (m.role === 'asst') {
        if (m.text) {
          if (!lastTurn) {
            lastTurn = { role: 'turn', events: [] };
            out.push(lastTurn);
          }
          lastTurn.events.push({ kind: 'text', text: m.text, error: !!m.error });
        }
        // legacy 'asst' message is dropped from the chain
      } else {
        out.push(m);
      }
    }
    return out;
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ chats: chats, activeId: activeId }));
    } catch (e) {}
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) {}
    }
  }

  function subscribe(fn) {
    listeners.push(fn);
    return function unsubscribe() {
      var idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  }

  function createChat(title) {
    var c = {
      id: genId(),
      title: title || 'Новый чат',
      titleFromUser: false,
      createdAt: Date.now(),
      sessionId: null,
      messages: []
    };
    chats.unshift(c);
    activeId = c.id;
    save();
    notify();
    return c;
  }

  function ensureActive() {
    if (!activeId || !getChat(activeId)) {
      if (chats.length > 0) activeId = chats[0].id;
      else return createChat();
    }
    return getChat(activeId);
  }

  function getChat(id) {
    for (var i = 0; i < chats.length; i++) if (chats[i].id === id) return chats[i];
    return null;
  }

  function getActive() {
    if (!activeId) return null;
    return getChat(activeId);
  }

  function setActive(id) {
    if (id === activeId) return;
    activeId = id;
    save();
    notify();
  }

  function deleteChat(id) {
    chats = chats.filter(function (c) { return c.id !== id; });
    if (activeId === id) activeId = chats.length ? chats[0].id : null;
    save();
    notify();
  }

  function renameChat(id, newTitle) {
    var c = getChat(id);
    if (!c) return;
    var t = String(newTitle == null ? '' : newTitle).trim();
    if (!t) return;
    c.title = t;
    c.titleFromUser = true;
    save();
    notify();
  }

  function clearMessages(id) {
    var c = getChat(id);
    if (!c) return;
    c.messages = [];
    c.sessionId = null;
    c.title = 'Новый чат';
    c.titleFromUser = false;
    save();
    notify();
  }

  function addMessage(id, msg) {
    var c = getChat(id);
    if (!c) return;
    c.messages.push(msg);
    // Generate title from first user message — capped to 40 chars.
    if (!c.titleFromUser && msg.role === 'user' && msg.text) {
      var t = String(msg.text).trim().replace(/\s+/g, ' ');
      c.title = t.length > 40 ? t.slice(0, 40) + '…' : t;
      c.titleFromUser = true;
    }
    save();
    notify();
  }

  function updateLastStatus(id, patch) {
    var c = getChat(id);
    if (!c) return;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'status') {
        Object.keys(patch).forEach(function (k) { c.messages[i][k] = patch[k]; });
        save();
        notify();
        return;
      }
    }
  }

  function removeLastStatus(id) {
    var c = getChat(id);
    if (!c) return;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'status') {
        c.messages.splice(i, 1);
        save();
        notify();
        return;
      }
    }
  }

  // ── Turn (multi-event status row) ─────────────────────────────────────────
  // A turn message bundles every tool event Claude fires for one user message.
  // Shape: { role: 'turn', events: [ {toolName, args, state, activeLabel,
  // doneLabel, errorText}, ... ] }. If a turn has zero events at completion
  // (pure-text response), removeLastTurn drops it from storage.
  function startTurn(id, firstEvent) {
    var c = getChat(id);
    if (!c) return;
    c.messages.push({ role: 'turn', events: firstEvent ? [firstEvent] : [] });
    save();
    notify();
  }

  function addEventToLastTurn(id, evt) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t) return;
    if (evt && !evt.kind) evt.kind = 'tool';
    t.events.push(evt);
    save();
    notify();
  }

  // Patch the most recent TOOL event (skipping any trailing text-events that
  // may have streamed in while the tool was active). Without the skip the
  // patch would land on a text-event and corrupt the chronology display.
  function updateLastEventInLastTurn(id, patch) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t || !t.events.length) return;
    var ev = null;
    for (var i = t.events.length - 1; i >= 0; i--) {
      if (t.events[i].kind !== 'text') { ev = t.events[i]; break; }
    }
    if (!ev) return;
    Object.keys(patch).forEach(function (k) { ev[k] = patch[k]; });
    save();
    notify();
  }

  function removeLastTurn(id) {
    var c = getChat(id);
    if (!c) return;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') {
        c.messages.splice(i, 1);
        save();
        notify();
        return;
      }
    }
  }

  function hasOpenTurn(id) {
    var c = getChat(id);
    if (!c) return false;
    var t = lastTurn(c);
    return !!t;
  }

  function lastTurn(c) {
    // Walk back to the most recent open turn. Stop at 'user' (new convo turn
    // starts there). Don't stop at 'asst' — Claude often emits prose between
    // tool calls inside the SAME turn, which used to orphan subsequent events
    // from persistence.
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') return c.messages[i];
      if (c.messages[i].role === 'user') return null;
    }
    return null;
  }

  // ── Ask block (диалог с юзером посреди задачи) ──────────────────────────
  // Ask message shape:
  //   { role: 'ask', askId, questions: [{type, question, options}, …], answer }
  // One askId for the whole batch (the ae_ask_user tool call). `answer` is
  // null while pending; set to a combined human-readable string after submit.
  function updateAskAnswer(id, askId, answer) {
    var c = getChat(id);
    if (!c) return;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      var m = c.messages[i];
      if (m.role === 'ask' && m.askId === askId) {
        m.answer = answer;
        save();
        notify();
        return;
      }
    }
  }

  // Append a streamed text chunk to the open turn. If the most recent event
  // in that turn is already a text-event, extend it; otherwise start a new
  // text-event so chronology is preserved (text → tool → text → tool → …).
  // If no open turn exists yet (e.g. text arrives before startTurn() was
  // called), create one — keeps behavior fail-safe but shouldn't happen in
  // the normal stream.
  function appendTextToLastTurn(id, delta, opts) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t) {
      c.messages.push({ role: 'turn', events: [] });
      t = c.messages[c.messages.length - 1];
    }
    var evs = t.events;
    var last = evs.length ? evs[evs.length - 1] : null;
    if (last && last.kind === 'text' && (!opts || !opts.forceNew)) {
      last.text = (last.text || '') + delta;
      if (opts && opts.error) last.error = true;
    } else {
      var ev = { kind: 'text', text: delta };
      if (opts && opts.error) ev.error = true;
      evs.push(ev);
    }
    save();
  }

  function setSessionId(id, sessionId) {
    var c = getChat(id);
    if (!c) return;
    c.sessionId = sessionId;
    save();
  }

  function listAll() { return chats.slice(); }

  // Called once at panel boot. The previous session may have ended abruptly
  // (panel/AE closed while a tool was running, or while a ae_ask_user was
  // pending). The CLI process is gone, so any "active" events in storage are
  // orphans — flip them to cancelled and append a "Процесс прерван" marker
  // so the turn renders as stopped, not as still-live.
  function cleanupActiveOnBoot() {
    var changed = false;
    for (var ci = 0; ci < chats.length; ci++) {
      var c = chats[ci];
      var msgs = c.messages || [];

      // Mark any pending ask as answered (resolved by close).
      for (var ai = 0; ai < msgs.length; ai++) {
        var m = msgs[ai];
        if (m.role === 'ask' && !m.answer) {
          m.answer = '[прервано закрытием плагина]';
          changed = true;
        }
      }

      // Cancel active events in the most recent open turn.
      var t = lastTurn(c);
      if (t && t.events) {
        var hasActive = false;
        for (var ti = 0; ti < t.events.length; ti++) {
          if (t.events[ti].state === 'active') {
            t.events[ti].state = 'cancelled';
            t.events[ti].errorText = null;
            hasActive = true;
            changed = true;
          }
        }
        if (hasActive) {
          t.events.push({
            toolName: '_user_cancel',
            args: null,
            state: 'cancelled',
            activeLabel: 'Процесс прерван',
            doneLabel: 'Процесс прерван',
            errorText: null,
            indexInGroup: 1
          });
        }
      }
    }
    if (changed) save();
  }

  load();

  // Lazy-init usage accumulator on a chat. Old chats from before the field
  // existed get zeroed totals on first access — no explicit migration needed.
  function getUsage(id) {
    var c = getChat(id);
    if (!c) return null;
    if (!c.usage) {
      c.usage = { cacheCreate: 0, cacheRead: 0, input: 0, output: 0, turns: 0 };
    }
    return c.usage;
  }

  function addUsage(id, u) {
    var usage = getUsage(id);
    if (!usage || !u) return;
    usage.cacheCreate += (+u.cache_creation_input_tokens || 0);
    usage.cacheRead   += (+u.cache_read_input_tokens     || 0);
    usage.input       += (+u.input_tokens                || 0);
    usage.output      += (+u.output_tokens               || 0);
    usage.turns       += 1;
    save();
    notify();
  }

  global.AEAgentChatStore = {
    subscribe: subscribe,
    createChat: createChat,
    ensureActive: ensureActive,
    getChat: getChat,
    getActive: getActive,
    setActive: setActive,
    deleteChat: deleteChat,
    renameChat: renameChat,
    clearMessages: clearMessages,
    addMessage: addMessage,
    updateLastStatus: updateLastStatus,
    removeLastStatus: removeLastStatus,
    startTurn: startTurn,
    addEventToLastTurn: addEventToLastTurn,
    updateLastEventInLastTurn: updateLastEventInLastTurn,
    removeLastTurn: removeLastTurn,
    hasOpenTurn: hasOpenTurn,
    appendTextToLastTurn: appendTextToLastTurn,
    setSessionId: setSessionId,
    listAll: listAll,
    updateAskAnswer: updateAskAnswer,
    cleanupActiveOnBoot: cleanupActiveOnBoot,
    getUsage: getUsage,
    addUsage: addUsage
  };
})(window);

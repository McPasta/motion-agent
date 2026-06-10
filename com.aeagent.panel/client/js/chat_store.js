// Chat persistence in localStorage. Each chat keeps message history, title,
// and the Claude CLI sessionId (for `--resume`). Single global list.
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

  // Migrate legacy format: standalone `'asst'` prose + tool-only `'turn'`s into
  // one turn whose `events` interleave `kind:'text'` and `kind:'tool'`. Tags
  // legacy turn events as 'tool', folds each 'asst' text into the open turn.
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
        if (m.startedAt != null) nt.startedAt = m.startedAt;   // keep run-timer across reload
        if (m.endedAt != null) nt.endedAt = m.endedAt;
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
      } else {
        out.push(m);
      }
    }
    return out;
  }

  var pendingSaveTimer = null;

  function writeNow() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ chats: chats, activeId: activeId }));
    } catch (e) {}
  }

  function save() {
    // Immediate save snapshots the full state, so it supersedes any pending
    // debounced write — cancel it to avoid a redundant serialization.
    if (pendingSaveTimer !== null) {
      clearTimeout(pendingSaveTimer);
      pendingSaveTimer = null;
    }
    writeNow();
  }

  // Coalesce streaming-text saves: at most one full-state write per ~250ms,
  // instead of re-serializing the whole chat list on every token chunk.
  function saveDebounced() {
    if (pendingSaveTimer !== null) return;
    pendingSaveTimer = setTimeout(function () {
      pendingSaveTimer = null;
      writeNow();
    }, 250);
  }

  // Flush a pending debounced write on panel close so streamed text survives.
  window.addEventListener('beforeunload', function () {
    if (pendingSaveTimer !== null) {
      clearTimeout(pendingSaveTimer);
      pendingSaveTimer = null;
      writeNow();
    }
  });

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
      title: title || AEAgentL10n.t('empty.default_chat_title'),
      titleFromUser: false,
      createdAt: Date.now(),
      sessionId: null,
      mentionsLatched: false,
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
    c.mentionsLatched = false;
    c.title = AEAgentL10n.t('empty.default_chat_title');
    c.titleFromUser = false;
    // Clearing the chat starts a fresh CLI session → the token counter must
    // start from zero too, otherwise the panel keeps showing stale totals.
    c.usage = { cacheCreate: 0, cacheRead: 0, input: 0, output: 0, turns: 0 };
    save();
    notify();
  }

  function addMessage(id, msg) {
    var c = getChat(id);
    if (!c) return;
    c.messages.push(msg);
    // Title = first user message, capped to 40 chars.
    if (!c.titleFromUser && msg.role === 'user' && msg.text) {
      var t = String(msg.text).trim().replace(/\s+/g, ' ');
      c.title = t.length > 40 ? t.slice(0, 40) + '…' : t;
      c.titleFromUser = true;
    }
    save();
    notify();
  }

  // ── Turn (multi-event status row) ─────────────────────────────────────────
  // Bundles every event Claude fires for one user message.
  // Shape: { role: 'turn', events: [ {toolName, args, state, activeLabel,
  // doneLabel, errorText}, ... ] }.
  function startTurn(id, firstEvent, startedAt) {
    var c = getChat(id);
    if (!c) return;
    var turn = { role: 'turn', events: firstEvent ? [firstEvent] : [] };
    if (startedAt != null) turn.startedAt = startedAt;   // run-timer origin (UI only)
    c.messages.push(turn);
    save();
    notify();
  }

  // Stamp the open turn's end time exactly once, so its run-duration survives
  // reload/chat-switch. Guards keep it from re-stamping an already-closed turn
  // (e.g. when the last turn changed after an empty-turn prune).
  function endTurn(id, endedAt) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t || t.startedAt == null || t.endedAt != null) return;
    t.endedAt = endedAt;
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

  // Patch the most recent TOOL event, skipping trailing text-events that may
  // have streamed in — patching a text-event would corrupt chronology.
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

  function lastTurn(c) {
    // Walk back to the most recent open turn. Stop at 'user' (turn boundary).
    // Don't stop at 'asst' — prose between tool calls is part of the SAME turn.
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') return c.messages[i];
      if (c.messages[i].role === 'user') return null;
    }
    return null;
  }

  // ── Ask block (диалог с юзером посреди задачи) ──────────────────────────
  // Shape: { role:'ask', askId, questions:[{type,question,options}, …], answer }
  // One askId per ae_ask_user call. `answer` is null while pending, a string
  // after submit.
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

  // Append a streamed text chunk to the open turn: extend the trailing
  // text-event, else start a new one so chronology stays (text→tool→text→…).
  // Create a turn if none open (fail-safe; shouldn't happen normally).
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
    saveDebounced();
  }

  function setSessionId(id, sessionId) {
    var c = getChat(id);
    if (!c) return;
    c.sessionId = sessionId;
    save();
  }

  // Sticky per-chat flag: once @-mentions are used, the mentions_rule stays in
  // the system prompt for the rest of the chat. Avoids the prompt flip-flopping
  // (each change busts the cached prefix → full transcript reprocess).
  function getMentionsLatched(id) {
    var c = getChat(id);
    return !!(c && c.mentionsLatched);
  }
  function setMentionsLatched(id) {
    var c = getChat(id);
    if (!c || c.mentionsLatched) return;
    c.mentionsLatched = true;
    save();
  }

  function listAll() { return chats.slice(); }

  // Called once at boot. If the previous session ended abruptly the CLI process
  // is gone, so any "active" events in storage are orphans — flip them to
  // cancelled and append a "Процесс прерван" marker so they don't render live.
  function cleanupActiveOnBoot() {
    var changed = false;
    for (var ci = 0; ci < chats.length; ci++) {
      var c = chats[ci];
      var msgs = c.messages || [];

      for (var ai = 0; ai < msgs.length; ai++) {
        var m = msgs[ai];
        if (m.role === 'ask' && !m.answer) {
          m.answer = AEAgentL10n.t('status.ask_cancelled_by_plugin_close');
          changed = true;
        }
      }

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
            activeLabel: AEAgentL10n.t('status.process_interrupted'),
            doneLabel: AEAgentL10n.t('status.process_interrupted'),
            errorText: null
          });
        }
      }
    }
    if (changed) save();
  }

  load();

  // Lazy-init usage accumulator: old chats get zeroed totals on first access,
  // so no explicit migration is needed.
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
    startTurn: startTurn,
    endTurn: endTurn,
    addEventToLastTurn: addEventToLastTurn,
    updateLastEventInLastTurn: updateLastEventInLastTurn,
    removeLastTurn: removeLastTurn,
    appendTextToLastTurn: appendTextToLastTurn,
    setSessionId: setSessionId,
    getMentionsLatched: getMentionsLatched,
    setMentionsLatched: setMentionsLatched,
    listAll: listAll,
    updateAskAnswer: updateAskAnswer,
    cleanupActiveOnBoot: cleanupActiveOnBoot,
    getUsage: getUsage,
    addUsage: addUsage
  };
})(window);

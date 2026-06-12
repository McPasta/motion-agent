// Chat persistence on disk: one JSON file per chat under CHATS_DIR plus a small
// index.json (order + activeId + lightweight metas). Each chat keeps message
// history, title, and the Claude CLI sessionId (for `--resume`).
//
// In-memory model:
//   metas  — ordered array mirroring the index; one entry per chat (display order).
//            Each meta { id, title, titleFromUser, createdAt, msgCount, chat? }.
//            `chat` holds an in-memory-only full object for empty chats (never on disk).
//   loaded — map id → full chat object. Once a chat is loaded it is NEVER reloaded
//            or replaced, so its refs (and nested event objects) stay stable for the
//            whole panel session — required by chat.js's mdCache (WeakMap on events).
//
// Empty-chat rule: a chat with messages.length === 0 is memory-only — no file, no
// index entry. It still holds its slot in `metas` so the UI sees it; it materializes
// on disk on the first mutation that gives it a message.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var path = cep_node.require('path');
  var Config = global.AEAgentConfig;

  var STORAGE_KEY = 'ae_chats_v1';   // legacy localStorage blob (migration source / backup)
  var INDEX_VERSION = 2;

  var CHATS_DIR = Config.CHATS_DIR;
  var INDEX_FILE = path.join(CHATS_DIR, 'index.json');

  var metas = [];          // ordered: display order (createChat prepends)
  var loaded = {};         // id → full chat object (stable refs)
  var activeId = null;
  var listeners = [];

  function genId() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function findMeta(id) {
    for (var i = 0; i < metas.length; i++) if (metas[i].id === id) return metas[i];
    return null;
  }

  function chatFile(id) { return path.join(CHATS_DIR, id + '.json'); }

  // ── Legacy-shape normalization (unchanged) ────────────────────────────────
  // Migrate legacy format: standalone `'asst'` prose + tool-only `'turn'`s into
  // one turn whose `events` interleave `kind:'text'` and `kind:'tool'`. Tags
  // legacy turn events as 'tool', folds each 'asst' text into the open turn.
  function migrateMessages(messages) {
    var out = [];
    var lastTurnRef = null;
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.role === 'user') {
        lastTurnRef = null;
        out.push(m);
      } else if (m.role === 'turn') {
        var events = (m.events || []).map(function (ev) {
          if (!ev.kind) ev.kind = 'tool';
          return ev;
        });
        var nt = { role: 'turn', events: events };
        if (m.startedAt != null) nt.startedAt = m.startedAt;   // keep run-timer across reload
        if (m.endedAt != null) nt.endedAt = m.endedAt;
        if (m.reported) nt.reported = true;   // keep "report sent" pin across reload
        out.push(nt);
        lastTurnRef = nt;
      } else if (m.role === 'asst') {
        if (m.text) {
          if (!lastTurnRef) {
            lastTurnRef = { role: 'turn', events: [] };
            out.push(lastTurnRef);
          }
          lastTurnRef.events.push({ kind: 'text', text: m.text, error: !!m.error });
        }
      } else {
        out.push(m);
      }
    }
    return out;
  }

  // ── Per-chat boot cleanup ─────────────────────────────────────────────────
  // If the previous session ended abruptly the CLI process is gone, so any
  // "active" events are orphans — flip them to cancelled and append a
  // "Процесс прерван" marker so they don't render live. Applied to the active
  // chat at boot and to every other chat lazily on its first load (net effect
  // identical: a chat is always cleaned before anyone sees its messages).
  // Returns true if it changed the chat.
  function cleanupChat(c) {
    var changed = false;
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
    return changed;
  }

  // ── Loading a chat from disk (lazy, synchronous) ──────────────────────────
  // Returns the stable full object, or null on corrupt/missing file (the meta is
  // flagged `broken`: hidden from the UI but still kept in index.json so the file
  // stays referenced for a future fix/recovery).
  function loadChat(id) {
    if (loaded[id]) return loaded[id];
    var meta = findMeta(id);
    if (!meta) return null;
    if (meta.broken) return null;   // load already failed once — don't retry the bad file

    // Empty chat materialized only in memory (never written) — serve it directly.
    if (meta.chat) {
      loaded[id] = meta.chat;
      meta.chat = null;
      return loaded[id];
    }

    var c;
    try {
      var raw = fs.readFileSync(chatFile(id), 'utf8');
      c = JSON.parse(raw);
    } catch (e) {
      // Don't drop the meta: that would rewrite index.json without this entry
      // while the file still exists → invisible-forever orphan. Flag it broken
      // instead — hidden from the UI but still referenced in index.json, so a
      // future fix/recovery can find it.
      console.warn('[ChatStore] failed to read chat ' + chatFile(id) + ': ' + e.message);
      meta.broken = true;
      return null;
    }
    c.messages = migrateMessages(c.messages || []);
    var changed = cleanupChat(c);   // lazy boot-cleanup, exactly once at first load
    loaded[id] = c;
    syncMetaFromChat(meta, c);
    if (changed) markDirty(id);     // persist the cleanup once
    return c;
  }

  // Refresh a meta's display fields from its full chat (after load / mutation).
  function syncMetaFromChat(meta, c) {
    meta.title = c.title;
    meta.titleFromUser = !!c.titleFromUser;
    meta.createdAt = c.createdAt;
    meta.msgCount = c.messages ? c.messages.length : 0;
  }

  // Remove a meta + any loaded copy from memory (does NOT touch disk).
  function dropMeta(id) {
    for (var i = 0; i < metas.length; i++) {
      if (metas[i].id === id) { metas.splice(i, 1); break; }
    }
    delete loaded[id];
    if (activeId === id) activeId = metas.length ? metas[0].id : null;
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

  // ════════════════════════════════════════════════════════════════════════
  // Write / flush state machine
  // ════════════════════════════════════════════════════════════════════════
  //   dirtyChats   — set of chat ids whose file needs rewriting.
  //   indexDirty   — index.json needs rewriting (order/activeId/meta change).
  //   inFlight     — set of chat ids with an async write currently running.
  //   A 250ms debounce flushes all dirty chats + index via async tmp+rename.
  //   Per-chat coalescing: if a write is in flight, we don't start a second; we
  //   re-add the id to dirtyChats on completion and the next flush rewrites it.
  //   Immediate ops (delete) write the index synchronously right away.
  //   beforeunload flushes everything synchronously (writeFileSync + renameSync).
  var dirtyChats = {};       // id → true
  var indexDirty = false;
  var inFlight = {};         // id → true
  var deleted = {};          // id → true: deleted this session; ids never reused so it can persist
  var indexInFlight = false; // async index write currently running
  var flushTimer = null;

  function markDirty(id) {
    dirtyChats[id] = true;
    scheduleFlush();
  }
  function markIndexDirty() {
    indexDirty = true;
    scheduleFlush();
  }

  function scheduleFlush() {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(function () {
      flushTimer = null;
      flushAsync();
    }, 250);
  }

  function indexPayload() {
    var arr = [];
    var activeIndexed = false;
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      // Broken metas (load failed) keep their index entry so the file stays
      // referenced and a future recovery can find it, but aren't shown in the UI.
      if (m.msgCount > 0 || m.broken) {   // empty chats are never indexed
        arr.push({
          id: m.id,
          title: m.title,
          titleFromUser: !!m.titleFromUser,
          createdAt: m.createdAt,
          msgCount: m.msgCount
        });
        if (m.id === activeId) activeIndexed = true;
      }
    }
    // Don't write a dangling activeId (empty/unindexed chat): it resets next boot.
    return { v: INDEX_VERSION, activeId: activeIndexed ? activeId : null, chats: arr };
  }

  // Async atomic-ish write: tmp file then rename over target (Node rename
  // overwrites on Windows). Errors are logged but swallowed. `chatId` (or null
  // for the index): if that chat was deleted while the write was in flight, the
  // rename would resurrect the file as a disk orphan — skip it, drop the .tmp.
  function writeFileAtomic(target, data, chatId, cb) {
    var tmp = target + '.tmp';
    fs.writeFile(tmp, data, 'utf8', function (err) {
      if (err) { console.warn('[ChatStore] write tmp failed: ' + err.message); if (cb) cb(err); return; }
      if (chatId && deleted[chatId]) {
        fs.unlink(tmp, function () {});   // chat gone — don't resurrect it
        if (cb) cb(null);
        return;
      }
      fs.rename(tmp, target, function (err2) {
        if (err2) console.warn('[ChatStore] rename failed: ' + err2.message);
        if (cb) cb(err2 || null);
      });
    });
  }

  function flushAsync() {
    if (indexDirty) {
      indexDirty = false;
      indexInFlight = true;
      writeFileAtomic(INDEX_FILE, JSON.stringify(indexPayload()), null, function (err) {
        indexInFlight = false;
        // Index write failed: re-mark dirty so a later flush (or beforeunload's
        // flushSync) retries, otherwise the on-disk index stays stale forever.
        if (err) markIndexDirty();
      });
    }
    var ids = Object.keys(dirtyChats);
    for (var i = 0; i < ids.length; i++) {
      flushChatAsync(ids[i]);
    }
  }

  function flushChatAsync(id) {
    if (!dirtyChats[id]) return;
    if (inFlight[id]) return;          // coalesce — re-flushed when current write completes
    var c = loaded[id];
    if (!c) { delete dirtyChats[id]; return; }   // dropped meanwhile
    delete dirtyChats[id];
    inFlight[id] = true;
    var data = JSON.stringify(c);
    writeFileAtomic(chatFile(id), data, id, function () {
      delete inFlight[id];
      // A mutation arrived mid-write → it re-marked the chat; write the latest now.
      if (dirtyChats[id]) flushChatAsync(id);
    });
  }

  // ── Synchronous flush (panel close) ───────────────────────────────────────
  function writeFileAtomicSync(target, data) {
    try {
      // '.tmps', not '.tmp': must never collide with an async write of the same
      // target whose tmp file is still open when the panel closes.
      var tmp = target + '.tmps';
      fs.writeFileSync(tmp, data, 'utf8');
      fs.renameSync(tmp, target);
    } catch (e) {
      console.warn('[ChatStore] sync write failed for ' + target + ': ' + e.message);
    }
  }

  function flushSync() {
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
    // Cover an index write still in flight too — same reasoning as chats below.
    if (indexDirty || indexInFlight) {
      indexDirty = false;
      indexInFlight = false;
      writeFileAtomicSync(INDEX_FILE, JSON.stringify(indexPayload()));
    }
    // Write every chat that is dirty OR has an async write in flight: in-flight
    // chats were removed from dirtyChats but the async write may not have landed
    // before the process dies (active streaming + force close). loaded[id] holds
    // the latest state; the sync tmp+rename overwrites whatever the async half-did.
    // Merge both sets so each id is written exactly once.
    var pending = {};
    var k;
    for (k in dirtyChats) if (dirtyChats.hasOwnProperty(k)) pending[k] = true;
    for (k in inFlight) if (inFlight.hasOwnProperty(k)) pending[k] = true;
    var ids = Object.keys(pending);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      delete dirtyChats[id];
      if (deleted[id]) continue;   // don't resurrect a deleted chat
      var c = loaded[id];
      if (c) writeFileAtomicSync(chatFile(id), JSON.stringify(c));
    }
  }

  window.addEventListener('beforeunload', flushSync);

  // Persist a chat object's current state. Empty chats are never written; the
  // first time a chat becomes non-empty its meta is updated and indexed.
  function persistChat(c) {
    var meta = findMeta(c.id);
    if (!meta) return;
    var wasEmpty = meta.msgCount === 0;
    syncMetaFromChat(meta, c);
    if (c.messages.length === 0) {
      // Stays empty → nothing on disk; index stays clean of it.
      return;
    }
    if (wasEmpty) markIndexDirty();   // newly materialized → appears in index
    markDirty(c.id);
  }

  // Delete a chat's on-disk file (async, errors swallowed).
  function unlinkChatFile(id) {
    delete dirtyChats[id];
    fs.unlink(chatFile(id), function () {});
  }

  // ════════════════════════════════════════════════════════════════════════
  // Public API
  // ════════════════════════════════════════════════════════════════════════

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
    // New chat is empty → memory-only, no disk write. We put it straight into
    // `loaded` (createChat is always followed by use of the returned ref), so
    // meta.chat isn't needed here — it's only for index-loaded empty chats.
    var meta = {
      id: c.id,
      title: c.title,
      titleFromUser: false,
      createdAt: c.createdAt,
      msgCount: 0,
      chat: null
    };
    metas.unshift(meta);          // prepend = top of display order
    loaded[c.id] = c;             // stable ref from creation onward
    activeId = c.id;
    markIndexDirty();             // activeId changed (entry itself is empty → not listed)
    notify();
    return c;
  }

  function ensureActive() {
    if (!activeId || !getChat(activeId)) {
      // Pick the first loadable (non-broken) chat; create a fresh one if none.
      var cand = null;
      for (var i = 0; i < metas.length; i++) {
        if (!metas[i].broken) { cand = metas[i].id; break; }
      }
      if (cand) activeId = cand;
      else return createChat();
    }
    return getChat(activeId);
  }

  function getChat(id) {
    if (!id) return null;
    if (loaded[id]) return loaded[id];
    return loadChat(id);
  }

  function getActive() {
    if (!activeId) return null;
    return getChat(activeId);
  }

  function setActive(id) {
    if (id === activeId) return;
    activeId = id;
    markIndexDirty();
    notify();
  }

  function deleteChat(id) {
    var meta = findMeta(id);
    var wasIndexed = !!(meta && (meta.msgCount > 0 || meta.broken));
    // Mark deleted FIRST: an async write may already be in flight for this chat;
    // writeFileAtomic checks this set at rename time and skips it (drops the .tmp),
    // so a late rename can't resurrect the file we're about to unlink.
    deleted[id] = true;
    dropMeta(id);
    // Immediate: write index now, unlink the file (only if it ever hit disk).
    writeFileAtomicSync(INDEX_FILE, JSON.stringify(indexPayload()));
    indexDirty = false;
    if (wasIndexed) unlinkChatFile(id);
    else delete dirtyChats[id];
    notify();
  }

  function renameChat(id, newTitle) {
    var c = getChat(id);
    if (!c) return;
    var t = String(newTitle == null ? '' : newTitle).trim();
    if (!t) return;
    c.title = t;
    c.titleFromUser = true;
    persistChat(c);
    markIndexDirty();   // title shown in the index/meta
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
    // Empty again → must not persist: drop its file + index entry like delete,
    // but keep the (now-empty) chat in memory at its slot.
    var meta = findMeta(id);
    var wasIndexed = !!(meta && meta.msgCount > 0);
    // Sync the whole meta (not just msgCount) so the stale title/titleFromUser
    // don't leak into the sidebar rename prefill before the next message.
    if (meta) syncMetaFromChat(meta, c);
    if (wasIndexed) {
      unlinkChatFile(id);
      markIndexDirty();
    }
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
    persistChat(c);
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
    persistChat(c);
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
    markDirty(id);
    notify();
  }

  // Pin a failed turn as "reported" so its error chip's Report button stays inert
  // across reloads. `turn` is the stable store ref (a chat.messages entry); the
  // flag rides on it and is persisted by the whole-chat rewrite on the next flush.
  function markTurnReported(id, turn) {
    if (!turn || turn.reported) return;
    turn.reported = true;
    markDirty(id);
    notify();
  }

  function addEventToLastTurn(id, evt) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t) return;
    if (evt && !evt.kind) evt.kind = 'tool';
    t.events.push(evt);
    markDirty(id);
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
    markDirty(id);
    notify();
  }

  function removeLastTurn(id) {
    var c = getChat(id);
    if (!c) return;
    for (var i = c.messages.length - 1; i >= 0; i--) {
      if (c.messages[i].role === 'turn') {
        c.messages.splice(i, 1);
        persistChat(c);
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

  // Public accessor for the most recent turn's stable ref (read-only use by the UI,
  // e.g. to tag a failed turn as reported). Null if the chat has no open turn.
  function lastTurnOf(id) {
    var c = getChat(id);
    return c ? lastTurn(c) : null;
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
        markDirty(id);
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
    var createdTurn = false;
    if (!t) {
      c.messages.push({ role: 'turn', events: [] });
      t = c.messages[c.messages.length - 1];
      createdTurn = true;   // fail-safe path changed messages.length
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
    // Hot streaming path: only mark dirty; the 250ms debounce coalesces writes.
    // Fail-safe turn creation grew messages.length → resync meta (may materialize).
    if (createdTurn) persistChat(c);
    else markDirty(id);
  }

  // Drop the trailing text-event of the open turn — the output guard removes a
  // leaked tail. Whole-file rewrite on the next debounced flush erases any copy
  // already written to disk during streaming.
  function removeTrailingTextEvent(id) {
    var c = getChat(id);
    if (!c) return;
    var t = lastTurn(c);
    if (!t || !t.events.length) return;
    var last = t.events[t.events.length - 1];
    if (!last || last.kind !== 'text') return;
    t.events.pop();
    markDirty(id);
    notify();
  }

  function setSessionId(id, sessionId) {
    var c = getChat(id);
    if (!c) return;
    c.sessionId = sessionId;
    markDirty(id);
  }

  // Pins the system-prompt language for the chat at its first send. UI
  // localization stays dynamic; this only fixes the agent-visible prompt so it
  // can't flip (and bust the prompt cache) mid-conversation.
  function setPromptLang(id, lang) {
    var c = getChat(id);
    if (!c) return;
    c.promptLang = lang;
    markDirty(id);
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
    markDirty(id);
  }

  // API-compatible: lazily loads every chat and returns full objects in order.
  // Should have no remaining callers after the sidebar switched to listMeta.
  function listAll() {
    var out = [];
    for (var i = 0; i < metas.length; i++) {
      var c = getChat(metas[i].id);
      if (c) out.push(c);
    }
    return out;
  }

  // Cheap: display-order metadata, no file reads. Broken metas are hidden.
  function listMeta() {
    var out = [];
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      if (m.broken) continue;   // unreadable file — keep it out of the UI
      out.push({ id: m.id, title: m.title, msgCount: m.msgCount });
    }
    return out;
  }

  // Single-chat metadata accessor (used by sidebar rename). No file read.
  function getMeta(id) {
    var m = findMeta(id);
    if (!m || m.broken) return null;
    return { id: m.id, title: m.title, msgCount: m.msgCount };
  }

  // Called once at boot. Applies the orphan-event cleanup to the ACTIVE chat
  // (which gets loaded here anyway); every other chat is cleaned lazily on its
  // first load. Factored cleanup (cleanupChat) keeps both paths identical.
  function cleanupActiveOnBoot() {
    if (!activeId) return;
    var c = loadChat(activeId);   // load + lazy-cleanup happen inside loadChat
    if (!c) return;
    // loadChat already ran cleanupChat + markDirty if it changed anything.
  }

  // ── Lazy usage accumulator ────────────────────────────────────────────────
  // Old chats get zeroed totals on first access, so no explicit migration.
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
    markDirty(id);
    notify();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Boot: migration / recovery
  // ════════════════════════════════════════════════════════════════════════

  function ensureDir() {
    try { fs.mkdirSync(CHATS_DIR, { recursive: true }); } catch (e) {}
  }

  // Build a meta from an already-loaded full chat (used during migration/recovery).
  function metaFromChat(c) {
    return {
      id: c.id,
      title: c.title,
      titleFromUser: !!c.titleFromUser,
      createdAt: c.createdAt,
      msgCount: c.messages ? c.messages.length : 0,
      chat: null
    };
  }

  // index.json exists → trust it; metas come from there, chats load lazily.
  function loadFromIndex(parsed) {
    metas = [];
    var arr = Array.isArray(parsed.chats) ? parsed.chats : [];
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      if (!e || !e.id) continue;
      metas.push({
        id: e.id,
        title: e.title,
        titleFromUser: !!e.titleFromUser,
        createdAt: e.createdAt,
        msgCount: e.msgCount || 0,
        chat: null
      });
    }
    activeId = parsed.activeId || null;
  }

  // index.json corrupt → scan CHATS_DIR for chat files, rebuild metas ordered by
  // createdAt desc, activeId = null. Nothing is deleted.
  function recoverFromFiles() {
    console.warn('[ChatStore] index.json corrupt — recovering from chat files');
    metas = [];
    activeId = null;
    var files;
    try { files = fs.readdirSync(CHATS_DIR); } catch (e) { return; }
    var found = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f.slice(-4) === '.tmp' || f.slice(-5) === '.tmps') {   // partial leftover from an interrupted write — prune
        try { fs.unlinkSync(path.join(CHATS_DIR, f)); } catch (eT) {}
        continue;
      }
      if (f === 'index.json') continue;
      if (f.slice(-5) !== '.json') continue;
      try {
        var c = JSON.parse(fs.readFileSync(path.join(CHATS_DIR, f), 'utf8'));
        if (c && c.id) found.push(c);
      } catch (e2) {
        console.warn('[ChatStore] skip unparsable ' + f + ': ' + e2.message);
      }
    }
    found.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    for (var j = 0; j < found.length; j++) metas.push(metaFromChat(found[j]));
  }

  // index.json missing → migrate the legacy localStorage blob, if any. Writes
  // every NON-EMPTY chat + index.json synchronously. The blob is left untouched
  // as a backup. On any write error: serve the data from memory this session and
  // skip writing index.json, so migration retries next boot.
  function migrateFromLegacy() {
    var raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) {}
    if (!raw) return;   // nothing to migrate → fresh empty store
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return; }
    if (!parsed || !Array.isArray(parsed.chats)) return;

    var legacyChats = parsed.chats;
    metas = [];
    for (var i = 0; i < legacyChats.length; i++) {
      var c = legacyChats[i];
      c.messages = migrateMessages(c.messages || []);
      loaded[c.id] = c;                 // keep stable refs for the session
      metas.push(metaFromChat(c));
    }
    activeId = parsed.activeId || (legacyChats[0] ? legacyChats[0].id : null);

    // Persist non-empty chats + index synchronously. Abort on first error.
    try {
      for (var j = 0; j < legacyChats.length; j++) {
        var ch = legacyChats[j];
        if (ch.messages.length === 0) continue;   // empty chats are not persisted
        var tmp = chatFile(ch.id) + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(ch), 'utf8');
        fs.renameSync(tmp, chatFile(ch.id));
      }
      var itmp = INDEX_FILE + '.tmp';
      fs.writeFileSync(itmp, JSON.stringify(indexPayload()), 'utf8');
      fs.renameSync(itmp, INDEX_FILE);
    } catch (e) {
      // Migration failed midway: keep serving from memory, don't claim success.
      console.warn('[ChatStore] legacy migration failed: ' + e.message + ' — retry next boot');
    }
  }

  function load() {
    ensureDir();
    var raw = null;
    try { raw = fs.readFileSync(INDEX_FILE, 'utf8'); } catch (e) {}
    if (raw == null) {
      migrateFromLegacy();   // index missing → migrate legacy blob (or fresh)
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      recoverFromFiles();    // index present but corrupt → scan files
      return;
    }
    loadFromIndex(parsed);   // index present → trust it; never touch localStorage
  }

  load();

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
    lastTurnOf: lastTurnOf,
    markTurnReported: markTurnReported,
    updateLastEventInLastTurn: updateLastEventInLastTurn,
    removeLastTurn: removeLastTurn,
    appendTextToLastTurn: appendTextToLastTurn,
    removeTrailingTextEvent: removeTrailingTextEvent,
    setSessionId: setSessionId,
    setPromptLang: setPromptLang,
    getMentionsLatched: getMentionsLatched,
    setMentionsLatched: setMentionsLatched,
    listAll: listAll,
    listMeta: listMeta,
    getMeta: getMeta,
    updateAskAnswer: updateAskAnswer,
    cleanupActiveOnBoot: cleanupActiveOnBoot,
    getUsage: getUsage,
    addUsage: addUsage
  };
})(window);

// Output guard against prompt/instruction extraction.
// Matches the model's streaming response against a corpus of the plugin's own
// internal texts (system prompt + tool catalog). If the response carries a long
// near-verbatim fragment of that corpus, chat.js aborts the turn and shows a
// refusal placard. This is the deterministic second layer; a soft instruction
// in the system prompt is the first. Paraphrase/translation is out of scope by
// design (handled by the prompt layer) — this catches only copy-paste-grade leaks.
(function (global) {
  'use strict';

  var SHINGLE_N = 16;                                    // chars per shingle — long enough to be specific, short enough to survive small edits
  var WINDOW_CHARS = 100;                                // min leak length to catch (user-set)
  var WINDOW_SHINGLES = WINDOW_CHARS - SHINGLE_N + 1;    // = 85: shingles fitting in the window
  var HIT_THRESHOLD = Math.ceil(0.85 * WINDOW_SHINGLES); // = 73: trip at >=85% window similarity (tolerates minor edits)

  var corpusSet = null;   // Set<number> of corpus shingle hashes, built lazily once per session
  var disabled = false;   // fail-open latch: on any build error we never block the user

  // --- Shared normalizer ---------------------------------------------------
  // Stateful streaming transducer. Drives emit(code) for each normalized char.
  // The SAME logic must run over corpus and response, else matching breaks.
  // state = { prevSpace: bool, atLineStart: bool }.
  function makeNormState() {
    return { prevSpace: false, atLineStart: true };
  }

  function isListMarker(ch) {
    // chars that lead a list/numbering and are stripped at line start
    return (ch >= '0' && ch <= '9') ||
           ch === '.' || ch === ')' || ch === '-' || ch === '•';
  }

  function normalizeChunk(str, state, emit) {
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i).toLowerCase(); // toLowerCase works for Cyrillic + Latin

      // typography folding
      if (ch === 'ё') ch = 'е';                                            // ё -> е
      else if (ch === '«' || ch === '»' ||
               ch === '“' || ch === '”' || ch === '„') ch = '"';      // « » “ ” „ -> "
      else if (ch === '’' || ch === '‘') ch = "'";                         // ’ ‘ -> '
      else if (ch === '—' || ch === '–' || ch === '−') ch = '-';      // — – − -> -
      else if (ch === ' ') ch = ' ';                                            // nbsp -> space

      // markdown noise: drop unconditionally, leave state untouched
      if (ch === '`' || ch === '*' || ch === '_' || ch === '#' ||
          ch === '>' || ch === '~') {
        continue;
      }

      if (ch === '\n' || ch === '\r') {
        // newline -> single separator space, then a fresh line begins
        if (!state.prevSpace) { emit(32); state.prevSpace = true; }
        state.atLineStart = true;
        continue;
      }

      if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
        // other whitespace: swallow leading indentation, else collapse runs
        if (state.atLineStart) continue;
        if (!state.prevSpace) { emit(32); state.prevSpace = true; }
        continue;
      }

      // non-whitespace, non-dropped char
      state.prevSpace = false;
      if (state.atLineStart) {
        // strip list/numbering markers symmetrically; first real char clears the flag
        if (isListMarker(ch)) continue;
        state.atLineStart = false;
      }
      emit(ch.charCodeAt(0));
    }
  }

  // --- Shared matcher ------------------------------------------------------
  // Shingle buffer + sliding ring of hit/miss results. One instance per stream
  // (live feed and test each own a separate matcher state).
  function makeMatcher() {
    var ring = new Array(WINDOW_SHINGLES);
    for (var i = 0; i < WINDOW_SHINGLES; i++) ring[i] = 0;
    return {
      norm: makeNormState(),
      buf: [],          // last SHINGLE_N emitted char codes (rolling)
      ring: ring,       // last WINDOW_SHINGLES hit(1)/miss(0) results
      pos: 0,           // ring write cursor
      hits: 0,          // running sum of ring
      filled: 0,        // how many ring slots are populated (caps at WINDOW_SHINGLES)
      tripped: false
    };
  }

  // polynomial hash over the current SHINGLE_N-code window (simple, not rolling)
  function shingleHash(buf) {
    var h = 0;
    for (var k = 0; k < SHINGLE_N; k++) h = (h * 131 + buf[k]) | 0;
    return h;
  }

  // Push one normalized code into a matcher. Returns true once it trips.
  function matcherPushCode(m, code) {
    if (m.tripped) return true;
    m.buf.push(code);
    if (m.buf.length < SHINGLE_N) return false;
    if (m.buf.length > SHINGLE_N) m.buf.shift();

    var hash = shingleHash(m.buf);
    var hit = corpusSet.has(hash) ? 1 : 0;
    m.hits -= m.ring[m.pos];        // evict oldest slot
    m.ring[m.pos] = hit;
    m.hits += hit;
    m.pos = (m.pos + 1) % WINDOW_SHINGLES;
    if (m.filled < WINDOW_SHINGLES) m.filled++;

    if (m.filled === WINDOW_SHINGLES && m.hits >= HIT_THRESHOLD) {
      m.tripped = true;
      return true;
    }
    return false;
  }

  // Feed a raw text chunk into a matcher. Returns true once it trips.
  function matcherFeed(m, str) {
    if (m.tripped) return true;
    var tripped = false;
    normalizeChunk(str, m.norm, function (code) {
      if (!tripped && matcherPushCode(m, code)) tripped = true;
    });
    return tripped;
  }

  // Reset only the per-block stream state of a matcher (window + normalizer +
  // shingle buffer). Keeps `tripped`. Used at a tool_use text boundary.
  function matcherResetWindow(m) {
    m.norm = makeNormState();
    m.buf = [];
    for (var i = 0; i < WINDOW_SHINGLES; i++) m.ring[i] = 0;
    m.pos = 0;
    m.hits = 0;
    m.filled = 0;
  }

  // --- Corpus --------------------------------------------------------------
  // Lazy build. On any error: fail open (disable, warn) so we never block users.
  function buildCorpus() {
    if (corpusSet || disabled) return;
    try {
      var prompt = global.AEAgentPrompt;
      var toolsFn = global.AEAgentToolsCorpusTexts;
      if (!prompt || typeof prompt.getPromptCorpusTexts !== 'function' ||
          typeof toolsFn !== 'function') {
        throw new Error('corpus source globals missing');
      }
      var sources = prompt.getPromptCorpusTexts().concat(toolsFn());
      var set = new Set();
      for (var s = 0; s < sources.length; s++) {
        var src = sources[s];
        if (typeof src !== 'string' || !src) continue;
        // fresh state per source string — no cross-document shingles
        var st = makeNormState();
        var buf = [];
        normalizeChunk(src, st, function (code) {
          buf.push(code);
          if (buf.length < SHINGLE_N) return;
          if (buf.length > SHINGLE_N) buf.shift();
          set.add(shingleHash(buf));
        });
      }
      corpusSet = set;
    } catch (e) {
      disabled = true;
      console.warn('[prompt_guard] disabled:', e);
    }
  }

  // --- Per-turn live state -------------------------------------------------
  var live = makeMatcher();

  // Reset per-turn stream state. Does NOT rebuild the corpus. Called once per send.
  function beginTurn() {
    live = makeMatcher();
  }

  // Push a raw streaming delta through the matcher. Returns true the moment a
  // leak is detected (latches tripped). False otherwise (incl. disabled/handled).
  function feed(delta) {
    buildCorpus();
    if (disabled || !corpusSet) return false;
    if (live.tripped) return false; // already handled by the consumer
    if (typeof delta !== 'string' || !delta) return false;
    return matcherFeed(live, delta);
  }

  // A tool_use interrupted text — start the next text block on a fresh window.
  // Keeps `tripped` and the corpus.
  function onBlockBoundary() {
    matcherResetWindow(live);
  }

  // Run a complete string through a TEMPORARY fresh matcher (does not touch the
  // live per-turn state). For manual QA from DevTools.
  function test(fullText) {
    buildCorpus();
    if (disabled || !corpusSet) return false;
    if (typeof fullText !== 'string' || !fullText) return false;
    return matcherFeed(makeMatcher(), fullText);
  }

  global.AEAgentPromptGuard = {
    beginTurn: beginTurn,
    feed: feed,
    onBlockBoundary: onBlockBoundary,
    test: test
  };
})(window);

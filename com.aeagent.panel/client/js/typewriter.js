// Per-text-step typewriter: buffers stream chunks into a queue and reveals
// characters at a fixed cadence, pausing after sentence punctuation and
// paragraph breaks for a natural rhythm.
//
// Markdown re-renders at most once per display frame (coalesced via rAF),
// not on every character. A frozen-prefix optimisation skips re-parsing
// completed blocks; every finalize/flush/abort path does a full innerHTML
// write so the final output is byte-identical to the naive approach.
(function (global) {
  'use strict';

  var _raf = (typeof global.requestAnimationFrame === 'function')
    ? function (cb) { return global.requestAnimationFrame(cb); }
    : function (cb) { return global.setTimeout(cb, 16); };

  function escapeText(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]);
    });
  }

  function renderMarkdown(text) {
    if (global.AEAgentMarkdown && typeof global.AEAgentMarkdown.render === 'function') {
      return global.AEAgentMarkdown.render(text);
    }
    return escapeText(text);
  }

  // Returns true when `text` has an odd number of leading-line code-fence
  // markers (``` or ~~~), meaning a fence is currently open.
  // Allows GFM's permitted 0-3 spaces of indentation before the fence marker.
  function _hasOpenFence(text) {
    var backticks = (text.match(/^ {0,3}```/gm) || []).length;
    if (backticks % 2 === 1) return true;
    var tildes = (text.match(/^ {0,3}~~~/gm) || []).length;
    return tildes % 2 === 1;
  }

  // True when `shown` ends at a paragraph boundary safe to freeze,
  // and `lastRenderedChild` (the last direct child of the rendered output)
  // is a block type that cannot grow retroactively.
  //
  // Required conditions:
  //   1. shown ends with \n\n
  //   2. no open code fence
  //   3. last rendered child is not a list (OL/UL can grow with more items)
  //
  // No TABLE check needed: GFM tables cannot span a blank line, so \n\n
  // always closes them; markdown.js also wraps each table in a div.md-table-wrap,
  // so the last direct child is never a bare TABLE node.
  //
  // Setext headings (===), reference-link definitions, and table separators
  // all require the defining syntax to appear on the NEXT line — a \n\n
  // separator means they belong to a different block.  Lists are the exception:
  // a blank line between items produces a SINGLE <ol>/<ul> node that grows
  // as items arrive.  Explicitly excluding lists here keeps correctness.
  function _safeToFreeze(shown, lastChild) {
    var len = shown.length;
    if (len < 2) return false;
    if (shown.charCodeAt(len - 1) !== 10 || shown.charCodeAt(len - 2) !== 10) return false;
    if (_hasOpenFence(shown)) return false;
    if (!lastChild) return false;
    var tag = lastChild.nodeName;  // uppercase in HTML documents
    // Lists can still grow with more items across blank lines: a single
    // <ol>/<ul> node accumulates all items, so never freeze while it's last.
    if (tag === 'OL' || tag === 'UL') return false;
    return true;
  }

  function TextStreamer(targetEl, opts) {
    this.target = targetEl;
    this.queue = '';
    this.shown = '';
    this.streamEnded = false;
    this.finished = false;
    this.timer = null;
    opts = opts || {};
    this.cps = opts.cps || 75;
    this.intervalMs = Math.max(5, Math.round(1000 / this.cps));
    this.pauseSentenceMs = (opts.pauseSentenceMs != null) ? opts.pauseSentenceMs : 125;
    this.pauseParaMs     = (opts.pauseParaMs     != null) ? opts.pauseParaMs     : 150;
    this.onUpdate = opts.onUpdate || null;
    this.onDone   = opts.onDone   || null;
    // rAF coalescing state
    this._rafPending = false;   // a rAF flush is already scheduled
    this._dirty = false;        // shown has changed since last DOM write
    // Frozen-prefix state: # of leading target.childNodes that are stable.
    // A value > 0 enables the incremental tail update path.
    // Reset to 0 on any full innerHTML write.
    this._frozenCount = 0;
    this._render();
  }

  TextStreamer.prototype.push = function (text) {
    if (!text) return;
    // Chunks arriving after finish are intentionally dropped (reopening would
    // re-fire onDone chains); warn so this race is visible in DevTools.
    if (this.finished) {
      if (global.console && global.console.warn) {
        global.console.warn('[typewriter] push() after finish dropped (' + text.length + ' chars)');
      }
      return;
    }
    this.queue += text;
    this._kick();
  };

  // No more chunks coming; remaining queue still ticks out at normal cadence.
  TextStreamer.prototype.done = function () {
    this.streamEnded = true;
    this._kick();
  };

  // Hard stop (user-cancel): drop remaining queue, freeze at current shown
  // state. Unlike flush(), does NOT reveal the rest.
  TextStreamer.prototype.abort = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.queue = '';
    this.streamEnded = true;
    this.finished = true;
    this._renderFull();
    this.target = null; // after the final frozen render: stray calls become no-ops
  };

  // Skip the typewriter (history replay): reveal everything instantly.
  TextStreamer.prototype.flush = function () {
    if (this.finished) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.shown += this.queue;
    this.queue = '';
    this.streamEnded = true;
    this.finished = true;
    this._renderFull();
    if (this.onDone) this.onDone();
  };

  // Reveal text instantly WITHOUT finishing the streamer — rebuilding a live
  // turn on chat-switch: cursor stays, later push() continues animating.
  TextStreamer.prototype.seed = function (text) {
    if (!text) return;
    this.shown += text;
    this._renderFull();
  };

  TextStreamer.prototype.destroy = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.finished = true;
    this._dirty = false;  // short-circuit any pending rAF before it touches the dead instance
    this.target = null;
  };

  TextStreamer.prototype.isDone = function () {
    return this.finished;
  };

  // Chainable onDone subscriber; fires synchronously if already finished.
  TextStreamer.prototype.setOnDone = function (cb) {
    if (!cb) return;
    if (this.finished) {
      try { cb(); } catch (e) {}
      return;
    }
    var prev = this.onDone;
    this.onDone = function () {
      try { if (prev) prev(); } catch (e) {}
      try { cb(); } catch (e) {}
    };
  };

  TextStreamer.prototype._kick = function () {
    if (this.timer || this.finished) return;
    this._scheduleNext(this.intervalMs);
  };

  TextStreamer.prototype._scheduleNext = function (delay) {
    var self = this;
    this.timer = setTimeout(function () {
      self.timer = null;
      self._tick();
    }, delay);
  };

  TextStreamer.prototype._tick = function () {
    if (this.queue.length === 0) {
      if (this.streamEnded) {
        this.finished = true;
        // Safety net (STEP 4): full innerHTML regardless of frozen state.
        this._renderFull();
        if (this.onDone) this.onDone();
      }
      return;
    }
    var ch = this.queue.charAt(0);
    this.shown += ch;
    this.queue = this.queue.slice(1);
    // Mark dirty; the actual DOM write is coalesced to the next animation frame.
    this._dirty = true;
    this._scheduleRaf();

    // Pause length depends on the char just printed; punctuation only counts
    // as end-of-clause when followed by whitespace/newline/end (not mid-token).
    var delay = this.intervalMs;
    var nextCh = this.queue.charAt(0);
    if (ch === '\n' && nextCh === '\n') {
      delay = this.pauseParaMs;
    } else if (ch === '.' || ch === '!' || ch === '?') {
      if (!nextCh || nextCh === ' ' || nextCh === '\n') delay = this.pauseSentenceMs;
    } else if (ch === ',' || ch === ';' || ch === ':') {
      if (!nextCh || nextCh === ' ' || nextCh === '\n') delay = Math.max(this.intervalMs, 40);
    }
    this._scheduleNext(delay);
  };

  // Schedule a single rAF flush. No-op if one is already pending.
  TextStreamer.prototype._scheduleRaf = function () {
    if (this._rafPending) return;
    this._rafPending = true;
    var self = this;
    _raf(function () {
      self._rafPending = false;
      if (!self.target || !self._dirty) return;
      self._dirty = false;
      self._render();
    });
  };

  // Full innerHTML write — used by all finalize/flush/abort/seed paths.
  // Guarantees the DOM matches renderMarkdown(shown) exactly; resets frozen state.
  TextStreamer.prototype._renderFull = function () {
    if (!this.target) return;
    this._dirty = false;
    this._frozenCount = 0;
    this.target.innerHTML = renderMarkdown(this.shown);
    if (this.onUpdate) this.onUpdate();
  };

  // Incremental render called from the rAF flush during normal streaming.
  // Uses a frozen-prefix optimisation: children before _frozenCount are
  // left untouched; only the tail is rewritten.
  TextStreamer.prototype._render = function () {
    if (!this.target) return;

    var html = renderMarkdown(this.shown);
    var fc = this._frozenCount;

    if (fc === 0) {
      // Common fast path before any freeze: full replace.
      this.target.innerHTML = html;
    } else {
      // Incremental: strip tail, append fresh tail nodes from a temp element.
      var tgt = this.target;
      while (tgt.childNodes.length > fc) {
        tgt.removeChild(tgt.lastChild);
      }
      var tmp = document.createElement('div');
      tmp.innerHTML = html;
      // tmp.childNodes is live: as we move nodes out, indices shift.
      // Nodes 0..fc-1 are the frozen counterparts (already in tgt); we want
      // nodes fc..end.  After appending tmp.childNodes[fc], node fc+1 becomes
      // the new [fc], so we always read index fc until the list is exhausted.
      while (tmp.childNodes.length > fc) {
        tgt.appendChild(tmp.childNodes[fc]);
      }
    }

    // Advance the frozen boundary when at a safe paragraph break.
    // All current children are promoted — they belong to fully-closed blocks
    // that cannot be retroactively modified by later text at this boundary.
    var lastChild = this.target.lastChild;
    if (_safeToFreeze(this.shown, lastChild)) {
      this._frozenCount = this.target.childNodes.length;
    }

    if (this.onUpdate) this.onUpdate();
  };

  global.AEAgentTypewriter = {
    create: function (targetEl, opts) {
      return new TextStreamer(targetEl, opts);
    }
  };
})(window);

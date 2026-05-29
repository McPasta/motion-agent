// Per-text-step typewriter. Buffers incoming stream chunks into a queue and
// reveals characters one-by-one at a fixed cadence so the agent's prose
// doesn't appear in jumpy blocks. Pauses after sentence-ending punctuation
// (. ! ?) and paragraph breaks (\n\n) for a more natural rhythm.
//
// Markdown is re-rendered on every reveal — DOM may briefly jump on
// unclosed `**` / table syntax mid-stream; that's accepted, the final
// render is correct.
//
// If the upstream stream finishes before the queue is drained, the timer
// keeps ticking at the same cadence (we don't speed up to catch up — that
// would defeat the visual effect). The user just sees the text "type out"
// for a moment after the agent's logical completion.
(function (global) {
  'use strict';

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
    this._render();
  }

  // Append more text to the queue. Restarts the tick loop if it was idle.
  TextStreamer.prototype.push = function (text) {
    if (!text || this.finished) return;
    this.queue += text;
    this._kick();
  };

  // Signal that no more chunks will arrive. The remaining queue still ticks
  // out at the normal cadence; cursor disappears once everything is shown.
  TextStreamer.prototype.done = function () {
    this.streamEnded = true;
    this._kick();
  };

  // Hard stop — used by user-cancellation. Drop the remaining queue
  // entirely (no more reveal), freeze the text at the current shown state,
  // remove the cursor. Different from flush() which still shows everything.
  TextStreamer.prototype.abort = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.queue = '';
    this.streamEnded = true;
    this.finished = true;
    this._render();
  };

  // Skip the typewriter — used by history replay so finalised turns render
  // instantly without waiting for a fake "typing" animation.
  TextStreamer.prototype.flush = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.shown += this.queue;
    this.queue = '';
    this.streamEnded = true;
    this.finished = true;
    this._render();
    if (this.onDone) this.onDone();
  };

  // Drop text into `shown` instantly WITHOUT marking the streamer finished.
  // Used when rebuilding a live turn from store on chat-switch: past text
  // appears immediately, but the cursor stays and subsequent push() calls
  // continue typing animation from there.
  TextStreamer.prototype.seed = function (text) {
    if (!text) return;
    this.shown += text;
    this._render();
  };

  TextStreamer.prototype.destroy = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.finished = true;
  };

  TextStreamer.prototype.isDone = function () {
    return this.finished;
  };

  // Accumulating onDone subscriber — caller can attach a callback that fires
  // after the queue is fully drained. If the streamer has already finished
  // by the time we subscribe, the cb is fired synchronously.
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
        this._render();   // re-render without cursor
        if (this.onDone) this.onDone();
      }
      // else: idle until next push()
      return;
    }
    var ch = this.queue.charAt(0);
    this.shown += ch;
    this.queue = this.queue.slice(1);
    this._render();

    // Decide pause length based on what we just printed.
    var delay = this.intervalMs;
    var nextCh = this.queue.charAt(0);
    if (ch === '\n' && nextCh === '\n') {
      delay = this.pauseParaMs;
    } else if (ch === '.' || ch === '!' || ch === '?') {
      // Only pause at end-of-sentence: next char is whitespace, newline, or end.
      if (!nextCh || nextCh === ' ' || nextCh === '\n') delay = this.pauseSentenceMs;
    } else if (ch === ',' || ch === ';' || ch === ':') {
      // Tiny breath after a clause separator.
      if (!nextCh || nextCh === ' ' || nextCh === '\n') delay = Math.max(this.intervalMs, 40);
    }
    this._scheduleNext(delay);
  };

  TextStreamer.prototype._render = function () {
    this.target.innerHTML = renderMarkdown(this.shown);
    if (this.onUpdate) this.onUpdate();
  };

  global.AEAgentTypewriter = {
    create: function (targetEl, opts) {
      return new TextStreamer(targetEl, opts);
    }
  };
})(window);

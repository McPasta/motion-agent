// Per-text-step typewriter: buffers stream chunks into a queue and reveals
// characters at a fixed cadence, pausing after sentence punctuation and
// paragraph breaks for a natural rhythm.
//
// Markdown re-renders on every reveal — DOM may briefly jump on unclosed `**`
// / table syntax mid-stream; accepted, the final render is correct.
//
// Cadence never speeds up to catch up after the upstream stream ends (would
// defeat the visual effect), so text keeps typing out past logical completion.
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
    this._render();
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
    this._render();
    if (this.onDone) this.onDone();
  };

  // Reveal text instantly WITHOUT finishing the streamer — rebuilding a live
  // turn on chat-switch: cursor stays, later push() continues animating.
  TextStreamer.prototype.seed = function (text) {
    if (!text) return;
    this.shown += text;
    this._render();
  };

  TextStreamer.prototype.destroy = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.finished = true;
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
        this._render();
        if (this.onDone) this.onDone();
      }
      return;
    }
    var ch = this.queue.charAt(0);
    this.shown += ch;
    this.queue = this.queue.slice(1);
    this._render();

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

  TextStreamer.prototype._render = function () {
    if (!this.target) return; // destroyed/aborted: orphan timers must not touch DOM
    this.target.innerHTML = renderMarkdown(this.shown);
    if (this.onUpdate) this.onUpdate();
  };

  global.AEAgentTypewriter = {
    create: function (targetEl, opts) {
      return new TextStreamer(targetEl, opts);
    }
  };
})(window);

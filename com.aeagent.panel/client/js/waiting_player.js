// Lottie state machine for the live status-row indicator.
//
// Plays a QUEUE of states, each as a FULL cycle: <state>_enter -> <state>_loop
// (repeated while it is the tail of the queue) -> <state>_exit. A queued state is
// NEVER cancelled or skipped: once requested it always plays at least one full
// enter->loop->exit. New requests append to the queue; the current state finishes
// its loop, exits, then the next one enters. This guarantees, e.g., that a tool's
// "working" animation always plays through even if the turn ends or text starts
// the instant after the tool ran.
//
// A single onTransition(state) callback fires when each state's _enter begins —
// chat.js uses it to swap the status TEXT in sync with the animation phase.
//
// closeGracefully(cb) appends a stop marker; cb fires only after the last real
// state's exit completes (so the tail is torn down once the animation wound down).
(function (global) {
  'use strict';

  var hostEl = null;
  var anim = null;
  var loaded = false;
  var initStarted = false;        // synchronous re-entrancy guard for init()

  // Marker name -> [startFrame, endFrame].
  var segments = {};
  var fps = 60;                   // frame rate from the Lottie JSON (data.fr)

  var currentVisit = null;        // state currently rendering (null = idle)
  var currentSegment = null;      // 'thinking_enter' etc.
  // Queue of upcoming items. Each item: { state: 'working'|...|null, done: fn|null }.
  // state === null is a stop marker: when reached, fire done and idle on neutral.
  var queue = [];
  var transitionCb = null;        // fired (state) when a real state's _enter begins

  // Wall-clock timing of the current segment, for estimateCloseMs().
  var segStartTs = 0;
  var segDurMs = 0;

  function _log() {
    if (global.AEAgentConfig && global.AEAgentConfig.DEBUG) {
      var args = ['[waiting]'].concat(Array.prototype.slice.call(arguments));
      console.log.apply(console, args);
    }
  }

  function init(jsonPath) {
    if (anim || initStarted) return;
    if (typeof lottie === 'undefined') {
      console.error('[waiting_player] lottie-web not loaded');
      return;
    }
    initStarted = true;

    hostEl = document.createElement('div');
    hostEl.className = 'waiting-player';

    fetch(jsonPath)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (data && typeof data.fr === 'number' && data.fr > 0) fps = data.fr;
        var markers = (data && data.markers) || [];
        for (var i = 0; i < markers.length; i++) {
          var m = markers[i];
          var name = m.cm;
          if (typeof name === 'string' && name.charAt(0) === '{') {
            try { name = JSON.parse(name).name; } catch (e) {}
          }
          if (!name && m.payload && m.payload.name) name = m.payload.name;
          if (name) segments[name] = [m.tm, m.tm + m.dr];
        }
        _log('indexed segments:', Object.keys(segments));

        anim = lottie.loadAnimation({
          container: hostEl,
          renderer: 'svg',
          loop: false,
          autoplay: false,
          animationData: data
        });

        anim.addEventListener('complete', _onComplete);
        anim.addEventListener('DOMLoaded', function () {
          loaded = true;
          // Kick off anything requested before the JSON finished loading.
          if (queue.length && currentVisit === null && currentSegment === null) {
            _advance();
          }
        });
      })
      .catch(function (err) {
        initStarted = false;        // allow a retry on load failure
        console.error('[waiting_player] failed to load JSON:', err);
      });
  }

  function _onComplete() {
    if (!currentSegment || currentVisit === null) return;
    var stage = currentSegment.split('_').pop(); // 'enter'|'loop'|'exit'
    _log('complete', currentSegment, 'queue=' + queue.length);

    if (stage === 'enter') {
      _playSegment(currentVisit + '_loop');
    } else if (stage === 'loop') {
      // Move on only when something is queued; otherwise keep looping in place.
      if (queue.length) _playSegment(currentVisit + '_exit');
      else              _playSegment(currentVisit + '_loop');
    } else if (stage === 'exit') {
      currentSegment = null;
      currentVisit = null;
      _advance();
    }
  }

  // Start the next queued item. Called when idle (no segment rendering) or right
  // after an exit completes.
  function _advance() {
    if (!queue.length) return;          // nothing pending: idle on neutral pose
    var item = queue.shift();
    if (item.state === null) {          // stop marker → the sequence is closing
      currentVisit = null;
      currentSegment = null;
      if (item.done) { try { item.done(); } catch (e) { console.error(e); } }
      // A close ends everything: drop any stragglers, but honor their teardown
      // callbacks so no tail is left orphaned.
      if (queue.length) {
        for (var k = 0; k < queue.length; k++) {
          if (queue[k].state === null && queue[k].done) {
            try { queue[k].done(); } catch (e) { console.error(e); }
          }
        }
        queue.length = 0;
      }
      return;
    }
    currentVisit = item.state;
    if (transitionCb) { try { transitionCb(currentVisit); } catch (e) { console.error(e); } }
    _playSegment(currentVisit + '_enter');
  }

  function _playSegment(name) {
    var range = segments[name];
    if (!range) {
      console.warn('[waiting_player] segment not found:', name,
                   'available:', Object.keys(segments));
      // Recover: treat the broken state as finished so the queue keeps draining
      // and closeGracefully callbacks still fire. Recursion via _advance() is
      // bounded: each step consumes one queue item.
      currentSegment = null;
      currentVisit = null;
      _advance();
      return;
    }
    currentSegment = name;
    segStartTs = Date.now();
    segDurMs = _segMs(name);
    _log('playSegment', name, range);
    anim.playSegments(range, true);
  }

  function _segMs(name) {
    var r = segments[name];
    if (!r) return 0;
    return (r[1] - r[0]) / fps * 1000;
  }

  // Best-effort estimate (ms) until a graceful close finishes, from NOW: the rest
  // of the current segment + remaining stages of the current state + a full cycle
  // for every real state still queued. chat.js uses it to pace the status-word
  // erase so it lands as the tail disappears.
  function estimateCloseMs() {
    if (!loaded) return 0;
    var total = 0;
    if (currentVisit !== null && currentSegment) {
      var stage = currentSegment.split('_').pop();
      total += Math.max(0, segDurMs - (Date.now() - segStartTs));
      if (stage === 'enter')      total += _segMs(currentVisit + '_loop') + _segMs(currentVisit + '_exit');
      else if (stage === 'loop')  total += _segMs(currentVisit + '_exit');
      // exit: just the remaining current segment.
    }
    for (var i = 0; i < queue.length; i++) {
      var s = queue[i].state;
      if (s === null) break;            // stop marker: the close lands here
      total += _segMs(s + '_enter') + _segMs(s + '_loop') + _segMs(s + '_exit');
    }
    return total;
  }

  // Public: append a state to play. Never cancels what is already queued/playing.
  // Consecutive duplicates are collapsed (no point re-playing the same state).
  function play(state) {
    if (state === null || state === undefined) return;
    var lastWanted = queue.length ? queue[queue.length - 1].state : currentVisit;
    if (state === lastWanted) return;   // already there / already heading there
    queue.push({ state: state, done: null });
    _coalesce();
    _log('play', state, 'queue=' + queue.length, 'current=' + currentVisit);
    if (loaded && currentVisit === null && currentSegment === null) _advance();
  }

  // Keep only the LAST occurrence of each real state (stop markers untouched), so
  // oscillating requests (working/recovering/working… or working/thinking/working…
  // when tools and text interleave) can't pile up faster than the ~3s/cycle drain.
  // Bounds the queue to a handful of items; a tool's working still survives because
  // its latest request is kept.
  function _coalesce() {
    var lastIdx = {};
    for (var i = queue.length - 1; i >= 0; i--) {
      var s = queue[i].state;
      if (s === null) continue;
      if (lastIdx[s] === undefined) lastIdx[s] = i;
    }
    var out = [];
    for (var j = 0; j < queue.length; j++) {
      var sj = queue[j].state;
      if (sj === null || lastIdx[sj] === j) out.push(queue[j]);
    }
    queue = out;
  }

  // Public: register the single callback fired when a state's _enter begins.
  function onTransition(cb) { transitionCb = cb || null; }

  // Public: current rendering state (or null when idle).
  function currentState() { return currentVisit; }

  // Public: exit cleanly after everything queued, then fire cb. Appends a stop
  // marker so any pending state (e.g. a tool's working cycle) plays first.
  function closeGracefully(cb) {
    if (!loaded || (currentVisit === null && queue.length === 0)) {
      currentVisit = null; currentSegment = null; queue.length = 0;
      if (cb) { try { cb(); } catch (e) { console.error(e); } }
      return;
    }
    queue.push({ state: null, done: cb || null });
    if (loaded && currentVisit === null && currentSegment === null) _advance();
  }

  // A new live block claims the singleton player: finish any pending teardown of
  // the previous one (fire queued stop callbacks so its tail is removed), then
  // reset to a clean slate.
  function takeOver() {
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].state === null && queue[i].done) {
        try { queue[i].done(); } catch (e) { console.error(e); }
      }
    }
    queue.length = 0;
    currentVisit = null;
    currentSegment = null;
    if (anim) { try { anim.stop(); } catch (e) {} }
  }

  // Drop pending states (firing any queued stop callbacks) but keep the current
  // one — it still plays its exit on the following close. Used for a responsive
  // user-initiated cancel, so we don't wait out a pending tool cycle.
  function flushQueue() {
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].state === null && queue[i].done) {
        try { queue[i].done(); } catch (e) { console.error(e); }
      }
    }
    queue.length = 0;
  }

  function attachTo(parent) {
    if (!hostEl || !parent) return;
    parent.appendChild(hostEl);
  }

  function detach() {
    if (!hostEl || !hostEl.parentNode) return;
    hostEl.parentNode.removeChild(hostEl);
  }

  global.AEAgentWaitingPlayer = {
    init:             init,
    play:             play,
    onTransition:     onTransition,
    currentState:     currentState,
    closeGracefully:  closeGracefully,
    flushQueue:       flushQueue,
    takeOver:         takeOver,
    estimateCloseMs:  estimateCloseMs,
    attachTo:         attachTo,
    detach:           detach
  };
})(window);

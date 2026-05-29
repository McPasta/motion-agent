// Lottie state machine for the live status-row indicator.
//
// Model: at any moment one state's segment is rendering (`currentVisit`).
// A pending change (`pendingState`) is set by setState() — the change is
// applied at the boundary of the current segment, never mid-segment.
//
// Comparison rule (per spec): every setState() compares the new value
// AGAINST currentVisit only (not against any queued/pending value). If
// equal — pending is cleared, the loop just keeps going. If different —
// pendingState is recorded; at the next loop boundary we play <currentVisit>_exit
// and then <pendingState>_enter.
//
// `pendingState === null` means "stop after exit, idle on neutral pose".
// `pendingState === undefined` means "no transition pending".
(function (global) {
  'use strict';

  var hostEl = null;
  var anim = null;
  var loaded = false;

  // Marker name -> [startFrame, endFrame].
  var segments = {};
  var fps = 60;                   // frame rate from the Lottie JSON (data.fr)

  var currentVisit = null;        // state currently rendering
  var pendingState = undefined;   // see header comment for meanings
  var currentSegment = null;      // 'thinking_enter' etc.
  // Wall-clock timing of the currently-playing segment, so we can estimate
  // how long remains before a graceful close finishes (loop tail + exit).
  var segStartTs = 0;             // Date.now() when the current segment began
  var segDurMs = 0;               // duration of the current segment in ms

  // One-shot callback, fired when an _exit segment completes. Used by
  // chat.js to swap the marker from Lottie to a final SVG icon ONLY after
  // the exit animation has played out (visually graceful close).
  var exitDoneCb = null;

  function _log() {
    if (global.AEAgentConfig && global.AEAgentConfig.DEBUG) {
      var args = ['[waiting]'].concat(Array.prototype.slice.call(arguments));
      console.log.apply(console, args);
    }
  }

  function init(jsonPath) {
    if (anim) return;
    if (typeof lottie === 'undefined') {
      console.error('[waiting_player] lottie-web not loaded');
      return;
    }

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
          // Kick off any state requested before load finished.
          if (pendingState !== undefined && !currentVisit) {
            currentVisit = pendingState;
            pendingState = undefined;
            if (currentVisit) _playSegment(currentVisit + '_enter');
          }
        });
      })
      .catch(function (err) {
        console.error('[waiting_player] failed to load JSON:', err);
      });
  }

  function _onComplete() {
    if (!currentSegment || !currentVisit) return;
    var stage = currentSegment.split('_').pop(); // 'enter'|'loop'|'exit'
    _log('complete', currentSegment, 'pending=' + pendingState);

    if (stage === 'enter') {
      _playSegment(currentVisit + '_loop');
    } else if (stage === 'loop') {
      // Transition only if a pending change differs from current state.
      if (pendingState !== undefined && pendingState !== currentVisit) {
        _playSegment(currentVisit + '_exit');
      } else {
        // pendingState matches current OR no pending — just re-loop.
        pendingState = undefined; // matched values are consumed
        _playSegment(currentVisit + '_loop');
      }
    } else if (stage === 'exit') {
      // Fire the one-shot exit-done callback first (chat.js uses this to
      // swap the marker to a final SVG icon).
      if (exitDoneCb) {
        var cb = exitDoneCb;
        exitDoneCb = null;
        try { cb(); } catch (e) { console.error(e); }
      }
      // Then move into the pending state (or idle if pending is null/unset).
      var next = pendingState;
      pendingState = undefined;
      currentSegment = null;
      currentVisit = (next === undefined) ? null : next;
      if (currentVisit) _playSegment(currentVisit + '_enter');
      // else: animation pauses on the last frame of exit (= neutral pose).
    }
  }

  function _playSegment(name) {
    var range = segments[name];
    if (!range) {
      console.warn('[waiting_player] segment not found:', name,
                   'available:', Object.keys(segments));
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

  // Best-effort estimate (ms) of how long until a graceful close
  // (setState(null) → exit → exitDoneCb) will finish, measured from NOW.
  // Walks the remaining stages: rest of current segment + any loop/exit
  // segments still to play before the exit completes. Used by chat.js to
  // pace the status-word erase so it lands right as the tail disappears.
  function estimateCloseMs() {
    if (!loaded || !currentVisit || !currentSegment) return 0;
    var stage = currentSegment.split('_').pop();
    var remainingCur = Math.max(0, segDurMs - (Date.now() - segStartTs));
    var loopMs = _segMs(currentVisit + '_loop');
    var exitMs = _segMs(currentVisit + '_exit');
    if (stage === 'exit')  return remainingCur;                  // already exiting
    if (stage === 'loop')  return remainingCur + exitMs;         // finish loop, then exit
    if (stage === 'enter') return remainingCur + loopMs + exitMs; // enter → one loop → exit
    return exitMs;
  }

  // Public: request a state transition. Compared against currentVisit only.
  // Pass null to request a graceful stop (current loop ends, exit plays,
  // animation idles on neutral). The transition lands at the next segment
  // boundary, never interrupting mid-segment.
  function setState(state) {
    _log('setState', state, 'currentVisit=' + currentVisit);

    if (state === currentVisit) {
      // No change. If something was pending, cancel it — caller has
      // converged back to the current state.
      pendingState = undefined;
      return;
    }
    pendingState = state;

    // If nothing is rendering yet (just loaded, or fresh after a reset),
    // start the new state immediately rather than waiting for a non-
    // existent loop to finish.
    if (loaded && !currentVisit && state !== null) {
      currentVisit = state;
      pendingState = undefined;
      _playSegment(state + '_enter');
    }
  }

  // Public: graceful close — exit current state, then fire cb. Used by
  // chat.js finalize flow to delay the marker DOM swap (Lottie → final
  // SVG icon) until the exit animation has played out. If nothing is
  // currently rendering, cb fires immediately.
  function closeGracefully(cb) {
    if (!loaded || !currentVisit) {
      currentVisit = null;
      pendingState = undefined;
      currentSegment = null;
      if (cb) cb();
      return;
    }
    exitDoneCb = cb;
    setState(null);
  }

  function attachTo(parent) {
    if (!hostEl || !parent) return;
    parent.appendChild(hostEl);
  }

  function detach() {
    if (!hostEl || !hostEl.parentNode) return;
    hostEl.parentNode.removeChild(hostEl);
  }

  // Hard reset — used for "turn dropped without finalize" cases (user
  // stopped before any tool fired, or pure-text turn vanished). Forcibly
  // stops playback and clears all state. Different from setState(null),
  // which exits gracefully.
  function reset() {
    currentVisit = null;
    pendingState = undefined;
    currentSegment = null;
    exitDoneCb = null;
    if (anim) {
      try { anim.stop(); } catch (e) {}
    }
  }

  global.AEAgentWaitingPlayer = {
    init:             init,
    setState:         setState,
    closeGracefully:  closeGracefully,
    estimateCloseMs:  estimateCloseMs,
    attachTo:         attachTo,
    detach:           detach,
    reset:            reset
  };
})(window);

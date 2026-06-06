// Lottie state machine for the live status-row indicator.
//
// One state's segment renders at a time (`currentVisit`). A pending change
// (`pendingState`) lands at the next segment boundary, never mid-segment.
// setState() compares the new value against currentVisit ONLY (not against a
// queued pending value): equal clears pending; different records pendingState,
// and the next boundary plays <currentVisit>_exit then <pendingState>_enter.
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
  // Wall-clock timing of the current segment, for estimateCloseMs().
  var segStartTs = 0;
  var segDurMs = 0;

  // One-shot, fired when an _exit segment completes. chat.js uses it to swap
  // the marker Lottie -> final SVG icon only after exit has played out.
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
        pendingState = undefined; // consume a matched pending value
        _playSegment(currentVisit + '_loop');
      }
    } else if (stage === 'exit') {
      if (exitDoneCb) {
        var cb = exitDoneCb;
        exitDoneCb = null;
        try { cb(); } catch (e) { console.error(e); }
      }
      var next = pendingState;
      pendingState = undefined;
      currentSegment = null;
      currentVisit = (next === undefined) ? null : next;
      if (currentVisit) _playSegment(currentVisit + '_enter');
      // else: pauses on the last frame of exit (= neutral pose).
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

  // Best-effort estimate (ms) until a graceful close finishes, from NOW:
  // rest of current segment + remaining loop/exit stages. chat.js uses it to
  // pace the status-word erase so it lands as the tail disappears.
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

  // Public: request a state transition (null = graceful stop, idle on neutral).
  // Lands at the next segment boundary; compared against currentVisit only.
  function setState(state) {
    _log('setState', state, 'currentVisit=' + currentVisit);

    if (state === currentVisit) {
      // Converged back to current — cancel any pending change.
      pendingState = undefined;
      return;
    }
    pendingState = state;

    // Nothing rendering yet (just loaded, or fresh after reset): start now,
    // there's no loop boundary to wait for.
    if (loaded && !currentVisit && state !== null) {
      currentVisit = state;
      pendingState = undefined;
      _playSegment(state + '_enter');
    }
  }

  // Public: exit current state, then fire cb (chat.js delays the Lottie ->
  // SVG marker swap until exit plays out). If nothing renders, cb fires now.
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

  // Hard reset for "turn dropped without finalize" cases: forcibly stop
  // playback and clear all state. Unlike setState(null), no graceful exit.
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

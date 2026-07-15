// Composer footer: textarea + send button + bottom bar with model pill.
// Click pill → popover with Model and Thinking pickers.
// State stored locally; Cli.runTurn reads via getModel()/getThinking().
(function (global) {
  'use strict';

  var els = {};
  var popoverEl = null;

  // Model catalog + effort levels come from the active provider (read through
  // each call so a future provider switch needs no composer change). Providers
  // are registered before composer.js loads (see index.html order).
  function currentModels() { return global.AEAgentProviders.active().models(); }
  function allEfforts()    { return global.AEAgentProviders.active().effortLevels(); }
  // Active provider id — keys the per-provider slot in 'providerState'.
  function activeId()      { return global.AEAgentProviders.activeId(); }

  function modelById(id) {
    var models = currentModels();
    for (var i = 0; i < models.length; i++) if (models[i].id === id) return models[i];
    return null;
  }

  function effortsForModel(modelId) {
    var m = modelById(modelId);
    var allowed = m ? m.efforts : ['off'];
    return allEfforts().filter(function (e) { return allowed.indexOf(e.level) !== -1; });
  }

  function modelLevelsActive(modelId) {
    var m = modelById(modelId);
    return m ? (m.levelsActive !== false) : true;
  }

  var state = {
    // Defaults are seeded from the active provider in loadPersistedState() (at
    // init time the providers are guaranteed registered). Placeholders here are
    // never used as-is.
    modelId:    null,            // default = provider.defaultModelId() (Opus)
    modelLabel: '',
    thinkingEnabled: true,       // GLOBAL — shared across all models
    effortLevel: 'medium',
    effortLabel: 'Medium',
    // Per-model effort level — map { modelId: levelString }. effortLevel above
    // mirrors the current model's slot; switching models reads/writes this map.
    modelStates: {},
    status: 'idle', // 'idle' | 'thinking' | 'streaming'
    onClearChat: null,
    // Pending attachments for the next message. Cleared after send. Each entry:
    //   { id, name, type, size, kind: 'image'|'text', file: File, thumb?: dataURL }
    attachments: [],
    // Persisted under key 'vision'. No per-turn budget — model is trusted to
    // call sparingly per its tool description.
    vision: { enabled: true, quality: 80 },
    // Active @-mention being typed; null when no '@' in scope of the caret.
    // Tracks the leading '@'s { textNode, atOffset } so chip insertion can
    // replace exactly [@..caret].
    activeMention: null,
    // Set (same shape) when user dismisses the picker via Esc on an @-query.
    // While the caret stays inside this range, scanMentionTrigger refuses to
    // re-open; moving past it clears the marker so a fresh @ reopens.
    dismissedMention: null
  };

  // Model/thinking/effort are persisted per-provider under a single top-level
  // 'providerState' key: { anthropic: { modelId, thinkingEnabled, modelStates },
  // … }. So a future provider remembers its own selection. The composer always
  // reads/writes the slot for the active provider. ('vision' stays global.)
  function persistState() {
    state.modelStates[state.modelId] = state.effortLevel;
    var ps = global.AEAgentSettings.get('providerState', {}) || {};
    ps[activeId()] = {
      modelId:         state.modelId,
      thinkingEnabled: state.thinkingEnabled,
      modelStates:     state.modelStates
    };
    global.AEAgentSettings.set('providerState', ps);
  }

  // One-time migration of the legacy flat keys (modelId/thinkingEnabled/
  // modelStates, + even-older effortLevel) into providerState.anthropic, so the
  // existing user's saved choices survive. Idempotent: once 'providerState' is
  // an object we never run again. Legacy keys are left in place (harmless).
  function migrateLegacyState() {
    var existing = global.AEAgentSettings.get('providerState', null);
    if (existing && typeof existing === 'object') return; // already migrated

    var slot = {};

    var oldModelId = global.AEAgentSettings.get('modelId', null);
    if (oldModelId) slot.modelId = oldModelId;

    var oldThinking = global.AEAgentSettings.get('thinkingEnabled', null);
    if (typeof oldThinking === 'boolean') slot.thinkingEnabled = oldThinking;

    var oldMap = global.AEAgentSettings.get('modelStates', null);
    if (oldMap && typeof oldMap === 'object') {
      slot.modelStates = oldMap;
    } else {
      // Mirror the old effortLevel→modelStates migration: seed the single
      // legacy level under the legacy model's slot.
      var oldLevel = global.AEAgentSettings.get('effortLevel', null);
      if (typeof oldLevel === 'string' && oldLevel && oldModelId) {
        var seeded = {};
        seeded[oldModelId] = oldLevel;
        slot.modelStates = seeded;
      }
    }

    global.AEAgentSettings.set('providerState', { anthropic: slot });
  }

  // Sync effortLevel/effortLabel from the per-model map for the current model.
  // Falls back to the first allowed level if the stored one is now disallowed.
  // Does NOT touch thinkingEnabled (global).
  function applyModelStateToActive() {
    var savedLevel = state.modelStates[state.modelId] || 'medium';
    var allowed = effortsForModel(state.modelId).map(function (e) { return e.level; });
    var lvl = (allowed.indexOf(savedLevel) >= 0) ? savedLevel : (allowed[0] || 'medium');
    state.effortLevel = lvl;
    var match = allEfforts().filter(function (e) { return e.level === lvl; })[0];
    state.effortLabel = match ? match.label : (lvl.charAt(0).toUpperCase() + lvl.slice(1));
  }

  function loadPersistedState() {
    // Bring the legacy flat keys into providerState.anthropic before reading.
    migrateLegacyState();

    // Read the slot for the active provider — model/thinking/effort are stored
    // per-provider. ('vision' stays global, read separately below.)
    var ps   = global.AEAgentSettings.get('providerState', {}) || {};
    var slot = ps[activeId()] || {};

    // Seed defaults from the active provider before reading saved state, so a
    // missing/unknown saved modelId falls back to the provider's default model.
    var defModel = modelById(global.AEAgentProviders.active().defaultModelId());
    if (defModel) {
      state.modelId    = defModel.id;
      state.modelLabel = defModel.label;
    }

    var m = slot.modelId ? modelById(slot.modelId) : null;
    if (m) {
      state.modelId    = m.id;
      state.modelLabel = m.label;
    }

    if (typeof slot.thinkingEnabled === 'boolean') {
      state.thinkingEnabled = slot.thinkingEnabled;
    }

    if (slot.modelStates && typeof slot.modelStates === 'object') {
      state.modelStates = slot.modelStates;
    }

    var savedVision = global.AEAgentSettings.get('vision', null);
    if (savedVision && typeof savedVision === 'object') {
      state.vision.enabled = savedVision.enabled === true;
      if (typeof savedVision.quality === 'number' &&
          savedVision.quality >= 1 && savedVision.quality <= 100) state.vision.quality = Math.round(savedVision.quality);
    } else {
      // First run: seed the vision default into localStorage so the other direct
      // readers (cli.js vision rule, mcp_server.js registration/quality) agree
      // with the UI instead of each applying its own off/50 fallback.
      persistVision();
    }

    applyModelStateToActive();
  }

  function persistVision() {
    global.AEAgentSettings.set('vision', {
      enabled: state.vision.enabled,
      quality: state.vision.quality
    });
  }

  function updatePillLabel() {
    if (!els.label) return;
    var efforts = effortsForModel(state.modelId);
    var levelsActive = modelLevelsActive(state.modelId);
    if (efforts.length > 0 && state.thinkingEnabled) {
      // levelsActive=false (Haiku) → no level pick, just "Мышление".
      var suffix = levelsActive ? state.effortLabel : AEAgentL10n.t('composer.thinking_label');
      els.label.textContent = state.modelLabel + ' · ' + suffix;
    } else {
      els.label.textContent = state.modelLabel;
    }
  }

  function setStatus(s) {
    state.status = s;
    if (!els.dot) return;
    els.dot.className = 'status-dot ' + s;
    refreshDotLevel();
  }

  // Pill dot colour reflects the chosen effort level (muted grey when off).
  // levelsActive=false (Haiku) locks it to 'medium' — its fixed effort, not
  // whatever was last picked on Opus/Sonnet.
  function refreshDotLevel() {
    if (!els.dot) return;
    var lvl;
    if (!state.thinkingEnabled) {
      lvl = 'off';
    } else if (!modelLevelsActive(state.modelId)) {
      lvl = 'medium';
    } else {
      lvl = state.effortLevel;
    }
    els.dot.setAttribute('data-level', lvl);
  }

  function sparkleIcon(size, color, glow) {
    size = size || 13;
    var span = document.createElement('span');
    span.className = 'sparkle-icon';
    span.style.width = size + 'px';
    span.style.height = size + 'px';
    if (color) span.style.color = color;
    if (glow)  span.style.filter = 'drop-shadow(0 0 2px ' + (color || 'currentColor') + ')';
    span.innerHTML =
      '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="currentColor">' +
        '<path d="M12 1 Q13 8 22 12 Q13 16 12 23 Q11 16 2 12 Q11 8 12 1 Z"/>' +
      '</svg>';
    return span;
  }

  function makeRow(opts) {
    // opts: { active, label, dots?, leftIcon? }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pop-row' + (opts.active ? ' active' : '');
    if (opts.leftIcon) btn.appendChild(opts.leftIcon);
    var lbl = document.createElement('span');
    lbl.textContent = opts.label;
    btn.appendChild(lbl);
    if (opts.active) {
      var check = document.createElement('span');
      check.className = 'pop-row-check';
      check.style.marginLeft = 'auto';
      check.textContent = '✓';
      btn.appendChild(check);
    }
    return btn;
  }

  function makeSection(labelText) {
    var sec = document.createElement('div');
    sec.className = 'pop-section';
    var lbl = document.createElement('div');
    lbl.className = 'pop-label';
    lbl.textContent = labelText;
    sec.appendChild(lbl);
    return sec;
  }

  function openPopover() {
    if (popoverEl) return;

    var shade = document.createElement('div');
    shade.className = 'pop-shade';
    shade.addEventListener('click', closePopover);
    document.body.appendChild(shade);

    var pop = document.createElement('div');
    pop.className = 'popover';
    pop.setAttribute('role', 'menu');
    els.right.appendChild(pop);

    popoverEl = { shade: shade, pop: pop };
    renderPopoverContent();
  }

  function renderPopoverContent() {
    if (!popoverEl) return;
    var pop = popoverEl.pop;
    pop.innerHTML = '';

    var efforts = effortsForModel(state.modelId);
    var modelHasThinking = efforts.length > 0;

    var modelSec = makeSection(AEAgentL10n.t('composer.model_section_label'));
    currentModels().forEach(function (m) {
      var row = makeRow({
        active: m.id === state.modelId,
        label: m.label,
        leftIcon: sparkleIcon(m.iconSize, m.iconColor, m.iconGlow)
      });
      row.addEventListener('click', function () {
        // Save current model's slot before switching, then load the new one's.
        persistState();
        state.modelId    = m.id;
        state.modelLabel = m.label;
        applyModelStateToActive();
        if (effortsForModel(m.id).length === 0) state.thinkingEnabled = false;

        updatePillLabel();
        refreshDotLevel();
        persistState();
        renderPopoverContent();
      });
      modelSec.appendChild(row);
    });
    pop.appendChild(modelSec);

    // Thinking toggle + section (only for models that support it)
    if (modelHasThinking) {
      var divider = document.createElement('div');
      divider.className = 'pop-divider';
      pop.appendChild(divider);

      var sec = document.createElement('div');
      sec.className = 'pop-section';

      var toggleRow = document.createElement('div');
      toggleRow.className = 'pop-toggle-row';
      var lbl = document.createElement('span');
      lbl.className = 'pop-toggle-label';
      lbl.textContent = AEAgentL10n.t('composer.thinking_toggle_label');
      var tog = document.createElement('button');
      tog.type = 'button';
      tog.className = 'toggle' + (state.thinkingEnabled ? ' on' : '');
      tog.setAttribute('aria-label', AEAgentL10n.t('composer.thinking_toggle_aria'));
      toggleRow.appendChild(lbl);
      toggleRow.appendChild(tog);
      sec.appendChild(toggleRow);

      var levelsActive = modelLevelsActive(state.modelId);
      var effortRow = document.createElement('div');
      effortRow.className = 'pop-toggle-row';
      var effortLbl = document.createElement('span');
      effortLbl.className = 'pop-toggle-label';

      effortLbl.textContent = AEAgentL10n.t('composer.effort_level_label');
      effortRow.appendChild(effortLbl);

      var sliderWrap = document.createElement('div');
      sliderWrap.className = 'effort-slider';
      // CSS uses data-model=opus to give its top level (max) the pink dot.
      if (state.modelId.indexOf('opus') !== -1) sliderWrap.setAttribute('data-model', 'opus');
      if (!state.thinkingEnabled || !levelsActive) sliderWrap.classList.add('disabled');

      efforts.forEach(function (e) {
        var tick = document.createElement('button');
        tick.type = 'button';
        tick.className = 'effort-tick';
        if (levelsActive && e.level === state.effortLevel) tick.classList.add('active');

        var marker = document.createElement('span');
        marker.className = 'effort-tick-marker';
        marker.setAttribute('data-level', e.level);
        tick.appendChild(marker);

        tick.addEventListener('click', function () {
          if (!state.thinkingEnabled || !levelsActive) return;
          state.effortLevel = e.level;
          state.effortLabel = e.label;
          sliderWrap.querySelectorAll('.effort-tick').forEach(function (t) {
            t.classList.toggle('active', t === tick);
          });
          updatePillLabel();
          refreshDotLevel();
          persistState();
        });

        // Tooltip above each tick: colored dot + level name.
        var tipWrap = document.createElement('span');
        tipWrap.className = 'tt-wrap effort-tt-wrap';
        tipWrap.appendChild(tick);
        var tipSpan = document.createElement('span');
        tipSpan.className = 'tt effort-tt';
        tipSpan.innerHTML =
          '<span class="th-dot" data-level="' + e.level + '"></span>' +
          '<span>' + e.label + '</span>';
        tipWrap.appendChild(tipSpan);
        sliderWrap.appendChild(tipWrap);
      });
      effortRow.appendChild(sliderWrap);
      sec.appendChild(effortRow);

      // Toggle click — in-place update of class only; no re-render.
      tog.addEventListener('click', function (ev) {
        ev.stopPropagation();
        state.thinkingEnabled = !state.thinkingEnabled;
        tog.classList.toggle('on', state.thinkingEnabled);
        sliderWrap.classList.toggle('disabled', !state.thinkingEnabled || !levelsActive);
        updatePillLabel();
        refreshDotLevel();
        persistState();
      });

      pop.appendChild(sec);
    }
  }

  function closePopover() {
    if (!popoverEl) return;
    try { popoverEl.shade.remove(); } catch (e) {}
    try { popoverEl.pop.remove(); }   catch (e) {}
    popoverEl = null;
  }

  function init(opts) {
    els.input  = opts.input;
    els.placeholder = opts.placeholder;
    els.sendBtn = opts.sendBtn;
    els.pill   = opts.pill;
    els.label  = opts.pillLabel;
    els.dot    = opts.dot;
    els.right  = opts.right;
    els.attachBtn   = opts.attachBtn;
    els.slashBtn    = opts.slashBtn;
    els.visionBtn   = opts.visionBtn;
    els.fileInput   = opts.fileInput;
    els.attachments = opts.attachments;
    els.dropOverlay = opts.dropOverlay;
    els.left    = opts.left;
    if (typeof opts.onClearChat === 'function') state.onClearChat = opts.onClearChat;

    loadPersistedState();
    updatePillLabel();
    refreshDotLevel();
    // Re-localize the pill suffix ("Thinking"/"Мышление") on a runtime language
    // switch — it's set via JS, so the generic data-i18n pass doesn't touch it.
    if (global.AEAgentL10n && AEAgentL10n.onChange) AEAgentL10n.onChange(updatePillLabel);
    if (els.pill) els.pill.addEventListener('click', function (e) {
      e.stopPropagation();
      popoverEl ? closePopover() : openPopover();
    });
    if (els.slashBtn) els.slashBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleSlashMenu();
    });
    if (els.visionBtn) {
      els.visionBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        state.vision.enabled = !state.vision.enabled;
        applyVisionBtnState();
        persistVision();
      });
      els.visionBtn.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        e.stopPropagation();
        toggleVisionPopup();
      });
    }
    applyVisionBtnState();
    if (els.attachBtn) els.attachBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (els.fileInput) els.fileInput.click();
    });
    if (els.fileInput) els.fileInput.addEventListener('change', function () {
      var files = els.fileInput.files;
      for (var i = 0; i < files.length; i++) attachAddFile(files[i]);
      // Reset so picking the same file twice triggers change again.
      els.fileInput.value = '';
    });
    setupDragAndDrop();

    if (els.input) {
      els.input.addEventListener('input', function () {
        var txt = inputText();
        if (els.placeholder) els.placeholder.style.display = txt.length > 0 ? 'none' : '';
        updateSendBtn(txt);
        scanMentionTrigger();
        scrollCaretIntoView();
      });
      // selectionchange fires globally (covers mouse/arrow caret moves) —
      // cheap-check the node is inside our input before reacting.
      // Debounced ~16ms so rapid typing (which fires both 'input' and
      // 'selectionchange') doesn't call scanMentionTrigger twice per keystroke.
      // The 'input' handler calls it immediately; this path collapses bursts.
      var _selChangeTid = null;
      document.addEventListener('selectionchange', function () {
        if (!global.AEAgentMentionPicker) return;
        var sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        var node = sel.anchorNode;
        if (!node) return;
        // If caret left our input entirely — close picker immediately (no debounce).
        if (!els.input.contains(node) && global.AEAgentMentionPicker.isOpen()) {
          if (_selChangeTid !== null) { clearTimeout(_selChangeTid); _selChangeTid = null; }
          global.AEAgentMentionPicker.close();
          state.activeMention = null;
          return;
        }
        if (els.input.contains(node)) {
          if (_selChangeTid !== null) clearTimeout(_selChangeTid);
          _selChangeTid = setTimeout(function () {
            _selChangeTid = null;
            scanMentionTrigger();
          }, 16);
        }
      });
      // Set up the picker — composer is the anchor (positioned above it).
      if (global.AEAgentMentionPicker) {
        global.AEAgentMentionPicker.init({
          anchor:   els.input.closest('.composer') || els.input.parentNode,
          input:    els.input,
          onSelect: function (refData, label) {
            insertMentionChip(refData, label);
          },
          onDismiss: function () {
            // Esc on an active @-query: remember the scope so further typing
            // doesn't re-open the picker until the user moves off this position.
            // Carry type/chipEl too, so an after-chip mention is recognized by
            // its guard (it keys on chipEl, not atOffset).
            if (state.activeMention && state.activeMention.textNode) {
              state.dismissedMention = {
                type:     state.activeMention.type,
                chipEl:   state.activeMention.chipEl,
                textNode: state.activeMention.textNode,
                atOffset: state.activeMention.atOffset
              };
            }
            state.activeMention = null;
          }
        });
      }
      // Paste: route clipboard files (screenshots, Explorer copies) to
      // attachAddFile; otherwise force plain text (contenteditable keeps HTML).
      els.input.addEventListener('paste', function (e) {
        var cd = e.clipboardData || global.clipboardData;
        if (!cd) return;
        var attached = false;
        if (cd.items) {
          for (var i = 0; i < cd.items.length; i++) {
            var it = cd.items[i];
            if (it && it.kind === 'file') {
              var file = it.getAsFile();
              if (file && attachClassify(file)) {
                attachAddFile(file);
                attached = true;
              }
            }
          }
        }
        if (attached) { e.preventDefault(); return; }
        // Plain-text fallback.
        e.preventDefault();
        var text = cd.getData('text/plain');
        if (text) document.execCommand('insertText', false, text);
      });
    }
    updateSendBtn();
  }

  // ── Attachments ───────────────────────────────────────────────────────────

  // Classify a File by MIME / extension into one of the kinds Claude understands.
  // Returns null if the file isn't supported (used by drag-overlay to refuse).
  function attachClassify(file) {
    var t = String(file.type || '').toLowerCase();
    if (t.indexOf('image/') === 0) return 'image';
    if (t.indexOf('text/') === 0)  return 'text';
    if (t === 'application/json')  return 'text';
    // Fallback for files where MIME is empty/unknown: check extension.
    var name = String(file.name || '').toLowerCase();
    var ext = name.indexOf('.') >= 0 ? name.split('.').pop() : '';
    if (['md','log','csv','yaml','yml'].indexOf(ext) >= 0) return 'text';
    if (ext === 'json') return 'text';
    return null;
  }

  function attachAddFile(file) {
    var kind = attachClassify(file);
    if (!kind) return; // silently ignore (filter at picker / drag layer)
    var att = {
      id:   'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: file.name,
      type: file.type || '',
      size: file.size,
      kind: kind,
      file: file,
      thumb: null
    };
    state.attachments.push(att);
    renderAttachments();
    updateSendBtn();
    // For images: generate a small thumbnail dataURL for chip preview.
    if (kind === 'image') {
      attachMakeThumb(att);
    }
  }

  function attachMakeThumb(att) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 80; // chip thumb fits in ~60px slot
        var w = img.width, h = img.height;
        // Stash natural dimensions on the attachment so persist() can carry
        // them through to chat history (used for the "name 314×172" chip).
        att.imgW = w;
        att.imgH = h;
        var scale = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement('canvas');
        cv.width  = Math.max(1, Math.round(w * scale));
        cv.height = Math.max(1, Math.round(h * scale));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        try { att.thumb = cv.toDataURL('image/jpeg', 0.7); } catch (e) {}
        renderAttachments();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(att.file);
  }

  function attachRemove(id) {
    for (var i = 0; i < state.attachments.length; i++) {
      if (state.attachments[i].id === id) {
        state.attachments.splice(i, 1);
        break;
      }
    }
    renderAttachments();
    updateSendBtn();
  }

  function attachClear() {
    state.attachments = [];
    renderAttachments();
    updateSendBtn();
  }

  function renderAttachments() {
    if (!els.attachments) return;
    els.attachments.innerHTML = '';
    if (state.attachments.length === 0) {
      els.attachments.hidden = true;
      return;
    }
    els.attachments.hidden = false;
    state.attachments.forEach(function (att) {
      var chip = document.createElement('div');
      chip.className = 'attach-chip kind-' + att.kind;
      chip.title = AEAgentL10n.t('attachments.open_preview_tooltip');
      var thumb = document.createElement('div');
      thumb.className = 'attach-chip__thumb';
      if (att.kind === 'image' && att.thumb) {
        thumb.style.backgroundImage = 'url(' + att.thumb + ')';
      } else {
        thumb.textContent = 'TXT';
      }
      var name = document.createElement('div');
      name.className = 'attach-chip__name';
      name.textContent = att.name;
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'attach-chip__rm';
      rm.setAttribute('aria-label', AEAgentL10n.t('attachments.remove_attachment_aria'));
      rm.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      // Stop propagation so removing doesn't ALSO open the preview.
      rm.addEventListener('click', function (e) {
        e.stopPropagation();
        attachRemove(att.id);
      });
      // Clicking the chip itself opens the in-panel preview.
      chip.addEventListener('click', function () {
        if (global.AEAgentAttachments) global.AEAgentAttachments.openPreview(att);
      });
      chip.appendChild(thumb);
      chip.appendChild(name);
      chip.appendChild(rm);
      els.attachments.appendChild(chip);
    });
  }

  function setupDragAndDrop() {
    if (!els.dropOverlay) return;
    // CRITICAL: without preventDefault on window dragover/drop, CEF navigates
    // the panel to the dropped file (replacing the chat UI). preventDefault on
    // any file drag, then route to attachAddFile on drop anywhere in the panel.
    var dragDepth = 0;

    function showOverlay(supported) {
      els.dropOverlay.hidden = false;
      els.dropOverlay.classList.toggle('refused', !supported);
      var msgEl = els.dropOverlay.querySelector('.composer-drop__msg');
      if (msgEl) {
        msgEl.textContent = supported
          ? AEAgentL10n.t('attachments.drag_drop_supported')
          : AEAgentL10n.t('attachments.drag_drop_unsupported');
      }
    }
    function hideOverlay() {
      els.dropOverlay.hidden = true;
      els.dropOverlay.classList.remove('refused');
    }

    document.addEventListener('dragenter', function (e) {
      if (!hasFilesInDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      if (dragDepth === 1) showOverlay(dragHasSupported(e));
    });
    document.addEventListener('dragover', function (e) {
      if (!hasFilesInDrag(e)) return;
      // preventDefault on every dragover or CEF reverts dropEffect to 'none'.
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = dragHasSupported(e) ? 'copy' : 'none';
      }
    });
    document.addEventListener('dragleave', function (e) {
      if (!hasFilesInDrag(e)) return;
      dragDepth--;
      if (dragDepth <= 0) {
        dragDepth = 0;
        hideOverlay();
      }
    });
    document.addEventListener('drop', function (e) {
      if (!hasFilesInDrag(e)) return;
      e.preventDefault();
      dragDepth = 0;
      hideOverlay();
      var files = (e.dataTransfer && e.dataTransfer.files) || [];
      for (var i = 0; i < files.length; i++) {
        // Silently skip unsupported — overlay already showed «refused».
        if (attachClassify(files[i])) attachAddFile(files[i]);
      }
    });
  }

  function hasFilesInDrag(e) {
    var dt = e.dataTransfer;
    if (!dt) return false;
    // types is a DOMStringList in some browsers — both have indexOf-like access.
    var types = dt.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
    return false;
  }

  function dragHasSupported(e) {
    // During dragover/dragenter, dataTransfer.files is empty in Chromium —
    // we only have .items with MIME types. Check those.
    var items = e.dataTransfer && e.dataTransfer.items;
    if (!items || items.length === 0) return true; // assume OK, drop will filter
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.kind !== 'file') continue;
      var t = String(it.type || '').toLowerCase();
      if (t.indexOf('image/') === 0) return true;
      if (t.indexOf('text/') === 0)  return true;
      if (t === 'application/json')  return true;
    }
    return false;
  }

  // innerText (not textContent): Chromium inserts <br> for Shift+Enter which
  // textContent collapses to one line; innerText converts <br> back to '\n'.
  // Chips render as their "@Comp::Layer" label here (fine for the bubble + empty
  // check); the Claude-facing form comes from getStructuredText().
  function inputText() {
    if (!els.input) return '';
    return (els.input.innerText || '').replace(/​/g, '');
  }

  // Cached padding values for scrollCaretIntoView — read once on first call
  // since padding never changes at runtime.
  var _inputPadTop = null;
  var _inputPadBottom = null;

  // Native contenteditable doesn't follow the caret in this flex/clamped
  // layout, so nudge scrollTop to keep the caret line visible. Measures the
  // live range only (no DOM mutation) so @-mention scanning stays untouched.
  function scrollCaretIntoView() {
    if (!els.input) return;
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    var range = sel.getRangeAt(0);
    if (!els.input.contains(range.endContainer)) return;

    var caret = range.getBoundingClientRect();
    // A collapsed range on an empty line can report an all-zero rect — fall
    // back to the containing element's box.
    if (!caret || (!caret.height && !caret.top && !caret.bottom)) {
      var node = range.endContainer;
      var el = node.nodeType === 1 ? node : node.parentNode;
      if (el && el.getBoundingClientRect) caret = el.getBoundingClientRect();
    }
    if (!caret) return;

    var box = els.input.getBoundingClientRect();
    // Inset the band by the input's padding so the caret line clears the edge
    // instead of sitting flush / half-hidden against it.
    // getComputedStyle is called once and cached — padding doesn't change at runtime.
    if (_inputPadTop === null) {
      var cs = getComputedStyle(els.input);
      _inputPadTop    = parseFloat(cs.paddingTop)    || 0;
      _inputPadBottom = parseFloat(cs.paddingBottom) || 0;
    }
    if (caret.bottom > box.bottom - _inputPadBottom) {
      els.input.scrollTop += caret.bottom - (box.bottom - _inputPadBottom);
    } else if (caret.top < box.top + _inputPadTop) {
      els.input.scrollTop -= (box.top + _inputPadTop) - caret.top;
    }
  }

  // Type a literal '@' at the caret to open the picker — the "/" menu's
  // discoverability shortcut for the @-mention feature. Prepends a space when
  // the caret butts against a word/chip so we never produce "word@".
  function insertMentionTrigger() {
    if (!els.input) return;
    els.input.focus();
    var sel = window.getSelection();

    // Menu click can blur the input. If the caret isn't ours, re-seat it at
    // the end — inside the trailing text node so the insert merges (no stray nodes).
    if (!sel || sel.rangeCount === 0 || !els.input.contains(sel.anchorNode)) {
      var end = document.createRange();
      var last = els.input.lastChild;
      if (last && last.nodeType === 3) end.setStart(last, last.textContent.length);
      else { end.selectNodeContents(els.input); end.collapse(false); }
      end.collapse(true);
      if (!sel) sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(end);
    }

    var range = sel.getRangeAt(0);

    var needSpace = false;
    var c = range.startContainer, o = range.startOffset;
    if (c.nodeType === 3 && o > 0) {
      var pc = c.textContent.charAt(o - 1);
      needSpace = pc && pc !== ' ' && pc !== '\n' && pc !== ' ';
    } else if (c.nodeType === 1 && o > 0) {
      needSpace = true;        // right after a chip / element boundary
    }

    // insertText behaves like real typing: extends the current text node (no
    // stray empty nodes between chips) and fires the native 'input' event, so
    // placeholder / send-button / picker all update via the usual handler.
    document.execCommand('insertText', false, needSpace ? ' @' : '@');
  }

  // ── @-mention chips ───────────────────────────────────────────────────────

  // Caret in a text node right after a chip, text up to caret matching `\<word>`
  // (drilling into the chip's context). Returns { chipEl, contextRef, filter,
  // textNode, caret } or null.
  function detectAfterChipMention(node, offset) {
    if (!node || node.nodeType !== 3) return null;
    var before = node.textContent.substring(0, offset);
    if (!/^\\[^\s@\\]*$/.test(before)) return null;
    var prev = node.previousSibling;
    while (prev && prev.nodeType === 3 && prev.textContent === '') {
      prev = prev.previousSibling;
    }
    if (!prev || prev.nodeType !== 1 || !prev.classList) return null;
    if (!prev.classList.contains('mention-chip')) return null;
    var raw = prev.getAttribute('data-mref');
    if (!raw) return null;
    var ref;
    try { ref = JSON.parse(raw); } catch (e) { return null; }
    return {
      chipEl:     prev,
      contextRef: ref,
      filter:     before.substring(1),
      textNode:   node,
      caret:      offset
    };
  }

  // Walk-back from the caret to detect an active @-mention. Sets/clears
  // state.activeMention and tells the picker to open/filter/close.
  function scanMentionTrigger() {
    var Picker = global.AEAgentMentionPicker;
    if (!Picker || !els.input) return;
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
      if (Picker.isOpen()) Picker.close();
      state.activeMention = null;
      return;
    }
    var node = sel.anchorNode;
    var offset = sel.anchorOffset;
    if (!node || !els.input.contains(node)) {
      if (Picker.isOpen()) Picker.close();
      state.activeMention = null;
      return;
    }

    // After-chip trigger first: caret after a chip with `\<word>` typed. Build
    // a composite filter <chip path> + <typed `\…`> and let the picker's
    // path-aware filter parse it into segments (layer / section / property).
    if (node.nodeType === 3) {
      var afterChip = detectAfterChipMention(node, offset);
      if (afterChip) {
        if (state.dismissedMention &&
            state.dismissedMention.type === 'after-chip' &&
            state.dismissedMention.chipEl === afterChip.chipEl) {
          state.activeMention = null;
          return;
        }
        state.dismissedMention = null;
        state.activeMention = {
          type:       'after-chip',
          chipEl:     afterChip.chipEl,
          textNode:   afterChip.textNode,
          caret:      afterChip.caret,
          contextRef: afterChip.contextRef
        };
        var chipTextRaw = afterChip.chipEl.textContent || '';
        var chipPath = chipTextRaw.charAt(0) === '@' ? chipTextRaw.substring(1) : chipTextRaw;
        // Strip the leading "<CompName>\" same as the in-chip case so the
        // path-aware filter's segments map to layer / section / property.
        var refCompName = afterChip.contextRef && afterChip.contextRef.compName;
        if (refCompName) {
          var afterPrefix = refCompName + '\\';
          if (chipPath.indexOf(afterPrefix) === 0) chipPath = chipPath.substring(afterPrefix.length);
        }
        var typedAfter = node.textContent.substring(0, offset); // starts with '\'
        if (!Picker.isOpen()) Picker.open();
        Picker.setFilter(chipPath + typedAfter);
        return;
      }
    }

    // If the caret is at element level (e.g. right after a chip), scan the
    // previous text-node neighbor instead.
    if (node.nodeType !== 3) {
      var prior = (offset > 0) ? node.childNodes[offset - 1] : null;
      if (prior && prior.nodeType === 3) {
        node = prior; offset = prior.textContent.length;
      } else {
        if (Picker.isOpen()) Picker.close();
        state.activeMention = null;
        return;
      }
    }
    var text = node.textContent;
    // Scan back for '@', stopping on whitespace. Chips are atomic
    // (contenteditable=false) so we're always scanning plain text here.
    var atIdx = -1;
    for (var i = offset - 1; i >= 0; i--) {
      var ch = text.charAt(i);
      if (ch === '@') { atIdx = i; break; }
      if (ch === ' ' || ch === '\n' || ch === '\t' || ch === ' ') break;
    }
    if (atIdx < 0) {
      if (Picker.isOpen()) Picker.close();
      state.activeMention    = null;
      state.dismissedMention = null;   // caret moved past any '@'
      return;
    }
    // Caret still inside an Esc-dismissed @-query — keep the picker closed.
    // (Moving away hits atIdx < 0 above, which clears the marker.)
    if (state.dismissedMention &&
        state.dismissedMention.textNode === node &&
        state.dismissedMention.atOffset === atIdx) {
      state.activeMention = null;
      return;
    }
    // Different @ position than the dismissed one — reset the marker.
    state.dismissedMention = null;
    var query = text.substring(atIdx + 1, offset);

    // Cap so a runaway paragraph after @ doesn't keep the picker open. Generous
    // because path filters get long ("Comp\Layer\Transform\Position").
    if (query.length > 200) {
      if (Picker.isOpen()) Picker.close();
      state.activeMention = null;
      return;
    }
    state.activeMention = { textNode: node, atOffset: atIdx };
    if (!Picker.isOpen()) Picker.open();
    Picker.setFilter(query);
  }

  // Visible chip label "@Comp\Layer\…": every nesting level split by `\`,
  // including the section/property boundary AE's propertyPath writes with `.`.
  function buildChipLabel(refData) {
    if (!refData || !refData.t) return '';
    if (refData.t === 'comp')  return '@' + refData.compName;
    if (refData.t === 'layer') return '@' + refData.compName + '\\' + refData.layerName;
    return '';
  }

  function insertMentionChip(refData, label) {
    if (!els.input) return;
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    var am = state.activeMention;
    if (!am) return;

    var range = document.createRange();
    try {
      if (am.type === 'after-chip') {
        // User typed `\<query>` right after an existing chip. Replace the
        // whole chip + the typed `\query` with the new chip the user picked.
        range.setStartBefore(am.chipEl);
        range.setEnd(am.textNode, am.caret);
        range.deleteContents();
      } else if (am.textNode) {
        // Standard '@<query>' trigger in plain text — replace [@..caret].
        // (Caret never sits inside a chip; chips are contenteditable=false.)
        range.setStart(am.textNode, am.atOffset);
        if (sel.anchorNode === am.textNode) {
          range.setEnd(am.textNode, sel.anchorOffset);
        } else {
          range.setEnd(am.textNode, am.textNode.textContent.length);
        }
        range.deleteContents();
      } else {
        state.activeMention = null;
        return;
      }
    } catch (e) {
      state.activeMention = null;
      return;
    }

    // Atomic chip: contenteditable=false makes the span indivisible — caret
    // can't enter it, selection snaps over it, backspace removes it whole.
    // Surrounding text stays editable.
    var chip = document.createElement('span');
    chip.className = 'mention-chip';
    chip.contentEditable = 'false';
    chip.setAttribute('data-mref', JSON.stringify(refData));
    chip.textContent = buildChipLabel(refData);

    range.insertNode(chip);

    // Trailing space after the chip so the user can keep typing.
    var space = document.createTextNode(' ');
    if (chip.nextSibling) chip.parentNode.insertBefore(space, chip.nextSibling);
    else                  chip.parentNode.appendChild(space);

    var after = document.createRange();
    after.setStart(space, 1);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);

    state.activeMention = null;
    updateSendBtn();
    if (els.placeholder) els.placeholder.style.display = inputText().length > 0 ? 'none' : '';
  }

  // Walk the input DOM and produce one of:
  //   mode='display'    — chip text as-is (what user sees)
  //   mode='structured' — chip expanded into a Claude-ready reference string
  function walkText(node, mode, out) {
    if (!node) return;
    if (node.nodeType === 3) { out.push(node.textContent); return; }
    if (node.nodeType !== 1) return;
    if (node.classList && node.classList.contains('mention-chip')) {
      if (mode === 'structured') {
        var rawRef = node.getAttribute('data-mref');
        try {
          var ref = JSON.parse(rawRef);
          out.push(expandChipRef(ref));
          return;
        } catch (e) { /* fall through */ }
      }
      out.push(node.textContent);
      return;
    }
    if (node.tagName === 'BR') { out.push('\n'); return; }
    for (var i = 0; i < node.childNodes.length; i++) {
      walkText(node.childNodes[i], mode, out);
    }
    // Block-level elements introduce implicit newlines. Treat div/p as such.
    if (node.tagName === 'DIV' || node.tagName === 'P') out.push('\n');
  }

  // Claude-facing chip expansion. Carries full addressing (compIndex,
  // layerIndex, layerId, …) so Claude can call mutation tools directly —
  // no follow-up ae_get_comp_info / ae_get_layer_info needed.
  function expandChipRef(ref) {
    if (!ref || !ref.t) return '';
    if (ref.t === 'comp') {
      return 'композиция «' + ref.compName + '» (compIndex: ' + ref.compIndex +
             ', compId: ' + ref.compId + ')';
    }
    if (ref.t === 'layer') {
      var s = 'слой «' + ref.layerName + '» в композиции «' + ref.compName +
              '» (compIndex: ' + ref.compIndex +
              ', compId: ' + ref.compId +
              ', layerIndex: ' + ref.layerIndex +
              ', layerId: ' + ref.layerId + ')';
      if (ref.isPrecomp && ref.sourceCompName) {
        s += ' [precomp; source: «' + ref.sourceCompName + '»';
        if (ref.sourceCompIndex != null) s += ', sourceCompIndex: ' + ref.sourceCompIndex;
        if (ref.sourceCompId != null) s += ', sourceCompId: ' + ref.sourceCompId;
        s += ']';
      }
      return s;
    }
    return '';
  }

  function getDisplayText() {
    if (!els.input) return '';
    var out = [];
    walkText(els.input, 'display', out);
    // Strip U+200B same as inputText() so sent text matches the empty check.
    return out.join('').replace(/​/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n');
  }

  function getStructuredText() {
    if (!els.input) return '';
    var out = [];
    walkText(els.input, 'structured', out);
    // Strip U+200B same as inputText() so sent text matches the empty check.
    return out.join('').replace(/​/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n');
  }

  // knownText: optional pre-read value from the 'input' handler to avoid a
  // second layout-forcing innerText read in the same microtask.
  function updateSendBtn(knownText) {
    if (!els.sendBtn) return;
    var text = (knownText !== undefined) ? knownText : inputText();
    var hasText = els.input && text.trim().length > 0;
    var hasAttach = state.attachments.length > 0;
    if (hasText || hasAttach) {
      els.sendBtn.classList.add('active');
      els.sendBtn.disabled = false;
    } else {
      els.sendBtn.classList.remove('active');
      els.sendBtn.disabled = true;
    }
  }

  function setSending(isSending) {
    if (!els.sendBtn) return;
    var tipEl = document.getElementById('sendBtnTip');
    if (isSending) {
      els.sendBtn.classList.remove('active');
      els.sendBtn.classList.add('stop');
      els.sendBtn.disabled = false;
      if (tipEl) tipEl.textContent = AEAgentL10n.t('composer.stop_button_label');
      els.sendBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
      setStatus('streaming');
    } else {
      els.sendBtn.classList.remove('stop');
      if (tipEl) tipEl.textContent = AEAgentL10n.t('composer.send_tooltip');
      els.sendBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
      updateSendBtn();
      setStatus('idle');
    }
  }

  // ── "/" menu (chat actions: clear/context/diag) ───────────────────────────
  var slashMenuEl = null;

  function toggleSlashMenu() {
    slashMenuEl ? closeSlashMenu() : openSlashMenu();
  }

  function openSlashMenu() {
    if (slashMenuEl || !els.left) return;
    var shade = document.createElement('div');
    shade.className = 'pop-shade';
    shade.addEventListener('click', closeSlashMenu);
    document.body.appendChild(shade);

    var contextLabel = formatContextLabel();

    // Dev-only rows (Diagnostics, Context): hidden unless Config.DEV_MODE is on
    // (config.js). Built as strings so markup and click handlers stay in sync.
    var dev = !!(global.AEAgentConfig && global.AEAgentConfig.DEV_MODE);
    var diagRow = !dev ? '' :
      '<button class="pop-row" data-action="diag">' +
        '<span class="pop-row-ic">' +
          '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>' +
          '</svg>' +
        '</span>' +
        '<span>' + AEAgentL10n.t('composer.diagnostics_action') + '</span>' +
      '</button>';
    var contextRow = !dev ? '' :
      '<button class="pop-row" data-action="context">' +
        '<span class="pop-row-ic">' +
          '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M3 3v18h18"/>' +
            '<path d="M7 14l4-4 4 4 5-5"/>' +
          '</svg>' +
        '</span>' +
        '<span>' + AEAgentL10n.t('composer.context_action') + '</span>' +
        '<span class="pop-row-state">' + contextLabel + '</span>' +
      '</button>';

    var pop = document.createElement('div');
    pop.className = 'plus-popover';
    pop.innerHTML =
      '<button class="pop-row danger" data-action="clear">' +
        '<span class="pop-row-ic">' +
          // broom — provided by user, fill-based (viewBox 0 0 50 50)
          '<svg width="20" height="20" viewBox="0 0 50 50" fill="currentColor">' +
            '<path d="M46.4375 -0.03125C46.269531 -0.0390625 46.097656 -0.0234375 45.9375 0C45.265625 0.09375 44.6875 0.421875 44.28125 1.03125L44.25 1.09375L44.21875 1.125L35.65625 17.21875C34.691406 16.859375 33.734375 16.648438 32.84375 16.625C31.882813 16.601563 30.976563 16.75 30.15625 17.09375C28.574219 17.753906 27.378906 19.046875 26.59375 20.6875C26.558594 20.738281 26.527344 20.789063 26.5 20.84375C26.496094 20.851563 26.503906 20.867188 26.5 20.875C26.488281 20.894531 26.476563 20.917969 26.46875 20.9375C26.457031 20.976563 26.445313 21.019531 26.4375 21.0625C25.894531 22.417969 25.269531 23.636719 24.5625 24.71875C24.554688 24.730469 24.539063 24.738281 24.53125 24.75C24.441406 24.828125 24.367188 24.925781 24.3125 25.03125C24.308594 25.039063 24.316406 25.054688 24.3125 25.0625C24.277344 25.113281 24.246094 25.164063 24.21875 25.21875C21.832031 28.636719 18.722656 30.695313 15.78125 31.96875C11.773438 33.703125 7.9375 33.886719 7.09375 33.8125C6.691406 33.773438 6.304688 33.976563 6.113281 34.332031C5.925781 34.6875 5.964844 35.125 6.21875 35.4375C17.613281 49.5 34.375 50 34.375 50C34.574219 50.003906 34.769531 49.949219 34.9375 49.84375C34.9375 49.84375 37.007813 48.53125 39.5 45.40625C41.371094 43.058594 43.503906 39.664063 45.34375 34.96875C45.355469 34.957031 45.363281 34.949219 45.375 34.9375C45.605469 34.722656 45.722656 34.410156 45.6875 34.09375C45.6875 34.082031 45.6875 34.074219 45.6875 34.0625C46.171875 32.753906 46.640625 31.378906 47.0625 29.875C47.078125 29.8125 47.089844 29.75 47.09375 29.6875C47.09375 29.675781 47.09375 29.667969 47.09375 29.65625C48.425781 26.21875 46.941406 22.433594 43.75 20.78125L49.9375 3.625L49.9375 3.59375L49.96875 3.5625C50.171875 2.851563 49.9375 2.167969 49.5625 1.625C49.207031 1.113281 48.6875 0.710938 48.0625 0.4375L48.0625 0.40625C48.042969 0.398438 48.019531 0.414063 48 0.40625C47.988281 0.402344 47.980469 0.378906 47.96875 0.375C47.480469 0.144531 46.945313 -0.0117188 46.4375 -0.03125Z M46.3125 2.0625C46.539063 2.027344 46.835938 2.027344 47.15625 2.1875L47.1875 2.21875L47.21875 2.21875C47.542969 2.347656 47.8125 2.566406 47.9375 2.75C48.0625 2.933594 48.027344 3.042969 48.03125 3.03125L41.9375 19.9375C41.203125 19.605469 40.695313 19.371094 39.65625 18.90625C38.882813 18.558594 38.148438 18.222656 37.5 17.9375L45.9375 2.15625C45.929688 2.164063 46.085938 2.097656 46.3125 2.0625Z M4 8C1.800781 8 0 9.800781 0 12C0 14.199219 1.800781 16 4 16C6.199219 16 8 14.199219 8 12C8 9.800781 6.199219 8 4 8Z M4 10C5.117188 10 6 10.882813 6 12C6 13.117188 5.117188 14 4 14C2.882813 14 2 13.117188 2 12C2 10.882813 2.882813 10 4 10Z M13 11C11.894531 11 11 11.894531 11 13C11 14.105469 11.894531 15 13 15C14.105469 15 15 14.105469 15 13C15 11.894531 14.105469 11 13 11Z M11.5 18C8.472656 18 6 20.472656 6 23.5C6 26.527344 8.472656 29 11.5 29C14.527344 29 17 26.527344 17 23.5C17 20.472656 14.527344 18 11.5 18Z M32.8125 18.625C33.507813 18.644531 34.269531 18.785156 35.125 19.125C35.144531 19.136719 35.167969 19.148438 35.1875 19.15625C35.414063 19.511719 35.839844 19.6875 36.25 19.59375C36.363281 19.640625 36.351563 19.636719 36.46875 19.6875C37.144531 19.980469 37.996094 20.339844 38.84375 20.71875C40.085938 21.273438 40.871094 21.613281 41.59375 21.9375C41.613281 21.960938 41.632813 21.980469 41.65625 22C41.871094 22.296875 42.230469 22.453125 42.59375 22.40625C42.605469 22.40625 42.613281 22.40625 42.625 22.40625C45.015625 23.5 46.070313 26.105469 45.25 28.625C44.855469 28.613281 44.554688 28.632813 43.8125 28.46875C43.257813 28.347656 42.71875 28.152344 42.3125 27.90625C41.90625 27.660156 41.671875 27.417969 41.5625 27.09375C41.476563 26.8125 41.269531 26.585938 40.996094 26.472656C40.726563 26.355469 40.417969 26.367188 40.15625 26.5C39.820313 26.667969 38.972656 26.605469 38.21875 26.21875C37.84375 26.027344 37.507813 25.757813 37.28125 25.53125C37.054688 25.304688 36.992188 25.089844 37 25.125C36.945313 24.832031 36.765625 24.578125 36.503906 24.433594C36.246094 24.289063 35.933594 24.269531 35.65625 24.375C35.628906 24.386719 35.296875 24.417969 34.90625 24.34375C34.515625 24.269531 34.0625 24.109375 33.625 23.90625C33.1875 23.703125 32.785156 23.457031 32.53125 23.25C32.277344 23.042969 32.253906 22.828125 32.28125 23.09375C32.214844 22.566406 31.75 22.179688 31.21875 22.21875C30.214844 22.3125 29.273438 21.574219 28.71875 21.09375C29.304688 20.105469 30.03125 19.316406 30.9375 18.9375C31.492188 18.707031 32.117188 18.605469 32.8125 18.625Z M11.5 20C13.445313 20 15 21.554688 15 23.5C15 25.445313 13.445313 27 11.5 27C9.554688 27 8 25.445313 8 23.5C8 21.554688 9.554688 20 11.5 20Z M27.8125 22.96875C28.507813 23.46875 29.472656 23.988281 30.625 24.09375C30.808594 24.363281 31.007813 24.582031 31.25 24.78125C31.683594 25.140625 32.21875 25.457031 32.78125 25.71875C33.34375 25.980469 33.933594 26.199219 34.53125 26.3125C34.839844 26.371094 35.15625 26.253906 35.46875 26.25C35.617188 26.476563 35.683594 26.777344 35.875 26.96875C36.28125 27.375 36.765625 27.71875 37.3125 28C38.125 28.417969 39.101563 28.5625 40.0625 28.4375C40.390625 28.929688 40.785156 29.34375 41.25 29.625C41.933594 30.035156 42.679688 30.285156 43.375 30.4375C43.863281 30.542969 44.308594 30.589844 44.71875 30.625C44.441406 31.523438 44.140625 32.367188 43.84375 33.1875C43.484375 33.175781 43.042969 33.15625 42.5625 33.0625C41.46875 32.851563 40.433594 32.367188 40 31.53125C39.765625 31.09375 39.246094 30.894531 38.78125 31.0625C38.285156 31.238281 37.386719 31.164063 36.625 30.8125C35.863281 30.460938 35.285156 29.851563 35.15625 29.40625C35.074219 29.136719 34.878906 28.914063 34.621094 28.796875C34.367188 28.675781 34.074219 28.671875 33.8125 28.78125C33.570313 28.882813 32.625 28.855469 31.84375 28.5C31.0625 28.144531 30.558594 27.546875 30.5 27.21875C30.449219 26.941406 30.285156 26.703125 30.046875 26.554688C29.808594 26.40625 29.519531 26.363281 29.25 26.4375C28.304688 26.691406 27.566406 26.355469 26.96875 25.90625C26.761719 25.753906 26.609375 25.585938 26.46875 25.4375C26.953125 24.667969 27.402344 23.851563 27.8125 22.96875Z M25.3125 27.09375C25.460938 27.230469 25.601563 27.363281 25.78125 27.5C26.519531 28.054688 27.65625 28.449219 28.9375 28.375C29.402344 29.246094 30.15625 29.914063 31.03125 30.3125C31.894531 30.707031 32.816406 30.832031 33.71875 30.71875C34.21875 31.535156 34.914063 32.226563 35.78125 32.625C36.707031 33.050781 37.746094 33.160156 38.75 33C39.683594 34.167969 41.011719 34.804688 42.1875 35.03125C42.5 35.089844 42.808594 35.128906 43.09375 35.15625C41.429688 39.175781 39.566406 42.117188 37.9375 44.15625C35.851563 46.769531 34.441406 47.757813 34.125 47.96875C33.769531 47.953125 31.164063 47.769531 27.5 46.75C27.800781 46.554688 28.125 46.351563 28.46875 46.09375C30.136719 44.84375 32.320313 42.804688 34.4375 39.65625C34.660156 39.332031 34.675781 38.910156 34.472656 38.574219C34.269531 38.234375 33.890625 38.046875 33.5 38.09375C33.207031 38.125 32.945313 38.285156 32.78125 38.53125C30.796875 41.484375 28.753906 43.375 27.25 44.5C25.820313 45.570313 24.992188 45.902344 24.90625 45.9375C22.65625 45.144531 20.164063 44.058594 17.625 42.53125C17.992188 42.410156 18.382813 42.25 18.8125 42.0625C20.710938 41.234375 23.25 39.6875 25.84375 36.78125C26.15625 36.46875 26.226563 35.988281 26.019531 35.601563C25.808594 35.210938 25.371094 35.003906 24.9375 35.09375C24.707031 35.132813 24.496094 35.257813 24.34375 35.4375C21.9375 38.128906 19.683594 39.496094 18.03125 40.21875C16.378906 40.941406 15.4375 41 15.4375 41C15.394531 41.007813 15.351563 41.019531 15.3125 41.03125C13.238281 39.570313 11.167969 37.792969 9.21875 35.65625C11.121094 35.507813 13.570313 35.121094 16.59375 33.8125C19.578125 32.519531 22.761719 30.410156 25.3125 27.09375Z"/>' +
          '</svg>' +
        '</span>' +
        '<span>' + AEAgentL10n.t('composer.clear_chat_action') + '</span>' +
      '</button>' +
      '<div class="pop-divider"></div>' +
      diagRow +
      '<button class="pop-row" data-action="usage">' +
        '<span class="pop-row-ic">' +
          '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<line x1="6" y1="20" x2="6" y2="14"/><line x1="12" y1="20" x2="12" y2="8"/><line x1="18" y1="20" x2="18" y2="11"/>' +
          '</svg>' +
        '</span>' +
        '<span>' + AEAgentL10n.t('usage.limits_action') + '</span>' +
      '</button>' +
      contextRow +
      '<div class="pop-divider"></div>' +
      '<button class="pop-row" data-action="mention">' +
        '<span class="pop-row-ic at-glyph">@</span>' +
        '<span>' + AEAgentL10n.t('mention.mention_layer_action') + '</span>' +
      '</button>';
    els.left.appendChild(pop);
    slashMenuEl = { shade: shade, pop: pop };

    pop.querySelector('[data-action="mention"]').addEventListener('click', function () {
      closeSlashMenu();
      insertMentionTrigger();
    });
    pop.querySelector('[data-action="clear"]').addEventListener('click', function () {
      closeSlashMenu();
      if (typeof state.onClearChat === 'function') state.onClearChat();
    });
    if (dev) {
      pop.querySelector('[data-action="context"]').addEventListener('click', function () {
        closeSlashMenu();
        openContextModal();
      });
      pop.querySelector('[data-action="diag"]').addEventListener('click', function () {
        closeSlashMenu();
        openDiagModal();
      });
    }
    pop.querySelector('[data-action="usage"]').addEventListener('click', function () {
      closeSlashMenu();
      if (global.AEAgentChat && typeof global.AEAgentChat.showUsage === 'function') {
        global.AEAgentChat.showUsage();
      }
    });
  }

  // Escape a string for safe insertion into innerHTML (text or quoted attribute
  // value). CLI-provided IDs can in theory carry quotes/markup.
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Clipboard copy that works inside CEP/CEF (navigator.clipboard is often
  // blocked there) — hidden textarea + execCommand. Returns true on success.
  function copyToClipboard(s) {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(s == null ? '' : s);
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  // Compact label for the plus-menu row: e.g. "23k". Active chat's
  // accumulated tokens (cache_create + cache_read + input + output).
  function formatContextLabel() {
    var Store = global.AEAgentChatStore;
    if (!Store) return '0';
    var act = Store.getActive();
    if (!act) return '0';
    var u = Store.getUsage(act.id);
    if (!u) return '0';
    var total = u.cacheCreate + u.cacheRead + u.input + u.output;
    if (total >= 1000) return Math.round(total / 100) / 10 + 'k';
    return String(total);
  }

  function openContextModal() {
    var backdrop = document.getElementById('modalBackdrop');
    var modal    = document.getElementById('modal');
    if (!backdrop || !modal) return;

    var Store = global.AEAgentChatStore;
    var act = Store ? Store.getActive() : null;
    var u = (Store && act) ? Store.getUsage(act.id) : null;
    var rows;
    if (!u || u.turns === 0) {
      rows = '<div class="ctx-empty">' + AEAgentL10n.t('empty.context_empty_state') + '</div>';
    } else {
      var total = u.cacheCreate + u.cacheRead + u.input + u.output;
      var hitDenom = u.cacheRead + u.cacheCreate + u.input;
      var hitPct = hitDenom > 0 ? Math.round(u.cacheRead / hitDenom * 1000) / 10 : 0;
      function fmt(n) { return n.toLocaleString('ru-RU'); }
      rows =
        '<table class="ctx-table">' +
          '<tr><td title="' + AEAgentL10n.t('usage.ctx_help_turns') + '">' + AEAgentL10n.t('usage.context_turns_label') + '</td><td class="num">' + u.turns + '</td></tr>' +
          '<tr><td title="' + AEAgentL10n.t('usage.ctx_help_cache_read') + '">' + AEAgentL10n.t('usage.context_cache_read_label') + '</td><td class="num">' + fmt(u.cacheRead) + '</td></tr>' +
          '<tr><td title="' + AEAgentL10n.t('usage.ctx_help_cache_create') + '">' + AEAgentL10n.t('usage.context_cache_create_label') + '</td><td class="num">' + fmt(u.cacheCreate) + '</td></tr>' +
          '<tr><td title="' + AEAgentL10n.t('usage.ctx_help_input') + '">' + AEAgentL10n.t('usage.context_input_label') + '</td><td class="num">' + fmt(u.input) + '</td></tr>' +
          '<tr><td title="' + AEAgentL10n.t('usage.ctx_help_output') + '">Output</td><td class="num">' + fmt(u.output) + '</td></tr>' +
          '<tr class="ctx-total"><td title="' + AEAgentL10n.t('usage.ctx_help_total') + '">' + AEAgentL10n.t('usage.context_total_label') + '</td><td class="num">' + fmt(total) + '</td></tr>' +
          '<tr class="ctx-ratio"><td title="' + AEAgentL10n.t('usage.ctx_help_ratio') + '">Cache hit ratio</td><td class="num">' + hitPct + '%</td></tr>' +
        '</table>' +
        (act && act.sessionId
          ? '<div class="ctx-session">' +
              '<span class="ctx-session__label">' + AEAgentL10n.t('usage.context_session_id_label') + '</span>' +
              '<button type="button" class="ctx-copy" data-action="copy-session" data-session="' + escapeHtml(act.sessionId) + '" ' +
                'title="' + AEAgentL10n.t('usage.context_copy_session_title') + '">' + escapeHtml(act.sessionId) +
                '<span class="ctx-copy__toast" aria-hidden="true">' + AEAgentL10n.t('usage.context_session_copied') + '</span>' +
              '</button>' +
            '</div>'
          : '');
    }

    modal.innerHTML =
      '<div class="modal-head">' +
        '<span class="modal-title">' + AEAgentL10n.t('composer.context_modal_title') + '</span>' +
        '<button class="icon-btn sm" data-action="close" aria-label="' + AEAgentL10n.t('composer.context_modal_close_aria') + '">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
          '</svg>' +
        '</button>' +
      '</div>' +
      '<div class="modal-body">' + rows + '</div>';
    modal.querySelector('[data-action="close"]').addEventListener('click', closeModal);
    var copyBtn = modal.querySelector('[data-action="copy-session"]');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        if (!copyToClipboard(copyBtn.getAttribute('data-session') || '')) return;
        // Toggling .copied pops the "Скопировано ✓" bubble (CSS) for ~1s; the
        // plate's own text/size never change.
        copyBtn.classList.add('copied');
        setTimeout(function () { copyBtn.classList.remove('copied'); }, 1100);
      });
    }
    backdrop.addEventListener('click', closeModal, { once: true });

    backdrop.hidden = false;
    modal.hidden = false;
  }

  function closeSlashMenu() {
    if (!slashMenuEl) return;
    try { slashMenuEl.shade.remove(); } catch (e) {}
    try { slashMenuEl.pop.remove(); }   catch (e) {}
    slashMenuEl = null;
  }

  // ── Diagnostics modal ─────────────────────────────
  function openDiagModal() {
    var backdrop = document.getElementById('modalBackdrop');
    var modal    = document.getElementById('modal');
    if (!backdrop || !modal) return;

    var diagSrc = document.getElementById('diag');
    var diagText = diagSrc ? diagSrc.textContent : AEAgentL10n.t('empty.diagnostics_empty');

    modal.innerHTML =
      '<div class="modal-head">' +
        '<span class="modal-title">' + AEAgentL10n.t('composer.diagnostics_modal_title') + '</span>' +
        '<button class="icon-btn sm" data-action="close" aria-label="' + AEAgentL10n.t('composer.diagnostics_modal_close_aria') + '">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
          '</svg>' +
        '</button>' +
      '</div>' +
      '<pre class="modal-body" id="diagModalBody"></pre>';
    modal.querySelector('#diagModalBody').textContent = diagText;
    modal.querySelector('[data-action="close"]').addEventListener('click', closeModal);
    backdrop.addEventListener('click', closeModal, { once: true });

    backdrop.hidden = false;
    modal.hidden = false;
  }

  function closeModal() {
    var backdrop = document.getElementById('modalBackdrop');
    var modal    = document.getElementById('modal');
    if (backdrop) backdrop.hidden = true;
    if (modal) { modal.hidden = true; modal.innerHTML = ''; }
  }

  // ── Vision (eye-toggle) ───────────────────────────────────────────────────

  function applyVisionBtnState() {
    if (!els.visionBtn) return;
    els.visionBtn.classList.toggle('on', state.vision.enabled);
  }

  var visionPopEl = null;
  function toggleVisionPopup() {
    visionPopEl ? closeVisionPopup() : openVisionPopup();
  }
  function closeVisionPopup() {
    if (!visionPopEl) return;
    try { visionPopEl.shade.remove(); } catch (e) {}
    try { visionPopEl.pop.remove();   } catch (e) {}
    visionPopEl = null;
  }
  function openVisionPopup() {
    if (visionPopEl || !els.left) return;
    var shade = document.createElement('div');
    shade.className = 'pop-shade';
    shade.addEventListener('click', closeVisionPopup);
    document.body.appendChild(shade);

    var pop = document.createElement('div');
    pop.className = 'vision-popover plus-popover';

    var head = document.createElement('div');
    head.className = 'vision-q-head';

    var qLabel = document.createElement('div');
    qLabel.className = 'pop-label';
    qLabel.textContent = AEAgentL10n.t('composer.vision_quality_label');
    head.appendChild(qLabel);

    var qCustom = document.createElement('input');
    qCustom.type = 'number';
    qCustom.min = '1'; qCustom.max = '100';
    qCustom.className = 'vision-q-custom';
    head.appendChild(qCustom);
    pop.appendChild(head);

    var slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '1'; slider.max = '100'; slider.step = '1';
    slider.className = 'vision-q-slider';
    pop.appendChild(slider);

    // Clamp to 1..100, mirror to field + slider (skipping the origin control so
    // typing isn't clobbered), repaint slider fill via the --pct property.
    // Disk write is debounced (300ms) so dragging the slider doesn't hammer
    // AEAgentSettings.set on every tick. 'change' (slider release or slider
    // keyboard step) flushes immediately so the final value always persists.
    var _persistVisionTid = null;
    function flushPersistVision() {
      if (_persistVisionTid !== null) { clearTimeout(_persistVisionTid); _persistVisionTid = null; }
      persistVision();
    }
    function debouncePersistVision() {
      if (_persistVisionTid !== null) clearTimeout(_persistVisionTid);
      _persistVisionTid = setTimeout(flushPersistVision, 300);
    }

    function setQuality(v, from) {
      v = Math.round(v);
      if (!isFinite(v)) return;
      if (v < 1) v = 1; else if (v > 100) v = 100;
      state.vision.quality = v;
      if (from !== 'num')   qCustom.value = String(v);
      if (from !== 'range') slider.value  = String(v);
      slider.style.setProperty('--pct', v + '%');
      applyVisionBtnState();
      // Drag path ('range' input event) — debounce the write.
      // All other paths (num input, blur, keydown, init) persist immediately.
      if (from === 'range') {
        debouncePersistVision();
      } else {
        flushPersistVision();
      }
    }

    slider.addEventListener('input', function () {
      setQuality(parseInt(slider.value, 10), 'range');
    });
    // Flush on release so the final drag value is always durably saved,
    // even if the panel closes right after. flushPersistVision is idempotent
    // (clears the pending debounce) so no double-write occurs.
    slider.addEventListener('change', function () {
      flushPersistVision();
    });
    qCustom.addEventListener('input', function () {
      var v = parseInt(qCustom.value, 10);
      if (!isFinite(v)) return;          // allow clearing the field mid-edit
      setQuality(v, 'num');
    });
    qCustom.addEventListener('blur', function () {
      // Snap an empty / invalid field back to the current value.
      setQuality(parseInt(qCustom.value, 10) || state.vision.quality, 'blur');
    });
    // Shift + ↑/↓ jumps by 10 (Photoshop-style); plain arrows still step by 1.
    qCustom.addEventListener('keydown', function (e) {
      if (!e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      var cur = parseInt(qCustom.value, 10);
      if (!isFinite(cur)) cur = state.vision.quality;
      setQuality(cur + (e.key === 'ArrowUp' ? 10 : -10));
    });

    setQuality(state.vision.quality, 'init');

    els.left.appendChild(pop);
    visionPopEl = { shade: shade, pop: pop };
  }

  function clearText() {
    if (els.input) {
      els.input.textContent = '';
      if (els.placeholder) els.placeholder.style.display = '';
      updateSendBtn();
    }
    // Mention state holds DOM refs into the now-detached text nodes — drop
    // them. Close the picker if it was open mid-send.
    state.activeMention    = null;
    state.dismissedMention = null;
    if (global.AEAgentMentionPicker && global.AEAgentMentionPicker.isOpen()) {
      global.AEAgentMentionPicker.close();
    }
  }

  global.AEAgentComposer = {
    init: init,
    setSending: setSending,
    setStatus: setStatus,
    clearText: clearText,
    getModelId:    function () { return state.modelId; },
    getModelLabel: function () { return state.modelLabel; },
    // Effort level only if thinking is on AND the model supports it, else null
    // (caller then skips --effort).
    getEffort: function () {
      if (!state.thinkingEnabled) return null;
      if (effortsForModel(state.modelId).length === 0) return null;
      return state.effortLevel;
    },
    getAttachments: function () { return state.attachments.slice(); },
    clearAttachments: attachClear,
    // Display = chips as @-labels; structured = chips expanded into Claude-ready
    // references with full addressing.
    getDisplayText:    getDisplayText,
    getStructuredText: getStructuredText,
    // Visible chip labels (e.g. "@Comp\Layer") — read at send time so the sent
    // bubble can re-render them as chips (the input DOM is cleared right after).
    getMentionLabels:  function () {
      var out = [];
      if (els.input && els.input.querySelectorAll) {
        var nodes = els.input.querySelectorAll('.mention-chip');
        for (var i = 0; i < nodes.length; i++) out.push(nodes[i].textContent);
      }
      return out;
    },
    hasMentions:       function () {
      return !!(els.input && els.input.querySelector && els.input.querySelector('.mention-chip'));
    },
    // Lets chat.js route keys to the picker before its own Enter handler runs.
    isMentionOpen: function () {
      return !!(global.AEAgentMentionPicker && global.AEAgentMentionPicker.isOpen());
    },
    handleMentionKey: function (e) {
      if (!global.AEAgentMentionPicker) return false;
      return global.AEAgentMentionPicker.handleKey(e);
    }
  };
})(window);

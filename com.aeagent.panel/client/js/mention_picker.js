// @-mention picker for the composer. User types '@' → composer.js opens this
// picker above the composer, showing an inline tree of project structure
// (comps → layers) mirroring AE's Project panel + Timeline twirl model.
//
// Tree is fetched lazily via getMentionTree (one bulk call on open: every
// CompItem + its layers, basic info only).
//
// Filter hides non-matching rows; ancestors of a match stay visible and
// auto-expand. Selecting a row hands row.data to the composer, which builds a
// chip whose data-mref payload carries enough addressing info for Claude to
// call mutation tools directly without first inspecting the comp/layer.
(function (global) {
  'use strict';

  var Cs = global.AEAgentCs;

  var els = {};
  var state = {
    open:           false,
    tree:           null,    // { comps: [...], activeCompId: ... }
    treePromise:    null,
    expanded:       {},      // node-key → bool (explicit user choice; absent key falls back to default)
    flatRows:       [],      // currently visible rows (after expand+filter)
    selectedIdx:    0,
    filter:         '',      // lowercase, no leading '@' — raw string
    filterSegments: [''],    // split on '\' — drives path-aware matching
    filterActive:   false,   // true when there's any non-trivial filter input
    onSelect:       null,    // composer callback
    anchorEl:       null,    // .composer element
    inputEl:        null     // contenteditable
  };

  // Explicit user choice wins; otherwise fall back to defaultVal.
  function isExpanded(key, defaultVal) {
    if (Object.prototype.hasOwnProperty.call(state.expanded, key)) return !!state.expanded[key];
    return !!defaultVal;
  }

  // ── Bridge fetches ─────────────────────────────────────────────────────────

  function fetchTree() {
    if (state.tree)        return Promise.resolve(state.tree);
    if (state.treePromise) return state.treePromise;
    // Guard against a fetch that's invalidated mid-flight (picker closed before
    // resolve): a stale snapshot must not be cached and served on next open.
    var gen = state.fetchGen || 0;
    state.treePromise = Cs.call('getMentionTree').then(function (data) {
      if (gen !== (state.fetchGen || 0)) {
        state.treePromise = null;
        return data || { comps: [] };
      }
      state.tree = data || { comps: [] };
      state.treePromise = null;
      return state.tree;
    }).catch(function (e) {
      state.treePromise = null;
      throw e;
    });
    return state.treePromise;
  }

  // ── Tree → flat rows (rebuild on every change) ─────────────────────────────

  function matchFilter(name) {
    if (!state.filter) return true;
    return String(name || '').toLowerCase().indexOf(state.filter) >= 0;
  }

  function pathSegMatch(name, query) {
    if (!query) return true;
    return String(name || '').toLowerCase().indexOf(String(query).toLowerCase()) >= 0;
  }

  function pushRow(out, row) { out.push(row); return out.length - 1; }

  // Walk the cached tree into a flat list of currently-visible rows. Three
  // modes: empty filter (manual twirl expansion); single-segment filter (deep
  // substring search with ancestor auto-expand); path-aware filter (a '\' was
  // typed — each segment targets one depth, see buildRowsPathAware).
  function buildRows() {
    var rows = [];
    if (!state.tree) return rows;

    // Path-aware mode only kicks in once a '\' is typed; a single segment
    // falls through here so it can deep-search the whole tree.
    if (state.filterActive && state.filterSegments.length > 1) {
      return buildRowsPathAware();
    }

    var hasFilter = !!state.filter;

    // When a node matches, its whole subtree shows unfiltered — propagated via
    // forceShow down the recursion.
    function emitLayer(comp, layer, depth, prefixKey, forceShow) {
      // prefixKey namespaces a precomp's inner layer-rows under the parent
      // layer's key, so the same source comp can be opened independently in
      // different parents without state collision.
      var keyBase = prefixKey || ('c:' + comp.id);
      var key = keyBase + '/l:' + layer.index;
      // Only precomp layers expand (to show inner layers). Regular layers are
      // terminal — the picker is layer-level only, no deeper property tagging.
      var hasChildren = !!(layer.isPrecomp && layer.sourceCompId != null);
      var matched = forceShow || matchFilter(layer.name);

      var row = {
        key:       key,
        depth:     depth,
        type:      'layer',
        label:     layer.name,
        kind:      layer.kind,
        isPrecomp: !!layer.isPrecomp,
        hasChildren: hasChildren,
        expanded:  isExpanded(key, false),
        data: {
          t: 'layer',
          compId:    comp.id,
          compIndex: comp.itemIndex,
          compName:  comp.name,
          layerId:   layer.id,
          layerIndex: layer.index,
          layerName: layer.name,
          layerKind: layer.kind,
          isPrecomp: !!layer.isPrecomp,
          sourceCompId:    layer.sourceCompId    || null,
          sourceCompIndex: layer.sourceCompIndex || null,
          sourceCompName:  layer.sourceCompName  || null
        }
      };
      var idx = pushRow(rows, row);

      var anyChildMatch = false;
      var childForce = forceShow || (hasFilter && matchFilter(layer.name));
      // Precomp drill-down: inline the source comp's layers. With a filter we
      // ALWAYS recurse into every precomp (match may be deep inside one whose
      // name doesn't match); the post-recursion rollback below drops branches
      // with no hit, keeping only ancestors on the path to a match.
      if (hasChildren && (row.expanded || hasFilter || childForce)) {
        var srcComp = findCompById(layer.sourceCompId);
        if (srcComp) {
          for (var sj = 0; sj < srcComp.layers.length; sj++) {
            if (emitLayer(srcComp, srcComp.layers[sj], depth + 1, key, childForce)) anyChildMatch = true;
          }
        }
      }

      if (hasFilter && (matched || anyChildMatch || forceShow)) row.expanded = true;
      if (hasFilter && !forceShow && !matched && !anyChildMatch) {
        rows.length = idx;
        return false;
      }
      return matched || anyChildMatch;
    }

    function emitComp(comp, depth, forceShow) {
      var key = 'c:' + comp.id;
      var hasChildren = comp.numLayers > 0;
      var matched = forceShow || matchFilter(comp.name);
      var isActive = (state.tree.activeCompId != null && comp.id === state.tree.activeCompId);

      var row = {
        key:       key,
        depth:     depth,
        type:      'comp',
        label:     comp.name,
        hasChildren: hasChildren,
        isActive:  isActive,
        // Active comp opens by default so the user lands on its layers;
        // explicit collapses still win.
        expanded:  isExpanded(key, isActive),
        data: {
          t: 'comp',
          compId:    comp.id,
          compIndex: comp.itemIndex,
          compName:  comp.name
        }
      };
      var idx = pushRow(rows, row);

      var anyChildMatch = false;
      var childForce = forceShow || (hasFilter && matchFilter(comp.name));
      if (hasChildren && (row.expanded || hasFilter || childForce)) {
        for (var j = 0; j < comp.layers.length; j++) {
          if (emitLayer(comp, comp.layers[j], depth + 1, null, childForce)) anyChildMatch = true;
        }
      }
      if (hasFilter && (matched || anyChildMatch || forceShow)) row.expanded = true;
      if (hasFilter && !forceShow && !matched && !anyChildMatch) {
        rows.length = idx;
        return false;
      }
      return matched || anyChildMatch;
    }

    // Collapsible bucket holding every non-active comp — keeps the picker
    // focused on the current comp, expandable for cross-comp references.
    function emitOtherCompsGroup(otherComps, depth) {
      if (otherComps.length === 0) return false;
      var key = 'group:otherComps';
      var matched = false;  // group label doesn't participate in filter
      var row = {
        key:        key,
        depth:      depth,
        type:       'group',
        label:      AEAgentL10n.t('mention.other_comps_label'),
        hasChildren: true,
        expanded:   isExpanded(key, false),
        selectable: false
      };
      var idx = pushRow(rows, row);

      var anyChildMatch = false;
      if (row.expanded || hasFilter) {
        for (var k = 0; k < otherComps.length; k++) {
          if (emitComp(otherComps[k], depth + 1)) anyChildMatch = true;
        }
        if (hasFilter && anyChildMatch) row.expanded = true;
      }

      if (hasFilter && !anyChildMatch) {
        rows.length = idx;
        return false;
      }
      return anyChildMatch;
    }

    var activeCompId = state.tree.activeCompId;
    var activeComp = activeCompId != null ? findCompById(activeCompId) : null;
    if (activeComp) {
      emitComp(activeComp, 0);
      var others = [];
      for (var oi = 0; oi < state.tree.comps.length; oi++) {
        if (state.tree.comps[oi].id !== activeCompId) others.push(state.tree.comps[oi]);
      }
      emitOtherCompsGroup(others, 0);
    } else {
      // No active comp — show the project's comps flat at the root.
      for (var i = 0; i < state.tree.comps.length; i++) {
        emitComp(state.tree.comps[i], 0);
      }
    }
    return rows;
  }

  function findCompById(id) {
    if (!state.tree) return null;
    for (var i = 0; i < state.tree.comps.length; i++) {
      if (state.tree.comps[i].id === id) return state.tree.comps[i];
    }
    return null;
  }

  // Path-aware filter mode. A row at depth D consults filterSegments[D-1]
  // (depth 0 comp is always shown): non-empty segment narrows by substring,
  // empty segment (after a trailing '\') matches everything at that level. A
  // row renders "expanded" only when a deeper segment exists.
  function buildRowsPathAware() {
    var rows = [];
    var segs = state.filterSegments;
    if (!state.tree) return rows;
    var activeCompId = state.tree.activeCompId;
    var activeComp = activeCompId != null ? findCompById(activeCompId) : null;

    function segQuery(depth) {
      var idx = depth - 1;
      if (idx < 0 || idx >= segs.length) return null;
      return segs[idx];
    }
    function isLastSeg(depth) {
      return (depth - 1) === segs.length - 1;
    }
    function shouldExpand(depth) {
      return !isLastSeg(depth);
    }

    function emitFL(comp, layer, depth, prefixKey) {
      var query = segQuery(depth);
      // Within the filter span (a segment exists for this depth): filter by
      // name. Beyond it (deeper than the user typed): show everything, so
      // picking a precomp by name drills into ALL its inner layers.
      var inFilterSpan = (query !== null);
      if (inFilterSpan && !pathSegMatch(layer.name, query)) return;
      var keyBase = prefixKey || ('c:' + comp.id);
      var key = keyBase + '/l:' + layer.index;
      var isPrecompKid = !!(layer.isPrecomp && layer.sourceCompId != null);
      // Auto-expand only inside the filter span with a deeper segment to
      // consume; past the span, manual twirl only.
      var autoExpand = inFilterSpan && !isLastSeg(depth) && isPrecompKid;
      var expand = isPrecompKid && (autoExpand || isExpanded(key, false));
      pushRow(rows, {
        key:         key,
        depth:       depth,
        type:        'layer',
        label:       layer.name,
        kind:        layer.kind,
        isPrecomp:   !!layer.isPrecomp,
        hasChildren: isPrecompKid,
        expanded:    expand,
        data: {
          t: 'layer',
          compId:        comp.id,
          compIndex:     comp.itemIndex,
          compName:      comp.name,
          layerId:       layer.id,
          layerIndex:    layer.index,
          layerName:     layer.name,
          layerKind:     layer.kind,
          isPrecomp:      !!layer.isPrecomp,
          sourceCompId:    layer.sourceCompId    || null,
          sourceCompIndex: layer.sourceCompIndex || null,
          sourceCompName:  layer.sourceCompName  || null
        }
      });
      if (!expand) return;
      var srcCompF = findCompById(layer.sourceCompId);
      if (srcCompF) {
        for (var lj = 0; lj < srcCompF.layers.length; lj++) {
          emitFL(srcCompF, srcCompF.layers[lj], depth + 1, key);
        }
      }
    }

    if (activeComp) {
      // Active comp at depth 0 — always shown + expanded so the typed path
      // navigates relative to it.
      pushRow(rows, {
        key:         'c:' + activeComp.id,
        depth:       0,
        type:        'comp',
        label:       activeComp.name,
        hasChildren: activeComp.numLayers > 0,
        isActive:    true,
        expanded:    true,
        data: {
          t: 'comp',
          compId:    activeComp.id,
          compIndex: activeComp.itemIndex,
          compName:  activeComp.name
        }
      });
      for (var li = 0; li < activeComp.layers.length; li++) {
        emitFL(activeComp, activeComp.layers[li], 1);
      }
    } else {
      // No active comp — walk every comp as a depth-0 root.
      for (var ci = 0; ci < state.tree.comps.length; ci++) {
        var c = state.tree.comps[ci];
        pushRow(rows, {
          key:         'c:' + c.id,
          depth:       0,
          type:        'comp',
          label:       c.name,
          hasChildren: c.numLayers > 0,
          expanded:    true,
          data: {
            t: 'comp',
            compId:    c.id,
            compIndex: c.itemIndex,
            compName:  c.name
          }
        });
        for (var lj = 0; lj < c.layers.length; lj++) {
          emitFL(c, c.layers[lj], 1);
        }
      }
    }

    return rows;
  }

  // ── DOM rendering ──────────────────────────────────────────────────────────

  function ensurePickerEl() {
    if (els.picker) return els.picker;
    var p = document.createElement('div');
    p.className = 'mention-picker';
    p.setAttribute('role', 'listbox');
    p.hidden = true;
    var list = document.createElement('div');
    list.className = 'mp-list';
    var empty = document.createElement('div');
    empty.className = 'mp-empty';
    empty.textContent = AEAgentL10n.t('empty.no_results');
    empty.hidden = true;
    var loading = document.createElement('div');
    loading.className = 'mp-loading';
    loading.textContent = AEAgentL10n.t('status.loading_structure');
    loading.hidden = true;
    p.appendChild(loading);
    p.appendChild(list);
    p.appendChild(empty);
    state.anchorEl.appendChild(p);
    els.picker  = p;
    els.list    = list;
    els.empty   = empty;
    els.loading = loading;

    p.addEventListener('mousedown', function (e) {
      // Keep caret in the contenteditable — don't steal focus.
      e.preventDefault();
    });
    list.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return; // e.target may be a non-Element node
      var rowEl = e.target.closest('.mp-row');
      if (!rowEl) return;
      var idx = parseInt(rowEl.getAttribute('data-idx'), 10);
      if (!isFinite(idx)) return;
      var twirlHit = e.target.closest('.mp-twirl');
      if (twirlHit) {
        toggleExpand(idx);
      } else {
        chooseRow(idx);
      }
    });
    return p;
  }

  function render() {
    if (!els.picker) return;
    els.list.innerHTML = '';
    if (state.flatRows.length === 0) {
      els.empty.hidden = false;
    } else {
      els.empty.hidden = true;
      var frag = document.createDocumentFragment();
      for (var i = 0; i < state.flatRows.length; i++) {
        frag.appendChild(rowElement(state.flatRows[i], i));
      }
      els.list.appendChild(frag);
    }
    // Selection highlight.
    if (state.selectedIdx >= state.flatRows.length) {
      state.selectedIdx = Math.max(0, state.flatRows.length - 1);
    }
    var sel = els.list.querySelector('.mp-row[data-idx="' + state.selectedIdx + '"]');
    if (sel) {
      sel.classList.add('selected');
      // Scroll selected into view (subtle, near-edge).
      var listRect = els.list.getBoundingClientRect();
      var selRect = sel.getBoundingClientRect();
      if (selRect.top < listRect.top)         els.list.scrollTop -= (listRect.top - selRect.top) + 4;
      else if (selRect.bottom > listRect.bottom) els.list.scrollTop += (selRect.bottom - listRect.bottom) + 4;
    }
  }

  function rowElement(row, idx) {
    var div = document.createElement('div');
    div.className = 'mp-row mp-' + row.type;
    div.setAttribute('data-idx', String(idx));
    div.setAttribute('data-depth', String(row.depth));
    div.style.paddingLeft = (8 + row.depth * 14) + 'px';

    var icon = document.createElement('span');
    icon.className = 'mp-icon';
    icon.innerHTML = iconForRow(row);
    div.appendChild(icon);

    var label = document.createElement('span');
    label.className = 'mp-label';
    label.textContent = row.label;
    div.appendChild(label);

    // 'is-empty' (not bare 'empty', which collides with a global utility
    // class) marks leaf rows; .open rotates the chevron to point down.
    var twirl = document.createElement('span');
    twirl.className = 'mp-twirl' + (row.hasChildren ? '' : ' is-empty');
    if (row.hasChildren) {
      twirl.classList.toggle('open', !!row.expanded);
      twirl.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><path d="M7 1 L3 5 L7 9 Z"/></svg>';
    } else {
      // CEP Chromium quirk: an EMPTY inline-flex container ignores explicit
      // width/height and grows to the parent's line-height, inflating the row.
      // An invisible placeholder SVG locks the container to its CSS size.
      twirl.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10"></svg>';
    }
    div.appendChild(twirl);

    // Right-side tag on the active comp row (pushed right via margin-left:auto
    // in CSS).
    if (row.type === 'comp' && row.isActive) {
      var tag = document.createElement('span');
      tag.className = 'mp-active-tag';
      tag.textContent = AEAgentL10n.t('mention.active_comp_tag');
      div.appendChild(tag);
    }

    return div;
  }

  function iconForRow(row) {
    if (row.type === 'comp') {
      return '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="3" width="12" height="10" rx="1.5"/><line x1="2" y1="6" x2="14" y2="6"/></svg>';
    }
    if (row.type === 'layer') {
      return '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><rect x="2" y="6" width="12" height="4" rx="1"/></svg>';
    }
    if (row.type === 'section' || row.type === 'precompSrc' || row.type === 'group') {
      return '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 5h5l1.5 1.5H14v6.5H2z"/></svg>';
    }
    if (row.type === 'property') {
      return '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="8" r="2.4"/></svg>';
    }
    return '';
  }

  // ── Interaction ────────────────────────────────────────────────────────────

  function toggleExpand(idx) {
    var row = state.flatRows[idx];
    if (!row || !row.hasChildren) return;
    // Flip the *resolved* row.expanded, not !state.expanded[key]: the map may
    // lack the key under default-open (active comp), where undefined → true.
    state.expanded[row.key] = !row.expanded;
    state.selectedIdx = idx;
    rebuild();
  }

  function chooseRow(idx) {
    var row = state.flatRows[idx];
    if (!row) return;
    if (row.selectable === false) {
      // Non-selectable row — toggle expansion instead.
      toggleExpand(idx);
      return;
    }
    if (typeof state.onSelect !== 'function') { close(); return; }
    var label = makeChipLabel(row);
    state.onSelect(row.data, label);
    close();
  }

  // Fallback chip label (composer builds the real segmented chip from
  // refData; this is only for non-segmented paths / debug logs). '\' between
  // levels matches AE's path syntax.
  function makeChipLabel(row) {
    var d = row.data || {};
    if (d.t === 'comp')     return '@' + d.compName;
    if (d.t === 'layer')    return '@' + d.compName + '\\' + d.layerName;
    return '@' + (row.label || '?');
  }

  function rebuild() {
    state.flatRows = buildRows();
    render();
  }

  // Public: composer pushes filter text here. Split on '\' into path-aware
  // segments, each targeting one tree depth (layer / section / property).
  function setFilter(text) {
    var raw = String(text || '').toLowerCase();
    state.filter = raw;
    state.filterSegments = raw.split('\\');
    state.filterActive = state.filterSegments.length > 1 ||
                        (state.filterSegments.length === 1 && state.filterSegments[0] !== '');
    state.selectedIdx = 0;
    rebuild();
  }

  function moveSelection(delta) {
    if (state.flatRows.length === 0) return;
    // Skip non-selectable rows; wrap at the ends.
    var n = state.flatRows.length;
    var i = state.selectedIdx;
    for (var step = 0; step < n; step++) {
      i = (i + delta + n) % n;
      if (state.flatRows[i].selectable !== false) break;
    }
    state.selectedIdx = i;
    render();
  }

  // Public: composer routes keydown here when picker is open. Returns true
  // when the picker handled the key (composer should preventDefault).
  function handleKey(e) {
    if (!state.open) return false;
    if (e.key === 'ArrowDown') { moveSelection(1);  return true; }
    if (e.key === 'ArrowUp')   { moveSelection(-1); return true; }
    if (e.key === 'Enter') {
      chooseRow(state.selectedIdx);
      return true;
    }
    if (e.key === 'Escape') {
      dismiss();
      return true;
    }
    if (e.key === 'ArrowRight') {
      var r = state.flatRows[state.selectedIdx];
      if (r && r.hasChildren && !r.expanded) {
        state.expanded[r.key] = true;
        rebuild();
        return true;
      }
      return false;
    }
    if (e.key === 'ArrowLeft') {
      var r2 = state.flatRows[state.selectedIdx];
      if (r2 && r2.hasChildren && r2.expanded) {
        state.expanded[r2.key] = false;
        rebuild();
        return true;
      }
      return false;
    }
    return false;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  function init(opts) {
    state.anchorEl  = opts.anchor;
    state.inputEl   = opts.input;
    state.onSelect  = opts.onSelect  || null;
    state.onDismiss = opts.onDismiss || null;
  }

  // User-initiated close (Escape). Notifies the composer so it can remember
  // the @-query position and skip re-opening until the user types past it.
  function dismiss() {
    close();
    if (typeof state.onDismiss === 'function') state.onDismiss();
  }

  // opts.contextRef (optional): pre-expands the ancestor keys derived from
  // this ref so the user lands at the right level. Used when the composer
  // reopens the picker after backspacing a segment out of an existing chip.
  function open(opts) {
    if (state.open) return;
    opts = opts || {};
    ensurePickerEl();
    state.open = true;
    state.filter = '';
    state.filterSegments = [''];
    state.filterActive = false;
    state.selectedIdx = 0;
    els.picker.hidden = false;
    els.loading.hidden = !!state.tree;
    els.list.hidden    = !state.tree;
    els.empty.hidden   = true; // reset stale 'no results' from previous session

    if (opts.contextRef) preExpandForContext(opts.contextRef);

    fetchTree().then(function () {
      // Picker may have been closed before the async fetch resolved — skip the
      // stale DOM work / rebuild against a closed picker.
      if (!state.open) return;
      els.loading.hidden = true;
      els.list.hidden = false;
      rebuild();
    }).catch(function (e) {
      els.loading.textContent = AEAgentL10n.t('errors.error_prefix') + (e && e.message || e);
    });
    if (state.tree) rebuild();
  }

  // Pre-expand the ancestor chain of the given ref. Layer-level only.
  function preExpandForContext(ref) {
    if (!ref) return;
    if (ref.compId != null) {
      state.expanded['c:' + ref.compId] = true;
    }
    if (ref.compId != null && ref.layerIndex != null) {
      state.expanded['c:' + ref.compId + '/l:' + ref.layerIndex] = true;
    }
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    if (els.picker) els.picker.hidden = true;
    // Cache lives only within one open — AE state (active comp, layers) can
    // change between opens, so a stale snapshot would mislead. Refetch next '@'.
    invalidate();
  }

  function isOpen() { return state.open; }

  // Force a fresh fetch on next open.
  function invalidate() {
    state.tree = null;
    state.expanded = {};
    // Bump the fetch generation so any in-flight getMentionTree won't cache
    // its now-stale result, and drop the promise so the next open refetches.
    state.fetchGen = (state.fetchGen || 0) + 1;
    state.treePromise = null;
  }

  global.AEAgentMentionPicker = {
    init: init,
    open: open,
    close: close,
    isOpen: isOpen,
    handleKey: handleKey,
    setFilter: setFilter,
    invalidate: invalidate
  };
})(window);

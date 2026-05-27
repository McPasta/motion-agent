// @-mention picker for the composer.
//
// User types '@' in the contenteditable input → composer.js opens this picker
// anchored just above the composer. Picker shows an inline tree of project
// structure (comps → layers → property sections → properties / effects /
// effect parameters) mirroring AE's Project panel + Timeline twirl model.
//
// Data is fetched lazily:
//   - getMentionTree (panel-internal bridge call) — one bulk call on open,
//     returns every CompItem + its layers (basic info only).
//   - getLayerInfo with all `include` flags — called on first expansion of a
//     layer, gives the layer's section tree (Transform/Effects/Masks/...).
//
// Filter (chars user types after '@'): tree stays, non-matching rows hide.
// Ancestors of a match stay visible and auto-expand so the user can see where
// the match lives. Filter works on currently-loaded names (comp + layer); to
// filter by property name the user must expand that layer first.
//
// Selecting a row inserts a chip into the composer with the full path as its
// visible text and the addressing payload (compIndex/layerIndex/layerId/
// propertyPath/effectIndex/matchName) packed into a `data-mref` JSON blob.
// Composer.js expands those chips into structured strings on send so Claude
// gets enough addressing info to call mutation tools directly without first
// calling ae_get_comp_info / ae_get_layer_info.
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

  // Resolve expansion state. Returns explicit user choice if present,
  // otherwise the supplied default. Active comp gets a default of true so
  // its layers show as soon as the picker opens — user can still collapse it.
  function isExpanded(key, defaultVal) {
    if (Object.prototype.hasOwnProperty.call(state.expanded, key)) return !!state.expanded[key];
    return !!defaultVal;
  }

  // ── Bridge fetches ─────────────────────────────────────────────────────────

  function fetchTree() {
    if (state.tree)        return Promise.resolve(state.tree);
    if (state.treePromise) return state.treePromise;
    state.treePromise = Cs.call('getMentionTree').then(function (data) {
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

  // Path-aware filter (Stage 9 pile #8). Filter is split on '\' into
  // segments — segments[0] filters layer level, segments[1] filters section
  // level, segments[2+] filter property nesting levels. An empty segment
  // matches every name at that level (so '@Layer\' shows all sections of
  // the matched layer); a non-empty segment narrows by substring case-
  // insensitive. A row at depth D consults segments[D-1] (comp = D0 is
  // always shown). Rows are expanded only when a deeper segment exists.
  function pathSegMatch(name, query) {
    if (!query) return true;
    return String(name || '').toLowerCase().indexOf(String(query).toLowerCase()) >= 0;
  }

  function pushRow(out, row) { out.push(row); return out.length - 1; }

  // Walk the cached tree and produce a flat list of rows visible right now.
  // Three modes:
  //   - filter empty: user-controlled tree expansion via twirl chevrons.
  //   - simple filter (legacy): substring match with forceShow propagation.
  //   - path-aware filter (Stage 9 pile #8): segments[N-1] targets depth N.
  function buildRows() {
    var rows = [];
    if (!state.tree) return rows;

    // Path-aware (depth-by-depth) only kicks in once the user typed a '\'.
    // Single-segment filter falls through to legacy buildRows so it can do a
    // deep search across the whole tree (recursing into precomps), with the
    // matched layer's ancestor chain auto-expanded.
    if (state.filterActive && state.filterSegments.length > 1) {
      return buildRowsPathAware();
    }

    var hasFilter = !!state.filter;

    // Filter rule (Stage 9 pile #3): when a node matches, its entire subtree
    // is shown unfiltered — descendants don't have to also match. Implemented
    // by propagating forceShow down the recursion.
    function emitLayer(comp, layer, depth, prefixKey, forceShow) {
      // prefixKey lets a precomp expansion build a layer-row inside the
      // parent layer's key namespace (so the same source comp can be opened
      // independently in different parents without state collision).
      var keyBase = prefixKey || ('c:' + comp.id);
      var key = keyBase + '/l:' + layer.index;
      var compInfo = { id: comp.id, itemIndex: comp.itemIndex, name: comp.name };
      // Only precomp layers expand — to show their inner layers. Regular
      // layers are terminal (the picker is layer-level only; deeper property
      // tagging is intentionally out of scope to keep the UX simple).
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
      // Precomp drill-down: directly inline the source comp's layers. When
      // there's a filter active we ALWAYS recurse into every precomp — the
      // match might live deep inside one whose own name doesn't match. The
      // post-recursion rollback drops branches where nothing matched, so we
      // only keep ancestors on the path to a hit.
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
        // Active comp opens by default — user lands on layers of the comp
        // they're currently working in, not a top-level list of every comp.
        // Explicit collapses still win (state.expanded[key] = false).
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

    // "Другие композиции" — collapsible bucket holding every comp that
    // ISN'T the active one. Keeps the picker focused on the current comp
    // by default; the bucket can be expanded for cross-comp references.
    function emitOtherCompsGroup(otherComps, depth) {
      if (otherComps.length === 0) return false;
      var key = 'group:otherComps';
      var matched = false;  // group label doesn't participate in filter
      var row = {
        key:        key,
        depth:      depth,
        type:       'group',
        label:      'Весь проект',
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

  // Path-aware filter mode — used when state.filterActive is true. Each
  // tree level consults its corresponding filterSegment:
  //   depth 1 (layer)         → segments[0]
  //   depth 2 (section)       → segments[1]
  //   depth 3+ (property)     → segments[2..]
  // A non-empty segment narrows by substring match; an empty segment
  // (typical after a trailing '\') matches everything at that level.
  // A row is rendered "expanded" (so the recursion can reach children)
  // when a deeper segment exists in the filter; otherwise it stays
  // collapsed even if its name matched.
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
    // Skip-expand when we're past the last segment.
    function shouldExpand(depth) {
      return !isLastSeg(depth);
    }

    function emitFL(comp, layer, depth, prefixKey) {
      var query = segQuery(depth);
      // Within the filter span (filter has a segment for this depth) — filter
      // by name. Beyond the filter span (deeper than the user typed) — show
      // everything unfiltered. This lets the user pick a precomp by name and
      // then drill into ALL of its inner layers, not just the ones whose name
      // happens to match the same query.
      var inFilterSpan = (query !== null);
      if (inFilterSpan && !pathSegMatch(layer.name, query)) return;
      var keyBase = prefixKey || ('c:' + comp.id);
      var key = keyBase + '/l:' + layer.index;
      var compInfo = { id: comp.id, itemIndex: comp.itemIndex, name: comp.name };
      var isPrecompKid = !!(layer.isPrecomp && layer.sourceCompId != null);
      // Auto-expand only when we're still inside the filter span AND there's
      // a deeper segment to consume. Past the filter span — twirl/manual only.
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
      // Active comp at depth 0 — always shown + always expanded so the
      // user-typed path navigates relative to it.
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
    empty.textContent = 'Ничего не найдено';
    empty.hidden = true;
    var loading = document.createElement('div');
    loading.className = 'mp-loading';
    loading.textContent = 'Загрузка структуры…';
    loading.hidden = true;
    p.appendChild(loading);
    p.appendChild(list);
    p.appendChild(empty);
    state.anchorEl.appendChild(p);
    els.picker  = p;
    els.list    = list;
    els.empty   = empty;
    els.loading = loading;

    // Click handling — delegate via event.target walking up to a row.
    p.addEventListener('mousedown', function (e) {
      // Prevent stealing focus from contenteditable — we want caret to stay.
      e.preventDefault();
    });
    list.addEventListener('click', function (e) {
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

    // Twirl sits RIGHT AFTER the label (next to the last character of
    // the name) with the row's natural gap. Closed = '<' (left arrow);
    // .open rotates -90° so it points DOWN. Namespaced 'is-empty' —
    // bare 'empty' collides with a global utility class used elsewhere.
    var twirl = document.createElement('span');
    twirl.className = 'mp-twirl' + (row.hasChildren ? '' : ' is-empty');
    if (row.hasChildren) {
      twirl.classList.toggle('open', !!row.expanded);
      twirl.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><path d="M7 1 L3 5 L7 9 Z"/></svg>';
    } else {
      // CEP Chromium quirk: an EMPTY inline-flex container ignores
      // explicit width/height and grows to the parent's line-height,
      // inflating the whole row. Leaf rows get a same-sized invisible
      // placeholder SVG so the container locks to its CSS size.
      twirl.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10"></svg>';
    }
    div.appendChild(twirl);

    // Right-side tag on the active composition row — pushed to the
    // far right via margin-left: auto in CSS so it sits flush with
    // the edge, regardless of how short the label is.
    if (row.type === 'comp' && row.isActive) {
      var tag = document.createElement('span');
      tag.className = 'mp-active-tag';
      tag.textContent = 'Активная композиция';
      div.appendChild(tag);
    }

    return div;
  }

  function iconForRow(row) {
    // Minimal text/SVG glyphs distinct per row type. Single inline SVG keeps
    // the picker's DOM cheap (no external sprite to load).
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
    // Flip the *resolved* state (row.expanded), not state.expanded[key] —
    // the underlying map may be missing the key when the default-open
    // behavior is in effect (active comp), so plain !state.expanded[key]
    // would incorrectly read undefined → true.
    state.expanded[row.key] = !row.expanded;
    state.selectedIdx = idx;
    rebuild();
  }

  function chooseRow(idx) {
    var row = state.flatRows[idx];
    if (!row) return;
    if (row.selectable === false) {
      // Non-selectable row — toggle expansion instead so a click on it does
      // something useful.
      toggleExpand(idx);
      return;
    }
    if (typeof state.onSelect !== 'function') { close(); return; }
    var label = makeChipLabel(row);
    state.onSelect(row.data, label);
    close();
  }

  // Build the visible chip label as a fallback (the composer builds the
  // actual segmented chip from refData directly; this label is only used
  // for non-segmented call paths or debug logs). Full path with '\'
  // separators between levels — matches AE's path syntax style.
  function makeChipLabel(row) {
    var d = row.data || {};
    if (d.t === 'comp')     return '@' + d.compName;
    if (d.t === 'layer')    return '@' + d.compName + '\\' + d.layerName;
    if (d.t === 'property') return '@' + d.compName + '\\' + d.layerName + '\\' + d.propertyPath;
    return '@' + (row.label || '?');
  }

  function rebuild() {
    state.flatRows = buildRows();
    // Try to keep the same row selected by key when possible.
    render();
  }

  // Public: when the composer detects filter text change, push it in.
  // The raw filter string is parsed into path-aware segments split on '\'
  // so e.g. 'layer\transform\pos' becomes ['layer','transform','pos'] —
  // each segment targets one tree depth (layer / section / property).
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
    // Skip over non-selectable rows in the direction of motion. If we run
    // off the end, wrap.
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

  // open(opts):
  //   opts.contextRef — optional. When provided, the picker pre-expands the
  //     ancestor keys derived from this ref so the user lands at the right
  //     level instead of having to re-navigate. Used by the composer when
  //     the user backspaces a segment out of an existing chip — the picker
  //     reopens already focused on that chip's parent context (so a sibling
  //     property/effect is one click away).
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

    if (opts.contextRef) preExpandForContext(opts.contextRef);

    fetchTree().then(function () {
      els.loading.hidden = true;
      els.list.hidden = false;
      rebuild();
    }).catch(function (e) {
      els.loading.textContent = 'Ошибка: ' + (e && e.message || e);
    });
    if (state.tree) rebuild();
  }

  // Pre-expand state.expanded along the ancestor chain of the given ref so
  // the user lands at the right level on open. Layer-level only — picker no
  // longer drills into properties.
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
    // Cache lives only inside a single open. Reset everything — next time
    // user triggers '@' we fetch fresh. AE state (active comp, layer list,
    // properties) can change between opens (user adds layers, switches
    // comp, edits expressions, etc.) and a stale snapshot would mislead.
    invalidate();
  }

  function isOpen() { return state.open; }

  // Force a fresh fetch on next open. Composer can call this if it detects
  // a project change (e.g. via a manifest event); not wired yet but harmless.
  function invalidate() {
    state.tree = null;
    state.expanded = {};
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

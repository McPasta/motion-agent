// AE-AI-Agent bridge.jsx — pure ASCII. AE 26 ExtendScript reports JSON
// undefined here, so we ship our own minimal serializer/parser below.

function _isArray(o) {
  return Object.prototype.toString.call(o) === '[object Array]';
}

function _strEscape(s) {
  s = String(s);
  var parts = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === '"' || c === '\\') parts.push('\\' + c);
    else if (c === '\n') parts.push('\\n');
    else if (c === '\r') parts.push('\\r');
    else if (c === '\t') parts.push('\\t');
    else if (c === '\b') parts.push('\\b');
    else if (c === '\f') parts.push('\\f');
    else if (c.charCodeAt(0) < 32) parts.push('\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4));
    else parts.push(c);
  }
  return parts.join('');
}

function _stringify(v) {
  if (v === null || v === undefined) return 'null';
  var t = typeof v;
  if (t === 'string')  return '"' + _strEscape(v) + '"';
  if (t === 'number')  return (isFinite(v) ? String(Math.round(v * 1000) / 1000) : 'null');
  if (t === 'boolean') return v ? 'true' : 'false';
  if (_isArray(v)) {
    var parts = [];
    for (var i = 0; i < v.length; i++) parts.push(_stringify(v[i]));
    return '[' + parts.join(',') + ']';
  }
  if (t === 'object') {
    var pairs = [];
    for (var k in v) {
      if (!v.hasOwnProperty(k)) continue;
      var val = v[k];
      if (typeof val === 'function' || val === undefined) continue;
      pairs.push('"' + _strEscape(k) + '":' + _stringify(val));
    }
    return '{' + pairs.join(',') + '}';
  }
  return 'null';
}

// Minimal JSON parser. Uses eval — safe because args originate only from our
// own panel JS. The leading-char check rejects non-JSON-value input.
function _parseJsonArgs(s) {
  s = String(s);
  var t = s.replace(/^\s+/, '');
  if (!/^[\{\[\"\-0-9tfn]/.test(t)) throw new Error('Not a JSON value');
  return eval('(' + s + ')');
}

function _errStr(msg) {
  return '{"ok":false,"error":"' + _strEscape(String(msg) + _ctxSuffix()) + '"}';
}

// Signals aeagent_call that the method left partial state (e.g. a bulk batch
// that threw mid-way). aeagent_call then issues an Undo so the tool call is
// atomic — either everything applies or nothing does.
function _errStrRollback(msg) {
  return '{"ok":false,"error":"' + _strEscape(String(msg) + _ctxSuffix()) + '","rollback":true}';
}

function _okStr(jsonBody) {
  return '{"ok":true,"data":' + jsonBody + '}';
}

function _itemTypeShort(it) {
  try {
    if (it instanceof CompItem)    return 'comp';
    if (it instanceof FootageItem) return 'footage';
    if (it instanceof FolderItem)  return 'folder';
  } catch (e) {}
  return 'item';
}

function _safeProp(obj, prop, fallback) {
  try { var v = obj[prop]; return (v === undefined || v === null) ? fallback : v; }
  catch (e) { return fallback; }
}

// Last comp/layer resolved within the current aeagent_call. Set by
// _resolveCompAndLayer and read by _ctxSuffix so the outer error path can
// describe what the failed tool was working on. Reset per call (single-threaded).
var _lastErrCtx = null;

// Format a number for the ctx suffix: round to <=2 decimals, strip trailing
// zeros (30, 29.97, 12.5). Returns null on non-finite input.
function _ctxNum(n) {
  if (typeof n !== 'number' || !isFinite(n)) return null;
  var r = Math.round(n * 100) / 100;
  return String(r);
}

// Build the " [ctx ...]" error suffix from _lastErrCtx. Every read goes through
// _safeProp; any part whose value is unknown is omitted. NO layer/comp names.
function _ctxSuffix() {
  if (!_lastErrCtx) return '';
  var comp = _lastErrCtx.comp;
  var layer = _lastErrCtx.layer;
  var parts = [];

  if (layer) {
    var kind = null;
    try { kind = _layerKindStr(layer); } catch (eK) {}
    if (kind) parts.push('kind=' + kind);
    var idx = _safeProp(layer, 'index', null);
    if (typeof idx === 'number') parts.push('idx=' + idx);
  }

  if (comp) {
    var w = _safeProp(comp, 'width', null);
    var h = _safeProp(comp, 'height', null);
    var fps = _ctxNum(_safeProp(comp, 'frameRate', null));
    if (typeof w === 'number' && typeof h === 'number') {
      parts.push('comp=' + w + 'x' + h + (fps !== null ? ('@' + fps + 'fps') : ''));
    }
    var dur = _ctxNum(_safeProp(comp, 'duration', null));
    if (dur !== null) parts.push('dur=' + dur + 's');
    var nl = _safeProp(comp, 'numLayers', null);
    if (typeof nl === 'number') parts.push('layers=' + nl);
  }

  if (!parts.length) return '';
  return ' [ctx ' + parts.join(' ') + ']';
}

// True if `comp` is used as an AVLayer source in any other comp (i.e. a precomp).
function _isCompUsedAsPrecomp(comp) {
  var p = app.project;
  for (var ci = 1; ci <= p.numItems; ci++) {
    var c = null;
    try { c = p.item(ci); } catch (eC) { continue; }
    if (!c || !(c instanceof CompItem) || c === comp) continue;
    var nl = 0;
    try { nl = c.numLayers; } catch (eNl) { continue; }
    for (var li = 1; li <= nl; li++) {
      var L = null;
      try { L = c.layer(li); } catch (eL) { continue; }
      if (L && L instanceof AVLayer) {
        try { if (L.source === comp) return true; } catch (eSrc) {}
      }
    }
  }
  return false;
}

// Resolve comp and/or layer by stable id | index | name, falling back to the
// active item. Args: {compId?, compIndex?, compName?, layerId?, layerIndex?,
// layerName?}. Stable id wins when present (itemByID for comps, .id scan for
// layers); index/name behavior is unchanged when no id is passed. Throws on failure.
function _resolveCompAndLayer(args) {
  args = args || {};
  var p = app.project;
  var comp = null;

  // Stable comp id wins: itemByID resolves project items (comps/footage) only.
  if (args.compId != null) {
    var _c = app.project.itemByID(args.compId);
    if (_c && _c instanceof CompItem) comp = _c;
  }

  if (!comp) {
  if (typeof args.compIndex === 'number' && args.compIndex >= 1) {
    var it = p.item(args.compIndex);
    if (it && it instanceof CompItem) comp = it;
    else throw new Error('Item at index ' + args.compIndex + ' is not a composition');
  } else if (typeof args.compName === 'string' && args.compName.length > 0) {
    for (var i = 1; i <= p.numItems; i++) {
      var c = p.item(i);
      if (c && c instanceof CompItem && c.name === args.compName) { comp = c; break; }
    }
    if (!comp) throw new Error('Composition not found by name: ' + args.compName);
  } else {
    if (p.activeItem && p.activeItem instanceof CompItem) comp = p.activeItem;
    // activeItem is unreliable when the CEP panel has focus (Vulcan bridge
    // async race). Activating the Comp Viewer forces activeItem to re-sync.
    if (!comp) {
      try {
        var av = app.activeViewer;
        if (av && av.type === ViewerType.VIEWER_COMPOSITION) {
          try { av.setActive(); } catch (eSa) {}
          if (p.activeItem && p.activeItem instanceof CompItem) comp = p.activeItem;
        }
      } catch (eAv) {}
    }
    // Scan Project panel for a selected CompItem.
    if (!comp) {
      for (var fi = 1; fi <= p.numItems; fi++) {
        var fit = null;
        try { fit = p.item(fi); } catch (eFi) { continue; }
        if (fit instanceof CompItem && fit.selected) { comp = fit; break; }
      }
    }
    // If exactly one top-level comp exists (not used as a precomp), default to it.
    if (!comp) {
      var mainComps = [];
      for (var mi = 1; mi <= p.numItems; mi++) {
        var mit = null;
        try { mit = p.item(mi); } catch (eMi) { continue; }
        if (!mit || !(mit instanceof CompItem)) continue;
        if (!_isCompUsedAsPrecomp(mit)) mainComps.push(mit);
      }
      if (mainComps.length === 1) comp = mainComps[0];
    }
    if (!comp) {
      var avail = [];
      for (var ai = 1; ai <= p.numItems && avail.length < 20; ai++) {
        var ait = null;
        try { ait = p.item(ai); } catch (eAi) { continue; }
        if (ait instanceof CompItem) avail.push(_safeProp(ait, 'name', '?'));
      }
      if (avail.length === 0) {
        throw new Error('The project has no compositions. Ask the user to clarify.');
      } else {
        throw new Error('Couldn\'t determine the working composition. Available: ' +
                        avail.join(', ') + '. ' +
                        'If it isn\'t obvious which one to pick from the user\'s request, ' +
                        'or you have any doubt — ask the user to clarify.');
      }
    }
  }
  }

  // comp is resolved (every failure path above throws). Record it for error ctx.
  _lastErrCtx = { comp: comp, layer: null };

  var layer = null;
  var layerRequested = (args.layerId != null) ||
                       (typeof args.layerIndex === 'number') ||
                       (typeof args.layerName === 'string' && args.layerName.length > 0);
  if (layerRequested) {
    // Stable layer id wins: itemByID never resolves layers, so scan comp layers.
    if (args.layerId != null) {
      for (var li = 1; li <= comp.numLayers; li++) {
        if (comp.layer(li).id === args.layerId) { layer = comp.layer(li); break; }
      }
    }
    if (!layer) {
    if (typeof args.layerIndex === 'number' && args.layerIndex >= 1 && args.layerIndex <= comp.numLayers) {
      layer = comp.layer(args.layerIndex);
    } else if (typeof args.layerName === 'string') {
      for (var j = 1; j <= comp.numLayers; j++) {
        var L = comp.layer(j);
        if (L && L.name === args.layerName) { layer = L; break; }
      }
    }
    }
    if (!layer) {
      throw new Error('Layer not found in comp "' + comp.name + '" by ' +
                      (args.layerId != null ? ('id ' + args.layerId)
                       : typeof args.layerIndex === 'number' ? ('index ' + args.layerIndex)
                                                            : ('name ' + args.layerName)));
    }
  }

  _lastErrCtx.layer = layer;
  return { comp: comp, layer: layer };
}

// Property resolver, tried in order: native parent.property(name); iterate
// children by .name/.matchName; dive one level into child groups (handles
// paths that skip an intermediate group, e.g. "Animator 1.Selector 1" where
// "Selector 1" lives inside the "Selectors" sub-group). maxDepth=1 covers all
// real AE structures without risking a wrong same-named match deeper down.
function _findChild(parent, name, maxDepth) {
  if (!parent || !name) return null;
  if (typeof maxDepth !== 'number') maxDepth = 0;
  try {
    var direct = parent.property(name);
    if (direct) return direct;
  } catch (eD) {}
  var n = 0;
  try { n = parent.numProperties; } catch (eN) { n = 0; }
  for (var i = 1; i <= n; i++) {
    var c = null;
    try { c = parent.property(i); } catch (eC) { continue; }
    if (!c) continue;
    if (c.name === name || c.matchName === name) return c;
  }
  if (maxDepth > 0) {
    for (var j = 1; j <= n; j++) {
      var g = null;
      try { g = parent.property(j); } catch (eG) { continue; }
      if (!g) continue;
      try {
        if (g.propertyType === PropertyType.PROPERTY) continue;
      } catch (eP) { continue; }
      var nested = _findChild(g, name, maxDepth - 1);
      if (nested) return nested;
    }
  }
  return null;
}

// Walk a dotted property path on a layer, mapping human names to ADBE matchNames.
// Examples: "Transform.Position", "Effects.Gaussian Blur.Blurriness",
// "Text.Animators.Animator 1.Selector 1.Offset", "Time Remap".
// Layer-level shortcuts resolve first; everything else via _findChild.
function _walkPropertyPath(layer, pathStr) {
  var parts = String(pathStr).split('.');
  var prop = layer;
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    var prev = (i > 0) ? parts[i - 1] : null;
    var next = null;

    // Layer-level shortcuts apply ONLY when prop is the layer itself, to avoid
    // colliding with same-named properties deeper in the tree.
    if (prop === layer) {
      if      (part === 'Transform')  next = prop.property('ADBE Transform Group');
      else if (part === 'Effects')    next = prop.property('ADBE Effect Parade');
      else if (part === 'Text')       next = prop.property('ADBE Text Properties');
      else if (part === 'Masks')      next = prop.property('ADBE Mask Parade');
      else if (part === 'Time Remap') next = prop.property('ADBE Time Remapping');
      else if (part === 'Audio')      next = prop.property('ADBE Audio Group');
      else if (part === 'Opacity')    next = prop.property('ADBE Opacity') || prop.property('Opacity');
    }
    // Transform sub-property shortcuts.
    if (!next && prev === 'Transform') {
      if      (part === 'Position')     next = prop.property('ADBE Position');
      else if (part === 'Scale')        next = prop.property('ADBE Scale');
      else if (part === 'Rotation')     next = prop.property('ADBE Rotate Z');
      else if (part === 'Anchor Point') next = prop.property('ADBE Anchor Point');
      else if (part === 'Opacity')      next = prop.property('ADBE Opacity');
    }
    // Numeric segment → 1-based index. AE's .property() needs a Number (not
    // String) for index lookup. Lets paths sidestep locale/version child names.
    if (!next && /^\d+$/.test(part)) {
      try {
        var idx = parseInt(part, 10);
        if (idx >= 1 && prop.numProperties >= idx) next = prop.property(idx);
      } catch (eIdx) {}
    }
    if (!next) next = _findChild(prop, part, 1);

    if (!next) throw new Error('Property not found: ' + parts.slice(0, i + 1).join('.'));
    prop = next;
  }
  return prop;
}

// Capability gates. cap = 'value' | 'expression' | 'time'.
function _capabilityCheck(prop, cap) {
  if (cap === 'value' && prop.canSetValue === false) {
    throw new Error('Property is read-only (canSetValue=false): ' + (prop.name || '?'));
  }
  if (cap === 'expression' && prop.canSetExpression === false) {
    throw new Error('Property does not support expressions: ' + (prop.name || '?'));
  }
  if (cap === 'time' && prop.canVaryOverTime === false) {
    throw new Error('Property cannot vary over time: ' + (prop.name || '?'));
  }
}

// Set property value. mode: 'replace' clears keys + setValue, 'atTime' uses comp.time,
// 'auto' picks based on numKeys (default).
function _setPropertyValue(prop, value, comp, mode) {
  mode = mode || 'auto';
  if (mode === 'replace') {
    while (prop.numKeys > 0) prop.removeKey(1);
    prop.setValue(value);
    return;
  }
  if (mode === 'atTime' || (mode === 'auto' && prop.numKeys > 0)) {
    var t = (comp && typeof comp.time === 'number') ? comp.time : 0;
    prop.setValueAtTime(t, value);
    return;
  }
  prop.setValue(value);
}

var AEAgent = {};

// Undo grouping is driven per-call by the mutation flag (see aeagent_call),
// not a whitelist here.

// Default: project header + every composition (lean) + counts of other item
// types. include:{footage|folders} pulls those as lists when their identities
// are actually needed.
AEAgent.getProjectSummary = function (args) {
  args = args || {};
  var inc = (args.include && typeof args.include === 'object') ? args.include : {};
  var p = app.project;
  var comps = [];
  var footage = [];
  var folders = [];
  var counts = { compositions: 0, footage: 0, folders: 0, other: 0 };
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      var type = _itemTypeShort(it);
      if (type === 'comp') {
        counts.compositions++;
        comps.push({
          id:        _safeProp(it, 'id', null),
          name:      _safeProp(it, 'name', '?'),
          width:     _safeProp(it, 'width', 0),
          height:    _safeProp(it, 'height', 0),
          duration:  _safeProp(it, 'duration', 0),
          frameRate: _safeProp(it, 'frameRate', 0),
          numLayers: _safeProp(it, 'numLayers', 0)
        });
      } else if (type === 'footage') {
        counts.footage++;
        if (inc.footage === true) {
          var pf1 = _safeProp(it, 'parentFolder', null);
          footage.push({
            id:   _safeProp(it, 'id', null),
            name: _safeProp(it, 'name', '?'),
            parentFolder: pf1 ? _safeProp(pf1, 'name', null) : null
          });
        }
      } else if (type === 'folder') {
        counts.folders++;
        if (inc.folders === true) {
          var pf2 = _safeProp(it, 'parentFolder', null);
          folders.push({
            id:   _safeProp(it, 'id', null),
            name: _safeProp(it, 'name', '?'),
            parentFolder: pf2 ? _safeProp(pf2, 'name', null) : null
          });
        }
      } else {
        counts.other++;
      }
    } catch (eItem) {}
  }
  var summary = {
    file: (p.file ? p.file.fsName : null),
    activeItemId:   _safeProp(p.activeItem || {}, 'id', null),
    activeItemName: _safeProp(p.activeItem || {}, 'name', null),
    itemCount: p.numItems,
    counts: counts,
    compositions: comps
  };
  if (inc.footage === true) summary.footage = footage;
  if (inc.folders === true) summary.folders = folders;
  return _okStr(_stringify(summary));
};

// Panel-internal (not exposed to Claude): bulk snapshot for the @-mention
// picker — every comp with basic layer info. Properties/effects are fetched
// lazily via getLayerInfo when a layer is expanded.
AEAgent.getMentionTree = function () {
  var p = app.project;
  // CompItem id → itemIndex map so precomp-layer entries can carry
  // sourceCompIndex alongside sourceCompId.
  var compIndexById = {};
  for (var k = 1; k <= p.numItems; k++) {
    try {
      var itK = p.item(k);
      if (itK instanceof CompItem) {
        var cid = _safeProp(itK, 'id', null);
        if (cid != null) compIndexById[cid] = k;
      }
    } catch (eK) {}
  }
  var comps = [];
  for (var i = 1; i <= p.numItems; i++) {
    var it;
    try { it = p.item(i); } catch (eIt) { continue; }
    if (!(it instanceof CompItem)) continue;
    var entry = {
      id:        _safeProp(it, 'id', null),
      itemIndex: i,
      name:      _safeProp(it, 'name', '?'),
      numLayers: _safeProp(it, 'numLayers', 0),
      layers:    []
    };
    var nL = entry.numLayers;
    for (var j = 1; j <= nL; j++) {
      try {
        var L = it.layer(j);
        var ld = {
          index: j,
          id:    _safeProp(L, 'id', null),
          name:  _safeProp(L, 'name', '?'),
          kind:  _layerKindStr(L)
        };
        try {
          if (L instanceof AVLayer) {
            var src = L.source;
            if (src instanceof CompItem) {
              ld.isPrecomp      = true;
              ld.sourceCompId   = _safeProp(src, 'id', null);
              ld.sourceCompName = _safeProp(src, 'name', null);
              if (ld.sourceCompId != null && compIndexById[ld.sourceCompId]) {
                ld.sourceCompIndex = compIndexById[ld.sourceCompId];
              }
            }
          }
        } catch (eS) {}
        entry.layers.push(ld);
      } catch (eL) {
        entry.layers.push({ index: j, error: String(eL && eL.message || eL) });
      }
    }
    comps.push(entry);
  }
  // activeCompId lets the picker pre-expand the active comp at the top.
  // activeItem is unreliable when the CEP panel has focus (Vulcan async race) —
  // activating the Comp Viewer forces a re-sync (same trick as
  // _resolveCompAndLayer); without it activeCompId comes back null.
  var activeCompId = null;
  try {
    var ai = p.activeItem;
    if (ai && ai instanceof CompItem) activeCompId = _safeProp(ai, 'id', null);
    if (activeCompId == null) {
      try {
        var av = app.activeViewer;
        if (av && av.type === ViewerType.VIEWER_COMPOSITION) {
          try { av.setActive(); } catch (eSa) {}
          if (p.activeItem && p.activeItem instanceof CompItem) {
            activeCompId = _safeProp(p.activeItem, 'id', null);
          }
        }
      } catch (eAv) {}
    }
  } catch (eAct) {}
  return _okStr(_stringify({ comps: comps, activeCompId: activeCompId }));
};

// ── Mutation methods (wrapped in beginUndoGroup by aeagent_call) ──────────────

// Writable layer-object fields (layer.outPoint, layer.name, …), distinct from
// the AE property tree. setProperty routes to either based on the path form.
var _DIRECT_LAYER_ATTRS = {
  inPoint: 1, outPoint: 1, startTime: 1, stretch: 1,
  name: 1, label: 1,
  enabled: 1, solo: 1, shy: 1, locked: 1,
  motionBlur: 1, threeDLayer: 1, adjustmentLayer: 1,
  timeRemapEnabled: 1, audioEnabled: 1,
  environmentLayer: 1, guideLayer: 1, collapseTransformation: 1,
  blendingMode: 1, trackMatteType: 1
};

// Set a property value on a layer.
// args: { layerIndex?|layerName?, compIndex?|compName?, propertyPath, value, mode? }
// mode: 'replace' | 'atTime' | 'auto' (default).
// propertyPath is EITHER a dotted property-tree path ("Transform.Position",
// "Effects.Drop Shadow.Distance") OR a single layer-direct attribute name
// ("outPoint", "name", … see _DIRECT_LAYER_ATTRS). Routed automatically.
function _setPropertyOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setProperty: propertyPath required');
  }
  if (op.value === undefined) {
    throw new Error('setProperty: value required');
  }
  var ctx = _resolveCompAndLayer(op);

  if (op.propertyPath.indexOf('.') === -1 && _DIRECT_LAYER_ATTRS.hasOwnProperty(op.propertyPath)) {
    var oldDirect;
    try { oldDirect = ctx.layer[op.propertyPath]; } catch (eOd) { oldDirect = null; }

    // String → enum for attrs that take AE enum values.
    var finalValue = op.value;
    var displayValue = null;
    if (op.propertyPath === 'blendingMode' && typeof finalValue === 'string') {
      finalValue = _resolveBlendMode(finalValue);
      displayValue = String(op.value).toLowerCase();
    } else if (op.propertyPath === 'trackMatteType' && typeof finalValue === 'string') {
      finalValue = _resolveTrackMatte(finalValue);
      displayValue = String(op.value).toLowerCase();
    }

    ctx.layer[op.propertyPath] = finalValue;
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      property: op.propertyPath,
      oldValue: oldDirect,
      newValue: (displayValue !== null) ? displayValue : ctx.layer[op.propertyPath],
      changedProperties: [op.propertyPath],
      direct: true
    };
  }

  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  _capabilityCheck(prop, 'value');

  var oldValue;
  try { oldValue = prop.value; } catch (eVal) { oldValue = null; }
  _setPropertyValue(prop, op.value, ctx.comp, op.mode);

  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    oldValue: oldValue,
    newValue: op.value,
    changedProperties: [op.propertyPath]
  };
}

AEAgent.setProperty = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setPropertyOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Set or remove an expression on a property.
// op: { layerIndex?|layerName?, compIndex?|compName?, propertyPath, expression }
// Pass empty string "" to remove.
function _setExpressionOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setExpression: propertyPath required');
  }
  if (typeof op.expression !== 'string') {
    throw new Error('setExpression: expression must be a string ("" to remove)');
  }
  var ctx = _resolveCompAndLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  _capabilityCheck(prop, 'expression');
  prop.expression = op.expression;
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    expression: op.expression,
    expressionEnabled: _safeProp(prop, 'expressionEnabled', null)
  };
}

AEAgent.setExpression = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setExpressionOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Prepend `return` to a trailing bare expression so the caller gets its value.
// Conservative: only fires when the last statement is a plain expression (not
// var/let/const/function/control-flow).
function _autoReturnLastExpr(code) {
  var trimmed = String(code || '').replace(/\s+$/, '');
  while (trimmed.length && trimmed.charAt(trimmed.length - 1) === ';') {
    trimmed = trimmed.slice(0, -1).replace(/\s+$/, '');
  }
  if (!trimmed.length) return code;
  var lastBoundary = -1;
  for (var i = trimmed.length - 1; i >= 0; i--) {
    var ch = trimmed.charAt(i);
    if (ch === ';' || ch === '\n' || ch === '}') { lastBoundary = i; break; }
  }
  var lastStmt = trimmed.slice(lastBoundary + 1).replace(/^\s+/, '');
  if (!lastStmt.length) return code;
  if (/^(var|let|const|function|if|for|while|do|switch|return|throw|try|with|\{|\})/.test(lastStmt)) return code;
  if (/^[a-zA-Z_$][\w$]*\s*:/.test(lastStmt)) return code;
  return trimmed.slice(0, lastBoundary + 1) + ' return ' + lastStmt + ';';
}

// Run arbitrary JSX. Escape hatch for cases not covered by bounded tools.
// args: { code }. Undo grouping is handled by aeagent_call, not here.
// Code is wrapped in an IIFE so top-level `return` works; a trailing bare
// expression is auto-returned (see _autoReturnLastExpr).
AEAgent.evalRaw = function (args) {
  args = args || {};
  if (typeof args.code !== 'string' || !args.code.length) {
    throw new Error('evalRaw: code required');
  }
  var prepared = _autoReturnLastExpr(args.code);
  var wrapped = '(function () { ' + prepared + ' })()';
  var result;
  try {
    result = eval(wrapped);
  } catch (eEval) {
    var msg = (eEval && eEval.message) ? eEval.message : String(eEval);
    if (eEval && typeof eEval.line === 'number') msg += ' (line ' + eEval.line + ')';
    throw new Error('evalRaw failed: ' + msg);
  }
  var resultStr;
  if (result === undefined) {
    resultStr = null;
  } else if (result !== null && typeof result === 'object') {
    // Objects/arrays: serialize as JSON so structure survives. AE host
    // objects may throw inside _stringify; fall back to plain String().
    try { resultStr = _stringify(result); }
    catch (eStr) { resultStr = String(result); }
  } else {
    resultStr = String(result);
  }
  return _okStr(_stringify({ result: resultStr }));
};

// ── 7.1 Layer creation ────────────────────────────────────────────────────────

function _layerSummary(L, extras) {
  var out = {
    index: _safeProp(L, 'index', 0),
    name: _safeProp(L, 'name', '?'),
    id: _safeProp(L, 'id', null),
    inPoint: _safeProp(L, 'inPoint', 0),
    outPoint: _safeProp(L, 'outPoint', 0)
  };
  if (extras) {
    for (var k in extras) if (extras.hasOwnProperty(k)) out[k] = extras[k];
  }
  return out;
}

function _applyTiming(layer, args) {
  if (typeof args.startTime === 'number') layer.startTime = args.startTime;
  if (typeof args.duration === 'number' && args.duration > 0) {
    var s = (typeof args.startTime === 'number') ? args.startTime : layer.inPoint;
    layer.outPoint = s + args.duration;
  }
}

function _applyPosition(layer, args, comp) {
  var pos = args.position;
  if (_isArray(pos) && pos.length >= 2) {
    layer.property('ADBE Transform Group').property('ADBE Position').setValue(pos);
  } else if (args.position === undefined && layer instanceof AVLayer) {
    // Center by default for AV layers when caller didn't specify.
    layer.property('ADBE Transform Group').property('ADBE Position')
         .setValue([comp.width / 2, comp.height / 2]);
  }
}

// op: { text, fontFamily?, fontSize?, color?[r,g,b], position?[x,y],
//       alignment?: 'left'|'center'|'right', startTime?, duration?,
//       compIndex?, compName? }
function _createTextOne(op) {
  op = op || {};
  if (typeof op.text !== 'string' || !op.text.length) {
    throw new Error('createText: text required');
  }
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;

  var layer = comp.layers.addText(op.text);

  var docProp = layer.property('ADBE Text Properties').property('ADBE Text Document');
  var doc = docProp.value;
  if (typeof op.fontSize === 'number')   doc.fontSize = op.fontSize;
  if (_isArray(op.color) && op.color.length === 3) doc.fillColor = op.color;
  if (typeof op.fontFamily === 'string' && op.fontFamily.length) doc.font = op.fontFamily;
  if (op.alignment === 'left')   doc.justification = ParagraphJustification.LEFT_JUSTIFY;
  else if (op.alignment === 'center') doc.justification = ParagraphJustification.CENTER_JUSTIFY;
  else if (op.alignment === 'right')  doc.justification = ParagraphJustification.RIGHT_JUSTIFY;
  docProp.setValue(doc);

  _applyPosition(layer, op, comp);
  _applyTiming(layer, op);

  return {
    layer: _layerSummary(layer, { layerType: 'text' }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createText = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createTextOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { shapeType: 'rectangle'|'ellipse'|'polygon'|'star',
//       name?, size?[w,h], position?[x,y],
//       fillColor?[r,g,b], strokeColor?[r,g,b], strokeWidth?,
//       points? (polygon/star), startTime?, duration?, compIndex?, compName? }
function _createShapeOne(op) {
  op = op || {};
  var shapeType = String(op.shapeType || 'rectangle').toLowerCase();
  if (shapeType !== 'rectangle' && shapeType !== 'ellipse' &&
      shapeType !== 'polygon'   && shapeType !== 'star') {
    throw new Error('createShape: shapeType must be one of rectangle|ellipse|polygon|star');
  }
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var size = (_isArray(op.size) && op.size.length === 2) ? op.size : [200, 200];
  var fill = (_isArray(op.fillColor) && op.fillColor.length === 3) ? op.fillColor : [1, 0, 0];
  var stroke = (_isArray(op.strokeColor) && op.strokeColor.length === 3) ? op.strokeColor : [0, 0, 0];
  var strokeW = (typeof op.strokeWidth === 'number') ? op.strokeWidth : 0;
  var points = (typeof op.points === 'number' && op.points >= 3) ? op.points : 5;

  var layer = comp.layers.addShape();
  if (typeof op.name === 'string' && op.name.length) layer.name = op.name;

  var groupContents = layer.property('Contents').addProperty('ADBE Vector Group').property('Contents');

  if (shapeType === 'rectangle') {
    groupContents.addProperty('ADBE Vector Shape - Rect').property('Size').setValue(size);
  } else if (shapeType === 'ellipse') {
    groupContents.addProperty('ADBE Vector Shape - Ellipse').property('Size').setValue(size);
  } else {
    var star = groupContents.addProperty('ADBE Vector Shape - Star');
    star.property('Type').setValue(shapeType === 'polygon' ? 1 : 2);
    star.property('Points').setValue(points);
    star.property('Outer Radius').setValue(size[0] / 2);
    if (shapeType === 'star') star.property('Inner Radius').setValue(size[0] / 4);
  }

  groupContents.addProperty('ADBE Vector Graphic - Fill').property('Color').setValue(fill);
  if (strokeW > 0) {
    var strokeProp = groupContents.addProperty('ADBE Vector Graphic - Stroke');
    strokeProp.property('Color').setValue(stroke);
    strokeProp.property('Stroke Width').setValue(strokeW);
  }

  _applyPosition(layer, op, comp);
  _applyTiming(layer, op);

  return {
    layer: _layerSummary(layer, { layerType: 'shape', shapeType: shapeType }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createShape = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createShapeOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};


// op: { name?, oneNode?, zoom?, position?[x,y,z], pointOfInterest?[x,y,z],
//       startTime?, duration?, compIndex?, compName? }
function _createCameraOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var name = (typeof op.name === 'string' && op.name.length) ? op.name : 'Camera';
  var center = [comp.width / 2, comp.height / 2];

  var camera = comp.layers.addCamera(name, center);

  if (typeof op.zoom === 'number') {
    camera.property('ADBE Camera Options Group').property('ADBE Camera Zoom').setValue(op.zoom);
  }
  if (op.oneNode === true) {
    camera.autoOrient = AutoOrientType.NO_AUTO_ORIENT;
  } else if (_isArray(op.pointOfInterest) && op.pointOfInterest.length === 3) {
    camera.property('ADBE Transform Group').property('ADBE Anchor Point').setValue(op.pointOfInterest);
  }
  if (_isArray(op.position) && op.position.length === 3) {
    camera.property('ADBE Transform Group').property('ADBE Position').setValue(op.position);
  }
  _applyTiming(camera, op);

  return {
    layer: _layerSummary(camera, { layerType: 'camera', oneNode: op.oneNode === true }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createCamera = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createCameraOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { name?, lightType?: 'parallel'|'spot'|'point'|'ambient',
//       color?[r,g,b], intensity?, position?[x,y,z],
//       startTime?, duration?, compIndex?, compName? }
function _createLightOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var name = (typeof op.name === 'string' && op.name.length) ? op.name : 'Light';
  var lt = String(op.lightType || 'point').toLowerCase();
  var ltMap = {
    parallel: LightType.PARALLEL,
    spot:     LightType.SPOT,
    point:    LightType.POINT,
    ambient:  LightType.AMBIENT
  };
  var ltValue = ltMap[lt];
  if (ltValue === undefined) throw new Error('createLight: lightType must be parallel|spot|point|ambient');

  var light = comp.layers.addLight(name, [comp.width / 2, comp.height / 2]);
  // lightType is a direct attribute on LightLayer — the property-tree path
  // "ADBE Light Options Group → ADBE Light Type" doesn't exist in modern AE.
  light.lightType = ltValue;
  var opts = light.property('ADBE Light Options Group');
  if (opts) {
    if (typeof op.intensity === 'number') opts.property('ADBE Light Intensity').setValue(op.intensity);
    if (_isArray(op.color) && op.color.length === 3) opts.property('ADBE Light Color').setValue(op.color);
  }

  if (_isArray(op.position) && op.position.length === 3) {
    light.property('ADBE Transform Group').property('ADBE Position').setValue(op.position);
  }
  _applyTiming(light, op);

  return {
    layer: _layerSummary(light, { layerType: 'light', lightType: lt }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createLight = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createLightOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.2 Layer management ──────────────────────────────────────────────────────

// Resolve a layer just like _resolveCompAndLayer but with a *required* layer.
function _requireLayer(args) {
  var ctx = _resolveCompAndLayer(args);
  if (!ctx.layer) throw new Error('Layer not specified (pass layerIndex or layerName).');
  return ctx;
}

// Map a string name to a BlendingMode enum value. Covers the common modes
// motion designers actually use; the rare ones can fall through to evalRaw.
function _resolveBlendMode(name) {
  var n = String(name || '').toLowerCase();
  var map = {
    'normal':       BlendingMode.NORMAL,
    'dissolve':     BlendingMode.DISSOLVE,
    'darken':       BlendingMode.DARKEN,
    'multiply':     BlendingMode.MULTIPLY,
    'colorburn':    BlendingMode.COLOR_BURN,
    'linearburn':   BlendingMode.LINEAR_BURN,
    'darkercolor':  BlendingMode.DARKER_COLOR,
    'add':          BlendingMode.ADD,
    'lighten':      BlendingMode.LIGHTEN,
    'screen':       BlendingMode.SCREEN,
    'colordodge':   BlendingMode.COLOR_DODGE,
    'lineardodge':  BlendingMode.LINEAR_DODGE,
    'lightercolor': BlendingMode.LIGHTER_COLOR,
    'overlay':      BlendingMode.OVERLAY,
    'softlight':    BlendingMode.SOFT_LIGHT,
    'hardlight':    BlendingMode.HARD_LIGHT,
    'linearlight':  BlendingMode.LINEAR_LIGHT,
    'vividlight':   BlendingMode.VIVID_LIGHT,
    'pinlight':     BlendingMode.PIN_LIGHT,
    'hardmix':      BlendingMode.HARD_MIX,
    'difference':   BlendingMode.DIFFERENCE,
    'exclusion':    BlendingMode.EXCLUSION,
    'subtract':     BlendingMode.SUBTRACT,
    'divide':       BlendingMode.DIVIDE,
    'hue':          BlendingMode.HUE,
    'saturation':   BlendingMode.SATURATION,
    'color':        BlendingMode.COLOR,
    'luminosity':   BlendingMode.LUMINOSITY
  };
  if (!map.hasOwnProperty(n)) {
    throw new Error('Unknown blendMode: ' + name);
  }
  return map[n];
}

function _resolveTrackMatte(name) {
  var n = String(name || '').toLowerCase();
  if (n === 'none' || n === '')   return TrackMatteType.NO_TRACK_MATTE;
  if (n === 'alpha')              return TrackMatteType.ALPHA;
  if (n === 'alphainverted')      return TrackMatteType.ALPHA_INVERTED;
  if (n === 'luma')               return TrackMatteType.LUMA;
  if (n === 'lumainverted')       return TrackMatteType.LUMA_INVERTED;
  throw new Error('Unknown trackMatte mode: ' + name);
}


// ── 7.3 Keyframes ─────────────────────────────────────────────────────────────

// Ease-array dimension count for setTemporalEaseAtKey. Ground truth is
// keyInTemporalEase(1).length: spatial props (Position, Anchor Point) want 1
// element regardless of 2D/3D (ease is speed along the path), non-spatial want
// 2/3. Callers guarantee numKeys >= 1, so the read is safe.
function _propDimCount(prop) {
  if (prop.numKeys >= 1) {
    try {
      var existing = prop.keyInTemporalEase(1);
      if (existing && existing.length) return existing.length;
    } catch (eRead) {}
  }
  // Fallbacks if no keys yet.
  try {
    if (prop.isSpatial === true) return 1;
    var t = prop.propertyValueType;
    if (t === PropertyValueType.OneD) return 1;
    if (t === PropertyValueType.TwoD) return 2;
    if (t === PropertyValueType.ThreeD) return 3;
    if (t === PropertyValueType.COLOR) return 4;
  } catch (eFb) {}
  return 1;
}

// Default easy-ease: speed 0, influence 33.333% (matches AE's F9 shortcut).
// "Sharp" (no curve on that side): speed 0, influence 0.1.
function _newEase(speed, influence) {
  return new KeyframeEase(speed, influence);
}

// Validate {speed, influence} override object. influence is clamped to AE's
// allowed range 0.1..100 (UI also enforces this); speed can be any number.
function _coerceEaseSpec(spec) {
  if (!spec || typeof spec !== 'object') return null;
  var s = (typeof spec.speed === 'number') ? spec.speed : 0;
  var i = (typeof spec.influence === 'number') ? spec.influence : 33.333;
  if (i < 0.1) i = 0.1;
  if (i > 100) i = 100;
  return { speed: s, influence: i };
}

// type: 'easyEase'|'easyEaseIn'|'easyEaseOut'|'linear'|'hold'.
// customIn/customOut: optional {speed, influence} that override the type
// preset's defaults. Pass them when you want non-F9 curves (e.g. snappy
// overshoot with influence: 80).
function _applyEaseToKey(prop, keyIndex, type, customIn, customOut) {
  var t = String(type || 'easyEase').toLowerCase();
  if (t === 'linear') {
    prop.setInterpolationTypeAtKey(keyIndex,
      KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
    return;
  }
  if (t === 'hold') {
    prop.setInterpolationTypeAtKey(keyIndex,
      KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD);
    return;
  }
  // For ease variants make sure interpolation is bezier first, otherwise
  // setTemporalEaseAtKey is a no-op on linear/hold keys.
  prop.setInterpolationTypeAtKey(keyIndex,
    KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);

  var defIn, defOut;
  if (t === 'easyease')         { defIn = [0, 33.333]; defOut = [0, 33.333]; }
  else if (t === 'easyeasein')  { defIn = [0, 33.333]; defOut = [0, 0.1];   }
  else if (t === 'easyeaseout') { defIn = [0, 0.1];    defOut = [0, 33.333]; }
  else { throw new Error('Unknown easing type: ' + type); }

  var inSpec  = _coerceEaseSpec(customIn)  || { speed: defIn[0],  influence: defIn[1]  };
  var outSpec = _coerceEaseSpec(customOut) || { speed: defOut[0], influence: defOut[1] };
  var inEase  = _newEase(inSpec.speed,  inSpec.influence);
  var outEase = _newEase(outSpec.speed, outSpec.influence);

  var dim = _propDimCount(prop);
  var ins = [], outs = [];
  for (var i = 0; i < dim; i++) { ins.push(inEase); outs.push(outEase); }
  prop.setTemporalEaseAtKey(keyIndex, ins, outs);
}

// op: { layerIndex?|layerName?, compIndex?|compName?, propertyPath, time?,
//       value?, keyIndex?, interpolation?:{type,easeIn?,easeOut?}, applyToAll? }
// Three mutually-exclusive modes:
//   A) value + time — sets a key (with optional interpolation on it).
//   B) interpolation + (time|keyIndex) — eases an existing key.
//   C) applyToAll + interpolation — eases every key (F9-on-all).
function _setKeyframeOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setKeyframe: propertyPath required');
  }
  var ctx = _requireLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);

  var hasValue = (op.value !== undefined);
  var interp   = op.interpolation || null;
  var hasTime  = (typeof op.time === 'number');
  var hasKi    = (typeof op.keyIndex === 'number');

  // Mode C — applyToAll: apply ease to every key on the property.
  if (op.applyToAll) {
    if (!interp) throw new Error('setKeyframe: applyToAll requires interpolation.');
    if (prop.numKeys === 0) throw new Error('Property has no keyframes to ease.');
    var typeAll = String(interp.type || 'easyEase');
    for (var i = 1; i <= prop.numKeys; i++) {
      _applyEaseToKey(prop, i, typeAll, interp.easeIn, interp.easeOut);
    }
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      property: op.propertyPath,
      mode: 'applyToAll',
      appliedToKeys: prop.numKeys,
      type: typeAll
    };
  }

  // Mode A — set value (optionally with interpolation on the new key).
  if (hasValue) {
    if (!hasTime) throw new Error('setKeyframe: time required when setting value.');
    _capabilityCheck(prop, 'value');
    _capabilityCheck(prop, 'time');
    prop.setValueAtTime(op.time, op.value);
    var newKi;
    try { newKi = prop.nearestKeyIndex(op.time); } catch (eN) { newKi = null; }
    var resA = {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      property: op.propertyPath,
      mode: 'setValue',
      time: op.time,
      value: op.value,
      keyIndex: newKi,
      numKeys: prop.numKeys
    };
    if (interp && newKi !== null) {
      _applyEaseToKey(prop, newKi, interp.type || 'easyEase', interp.easeIn, interp.easeOut);
      resA.interpolationType = String(interp.type || 'easyEase');
    }
    return resA;
  }

  // Mode B — interpolation-only on existing keyframe.
  if (interp) {
    if (prop.numKeys === 0) throw new Error('Property has no keyframes to modify.');
    var ki = null;
    if (hasTime) ki = prop.nearestKeyIndex(op.time);
    else if (hasKi) ki = op.keyIndex;
    else throw new Error('setKeyframe: interpolation-only mode requires time or keyIndex.');
    if (ki < 1 || ki > prop.numKeys) {
      throw new Error('setKeyframe: keyIndex ' + ki + ' out of range (1..' + prop.numKeys + ').');
    }
    _applyEaseToKey(prop, ki, interp.type || 'easyEase', interp.easeIn, interp.easeOut);
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      property: op.propertyPath,
      mode: 'interpolationOnly',
      keyIndex: ki,
      type: String(interp.type || 'easyEase')
    };
  }

  throw new Error('setKeyframe: pass either (value + time), or (interpolation + time/keyIndex), or (applyToAll + interpolation).');
}

AEAgent.setKeyframe = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setKeyframeOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.5 Effects ───────────────────────────────────────────────────────────────

function _effectsRoot(layer) {
  var root = layer.property('ADBE Effect Parade');
  if (!root) throw new Error('Layer has no Effect Parade.');
  return root;
}

// Add an effect by identifier. Order matters: matchName first (stable across
// locales/versions), then the generic identifier, then display name.
function _addEffectByAnyIdentifier(layer, ids) {
  var effects = _effectsRoot(layer);
  var attempts = [];
  if (ids.matchName)  attempts.push(ids.matchName);
  if (ids.identifier) attempts.push(ids.identifier);
  if (ids.name)       attempts.push(ids.name);
  for (var i = 0; i < attempts.length; i++) {
    try {
      var e = effects.addProperty(attempts[i]);
      if (e) return { effect: e, resolvedBy: attempts[i] };
    } catch (eAdd) {}
  }
  return null;
}

// Find a property inside an effect by name or matchName (native lookup, then
// linear scan).
function _findPropertyInEffect(effect, key) {
  if (!key) return null;
  try {
    var direct = effect.property(key);
    if (direct) return direct;
  } catch (e) {}
  for (var i = 1; i <= effect.numProperties; i++) {
    var p = effect.property(i);
    if (!p) continue;
    if (p.name === key || p.matchName === key) return p;
  }
  return null;
}

// Apply a {name: value} settings dict to an effect.
function _applyEffectSettings(effect, settings) {
  if (!settings || typeof settings !== 'object') return [];
  var applied = [];
  for (var k in settings) {
    if (!settings.hasOwnProperty(k)) continue;
    var prop = _findPropertyInEffect(effect, k);
    if (!prop) continue; // skip unknown — keeps templates resilient across AE versions
    if (prop.canSetValue === false) continue;
    try { prop.setValue(settings[k]); applied.push(k); } catch (eSet) {}
  }
  return applied;
}

// Find an effect on a layer by index OR name OR matchName.
function _findEffectOnLayer(layer, ref) {
  ref = ref || {};
  var effects = _effectsRoot(layer);
  if (typeof ref.effectIndex === 'number' && ref.effectIndex >= 1 && ref.effectIndex <= effects.numProperties) {
    return effects.property(ref.effectIndex);
  }
  if (typeof ref.effectName === 'string') {
    for (var i = 1; i <= effects.numProperties; i++) {
      var e = effects.property(i);
      if (e && e.name === ref.effectName) return e;
    }
  }
  if (typeof ref.effectMatchName === 'string') {
    for (var j = 1; j <= effects.numProperties; j++) {
      var e2 = effects.property(j);
      if (e2 && e2.matchName === ref.effectMatchName) return e2;
    }
  }
  return null;
}

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       identifier?, matchName?, name?, settings? }
function _applyEffectOne(op) {
  op = op || {};
  if (!op.identifier && !op.matchName && !op.name) {
    throw new Error('applyEffect: pass identifier, matchName, or name (e.g. matchName="ADBE Gaussian Blur 2").');
  }
  var ctx = _requireLayer(op);
  var added = _addEffectByAnyIdentifier(ctx.layer, {
    matchName: op.matchName, identifier: op.identifier, name: op.name
  });
  if (!added) {
    throw new Error('Effect not found by identifier "' + (op.matchName || op.identifier || op.name) + '". ' +
                    'Use ae_list_available_effects to discover the right matchName.');
  }
  var applied = _applyEffectSettings(added.effect, op.settings);
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    effect: {
      index: added.effect.propertyIndex,
      name: added.effect.name,
      matchName: added.effect.matchName,
      resolvedBy: added.resolvedBy
    },
    settingsApplied: applied
  };
}

AEAgent.applyEffect = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_applyEffectOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       effectIndex?|effectName?|effectMatchName?,
//       propertyName, value, mode?: 'replace'|'atTime'|'auto' }
// propertyName can be either a leaf like "Blurriness" or "Color", or a
// dotted path INSIDE the effect like "Compositing Options.Effect Opacity".
function _setEffectPropertyOne(op) {
  op = op || {};
  if (typeof op.propertyName !== 'string' || !op.propertyName.length) {
    throw new Error('setEffectProperty: propertyName required');
  }
  if (op.value === undefined) throw new Error('setEffectProperty: value required');
  // Catch layer-property paths ("Transform.Scale") the model sometimes sends
  // here by mistake, and redirect with a useful error.
  var _layerPathFirst = String(op.propertyName).split('.')[0];
  var _layerPathHeads = ['Transform', 'Position', 'Scale', 'Rotation', 'Anchor Point',
                         'Opacity', 'Skew', 'Skew Axis', 'Orientation',
                         'X Position', 'Y Position', 'Z Position',
                         'X Rotation', 'Y Rotation', 'Z Rotation'];
  for (var _lpi = 0; _lpi < _layerPathHeads.length; _lpi++) {
    if (_layerPathFirst === _layerPathHeads[_lpi]) {
      throw new Error('setEffectProperty: "' + op.propertyName + '" is a layer property path, not an effect property. ' +
                      'Use ae_set_property for layer transforms. For an effect property, pass its name as it appears ' +
                      'inside the effect (e.g. "Distance" for Drop Shadow, "Blurriness" for Gaussian Blur).');
    }
  }
  var ctx = _requireLayer(op);
  var effect = _findEffectOnLayer(ctx.layer, op);
  if (!effect) throw new Error('Effect not found by index/name/matchName.');

  var prop = effect;
  var parts = op.propertyName.split('.');
  for (var i = 0; i < parts.length; i++) {
    var found = _findPropertyInEffect(prop, parts[i]);
    if (!found) {
      throw new Error('Property not found inside effect "' + effect.name + '": ' +
                      parts.slice(0, i + 1).join('.'));
    }
    prop = found;
  }
  _capabilityCheck(prop, 'value');
  var oldValue;
  try { oldValue = prop.value; } catch (eOld) { oldValue = null; }
  _setPropertyValue(prop, op.value, ctx.comp, op.mode);
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    effect: { name: effect.name, matchName: effect.matchName, index: effect.propertyIndex },
    property: op.propertyName,
    oldValue: oldValue, newValue: op.value
  };
}

AEAgent.setEffectProperty = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setEffectPropertyOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// args: { query?: string (substring match against name/matchName/category),
//         maxResults?: int (default 100) }
// Empty query is cheap: returns a count + hint, never the full catalog.
AEAgent.listAvailableEffects = function (args) {
  args = args || {};
  if (!app.effects) throw new Error('app.effects API not available in this AE.');
  var collection = app.effects;
  var n = 0;
  try { n = collection.length; } catch (eLen) { n = 0; }
  var q = String(args.query || '').toLowerCase();
  if (q.length === 0) {
    return _okStr(_stringify({
      total: n,
      hint: 'Pass a keyword in `query` to search installed effects by name/matchName/category, e.g. "blur", "shadow", "glow". An empty query returns no list.'
    }));
  }
  var max = (typeof args.maxResults === 'number') ? args.maxResults : 100;
  var out = [];
  for (var i = 0; i < n && out.length < max; i++) {
    try {
      var e = collection[i];
      var name = '', matchName = '', category = '';
      try { name = e.displayName || ''; } catch (e1) {}
      try { matchName = e.matchName || ''; } catch (e2) {}
      try { category = e.category || ''; } catch (e3) {}
      var hay = (name + ' ' + matchName + ' ' + category).toLowerCase();
      if (hay.indexOf(q) === -1) continue;
      out.push({ name: name, matchName: matchName, category: category });
    } catch (eIt) {}
  }
  return _okStr(_stringify({
    total: n, returned: out.length, query: args.query || '', effects: out
  }));
};

// ── 7.8 Masks ─────────────────────────────────────────────────────────────────

// Find a mask on a layer by 1-based index OR by name. Throws on not found.
function _findMask(layer, ref) {
  ref = ref || {};
  var masks = layer.property('ADBE Mask Parade');
  if (!masks) throw new Error('Layer has no masks (or does not support masks).');
  if (typeof ref.maskIndex === 'number' && ref.maskIndex >= 1 && ref.maskIndex <= masks.numProperties) {
    return masks.property(ref.maskIndex);
  }
  if (typeof ref.maskName === 'string') {
    for (var i = 1; i <= masks.numProperties; i++) {
      var m = masks.property(i);
      if (m && m.name === ref.maskName) return m;
    }
  }
  throw new Error('Mask not found by maskIndex/maskName.');
}

function _resolveMaskMode(name) {
  var n = String(name || '').toLowerCase();
  if (n === 'none')        return MaskMode.NONE;
  if (n === 'add')         return MaskMode.ADD;
  if (n === 'subtract')    return MaskMode.SUBTRACT;
  if (n === 'intersect')   return MaskMode.INTERSECT;
  if (n === 'lighten')     return MaskMode.LIGHTEN;
  if (n === 'darken')      return MaskMode.DARKEN;
  if (n === 'difference')  return MaskMode.DIFFERENCE;
  throw new Error('Unknown mask mode: ' + name);
}

// args: { layerIndex?|layerName?, compIndex?|compName?,
//         name?, vertices (required), inTangents?, outTangents?, closed?,
//         mode?, inverted?, feather?[x,y], opacity?, expansion? }
// Creates a new mask, sets its path, and applies any initial properties.
function _createMaskOne(op) {
  op = op || {};
  if (!_isArray(op.vertices) || op.vertices.length < 2) {
    throw new Error('createMask: vertices array (at least 2 points) required.');
  }
  var ctx = _requireLayer(op);
  var masks = ctx.layer.property('ADBE Mask Parade');
  if (!masks) throw new Error('Layer does not support masks.');
  var mask = masks.addProperty('ADBE Mask Atom');
  if (typeof op.name === 'string' && op.name.length) mask.name = op.name;

  var n = op.vertices.length;
  var inT  = (_isArray(op.inTangents)  && op.inTangents.length  === n) ? op.inTangents  : null;
  var outT = (_isArray(op.outTangents) && op.outTangents.length === n) ? op.outTangents : null;
  if (!inT)  { inT = []; for (var a = 0; a < n; a++) inT.push([0, 0]); }
  if (!outT) { outT = []; for (var b = 0; b < n; b++) outT.push([0, 0]); }
  var closed = (op.closed !== false);

  var shape = new Shape();
  shape.vertices    = op.vertices;
  shape.inTangents  = inT;
  shape.outTangents = outT;
  shape.closed      = closed;
  mask.property('ADBE Mask Shape').setValue(shape);

  if (typeof op.mode      === 'string')  mask.maskMode = _resolveMaskMode(op.mode);
  if (typeof op.inverted  === 'boolean') mask.inverted = op.inverted;
  if (_isArray(op.feather) && op.feather.length === 2) mask.property('ADBE Mask Feather').setValue(op.feather);
  if (typeof op.opacity   === 'number')  mask.property('ADBE Mask Opacity').setValue(op.opacity);
  if (typeof op.expansion === 'number')  mask.property('ADBE Mask Offset').setValue(op.expansion);

  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mask: {
      index: mask.propertyIndex, name: mask.name,
      vertexCount: n, closed: closed
    }
  };
}

AEAgent.createMask = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createMaskOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       maskIndex?|maskName?,
//       vertices: [[x,y], …] (required),
//       inTangents?  [[x,y], …] (default zeros),
//       outTangents? [[x,y], …] (default zeros),
//       closed?: bool (default true),
//       time?: number — when set, sets a keyframe at that time instead of static value }
function _modifyMaskPathOne(op) {
  op = op || {};
  if (!_isArray(op.vertices) || op.vertices.length < 2) {
    throw new Error('modifyMaskPath: vertices array (at least 2 points) required.');
  }
  var ctx = _requireLayer(op);
  var mask = _findMask(ctx.layer, op);
  var pathProp = mask.property('ADBE Mask Shape');
  if (!pathProp) throw new Error('Mask has no path property.');

  var n = op.vertices.length;
  var inT  = (_isArray(op.inTangents)  && op.inTangents.length  === n) ? op.inTangents  : null;
  var outT = (_isArray(op.outTangents) && op.outTangents.length === n) ? op.outTangents : null;
  if (!inT)  { inT = []; for (var a = 0; a < n; a++) inT.push([0, 0]); }
  if (!outT) { outT = []; for (var b = 0; b < n; b++) outT.push([0, 0]); }
  var closed = (op.closed !== false);

  var shape = new Shape();
  shape.vertices    = op.vertices;
  shape.inTangents  = inT;
  shape.outTangents = outT;
  shape.closed      = closed;

  if (typeof op.time === 'number') {
    pathProp.setValueAtTime(op.time, shape);
  } else {
    pathProp.setValue(shape);
  }

  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mask:  { index: mask.propertyIndex, name: mask.name },
    vertexCount: n, closed: closed,
    keyframedAt: (typeof op.time === 'number') ? op.time : null
  };
}

AEAgent.modifyMaskPath = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_modifyMaskPathOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       maskIndex?|maskName?,
//       mode?, inverted?, feather?[x,y], opacity? (0..100), expansion? }
// Only the keys passed are applied.
function _setMaskPropertiesOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var mask = _findMask(ctx.layer, op);
  var changed = {};
  if (typeof op.mode === 'string') {
    mask.maskMode = _resolveMaskMode(op.mode);
    changed.mode = op.mode.toLowerCase();
  }
  if (typeof op.inverted === 'boolean') {
    mask.inverted = op.inverted;
    changed.inverted = mask.inverted;
  }
  if (_isArray(op.feather) && op.feather.length === 2) {
    mask.property('ADBE Mask Feather').setValue(op.feather);
    changed.feather = op.feather;
  }
  if (typeof op.opacity === 'number') {
    mask.property('ADBE Mask Opacity').setValue(op.opacity);
    changed.opacity = op.opacity;
  }
  if (typeof op.expansion === 'number') {
    mask.property('ADBE Mask Offset').setValue(op.expansion);
    changed.expansion = op.expansion;
  }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mask:  { index: mask.propertyIndex, name: mask.name },
    changed: changed
  };
}

AEAgent.setMaskProperties = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setMaskPropertiesOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       propertyPath (required) — dotted path to the Path leaf inside Contents,
//         e.g. "Contents.Shape 1.Path 1.Path" or "Contents.1.Contents.1.Path"
//         (Path-typed property under "ADBE Vector Shape - Group"),
//       vertices: [[x,y], ...] (required, at least 2 points),
//       inTangents?  [[x,y], ...] (default zeros),
//       outTangents? [[x,y], ...] (default zeros),
//       closed?: bool (default true),
//       time?: number — when set, creates a keyframe at that time instead of static value }
function _setShapePathOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setShapePath: propertyPath required');
  }
  if (!_isArray(op.vertices) || op.vertices.length < 2) {
    throw new Error('setShapePath: vertices array (at least 2 points) required');
  }
  var ctx = _requireLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  if (!prop) throw new Error('setShapePath: property not found: ' + op.propertyPath);

  var n = op.vertices.length;
  var inT  = (_isArray(op.inTangents)  && op.inTangents.length  === n) ? op.inTangents  : null;
  var outT = (_isArray(op.outTangents) && op.outTangents.length === n) ? op.outTangents : null;
  if (!inT)  { inT = []; for (var a = 0; a < n; a++) inT.push([0, 0]); }
  if (!outT) { outT = []; for (var b = 0; b < n; b++) outT.push([0, 0]); }
  var closed = (op.closed !== false);

  var shape = new Shape();
  shape.vertices    = op.vertices;
  shape.inTangents  = inT;
  shape.outTangents = outT;
  shape.closed      = closed;

  if (typeof op.time === 'number') {
    prop.setValueAtTime(op.time, shape);
  } else {
    prop.setValue(shape);
  }

  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    vertexCount: n, closed: closed,
    keyframedAt: (typeof op.time === 'number') ? op.time : null
  };
}

AEAgent.setShapePath = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setShapePathOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Read-only — args: { layerIndex?|layerName?, compIndex?|compName?,
//                     maskIndex?|maskName? }
AEAgent.getMaskInfo = function (args) {
  args = args || {};
  var ctx = _requireLayer(args);
  if (typeof args.maskIndex !== 'number' && typeof args.maskName !== 'string') {
    // No specific mask — list them all.
    var masks = ctx.layer.property('ADBE Mask Parade');
    if (!masks) {
      return _okStr(_stringify({
        layer: { index: ctx.layer.index, name: ctx.layer.name },
        masks: []
      }));
    }
    var list = [];
    for (var i = 1; i <= masks.numProperties; i++) {
      var m = masks.property(i);
      list.push({ index: i, name: m.name, inverted: m.inverted });
    }
    return _okStr(_stringify({
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      maskCount: masks.numProperties, masks: list
    }));
  }
  var mask = _findMask(ctx.layer, args);
  var pathProp = mask.property('ADBE Mask Shape');
  var shape = null;
  try { shape = pathProp.value; } catch (eS) {}
  var modeRev = ['none','add','subtract','intersect','lighten','darken','difference'];
  var modeIdx = 0;
  try {
    if (mask.maskMode === MaskMode.NONE)        modeIdx = 0;
    else if (mask.maskMode === MaskMode.ADD)         modeIdx = 1;
    else if (mask.maskMode === MaskMode.SUBTRACT)    modeIdx = 2;
    else if (mask.maskMode === MaskMode.INTERSECT)   modeIdx = 3;
    else if (mask.maskMode === MaskMode.LIGHTEN)     modeIdx = 4;
    else if (mask.maskMode === MaskMode.DARKEN)      modeIdx = 5;
    else if (mask.maskMode === MaskMode.DIFFERENCE)  modeIdx = 6;
  } catch (eM) {}
  var feather = null;
  try { feather = mask.property('ADBE Mask Feather').value; } catch (eF) {}
  var opacity = null;
  try { opacity = mask.property('ADBE Mask Opacity').value; } catch (eO) {}
  var expansion = null;
  try { expansion = mask.property('ADBE Mask Offset').value; } catch (eE) {}
  var maskObj = {
    index: mask.propertyIndex, name: mask.name,
    mode: modeRev[modeIdx], inverted: mask.inverted,
    pathHasKeyframes: pathProp.numKeys > 0,
    shape: shape ? {
      vertices:    shape.vertices,
      inTangents:  shape.inTangents,
      outTangents: shape.outTangents,
      closed:      shape.closed
    } : null
  };
  // Only emit feather/opacity/expansion when the read actually succeeded (null = access failed).
  if (feather   !== null) maskObj.feather   = feather;
  if (opacity   !== null) maskObj.opacity   = opacity;
  if (expansion !== null) maskObj.expansion = expansion;
  return _okStr(_stringify({
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mask: maskObj
  }));
};

// ── 7.9 Text Animator ─────────────────────────────────────────────────────────

// args: { layerIndex?|layerName?, compIndex?|compName?,
//         propertyType: 'position'|'scale'|'rotation'|'opacity'|'color'|
//                       'stroke-color'|'stroke-width'|'tracking'|'blur',
//         value?:  property-typed value (e.g. [0,-50,0] for position),
//         animatorName?,
//         selectorStart?, selectorEnd?, selectorOffset? (percent 0..100) }
function _addTextAnimatorOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var layer = ctx.layer;
  if (!(layer instanceof TextLayer)) {
    throw new Error('addTextAnimator: target layer must be a text layer.');
  }
  var t = String(op.propertyType || '').toLowerCase();
  var matchMap = {
    'position':     'ADBE Text Position 3D',
    'scale':        'ADBE Text Scale 3D',
    'rotation':     'ADBE Text Rotation',
    'opacity':      'ADBE Text Opacity',
    'color':        'ADBE Text Fill Color',
    'stroke-color': 'ADBE Text Stroke Color',
    'stroke-width': 'ADBE Text Stroke Width',
    'tracking':     'ADBE Text Tracking Amount',
    'blur':         'ADBE Text Blur'
  };
  if (!matchMap.hasOwnProperty(t)) {
    throw new Error('addTextAnimator: propertyType must be one of position|scale|rotation|opacity|color|stroke-color|stroke-width|tracking|blur');
  }

  var animators = layer.property('ADBE Text Properties').property('ADBE Text Animators');
  var animator = animators.addProperty('ADBE Text Animator');
  if (typeof op.animatorName === 'string' && op.animatorName.length) {
    animator.name = op.animatorName;
  }

  var anProps = animator.property('ADBE Text Animator Properties');
  var prop = anProps.addProperty(matchMap[t]);
  if (op.value !== undefined) {
    try { prop.setValue(op.value); } catch (eVal) {}
  }

  var selectors = animator.property('ADBE Text Selectors');
  if (selectors && selectors.numProperties === 0) {
    try { selectors.addProperty('ADBE Text Selector'); } catch (eAdd) {}
  }
  var offsetKeysAdded = 0;
  var selectorChildren = [];
  var animatorChildren = [];
  try {
    for (var dc1 = 1; dc1 <= animator.numProperties; dc1++) {
      var ach = animator.property(dc1);
      animatorChildren.push({ index: dc1, name: ach.name, matchName: ach.matchName });
    }
  } catch (eDc1) {}
  try {
    for (var dc2 = 1; dc2 <= selectors.numProperties; dc2++) {
      var sch = selectors.property(dc2);
      selectorChildren.push({ index: dc2, name: sch.name, matchName: sch.matchName });
    }
  } catch (eDc2) {}
  if (selectors && selectors.numProperties >= 1) {
    var sel = selectors.property(1);
    try {
      if (typeof op.selectorStart  === 'number') sel.property('ADBE Text Percent Start').setValue(op.selectorStart);
      if (typeof op.selectorEnd    === 'number') sel.property('ADBE Text Percent End').setValue(op.selectorEnd);
      if (typeof op.selectorOffset === 'number') sel.property('ADBE Text Percent Offset').setValue(op.selectorOffset);
      if (_isArray(op.offsetKeyframes) && op.offsetKeyframes.length > 0) {
        var offsetProp = sel.property('ADBE Text Percent Offset');
        for (var ok = 0; ok < op.offsetKeyframes.length; ok++) {
          var kf = op.offsetKeyframes[ok];
          if (typeof kf.time === 'number' && typeof kf.value === 'number') {
            offsetProp.setValueAtTime(kf.time, kf.value);
            offsetKeysAdded++;
          }
        }
      }
    } catch (eSel) {}
  }

  return {
    layer: { index: layer.index, name: layer.name },
    animator: { index: animator.propertyIndex, name: animator.name },
    property: { type: t, matchName: matchMap[t] },
    offsetKeyframesAdded: offsetKeysAdded,
    structure: {
      animatorChildren: animatorChildren,
      selectorChildren: selectorChildren
    }
  };
}

AEAgent.addTextAnimator = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_addTextAnimatorOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.10 Time Remap ───────────────────────────────────────────────────────────

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       keyframes: [{time, value, interpolation?}, …],
//       replaceExisting?: bool (default false) }
// Auto-enables timeRemapEnabled if not yet enabled — saves a tool call.
// Per-keyframe `interpolation` applies ease right after setValueAtTime — saves
// a second turn for smooth slow-motion/freeze-ramp animations.
function _animateTimeRemapOne(op) {
  op = op || {};
  if (!_isArray(op.keyframes) || op.keyframes.length === 0) {
    throw new Error('animateTimeRemap: keyframes array required (non-empty).');
  }
  var ctx = _requireLayer(op);
  var layer = ctx.layer;
  if (!(layer instanceof AVLayer)) {
    throw new Error('animateTimeRemap: target must be an AV layer.');
  }
  if (!layer.timeRemapEnabled) layer.timeRemapEnabled = true;
  var prop = layer.property('ADBE Time Remapping');
  if (!prop) throw new Error('Time Remap property not accessible.');

  if (op.replaceExisting === true) {
    while (prop.numKeys > 0) prop.removeKey(1);
  }
  var added = [], skipped = [];
  for (var i = 0; i < op.keyframes.length; i++) {
    var k = op.keyframes[i];
    if (typeof k.time !== 'number' || typeof k.value !== 'number') {
      skipped.push({ index: i, reason: 'time and value (numbers) required' });
      continue;
    }
    prop.setValueAtTime(k.time, k.value);
    var entry = { time: k.time, value: k.value };
    if (k.interpolation) {
      var ki;
      try { ki = prop.nearestKeyIndex(k.time); } catch (eN) { ki = null; }
      if (ki !== null && ki >= 1 && ki <= prop.numKeys) {
        _applyEaseToKey(prop, ki,
          k.interpolation.type || 'easyEase',
          k.interpolation.easeIn, k.interpolation.easeOut);
        entry.interpolationType = String(k.interpolation.type || 'easyEase');
      }
    }
    added.push(entry);
  }
  return {
    layer: { index: layer.index, name: layer.name },
    addedCount: added.length, skippedCount: skipped.length,
    added: added, skipped: skipped,
    totalKeys: prop.numKeys
  };
}

AEAgent.animateTimeRemap = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_animateTimeRemapOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.11 Read-only introspection (layer/comp deep snapshot) ──────────────────

function _layerKindStr(L) {
  try {
    if (L instanceof TextLayer)   return 'text';
    if (L instanceof ShapeLayer)  return 'shape';
    if (L instanceof CameraLayer) return 'camera';
    if (L instanceof LightLayer)  return 'light';
    if (L instanceof AVLayer)     return (L.nullLayer ? 'null' : 'av');
  } catch (e) {}
  return 'unknown';
}

function _interpName(t) {
  try {
    if (t === KeyframeInterpolationType.LINEAR) return 'linear';
    if (t === KeyframeInterpolationType.BEZIER) return 'bezier';
    if (t === KeyframeInterpolationType.HOLD)   return 'hold';
  } catch (e) {}
  return 'unknown';
}

function _easeArr(arr) {
  if (!arr) return [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var e = arr[i];
    if (!e) continue;
    out.push({ speed: _safeProp(e, 'speed', 0), influence: _safeProp(e, 'influence', 0) });
  }
  return out;
}

function _collectKeyframes(prop) {
  var n = 0;
  try { n = prop.numKeys; } catch (eN) { return []; }
  var out = [];
  for (var i = 1; i <= n; i++) {
    var k = { keyIndex: i };
    try { k.time  = prop.keyTime(i);  } catch (eT) {}
    try { k.value = prop.keyValue(i); } catch (eV) {}
    try { k.interpIn  = _interpName(prop.keyInInterpolationType(i));  } catch (eI) {}
    try { k.interpOut = _interpName(prop.keyOutInterpolationType(i)); } catch (eO) {}
    // Ease curves carry meaning only on bezier sides; linear/hold sides omit them.
    if (k.interpIn  === 'bezier') { try { k.easeIn  = _easeArr(prop.keyInTemporalEase(i));  } catch (eEi) {} }
    if (k.interpOut === 'bezier') { try { k.easeOut = _easeArr(prop.keyOutTemporalEase(i)); } catch (eEo) {} }
    out.push(k);
  }
  return out;
}

// Recursive serializer for property groups (Transform / Effect Parade /
// Mask Parade / Text Animators / Audio Group / Time Remap leaf).
// opts: { keyframes: bool, expressions: bool }.
function _serializeNode(prop, opts, depth, maxDepth) {
  var node = {
    matchName: _safeProp(prop, 'matchName', '?'),
    name:      _safeProp(prop, 'name', '?')
  };
  var isLeaf = false;
  try { isLeaf = (prop.propertyType === PropertyType.PROPERTY); } catch (eK) {}
  if (isLeaf) {
    node.numKeys = _safeProp(prop, 'numKeys', 0);
    var hasExpr = false;
    try { hasExpr = !!(prop.expression && prop.expression.length); } catch (eHe) {}
    // With an expression, prop.value is the EVALUATED result; for fidelity we
    // need the pre-expression base value (valueAtTime(0, true)).
    if (hasExpr) {
      try { node.value = prop.valueAtTime(0, true); } catch (eVx) {
        try { node.value = prop.value; } catch (eV2) {}
      }
    } else {
      try { node.value = prop.value; } catch (eV) {}
    }
    if (opts.expressions && hasExpr) {
      try {
        node.expression = prop.expression;
        node.expressionEnabled = _safeProp(prop, 'expressionEnabled', null);
      } catch (eE) {}
    }
    if (opts.keyframes && node.numKeys > 0) {
      node.keyframes = _collectKeyframes(prop);
    }
  } else {
    var n = 0;
    try { n = prop.numProperties; } catch (eN) { n = 0; }
    if (depth < maxDepth) {
      node.children = [];
      for (var i = 1; i <= n; i++) {
        try { node.children.push(_serializeNode(prop.property(i), opts, depth + 1, maxDepth)); }
        catch (eIt) {}
      }
    } else {
      node.childCount = n;
    }
  }
  return node;
}

// args: { layerIndex|layerName, compIndex?|compName?, include?: {
//   transform, keyframes, expressions, effects, masks, text, timeRemap, audio
// } }
// Without `include` returns base info only; flags pull the requested sections.
AEAgent.getLayerInfo = function (args) {
  args = args || {};
  var ctx = _requireLayer(args);
  var L = ctx.layer;
  var inc = (args.include && typeof args.include === 'object') ? args.include : {};
  var opts = { keyframes: inc.keyframes === true, expressions: inc.expressions === true };

  var info = {
    index:        L.index,
    name:         _safeProp(L, 'name', '?'),
    id:           _safeProp(L, 'id', null),
    kind:         _layerKindStr(L),
    matchName:    _safeProp(L, 'matchName', '?'),
    enabled:      _safeProp(L, 'enabled', false),
    inPoint:      _safeProp(L, 'inPoint', 0),
    outPoint:     _safeProp(L, 'outPoint', 0),
    startTime:    _safeProp(L, 'startTime', 0),
    stretch:      _safeProp(L, 'stretch', 100),
    solo:         _safeProp(L, 'solo', false),
    shy:          _safeProp(L, 'shy', false),
    locked:       _safeProp(L, 'locked', false),
    parentIndex:  null,
    comp: { id: _safeProp(ctx.comp, 'id', null), name: _safeProp(ctx.comp, 'name', '?') }
  };
  // Type-gated flags: 3D toggle is meaningless (and throws) for cameras/lights;
  // Time Remap exists only for footage/precomp (AV) layers.
  if (info.kind !== 'camera' && info.kind !== 'light') {
    info.threeDLayer = _safeProp(L, 'threeDLayer', false);
  }
  if (info.kind === 'av') {
    info.timeRemapEnabled = _safeProp(L, 'timeRemapEnabled', false);
  }
  try { var par = L.parent; if (par) info.parentIndex = par.index; } catch (eP) {}
  try {
    if (L instanceof AVLayer) {
      var src = L.source;
      if (src instanceof CompItem) {
        info.isPrecomp = true;
        info.sourceCompId = _safeProp(src, 'id', null);
        info.sourceCompName = _safeProp(src, 'name', null);
      } else if (src) {
        info.sourceName = _safeProp(src, 'name', null);
      }
    }
  } catch (eS) {}

  if (inc.transform === true) {
    try {
      var tg = L.property('ADBE Transform Group');
      if (tg) info.transform = _serializeNode(tg, opts, 0, 2);
    } catch (eTr) { info.transformError = String(eTr && eTr.message || eTr); }
  }
  if (inc.effects === true) {
    try {
      var ep = L.property('ADBE Effect Parade');
      if (ep && ep.numProperties > 0) info.effects = _serializeNode(ep, opts, 0, 4);
    } catch (eEf) {}
  }
  if (inc.masks === true) {
    try {
      var mg = L.property('ADBE Mask Parade');
      if (mg && mg.numProperties > 0) info.masks = _serializeNode(mg, opts, 0, 3);
    } catch (eMk) {}
  }
  if (inc.text === true && (L instanceof TextLayer)) {
    var t = {};
    try {
      var tp = L.property('ADBE Text Properties');
      try {
        var docProp = tp.property('ADBE Text Document');
        var doc = docProp.value;
        t.sourceText = {
          text:      _safeProp(doc, 'text', ''),
          fontSize:  _safeProp(doc, 'fontSize', 0),
          font:      _safeProp(doc, 'font', '')
        };
        try { t.sourceText.fillColor = doc.fillColor; } catch (eFc) {}
        if (opts.keyframes) {
          var nKeys = _safeProp(docProp, 'numKeys', 0);
          if (nKeys > 0) t.sourceText.keyframes = _collectKeyframes(docProp);
        }
      } catch (eDoc) {}
      try {
        var ans = tp.property('ADBE Text Animators');
        if (ans && ans.numProperties > 0) t.animators = _serializeNode(ans, opts, 0, 5);
      } catch (eA) {}
    } catch (eT) {}
    info.text = t;
  }
  if (inc.timeRemap === true && info.timeRemapEnabled) {
    try {
      var trProp = L.property('ADBE Time Remapping');
      if (trProp) info.timeRemap = _serializeNode(trProp, opts, 0, 0);
    } catch (eTR) {}
  }
  if (inc.audio === true) {
    try {
      var ag = L.property('ADBE Audio Group');
      if (ag) info.audio = _serializeNode(ag, opts, 0, 2);
    } catch (eAu) {}
  }
  return _okStr(_stringify(info));
};

// Returns the active comp plus its timeline-selected layers. Call FIRST when
// the user says "this layer", "these layers", "выделенный", "selected".
AEAgent.getSelection = function () {
  var ctx;
  try { ctx = _resolveCompAndLayer({}); }
  catch (e) { return _okStr(_stringify({ comp: null, selectedLayers: [], note: String(e.message || e) })); }
  var comp = ctx.comp;
  var sel = [];
  try {
    var sl = comp.selectedLayers;
    for (var i = 0; i < sl.length; i++) {
      var L = sl[i];
      sel.push({ index: L.index, name: _safeProp(L, 'name', '?'), kind: _layerKindStr(L) });
    }
  } catch (eSl) {}
  return _okStr(_stringify({
    comp: { id: _safeProp(comp, 'id', null), name: _safeProp(comp, 'name', '?') },
    selectedLayers: sel
  }));
};

function _projectItemKindStr(item) {
  if (!item) return 'unknown';
  if (item instanceof CompItem) return 'composition';
  if (item instanceof FolderItem) return 'folder';
  if (item instanceof FootageItem) return 'footage';
  return 'item';
}

// All CompItems as {itemIndex, name, numLayers}. Used by getCompInfo's
// soft-fail recovery path.
function _availableCompositionsList() {
  var p = app.project;
  var list = [];
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      if (it && it instanceof CompItem) {
        list.push({
          itemIndex: i,
          name:      _safeProp(it, 'name', '?'),
          numLayers: _safeProp(it, 'numLayers', 0)
        });
      }
    } catch (eC) {}
  }
  return list;
}

// One lean layer entry (matches the legacy flat-list shape).
function _compLayerEntry(L, i) {
  var ld = {
    index:    i,
    name:     _safeProp(L, 'name', '?'),
    kind:     _layerKindStr(L),
    enabled:  _safeProp(L, 'enabled', false),
    inPoint:  _safeProp(L, 'inPoint', 0),
    outPoint: _safeProp(L, 'outPoint', 0)
  };
  try { var par = L.parent; if (par) ld.parentIndex = par.index; } catch (ePp) {}
  try {
    if (L instanceof AVLayer) {
      var src = L.source;
      if (src instanceof CompItem) {
        ld.isPrecomp = true;
        ld.sourceCompId = _safeProp(src, 'id', null);
        ld.sourceCompName = _safeProp(src, 'name', null);
      } else if (src) {
        ld.sourceName = _safeProp(src, 'name', null);
      }
    }
  } catch (eSrc) {}
  return ld;
}

// Flat layer list for a comp; precompDepth>0 nests precomp layers that many
// levels deep under a `sourceLayers` key (distinct from the top-level `layers`,
// so a nested layer's index can't be mistaken for the parent comp's index).
function _collectCompLayers(c, precompDepth) {
  var layers = [];
  for (var i = 1; i <= c.numLayers; i++) {
    try {
      var L = c.layer(i);
      var ld = _compLayerEntry(L, i);
      if (precompDepth > 0 && ld.isPrecomp) {
        try {
          var srcComp = L.source;
          if (srcComp instanceof CompItem) ld.sourceLayers = _collectCompLayers(srcComp, precompDepth - 1);
        } catch (eDeep) {}
      }
      layers.push(ld);
    } catch (eLayer) {
      layers.push({ index: i, error: String(eLayer && eLayer.message || eLayer) });
    }
  }
  return layers;
}

// args: { compIndex?|compName?, include?: { layers, precompDepth } }
// Default returns comp metadata + numLayers; include.layers adds the flat layer
// list, include.precompDepth expands precomp layers in the same call.
// Soft-fail on a bad compIndex: returns SUCCESS with `resolved:false` plus the
// list of real comps, so the model can retry without a red error to the user.
AEAgent.getCompInfo = function (args) {
  args = args || {};
  if (typeof args.compIndex === 'number' && args.compIndex >= 1) {
    var probe = null;
    try { probe = app.project.item(args.compIndex); } catch (eProbe) { probe = null; }
    if (!probe || !(probe instanceof CompItem)) {
      var kind = probe ? _projectItemKindStr(probe) : 'missing';
      var pname = probe ? _safeProp(probe, 'name', '?') : '';
      return _okStr(_stringify({
        resolved: false,
        reason: 'Item at index ' + args.compIndex + ' is ' + kind +
                (pname ? (' "' + pname + '"') : '') +
                ', not a composition. Pick an itemIndex from `available_compositions` and call again, or use compName.',
        available_compositions: _availableCompositionsList()
      }));
    }
  }
  var ctx = _resolveCompAndLayer({ compIndex: args.compIndex, compName: args.compName });
  var c = ctx.comp;
  var inc = (args.include && typeof args.include === 'object') ? args.include : {};
  var result = {
    id:               _safeProp(c, 'id', null),
    name:             _safeProp(c, 'name', '?'),
    width:            c.width,
    height:           c.height,
    pixelAspect:      _safeProp(c, 'pixelAspect', 1),
    frameRate:        c.frameRate,
    duration:         c.duration,
    workAreaStart:    _safeProp(c, 'workAreaStart', 0),
    workAreaDuration: _safeProp(c, 'workAreaDuration', 0),
    bgColor:          _safeProp(c, 'bgColor', null),
    numLayers:        c.numLayers
  };
  var depth = (typeof inc.precompDepth === 'number' && inc.precompDepth > 0) ? inc.precompDepth : 0;
  if (inc.layers === true || depth > 0) {
    result.layers = _collectCompLayers(c, depth);
  }
  return _okStr(_stringify(result));
};

// Full structural tree of a property (matchName, name, kind, numKeys,
// optionally value). Ground truth when building paths.
function _dumpPropTree(prop, depth, maxDepth, includeValues, includePermissions) {
  var node = {
    name:      _safeProp(prop, 'name', '?'),
    matchName: _safeProp(prop, 'matchName', '?')
  };
  var kind = 'unknown';
  try {
    if      (prop.propertyType === PropertyType.PROPERTY)      kind = 'property';
    else if (prop.propertyType === PropertyType.NAMED_GROUP)   kind = 'namedGroup';
    else if (prop.propertyType === PropertyType.INDEXED_GROUP) kind = 'indexedGroup';
  } catch (eK) {}
  node.kind = kind;
  if (kind === 'property') {
    node.numKeys = _safeProp(prop, 'numKeys', 0);
    if (includePermissions) {
      node.canSetValue = _safeProp(prop, 'canSetValue', false);
      node.canSetExpression = _safeProp(prop, 'canSetExpression', false);
    }
    if (includeValues) {
      try { node.value = prop.value; } catch (eV) {}
    }
  } else {
    var n = 0;
    try { n = prop.numProperties; } catch (eN) { n = 0; }
    node.childCount = n;
    if (depth < maxDepth) {
      node.children = [];
      for (var i = 1; i <= n; i++) {
        try {
          node.children.push(_dumpPropTree(prop.property(i), depth + 1, maxDepth, includeValues, includePermissions));
        } catch (eIt) {}
      }
    }
  }
  return node;
}

// Vision — render comp frames via comp.saveFrameToPng. This API is ASYNC since
// AE CS6: it returns a File-like handle with an `_isReady` flag and the file is
// 0 bytes until a background thread fills it. Callers MUST wait for `_isReady`
// (or file.length > 0) before reading, else they get a 0-byte file.
// Does NOT touch the Render Queue or change the user's active comp.

// scaleFactor (0..1) → AE resolutionFactor [N,N]. AE takes only integers
// (25% → [4,4], 50% → [2,2], 100% → [1,1]); odd values round to nearest.
function _qualityToDivisor(scaleFactor) {
  if (typeof scaleFactor !== 'number' || scaleFactor <= 0 || scaleFactor > 1) return 1;
  var d = Math.round(1 / scaleFactor);
  if (d < 1) d = 1;
  if (d > 8) d = 8;
  return d;
}

// Block until AE has written the PNG to disk. Prefer `pngHandle._isReady`,
// fall back to polling file.length > 0 (handle may not expose _isReady on
// some builds). Returns true on success, false on timeout.
function _waitForPngReady(pngHandle, file, timeoutMs) {
  if (typeof timeoutMs !== 'number') timeoutMs = 30000;
  var hasReadyFlag = pngHandle &&
                     (typeof pngHandle._isReady !== 'undefined');
  var deadline = timeoutMs;
  if (hasReadyFlag) {
    while (!pngHandle._isReady && deadline > 0) {
      $.sleep(50);
      deadline -= 50;
    }
    if (!pngHandle._isReady) return false;
  }
  // Poll the file too: _isReady can lie. Re-construct File each loop so
  // `.length` re-reads from disk instead of a cached value.
  var stableDeadline = hasReadyFlag ? 2000 : timeoutMs;
  while (stableDeadline > 0) {
    var fresh = new File(file.fsName);
    if (fresh.exists && fresh.length > 0) return true;
    $.sleep(50);
    stableDeadline -= 50;
  }
  return false;
}

// args: { compIndex?, compName?, times: number[], scaleFactor?, outputDir }
// Renders one or more timestamps. Times are snapped to the comp's frame grid
// and de-duped (timestamps snapping to the same frame collapse to one render).
AEAgent.renderCompFrames = function (args) {
  args = args || {};
  if (typeof args.outputDir !== 'string' || !args.outputDir.length) {
    return _errStr('renderCompFrames: outputDir required (panel must provide).');
  }
  var rawTimes = args.times;
  if (Object.prototype.toString.call(rawTimes) !== '[object Array]' || rawTimes.length === 0) {
    return _errStr('renderCompFrames: times must be a non-empty array of seconds.');
  }
  var ctx;
  try { ctx = _resolveCompAndLayer(args); }
  catch (e) { return _errStr(e.message || String(e)); }
  var comp = ctx.comp;

  var seenFrames = {};
  var times = [];
  for (var i = 0; i < rawTimes.length; i++) {
    var t = rawTimes[i];
    if (typeof t !== 'number' || !isFinite(t)) {
      return _errStr('renderCompFrames: times[' + i + '] is not a finite number.');
    }
    if (t < 0 || t > comp.duration) {
      return _errStr('renderCompFrames: times[' + i + ']=' + t +
                     's is out of comp range (0..' + comp.duration + 's).');
    }
    var snapped = Math.round(t / comp.frameDuration) * comp.frameDuration;
    var key = Math.round(snapped / comp.frameDuration);
    if (!seenFrames[key]) {
      seenFrames[key] = true;
      times.push(snapped);
    }
  }

  var divisor = _qualityToDivisor(args.scaleFactor);
  var outDir = String(args.outputDir).replace(/\\/g, '/');
  var savedFactor = comp.resolutionFactor;
  var tsBase = new Date().getTime();

  var paths = [];
  var failure = null;
  try {
    comp.resolutionFactor = [divisor, divisor];
    for (var k = 0; k < times.length; k++) {
      var fpath = outDir + '/aeagent_vision_' + tsBase + '_' + k + '.png';
      var rf = new File(fpath);
      var pngHandle;
      try { pngHandle = comp.saveFrameToPng(times[k], rf); }
      catch (eS) {
        failure = 'Frame ' + (k + 1) + '/' + times.length + ' — saveFrameToPng threw: ' +
                  (eS.message || String(eS));
        break;
      }
      var ready = _waitForPngReady(pngHandle, rf, 30000);
      if (!ready) {
        failure = 'Frame ' + (k + 1) + '/' + times.length + ' — timed out at t=' + times[k] + 's.';
        break;
      }
      paths.push(fpath);
    }
  } catch (eE) {
    failure = 'Unexpected: ' + (eE.message || String(eE));
  }
  try { comp.resolutionFactor = savedFactor; } catch (eRR) {}

  if (failure) {
    for (var rc = 0; rc < paths.length; rc++) {
      try { (new File(paths[rc])).remove(); } catch (eRm) {}
    }
    return _errStr(failure);
  }
  return _okStr(_stringify({
    paths: paths,
    times: times,
    compName: comp.name,
    width:  Math.floor(comp.width  / divisor),
    height: Math.floor(comp.height / divisor)
  }));
};

// args: { layerIndex?|layerName?, compIndex?|compName?,
//         propertyPath?: string (optional — start from this sub-path; default
//                       starts from the layer root), maxDepth?: int (default 4),
//         includeValues?: bool (default false),
//         includePermissions?: bool (default false) }
AEAgent.dumpPropertyTree = function (args) {
  args = args || {};
  var ctx = _requireLayer(args);
  var maxDepth = (typeof args.maxDepth === 'number') ? args.maxDepth : 4;
  var includeValues = (args.includeValues === true);
  var includePermissions = (args.includePermissions === true);
  var startProp = ctx.layer;
  if (typeof args.propertyPath === 'string' && args.propertyPath.length) {
    startProp = _walkPropertyPath(ctx.layer, args.propertyPath);
  }
  var startName = (startProp === ctx.layer) ? ctx.layer.name : (_safeProp(startProp, 'name', '?'));
  return _okStr(_stringify({
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    rootName: startName,
    rootMatchName: (startProp === ctx.layer) ? null : _safeProp(startProp, 'matchName', null),
    tree: _dumpPropTree(startProp, 0, maxDepth, includeValues, includePermissions)
  }));
};

function aeagent_call(method, argsJson, isMutation) {
  // Each call starts with no resolved context (single-threaded → race-free).
  _lastErrCtx = null;
  // isMutation comes from tools_catalog.js. true → wrap in beginUndoGroup so
  // one Ctrl+Z reverts the whole tool call.
  isMutation = (isMutation === true);
  // If evalRaw's own code already opens an undo group, skip ours — AE can't
  // nest undo groups and warns "Undo group mismatch" on a double-wrap.
  // Caveat: self-wrapped code MUST call endUndoGroup itself, even when it
  // throws — otherwise the group is left open and swallows later edits.
  var selfWrapped = (method === 'evalRaw' && argsJson && /beginUndoGroup\s*\(/.test(argsJson));
  var doWrap = isMutation && !selfWrapped;
  if (doWrap) app.beginUndoGroup('AE-AI-Agent: ' + method);
  var result;
  try {
    if (!AEAgent || typeof AEAgent !== 'object') { result = _errStr('AEAgent missing'); }
    else {
      var fn = AEAgent[method];
      if (typeof fn !== 'function') { result = _errStr('Unknown method: ' + method); }
      else {
        var args = null;
        if (argsJson) {
          try { args = _parseJsonArgs(argsJson); }
          catch (eP) { result = _errStr('Bad argsJson: ' + (eP.message || eP)); }
        }
        if (typeof result === 'undefined') {
          var r = fn(args);
          if (typeof r === 'string' && r.length > 0) result = r;
          else result = _errStr('Method ' + method + ' returned non-string (typeof=' + (typeof r) + ', len=' + (r && r.length) + ')');
        }
      }
    }
  } catch (eOuter) {
    result = _errStr('outer: ' + (eOuter && eOuter.message || String(eOuter)));
  } finally {
    if (doWrap) {
      try { app.endUndoGroup(); } catch (eEnd) {}
      // Method requested rollback (partial-batch failure): undo the group.
      // Command id 16 = Undo. Numeric id is locale-independent, unlike
      // findMenuCommandId('Undo') which returns 0 on non-English AE.
      if (result && result.indexOf('"rollback":true') !== -1) {
        try { app.executeCommand(16); } catch (eU) {}
      }
    }
  }
  return result;
}

function aeagent_loaded() { return 'aeagent_bridge_v45'; }

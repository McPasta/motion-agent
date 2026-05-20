// AE-AI-Agent bridge.jsx — pure ASCII, no native JSON dependency.
// AE 26 ExtendScript on this machine reports JSON undefined; we ship our own
// minimal serializer and parser that handle the structures we actually emit.

function _isArray(o) {
  return Object.prototype.toString.call(o) === '[object Array]';
}

function _strEscape(s) {
  s = String(s);
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === '"' || c === '\\') out += '\\' + c;
    else if (c === '\n') out += '\\n';
    else if (c === '\r') out += '\\r';
    else if (c === '\t') out += '\\t';
    else if (c === '\b') out += '\\b';
    else if (c === '\f') out += '\\f';
    else if (c.charCodeAt(0) < 32) out += '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4);
    else out += c;
  }
  return out;
}

function _stringify(v) {
  if (v === null || v === undefined) return 'null';
  var t = typeof v;
  if (t === 'string')  return '"' + _strEscape(v) + '"';
  if (t === 'number')  return (isFinite(v) ? String(v) : 'null');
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

// Minimal JSON parser — accepts only the JSON we send from the panel side
// (object/array literals, strings, numbers, booleans, null). Uses eval inside
// a sanity check; safe enough since args originate from our own panel JS.
function _parseJsonArgs(s) {
  s = String(s);
  // Reject anything that doesn't look like a JSON value: must start with { [ " digit - t f n
  var t = s.replace(/^\s+/, '');
  if (!/^[\{\[\"\-0-9tfn]/.test(t)) throw new Error('Not a JSON value');
  // ExtendScript eval is fine for trusted input from the panel side.
  return eval('(' + s + ')');
}

function _errStr(msg) {
  return '{"ok":false,"error":"' + _strEscape(msg) + '"}';
}

// Same as _errStr, but signals to aeagent_call that the method left partial
// state in the project (e.g. a bulk batch where some ops applied before one
// threw). aeagent_call closes the undo group then issues an Undo so the
// whole tool call is atomic — either everything applies or nothing does.
function _errStrRollback(msg) {
  return '{"ok":false,"error":"' + _strEscape(msg) + '","rollback":true}';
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

// Resolve comp and/or layer by name|index with fallback to active item.
// Returns true if `comp` is used as source by any AVLayer in any other comp
// in the project (i.e. it functions as a pre-composition).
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

// Args: {compIndex?, compName?, layerIndex?, layerName?}
// Throws Error with explicit message on failure.
function _resolveCompAndLayer(args) {
  args = args || {};
  var p = app.project;
  var comp = null;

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
    // Step 1: trust app.activeItem first.
    if (p.activeItem && p.activeItem instanceof CompItem) comp = p.activeItem;
    // Step 2: activeItem is unreliable when the CEP panel has focus (Vulcan
    // bridge async race at startup). Activating the Composition Viewer
    // forces app.project.activeItem to sync with what's visible there.
    if (!comp) {
      try {
        var av = app.activeViewer;
        if (av && av.type === ViewerType.VIEWER_COMPOSITION) {
          try { av.setActive(); } catch (eSa) {}
          if (p.activeItem && p.activeItem instanceof CompItem) comp = p.activeItem;
        }
      } catch (eAv) {}
    }
    // Step 3: scan Project panel for a CompItem selected there.
    if (!comp) {
      for (var fi = 1; fi <= p.numItems; fi++) {
        var fit = null;
        try { fit = p.item(fi); } catch (eFi) { continue; }
        if (fit instanceof CompItem && fit.selected) { comp = fit; break; }
      }
    }
    // Step 4: if exactly one main comp exists (CompItem not used as a
    // pre-comp source in any other comp), default to it.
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

  var layer = null;
  var layerRequested = (typeof args.layerIndex === 'number') ||
                       (typeof args.layerName === 'string' && args.layerName.length > 0);
  if (layerRequested) {
    if (typeof args.layerIndex === 'number' && args.layerIndex >= 1 && args.layerIndex <= comp.numLayers) {
      layer = comp.layer(args.layerIndex);
    } else if (typeof args.layerName === 'string') {
      for (var j = 1; j <= comp.numLayers; j++) {
        var L = comp.layer(j);
        if (L && L.name === args.layerName) { layer = L; break; }
      }
    }
    if (!layer) {
      throw new Error('Layer not found in comp "' + comp.name + '" by ' +
                      (typeof args.layerIndex === 'number' ? ('index ' + args.layerIndex)
                                                            : ('name ' + args.layerName)));
    }
  }

  return { comp: comp, layer: layer };
}

// Robust property resolver. Tries 3 strategies in order:
//   1. Native parent.property(name) — handles matchName + most display names
//   2. Iterate children — match by .name or .matchName (handles edge cases
//      where AE's native lookup misses)
//   3. Dive one level into each non-leaf child group and retry — handles
//      paths that skip an intermediate group (e.g. "Animator 1.Selector 1"
//      where "Selector 1" lives inside "Selectors" sub-group, not direct
//      child of Animator 1)
// maxDepth=1 covers all real AE structures (text animators, masks, effects)
// without ambiguity. Higher depth would risk picking the wrong same-named
// property.
function _findChild(parent, name, maxDepth) {
  if (!parent || !name) return null;
  if (typeof maxDepth !== 'number') maxDepth = 0;
  // 1. Native lookup
  try {
    var direct = parent.property(name);
    if (direct) return direct;
  } catch (eD) {}
  // 2. Iterate direct children
  var n = 0;
  try { n = parent.numProperties; } catch (eN) { n = 0; }
  for (var i = 1; i <= n; i++) {
    var c = null;
    try { c = parent.property(i); } catch (eC) { continue; }
    if (!c) continue;
    if (c.name === name || c.matchName === name) return c;
  }
  // 3. Dive into non-leaf children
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

// Walk dotted property path on a layer with mapping of human names to ADBE-IDs.
// Examples:
//   "Transform.Position"
//   "Opacity"
//   "Effects.Gaussian Blur.Blurriness"
//   "Text.Animators.Animator 1.Selector 1.Offset"
//   "Masks.Mask 1.Mask Feather"
//   "Time Remap"
// Uses _findChild for generic resolution — knows about all major AE
// property structures (transforms, effects, text animators, masks, time
// remap, audio). Falls back gracefully on unknown layouts via child iteration.
function _walkPropertyPath(layer, pathStr) {
  var parts = String(pathStr).split('.');
  var prop = layer;
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    var prev = (i > 0) ? parts[i - 1] : null;
    var next = null;

    // Layer-level shortcuts: these segments resolve to specific ADBE matchNames
    // ONLY when the current prop is the layer itself (prevents collisions
    // with same-named properties deeper in the tree).
    if (prop === layer) {
      if      (part === 'Transform')  next = prop.property('ADBE Transform Group');
      else if (part === 'Effects')    next = prop.property('ADBE Effect Parade');
      else if (part === 'Text')       next = prop.property('ADBE Text Properties');
      else if (part === 'Masks')      next = prop.property('ADBE Mask Parade');
      else if (part === 'Time Remap') next = prop.property('ADBE Time Remapping');
      else if (part === 'Audio')      next = prop.property('ADBE Audio Group');
      else if (part === 'Opacity')    next = prop.property('ADBE Opacity') || prop.property('Opacity');
    }
    // Transform sub-property shortcuts (stable matchNames preferred).
    if (!next && prev === 'Transform') {
      if      (part === 'Position')     next = prop.property('ADBE Position');
      else if (part === 'Scale')        next = prop.property('ADBE Scale');
      else if (part === 'Rotation')     next = prop.property('ADBE Rotate Z');
      else if (part === 'Anchor Point') next = prop.property('ADBE Anchor Point');
      else if (part === 'Opacity')      next = prop.property('ADBE Opacity');
    }
    // Numeric segment → 1-based index access. Required for AE — .property()
    // takes only Number (not String) for index lookup. Useful for paths like
    // "Text.Animators.Animator 1.Selectors.1.Offset" where you don't want to
    // depend on locale-specific or version-specific child names.
    if (!next && /^\d+$/.test(part)) {
      try {
        var idx = parseInt(part, 10);
        if (idx >= 1 && prop.numProperties >= idx) next = prop.property(idx);
      } catch (eIdx) {}
    }
    // Generic resolver (handles text animators, masks, effects internals,
    // and anything else reachable by display name or matchName, with 1
    // level of group-skip support).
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

// Mutation flag is now passed per-call by mcp_server (sourced from each tool's
// `mutation:` field in tools_catalog.js). aeagent_call wraps in beginUndoGroup
// only when the caller explicitly requests it. No hidden whitelist here.

AEAgent.getProjectSummary = function () {
  var p = app.project;
  var items = [];
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      var entry = {
        id:   _safeProp(it, 'id', null),
        name: _safeProp(it, 'name', '?'),
        type: _itemTypeShort(it)
      };
      var pf = _safeProp(it, 'parentFolder', null);
      entry.parentFolder = pf ? _safeProp(pf, 'name', null) : null;
      if (it instanceof CompItem) {
        entry.width     = _safeProp(it, 'width', 0);
        entry.height    = _safeProp(it, 'height', 0);
        entry.duration  = _safeProp(it, 'duration', 0);
        entry.frameRate = _safeProp(it, 'frameRate', 0);
        entry.numLayers = _safeProp(it, 'numLayers', 0);
      }
      items.push(entry);
    } catch (eItem) {
      items.push({ index: i, error: String(eItem && eItem.message || eItem) });
    }
  }
  var summary = {
    file: (p.file ? p.file.fsName : null),
    activeItemId:   _safeProp(p.activeItem || {}, 'id', null),
    activeItemName: _safeProp(p.activeItem || {}, 'name', null),
    itemCount: p.numItems,
    items: items
  };
  return _okStr(_stringify(summary));
};

// ── Mutation methods (wrapped in beginUndoGroup by aeagent_call) ──────────────

// Create a solid layer in active comp (or specified comp).
// args: { name, r, g, b, width?, height?, duration?, compIndex?, compName? }
// RGB values are 0..1.
function _createSolidOne(op) {
  op = op || {};
  var name = (typeof op.name === 'string' && op.name.length > 0) ? op.name : 'Solid';
  var r = (typeof op.r === 'number') ? op.r : 1;
  var g = (typeof op.g === 'number') ? op.g : 1;
  var b = (typeof op.b === 'number') ? op.b : 1;
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var w = (typeof op.width === 'number')  ? op.width  : comp.width;
  var h = (typeof op.height === 'number') ? op.height : comp.height;
  var dur = (typeof op.duration === 'number') ? op.duration : comp.duration;

  var solid = comp.layers.addSolid([r, g, b], name, w, h, 1, dur);
  return {
    layer: {
      index: _safeProp(solid, 'index', 0),
      name:  _safeProp(solid, 'name', name),
      id:    _safeProp(solid, 'id', null)
    },
    comp: { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createSolid = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createSolidOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Whitelist of writable layer-direct attributes. These are JS-level fields
// of the layer object (layer.outPoint, layer.stretch, layer.name, etc.) —
// completely separate from the AE property tree (Transform / Effects / …).
// setProperty handles BOTH so callers don't need a different tool for each.
var _DIRECT_LAYER_ATTRS = {
  inPoint: 1, outPoint: 1, startTime: 1, stretch: 1,
  name: 1, label: 1,
  enabled: 1, solo: 1, shy: 1, locked: 1,
  motionBlur: 1, threeDLayer: 1, adjustmentLayer: 1,
  timeRemapEnabled: 1, audioEnabled: 1,
  environmentLayer: 1, guideLayer: 1, collapseTransformation: 1,
  blendingMode: 1
};

// Set a property value on a layer.
// args: { layerIndex?|layerName?, compIndex?|compName?, propertyPath, value, mode? }
// mode: 'replace' | 'atTime' | 'auto' (default).
//
// propertyPath can be EITHER:
//   - A dotted path through the AE property tree:
//     "Transform.Position", "Effects.Drop Shadow.Distance",
//     "Text.Animators.Animator 1.Selectors.1.Offset", etc.
//   - A single segment matching a layer-direct attribute:
//     "outPoint", "stretch", "name", "enabled", etc. (see _DIRECT_LAYER_ATTRS).
// The tool routes automatically based on which form is detected.
function _setPropertyOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setProperty: propertyPath required');
  }
  if (op.value === undefined) {
    throw new Error('setProperty: value required');
  }
  var ctx = _resolveCompAndLayer(op);

  // Direct layer-attribute path: single segment matching the whitelist.
  if (op.propertyPath.indexOf('.') === -1 && _DIRECT_LAYER_ATTRS.hasOwnProperty(op.propertyPath)) {
    var oldDirect;
    try { oldDirect = ctx.layer[op.propertyPath]; } catch (eOd) { oldDirect = null; }
    ctx.layer[op.propertyPath] = op.value;
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      property: op.propertyPath,
      oldValue: oldDirect,
      newValue: ctx.layer[op.propertyPath],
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

// Auto-add `return` before the trailing expression-statement if user didn't
// write one. Conservative: only triggers when the last statement is a plain
// expression (not var/let/const/function/control-flow). Prevents the common
// "I returned a value but got null" surprise.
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
// args: { code, undoGroupName? }
// Note: undoGroupName is informational — actual beginUndoGroup is in aeagent_call.
//
// User code is wrapped in an IIFE so explicit `return` works at the top level.
// If the last statement is a plain expression without `return`, we auto-prepend
// it. Both styles produce a result the caller can read.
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
  return _okStr(_stringify({
    result: (result === undefined ? null : String(result)),
    undoGroupName: args.undoGroupName || ('AE-AI-Agent: evalRaw')
  }));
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

// op: { name?, size?[w,h], position?[x,y], startTime?, duration?, compIndex?, compName? }
function _createNullOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var dur = (typeof op.duration === 'number' && op.duration > 0) ? op.duration : comp.duration;

  var layer = comp.layers.addNull(dur);
  if (typeof op.name === 'string' && op.name.length) layer.name = op.name;
  if (_isArray(op.size) && op.size.length === 2) {
    try { layer.source.width  = op.size[0]; } catch (e1) {}
    try { layer.source.height = op.size[1]; } catch (e2) {}
  }
  _applyPosition(layer, op, comp);
  _applyTiming(layer, op);

  return {
    layer: _layerSummary(layer, { layerType: 'null' }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createNull = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createNullOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { name?, size?[w,h], startTime?, duration?, compIndex?, compName? }
function _createAdjustmentOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var name = (typeof op.name === 'string' && op.name.length) ? op.name : 'Adjustment Layer';
  var size = (_isArray(op.size) && op.size.length === 2) ? op.size : [comp.width, comp.height];
  var dur  = (typeof op.duration === 'number' && op.duration > 0) ? op.duration : comp.duration;

  var layer = comp.layers.addSolid([0, 0, 0], name, size[0], size[1], 1, dur);
  layer.adjustmentLayer = true;
  _applyTiming(layer, op);

  return {
    layer: _layerSummary(layer, { layerType: 'adjustment' }),
    comp:  { name: comp.name, id: _safeProp(comp, 'id', null) }
  };
}

AEAgent.createAdjustment = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createAdjustmentOne(ops[i])); }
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
  var ltMap = { parallel: 1, spot: 2, point: 3, ambient: 4 };
  var ltValue = ltMap[lt];
  if (!ltValue) throw new Error('createLight: lightType must be parallel|spot|point|ambient');

  var light = comp.layers.addLight(name, [comp.width / 2, comp.height / 2]);
  var opts = light.property('ADBE Light Options Group');
  opts.property('ADBE Light Type').setValue(ltValue);
  if (typeof op.intensity === 'number') opts.property('ADBE Light Intensity').setValue(op.intensity);
  if (_isArray(op.color) && op.color.length === 3) opts.property('ADBE Light Color').setValue(op.color);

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

// args: { layerIndex?|layerName?, compIndex?|compName?, newName? }
function _duplicateLayerOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var dup = ctx.layer.duplicate();
  if (typeof op.newName === 'string' && op.newName.length) dup.name = op.newName;
  return {
    source: { index: ctx.layer.index, name: ctx.layer.name },
    duplicate: _layerSummary(dup)
  };
}

AEAgent.duplicateLayer = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_duplicateLayerOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName? }
function _deleteLayerOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var info = { wasIndex: ctx.layer.index, wasName: ctx.layer.name };
  ctx.layer.remove();
  return { removed: info };
}

AEAgent.deleteLayer = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_deleteLayerOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       position: 'beginning'|'end'|'before'|'after',
//       refLayerIndex?|refLayerName? (required for before/after) }
function _reorderLayerOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var pos = String(op.position || '').toLowerCase();
  if (pos === 'beginning')       ctx.layer.moveToBeginning();
  else if (pos === 'end')        ctx.layer.moveToEnd();
  else if (pos === 'before' || pos === 'after') {
    var refLayer = null;
    if (typeof op.refLayerIndex === 'number') refLayer = ctx.comp.layer(op.refLayerIndex);
    else if (typeof op.refLayerName === 'string') {
      for (var i = 1; i <= ctx.comp.numLayers; i++) {
        if (ctx.comp.layer(i).name === op.refLayerName) { refLayer = ctx.comp.layer(i); break; }
      }
    }
    if (!refLayer) throw new Error('reorderLayer: refLayerIndex/refLayerName required for before/after');
    if (pos === 'before') ctx.layer.moveBefore(refLayer);
    else                  ctx.layer.moveAfter(refLayer);
  } else {
    throw new Error('reorderLayer: position must be beginning|end|before|after');
  }
  return { layer: { index: ctx.layer.index, name: ctx.layer.name } };
}

AEAgent.reorderLayer = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_reorderLayerOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?, blendMode: string }
function _setLayerBlendModeOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  ctx.layer.blendingMode = _resolveBlendMode(op.blendMode);
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    blendMode: String(op.blendMode).toLowerCase()
  };
}

AEAgent.setLayerBlendMode = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setLayerBlendModeOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       parentLayerIndex?|parentLayerName?, unparent?: bool }
function _setLayerParentOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  if (op.unparent === true) {
    ctx.layer.parent = null;
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      parent: null
    };
  }
  var parent = null;
  if (typeof op.parentLayerIndex === 'number') parent = ctx.comp.layer(op.parentLayerIndex);
  else if (typeof op.parentLayerName === 'string') {
    for (var j = 1; j <= ctx.comp.numLayers; j++) {
      if (ctx.comp.layer(j).name === op.parentLayerName) { parent = ctx.comp.layer(j); break; }
    }
  }
  if (!parent) throw new Error('setLayerParent: parentLayerIndex or parentLayerName required (or pass unparent=true).');
  if (parent === ctx.layer) throw new Error('setLayerParent: cannot parent a layer to itself.');
  ctx.layer.parent = parent;
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    parent: { index: parent.index, name: parent.name }
  };
}

AEAgent.setLayerParent = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setLayerParentOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       enabled?, solo?, shy?, locked? } — only the keys passed are applied.
function _setLayerVisibilityOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var changed = {};
  if (typeof op.enabled === 'boolean') { ctx.layer.enabled = op.enabled; changed.enabled = op.enabled; }
  if (typeof op.solo    === 'boolean') { ctx.layer.solo    = op.solo;    changed.solo    = op.solo; }
  if (typeof op.shy     === 'boolean') { ctx.layer.shy     = op.shy;     changed.shy     = op.shy; }
  if (typeof op.locked  === 'boolean') { ctx.layer.locked  = op.locked;  changed.locked  = op.locked; }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    changed: changed
  };
}

AEAgent.setLayerVisibility = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setLayerVisibilityOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       mode: 'none'|'alpha'|'alphaInverted'|'luma'|'lumaInverted' }
// Note: target layer's matte source is the layer ABOVE it in the stack.
function _setTrackMatteOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  ctx.layer.trackMatteType = _resolveTrackMatte(op.mode);
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    trackMatteMode: String(op.mode || 'none').toLowerCase()
  };
}

AEAgent.setTrackMatte = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setTrackMatteOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?, enabled: bool }
function _setMotionBlurOne(op) {
  op = op || {};
  if (typeof op.enabled !== 'boolean') throw new Error('setMotionBlur: enabled (bool) required');
  var ctx = _requireLayer(op);
  ctx.layer.motionBlur = op.enabled;
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    motionBlur: ctx.layer.motionBlur
  };
}

AEAgent.setMotionBlur = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setMotionBlurOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?, enabled: bool }
// Only AVLayer / TextLayer / ShapeLayer support 3D — throws otherwise.
function _setThreeDLayerOne(op) {
  op = op || {};
  if (typeof op.enabled !== 'boolean') throw new Error('setThreeDLayer: enabled (bool) required');
  var ctx = _requireLayer(op);
  try {
    ctx.layer.threeDLayer = op.enabled;
  } catch (e) {
    throw new Error('Layer does not support 3D toggle: ' + (e.message || e));
  }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    threeDLayer: ctx.layer.threeDLayer
  };
}

AEAgent.setThreeDLayer = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setThreeDLayerOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { compIndex?|compName?, scope?: 'layer'|'selected'|'all',
//       layerIndex?|layerName? (when scope='layer'), axis?: 'x'|'y'|'both' (default 'both') }
// For 3D layers preserves Z component.
function _centerLayersOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var axis = String(op.axis || 'both').toLowerCase();
  if (axis !== 'x' && axis !== 'y' && axis !== 'both') {
    throw new Error('centerLayers: axis must be x|y|both');
  }
  var scope = String(op.scope || (
    (typeof op.layerIndex === 'number' || typeof op.layerName === 'string') ? 'layer' : 'all'
  )).toLowerCase();

  var targets = [];
  if (scope === 'layer') {
    targets.push(_requireLayer(op).layer);
  } else if (scope === 'selected') {
    var sel = comp.selectedLayers;
    for (var s = 0; s < sel.length; s++) targets.push(sel[s]);
    if (targets.length === 0) throw new Error('centerLayers: no layers selected (use scope=all).');
  } else {
    for (var a = 1; a <= comp.numLayers; a++) targets.push(comp.layer(a));
  }

  var cx = comp.width / 2, cy = comp.height / 2;
  var moved = [];
  for (var i = 0; i < targets.length; i++) {
    var L = targets[i];
    var posProp = L.property('ADBE Transform Group').property('ADBE Position');
    if (!posProp || posProp.canSetValue === false) continue;
    var cur = posProp.value;
    var is3D = (cur && cur.length >= 3);
    var nx = (axis === 'y') ? cur[0] : cx;
    var ny = (axis === 'x') ? cur[1] : cy;
    var nv = is3D ? [nx, ny, cur[2]] : [nx, ny];
    posProp.setValue(nv);
    moved.push({ index: L.index, name: L.name });
  }
  return {
    comp: { name: comp.name },
    scope: scope, axis: axis,
    movedCount: moved.length,
    moved: moved
  };
}

AEAgent.centerLayers = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_centerLayersOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.3 Keyframes ─────────────────────────────────────────────────────────────

// Number of dimensions for setTemporalEaseAtKey.
// Ground truth: AE itself tells us via keyInTemporalEase(1).length. Spatial
// properties (Position, Anchor Point) want 1 element regardless of 2D/3D
// (the ease is speed along the path); non-spatial Scale wants 2/3. Both
// callers of this function require numKeys >= 1, so the read is safe.
function _propDimCount(prop) {
  if (prop.numKeys >= 1) {
    try {
      var existing = prop.keyInTemporalEase(1);
      if (existing && existing.length) return existing.length;
    } catch (eRead) {}
  }
  // Defensive fallbacks if no keys yet (shouldn't happen on our paths).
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

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       propertyPath, time, value }
function _setKeyframeOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setKeyframe: propertyPath required');
  }
  if (typeof op.time !== 'number') throw new Error('setKeyframe: time (number, seconds) required');
  if (op.value === undefined) throw new Error('setKeyframe: value required');
  var ctx = _requireLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  _capabilityCheck(prop, 'value');
  _capabilityCheck(prop, 'time');
  prop.setValueAtTime(op.time, op.value);
  var keyIndex;
  try { keyIndex = prop.nearestKeyIndex(op.time); } catch (e) { keyIndex = null; }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    time: op.time,
    value: op.value,
    keyIndex: keyIndex,
    numKeys: prop.numKeys
  };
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

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       propertyPath, type: 'easyEase'|'easyEaseIn'|'easyEaseOut'|'linear'|'hold',
//       time? OR keyIndex? — at least one (time wins via nearestKeyIndex). }
function _setKeyframeEasingOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('setKeyframeEasing: propertyPath required');
  }
  var ctx = _requireLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  if (prop.numKeys === 0) throw new Error('Property has no keyframes to ease.');
  var keyIndex = null;
  if (typeof op.time === 'number') keyIndex = prop.nearestKeyIndex(op.time);
  else if (typeof op.keyIndex === 'number') keyIndex = op.keyIndex;
  else throw new Error('setKeyframeEasing: pass time or keyIndex.');
  if (keyIndex < 1 || keyIndex > prop.numKeys) {
    throw new Error('setKeyframeEasing: keyIndex ' + keyIndex + ' out of range (1..' + prop.numKeys + ').');
  }
  _applyEaseToKey(prop, keyIndex, op.type || 'easyEase', op.easeIn, op.easeOut);
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    keyIndex: keyIndex,
    type: String(op.type || 'easyEase'),
    easeIn:  _coerceEaseSpec(op.easeIn),
    easeOut: _coerceEaseSpec(op.easeOut)
  };
}

AEAgent.setKeyframeEasing = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setKeyframeEasingOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       propertyPath, type?: 'easyEase'|'easyEaseIn'|'easyEaseOut' (default 'easyEase') }
function _applyEasyEaseOne(op) {
  op = op || {};
  if (typeof op.propertyPath !== 'string' || !op.propertyPath.length) {
    throw new Error('applyEasyEase: propertyPath required');
  }
  var ctx = _requireLayer(op);
  var prop = _walkPropertyPath(ctx.layer, op.propertyPath);
  if (prop.numKeys === 0) throw new Error('Property has no keyframes to ease.');
  var type = String(op.type || 'easyEase');
  for (var i = 1; i <= prop.numKeys; i++) {
    _applyEaseToKey(prop, i, type, op.easeIn, op.easeOut);
  }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    property: op.propertyPath,
    appliedToKeys: prop.numKeys,
    type: type,
    easeIn:  _coerceEaseSpec(op.easeIn),
    easeOut: _coerceEaseSpec(op.easeOut)
  };
}

AEAgent.applyEasyEase = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_applyEasyEaseOne(ops[i])); }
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

// Try to add an effect by an identifier. Caller passes one of matchName /
// effectName, or just a generic identifier we try as both. Returns the
// effect on success, null on failure. Order matters: matchName first
// (stable across locales/versions), then identifier-as-matchName, then as name.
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
    } catch (eAdd) { /* try next */ }
  }
  return null;
}

// Locate a property *inside* an effect by either matching name or matchName.
// Two-stage lookup: native .property(name) (fast, but case-sensitive on name),
// then linear scan over effect.numProperties checking both name and matchName.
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

// Apply a {name: value} settings dict to an effect, with helpful error on
// unknown property names.
function _applyEffectSettings(effect, settings) {
  if (!settings || typeof settings !== 'object') return [];
  var applied = [];
  for (var k in settings) {
    if (!settings.hasOwnProperty(k)) continue;
    var prop = _findPropertyInEffect(effect, k);
    if (!prop) continue; // silently skip unknown — keeps templates resilient across AE versions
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

// Built-in effect templates: motion-design-friendly presets that combine one
// or more matchName effects with sensible defaults. Curated list — Claude can
// always fall back to ae_apply_effect + ae_set_effect_property for anything not
// covered.
var EFFECT_TEMPLATES = {
  'gaussian-blur': [
    { matchName: 'ADBE Gaussian Blur 2', settings: { 'Blurriness': 20 } }
  ],
  'directional-blur': [
    { matchName: 'ADBE Motion Blur', settings: { 'Direction': 0, 'Blur Length': 25 } }
  ],
  'drop-shadow': [
    { matchName: 'ADBE Drop Shadow',
      settings: { 'Distance': 20, 'Softness': 10, 'Opacity': 192 } }
  ],
  'glow': [
    { matchName: 'ADBE Glo2',
      settings: { 'Glow Threshold': 80, 'Glow Radius': 25, 'Glow Intensity': 1.5 } }
  ],
  'brightness-contrast': [
    { matchName: 'ADBE Brightness & Contrast 2', settings: {} }
  ],
  'curves': [
    { matchName: 'ADBE CurvesCustom', settings: {} }
  ],
  'color-balance': [
    { matchName: 'ADBE Color Balance 2', settings: {} }
  ],
  'text-pop': [
    { matchName: 'ADBE Drop Shadow',
      settings: { 'Distance': 6, 'Softness': 5, 'Opacity': 220 } },
    { matchName: 'ADBE Glo2',
      settings: { 'Glow Threshold': 60, 'Glow Radius': 12, 'Glow Intensity': 1.2 } }
  ],
  'cinematic-look': [
    { matchName: 'ADBE CurvesCustom', settings: {} },
    { matchName: 'ADBE Tint',
      settings: { 'Map White To': [0.95, 0.88, 0.78], 'Amount to Tint': 0.3 } }
  ]
};

// Recursive snapshot of an Effect or its sub-property tree.
function _serializeEffectProperty(prop, includeValues, depth, maxDepth) {
  var out = {
    name: _safeProp(prop, 'name', '?'),
    matchName: _safeProp(prop, 'matchName', '?'),
    propertyType: (function () {
      try {
        if (prop.propertyType === PropertyType.PROPERTY)        return 'property';
        if (prop.propertyType === PropertyType.NAMED_GROUP)     return 'namedGroup';
        if (prop.propertyType === PropertyType.INDEXED_GROUP)   return 'indexedGroup';
      } catch (e) {}
      return 'unknown';
    })()
  };
  if (prop.propertyType === PropertyType.PROPERTY) {
    if (includeValues) {
      try { out.value = prop.value; } catch (eVal) {}
    }
    out.numKeys = _safeProp(prop, 'numKeys', 0);
    out.canSetExpression = _safeProp(prop, 'canSetExpression', false);
    var expr = _safeProp(prop, 'expression', '');
    if (expr) out.expression = expr;
  } else {
    if (depth < maxDepth) {
      out.children = [];
      for (var i = 1; i <= prop.numProperties; i++) {
        try {
          out.children.push(_serializeEffectProperty(prop.property(i), includeValues, depth + 1, maxDepth));
        } catch (eC) {}
      }
    }
  }
  return out;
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

// op: { layerIndex?|layerName?, compIndex?|compName?, template, customSettings? }
// customSettings is merged into the LAST effect of the template.
function _applyEffectTemplateOne(op) {
  op = op || {};
  var key = String(op.template || '').toLowerCase();
  if (!EFFECT_TEMPLATES.hasOwnProperty(key)) {
    var keys = [];
    for (var k in EFFECT_TEMPLATES) if (EFFECT_TEMPLATES.hasOwnProperty(k)) keys.push(k);
    throw new Error('Unknown template "' + op.template + '". Available: ' + keys.join(', '));
  }
  var ctx = _requireLayer(op);
  var spec = EFFECT_TEMPLATES[key];
  var results = [];
  for (var i = 0; i < spec.length; i++) {
    var step = spec[i];
    var added = _addEffectByAnyIdentifier(ctx.layer, { matchName: step.matchName });
    if (!added) {
      results.push({ matchName: step.matchName, error: 'effect not available in this AE installation' });
      continue;
    }
    var s = step.settings || {};
    if (i === spec.length - 1 && op.customSettings) {
      // shallow-merge so caller's overrides win
      var merged = {};
      for (var a in s) if (s.hasOwnProperty(a)) merged[a] = s[a];
      for (var b in op.customSettings) if (op.customSettings.hasOwnProperty(b)) merged[b] = op.customSettings[b];
      s = merged;
    }
    var applied = _applyEffectSettings(added.effect, s);
    results.push({
      matchName: step.matchName, name: added.effect.name,
      index: added.effect.propertyIndex, settingsApplied: applied
    });
  }
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    template: key,
    effects: results
  };
}

AEAgent.applyEffectTemplate = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_applyEffectTemplateOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       effectIndex?|effectName?|effectMatchName? OR removeAll: true }
function _removeEffectOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  if (op.removeAll === true) {
    var effects = _effectsRoot(ctx.layer);
    var removed = [];
    while (effects.numProperties > 0) {
      var e = effects.property(1);
      removed.push({ name: e.name, matchName: e.matchName });
      e.remove();
    }
    return {
      layer: { index: ctx.layer.index, name: ctx.layer.name },
      removedAll: true, count: removed.length, removed: removed
    };
  }
  var effect = _findEffectOnLayer(ctx.layer, op);
  if (!effect) {
    throw new Error('Effect not found by index/name/matchName.');
  }
  var info = { name: effect.name, matchName: effect.matchName, wasIndex: effect.propertyIndex };
  effect.remove();
  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    removed: info
  };
}

AEAgent.removeEffect = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_removeEffectOne(ops[i])); }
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
  // Layer-property paths like "Transform.Scale" leak into this tool when the
  // model confuses scopes. Detect and redirect with a useful error.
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

// args: { layerIndex?|layerName?, compIndex?|compName?,
//         includeValues?: bool (default true), maxDepth?: int (default 2) }
AEAgent.listLayerEffects = function (args) {
  args = args || {};
  var ctx = _requireLayer(args);
  var effects = _effectsRoot(ctx.layer);
  var includeValues = (args.includeValues !== false);
  var maxDepth = (typeof args.maxDepth === 'number') ? args.maxDepth : 2;
  var list = [];
  for (var i = 1; i <= effects.numProperties; i++) {
    list.push(_serializeEffectProperty(effects.property(i), includeValues, 0, maxDepth));
  }
  return _okStr(_stringify({
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    effectCount: effects.numProperties,
    effects: list
  }));
};

// args: { query?: string (substring match against name/matchName/category),
//         maxResults?: int (default 500) }
AEAgent.listAvailableEffects = function (args) {
  args = args || {};
  if (!app.effects) throw new Error('app.effects API not available in this AE.');
  var q = String(args.query || '').toLowerCase();
  var max = (typeof args.maxResults === 'number') ? args.maxResults : 500;
  var collection = app.effects;
  var n = 0;
  try { n = collection.length; } catch (eLen) { n = 0; }
  var out = [];
  for (var i = 0; i < n && out.length < max; i++) {
    try {
      var e = collection[i];
      var name = '', matchName = '', category = '';
      try { name = e.displayName || ''; } catch (e1) {}
      try { matchName = e.matchName || ''; } catch (e2) {}
      try { category = e.category || ''; } catch (e3) {}
      if (q.length > 0) {
        var hay = (name + ' ' + matchName + ' ' + category).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }
      out.push({ name: name, matchName: matchName, category: category });
    } catch (eIt) {}
  }
  return _okStr(_stringify({
    total: n, returned: out.length, query: args.query || '', effects: out
  }));
};

// ── 7.6 Compositions ──────────────────────────────────────────────────────────

// op: { name, width, height, frameRate?, duration?, pixelAspect?, bgColor?[r,g,b 0..1], openInPanel?: bool }
function _createCompositionOne(op) {
  op = op || {};
  if (typeof op.name !== 'string' || !op.name.length) {
    throw new Error('createComposition: name required');
  }
  if (typeof op.width !== 'number' || op.width <= 0) {
    throw new Error('createComposition: width (positive number) required');
  }
  if (typeof op.height !== 'number' || op.height <= 0) {
    throw new Error('createComposition: height (positive number) required');
  }
  var fps   = (typeof op.frameRate   === 'number') ? op.frameRate   : 30;
  var dur   = (typeof op.duration    === 'number') ? op.duration    : 10;
  var par   = (typeof op.pixelAspect === 'number') ? op.pixelAspect : 1;

  var comp = app.project.items.addComp(op.name, op.width, op.height, par, dur, fps);
  if (_isArray(op.bgColor) && op.bgColor.length === 3) {
    try { comp.bgColor = op.bgColor; } catch (eBg) {}
  }
  if (op.openInPanel === true) {
    try { comp.openInViewer(); } catch (eOp) {}
  }
  return {
    comp: {
      id: _safeProp(comp, 'id', null),
      name: comp.name, width: comp.width, height: comp.height,
      pixelAspect: comp.pixelAspect, duration: comp.duration, frameRate: comp.frameRate
    }
  };
}

AEAgent.createComposition = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_createCompositionOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// args: { compIndex?|compName? (defaults to active comp),
//         name?, width?, height?, frameRate?, duration?, pixelAspect?, bgColor?,
//         workAreaStart?, workAreaDuration? }
// Only the keys passed are applied.
function _setCompositionPropertiesOne(op) {
  op = op || {};
  var ctx = _resolveCompAndLayer({ compIndex: op.compIndex, compName: op.compName });
  var comp = ctx.comp;
  var changed = {};
  if (typeof op.name        === 'string' && op.name.length) { comp.name = op.name; changed.name = comp.name; }
  if (typeof op.width       === 'number' && op.width  > 0)  { comp.width  = op.width;  changed.width  = comp.width; }
  if (typeof op.height      === 'number' && op.height > 0)  { comp.height = op.height; changed.height = comp.height; }
  if (typeof op.frameRate   === 'number' && op.frameRate > 0)   { comp.frameRate = op.frameRate; changed.frameRate = comp.frameRate; }
  if (typeof op.duration    === 'number' && op.duration > 0)    { comp.duration = op.duration; changed.duration = comp.duration; }
  if (typeof op.pixelAspect === 'number' && op.pixelAspect > 0) { comp.pixelAspect = op.pixelAspect; changed.pixelAspect = comp.pixelAspect; }
  if (_isArray(op.bgColor) && op.bgColor.length === 3) { comp.bgColor = op.bgColor; changed.bgColor = op.bgColor; }
  if (typeof op.workAreaStart    === 'number') { comp.workAreaStart    = op.workAreaStart;    changed.workAreaStart    = comp.workAreaStart; }
  if (typeof op.workAreaDuration === 'number' && op.workAreaDuration > 0) { comp.workAreaDuration = op.workAreaDuration; changed.workAreaDuration = comp.workAreaDuration; }
  return {
    comp: { id: _safeProp(comp, 'id', null), name: comp.name },
    changed: changed
  };
}

AEAgent.setCompositionProperties = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setCompositionPropertiesOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// ── 7.7 Markers ───────────────────────────────────────────────────────────────

function _buildMarkerValue(spec) {
  var mv = new MarkerValue(typeof spec.comment === 'string' ? spec.comment : '');
  if (typeof spec.duration   === 'number') mv.duration = spec.duration;
  if (typeof spec.chapter    === 'string') mv.chapter  = spec.chapter;
  if (typeof spec.url        === 'string') mv.url      = spec.url;
  if (typeof spec.frameTarget === 'string') mv.frameTarget = spec.frameTarget;
  if (typeof spec.cuePointName === 'string') mv.cuePointName = spec.cuePointName;
  if (typeof spec.label === 'number' && spec.label >= 0 && spec.label <= 16) mv.label = spec.label;
  return mv;
}

function _markerProperty(args, ctx) {
  // If layer is specified → layer marker. Else comp marker.
  if (ctx.layer) return ctx.layer.property('ADBE Marker');
  return ctx.comp.markerProperty;
}

// op: { compIndex?|compName?, layerIndex?|layerName? (omit = comp marker),
//       time, comment?, duration?, chapter?, url?, label?, frameTarget?, cuePointName? }
function _addMarkerOne(op) {
  op = op || {};
  if (typeof op.time !== 'number') throw new Error('addMarker: time (seconds) required');
  var ctx = _resolveCompAndLayer(op);
  var prop = _markerProperty(op, ctx);
  if (!prop) throw new Error('Marker property not available for this target.');
  prop.setValueAtTime(op.time, _buildMarkerValue(op));
  return {
    target: ctx.layer ? { layer: { index: ctx.layer.index, name: ctx.layer.name } }
                      : { comp:  { id: _safeProp(ctx.comp, 'id', null), name: ctx.comp.name } },
    marker: {
      time: op.time, comment: op.comment || '', duration: op.duration || 0,
      chapter: op.chapter || '', url: op.url || '', label: typeof op.label === 'number' ? op.label : null
    }
  };
}

AEAgent.addMarker = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_addMarkerOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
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
// Creates a NEW mask on a layer, sets its path, and applies any initial
// properties — single call, no follow-ups needed for typical use.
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
  return _okStr(_stringify({
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mask: {
      index: mask.propertyIndex, name: mask.name,
      mode: modeRev[modeIdx], inverted: mask.inverted,
      feather: feather, opacity: opacity, expansion: expansion,
      pathHasKeyframes: pathProp.numKeys > 0,
      shape: shape ? {
        vertices:    shape.vertices,
        inTangents:  shape.inTangents,
        outTangents: shape.outTangents,
        closed:      shape.closed
      } : null
    }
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

// op: { layerIndex?|layerName?, compIndex?|compName?, enabled: bool }
function _setTimeRemappingOne(op) {
  op = op || {};
  if (typeof op.enabled !== 'boolean') throw new Error('setTimeRemapping: enabled (bool) required');
  var ctx = _requireLayer(op);
  var layer = ctx.layer;
  if (!(layer instanceof AVLayer)) {
    throw new Error('setTimeRemapping: target must be an AV layer (footage / pre-comp).');
  }
  layer.timeRemapEnabled = op.enabled;
  return {
    layer: { index: layer.index, name: layer.name },
    timeRemapEnabled: layer.timeRemapEnabled
  };
}

AEAgent.setTimeRemapping = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_setTimeRemappingOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// op: { layerIndex?|layerName?, compIndex?|compName?,
//       keyframes: [{time, value}, …],
//       replaceExisting?: bool (default false) }
// Auto-enables timeRemapEnabled if not yet enabled — saves a tool call.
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
    added.push({ time: k.time, value: k.value });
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

// ── Property tree introspection (read-only) ──────────────────────────────────

// ── 7.11 Read-only extended (layer/comp deep snapshot) ──────────────────────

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
    try { k.easeIn  = _easeArr(prop.keyInTemporalEase(i));  } catch (eEi) {}
    try { k.easeOut = _easeArr(prop.keyOutTemporalEase(i)); } catch (eEo) {}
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
    // For props with expression, prop.value returns the EVALUATED current-time
    // result. For animation-transfer fidelity we need the pre-expression base
    // value (what `thisProperty.value` reads inside the expression).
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
// Without `include` returns lightweight base info only. With flags pulls
// the requested sections — Claude pays only for what it actually needs.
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
    threeDLayer:  _safeProp(L, 'threeDLayer', false),
    solo:         _safeProp(L, 'solo', false),
    shy:          _safeProp(L, 'shy', false),
    locked:       _safeProp(L, 'locked', false),
    parentIndex:  null,
    timeRemapEnabled: _safeProp(L, 'timeRemapEnabled', false),
    comp: { id: _safeProp(ctx.comp, 'id', null), name: _safeProp(ctx.comp, 'name', '?') }
  };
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

// Returns the comp the user is currently working in plus the layers they
// have selected in the timeline. Use this when the user says "this layer",
// "these layers", "выделенный", "selected" — call it FIRST to find out
// what they mean.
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
    selectedCount: sel.length,
    selectedLayers: sel
  }));
};

// Returns lightweight list of every CompItem in the project. Use
// ae_get_comp_info for per-comp detail.
AEAgent.listCompositions = function () {
  var p = app.project;
  var comps = [];
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      if (it && it instanceof CompItem) {
        comps.push({
          itemIndex: i,
          id:        _safeProp(it, 'id', null),
          name:      _safeProp(it, 'name', '?'),
          numLayers: _safeProp(it, 'numLayers', 0)
        });
      }
    } catch (eC) {}
  }
  var active = app.project.activeItem;
  return _okStr(_stringify({
    activeId:   (active && active instanceof CompItem) ? _safeProp(active, 'id', null) : null,
    activeName: (active && active instanceof CompItem) ? _safeProp(active, 'name', null) : null,
    count:      comps.length,
    compositions: comps
  }));
};

// Helper: human-friendly kind string for a project item (folder/footage/comp).
function _projectItemKindStr(item) {
  if (!item) return 'unknown';
  if (item instanceof CompItem) return 'composition';
  if (item instanceof FolderItem) return 'folder';
  if (item instanceof FootageItem) return 'footage';
  return 'item';
}

// Helper: list all CompItems in the project as {itemIndex, name, numLayers}.
// Reused by getCompInfo's soft-fail recovery path.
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

// args: { compIndex?|compName? }  (defaults to active comp)
// Returns metadata + flat layer list (index/name/kind/enabled/inPoint/outPoint).
//
// Soft-fail on bad compIndex: if the project item at the given index isn't
// a composition, returns a SUCCESS result with `resolved: false` and the
// list of real compositions, so the model can re-call with a correct index
// without surfacing a red error to the user.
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
  var layers = [];
  for (var i = 1; i <= c.numLayers; i++) {
    try {
      var L = c.layer(i);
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
      layers.push(ld);
    } catch (eLayer) {
      layers.push({ index: i, error: String(eLayer && eLayer.message || eLayer) });
    }
  }
  return _okStr(_stringify({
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
    numLayers:        c.numLayers,
    layers:           layers
  }));
};

// ── 7.13 Animation Transfer ─────────────────────────────────────────────────

function _scanRefsFromExpression(text, refsOut) {
  if (!text || typeof text !== 'string') return;
  var re = /layer\s*\(\s*["']([^"']+)["']\s*\)/g;
  var m;
  while ((m = re.exec(text)) !== null) refsOut[m[1]] = 1;
}

// Walk a serialized node tree (output of _serializeNode) and collect:
// (a) layer-name refs from any `expression` field;
// (b) layer-index refs from properties that look like LAYER_INDEX type
//     — heuristic: numeric value with name/matchName containing "Layer".
function _harvestRefs(node, layerByIndex, refsOut) {
  if (!node) return;
  if (node.expression) _scanRefsFromExpression(node.expression, refsOut);
  // Layer-index params (Set Matte / Displacement Map): value is a number
  // pointing to a layer index in the same comp.
  if (typeof node.value === 'number' && node.matchName &&
      /Layer/i.test(node.matchName) && layerByIndex && layerByIndex[node.value]) {
    refsOut[layerByIndex[node.value]] = 1;
  }
  if (node.children && node.children.length) {
    for (var i = 0; i < node.children.length; i++) _harvestRefs(node.children[i], layerByIndex, refsOut);
  }
}

function _layerNameMap(comp) {
  var map = {};
  for (var i = 1; i <= comp.numLayers; i++) {
    try { map[i] = comp.layer(i).name; } catch (e) {}
  }
  return map;
}

function _collectMarkersFromLayer(layer) {
  var prop = null;
  try { prop = layer.property('ADBE Marker'); } catch (eP) {}
  if (!prop) return [];
  var n = 0;
  try { n = prop.numKeys; } catch (eN) { return []; }
  var out = [];
  for (var i = 1; i <= n; i++) {
    var spec = { time: 0 };
    try { spec.time = prop.keyTime(i); } catch (eT) {}
    try {
      var mv = prop.keyValue(i);
      if (mv) {
        if (mv.comment)  spec.comment  = mv.comment;
        if (mv.duration) spec.duration = mv.duration;
        if (mv.chapter)  spec.chapter  = mv.chapter;
        if (mv.url)      spec.url      = mv.url;
        if (typeof mv.label === 'number') spec.label = mv.label;
      }
    } catch (eV) {}
    out.push(spec);
  }
  return out;
}

function _collectParentChain(layer, maxDepth) {
  if (!maxDepth) maxDepth = 10;
  var chain = [];
  var seen = {};
  var cur = null;
  try { cur = layer.parent; } catch (eP) { return chain; }
  while (cur && chain.length < maxDepth) {
    var idx = cur.index;
    if (seen[idx]) break;
    seen[idx] = 1;
    chain.push({
      layerIndex: idx,
      name: _safeProp(cur, 'name', '?'),
      kind: _layerKindStr(cur)
    });
    try { cur = cur.parent; } catch (eUp) { cur = null; }
  }
  return chain;
}

// Stitches together a complete animation snapshot for one source layer.
// Reuses _serializeNode/_collectKeyframes; post-processes the tree to
// drop empty sections and harvest layer-name references.
function _buildAnimationSnapshot(layer, comp, args) {
  args = args || {};
  var inc = (args.include && typeof args.include === 'object') ? args.include : {};
  // defaults: pull everything that exists
  var on = function (k, dflt) { return inc[k] === undefined ? (dflt !== false) : (inc[k] === true); };
  var opts = { keyframes: on('keyframes', true), expressions: on('expressions', true) };

  var snapshot = {
    schemaVersion: 1,
    source: {
      compId:       _safeProp(comp, 'id', null),
      compName:     _safeProp(comp, 'name', '?'),
      compWidth:    _safeProp(comp, 'width', 0),
      compHeight:   _safeProp(comp, 'height', 0),
      layerIndex:   layer.index,
      layerName:    _safeProp(layer, 'name', '?'),
      layerKind:    _layerKindStr(layer)
    }
  };
  try {
    if (layer instanceof AVLayer && layer.source) {
      snapshot.source.sourceWidth  = _safeProp(layer.source, 'width', 0);
      snapshot.source.sourceHeight = _safeProp(layer.source, 'height', 0);
      if (layer.source instanceof CompItem) {
        snapshot.source.sourceCompId   = _safeProp(layer.source, 'id', null);
        snapshot.source.sourceCompName = _safeProp(layer.source, 'name', null);
      } else {
        snapshot.source.sourceFootageName = _safeProp(layer.source, 'name', null);
      }
    }
  } catch (eSrc) {}

  // layerAttrs — direct JS-fields, only those that diverge from sensible defaults
  var attrs = {};
  var pushAttr = function (k) { try { attrs[k] = layer[k]; } catch (e) {} };
  var attrKeys = ['inPoint','outPoint','startTime','stretch','enabled','threeDLayer',
                  'motionBlur','adjustmentLayer','timeRemapEnabled','audioEnabled',
                  'guideLayer','collapseTransformation','solo','shy','locked','blendingMode'];
  for (var ai = 0; ai < attrKeys.length; ai++) pushAttr(attrKeys[ai]);
  snapshot.layerAttrs = attrs;

  var refsOut = {};
  var layerNamesByIndex = _layerNameMap(comp);

  // transform
  if (on('transform', true)) {
    try {
      var tg = layer.property('ADBE Transform Group');
      if (tg) {
        var tNode = _serializeNode(tg, opts, 0, 2);
        _harvestRefs(tNode, layerNamesByIndex, refsOut);
        // Anchor relative — convenience for coord-remap on apply
        try {
          var anchor = tg.property('ADBE Anchor Point');
          if (anchor && snapshot.source.sourceWidth && snapshot.source.sourceHeight) {
            var av = anchor.value;
            if (_isArray(av) && av.length >= 2) {
              snapshot.anchorRelative = [av[0] / snapshot.source.sourceWidth,
                                          av[1] / snapshot.source.sourceHeight];
            }
          }
        } catch (eAR) {}
        snapshot.transform = tNode;
      }
    } catch (eTr) {}
  }

  // effects (only if any)
  if (on('effects', true)) {
    try {
      var ep = layer.property('ADBE Effect Parade');
      if (ep && ep.numProperties > 0) {
        var eNode = _serializeNode(ep, opts, 0, 5);
        _harvestRefs(eNode, layerNamesByIndex, refsOut);
        snapshot.effects = eNode;
      }
    } catch (eEf) {}
  }

  // masks
  if (on('masks', true)) {
    try {
      var mg = layer.property('ADBE Mask Parade');
      if (mg && mg.numProperties > 0) {
        snapshot.masks = _serializeNode(mg, opts, 0, 4);
      }
    } catch (eMk) {}
  }

  // text
  if (on('text', true) && (layer instanceof TextLayer)) {
    try {
      var tp = layer.property('ADBE Text Properties');
      var txt = {};
      try {
        var docProp = tp.property('ADBE Text Document');
        var doc = docProp.value;
        txt.sourceText = {
          text: _safeProp(doc, 'text', ''),
          fontSize: _safeProp(doc, 'fontSize', 0),
          font: _safeProp(doc, 'font', '')
        };
        try { txt.sourceText.fillColor = doc.fillColor; } catch (eFc) {}
      } catch (eDoc) {}
      try {
        var ans = tp.property('ADBE Text Animators');
        if (ans && ans.numProperties > 0) {
          var aNode = _serializeNode(ans, opts, 0, 6);
          _harvestRefs(aNode, layerNamesByIndex, refsOut);
          txt.animators = aNode;
        }
      } catch (eA) {}
      if (txt.sourceText || txt.animators) snapshot.text = txt;
    } catch (eT) {}
  }

  // timeRemap
  if (on('timeRemap', true)) {
    try {
      if (_safeProp(layer, 'timeRemapEnabled', false)) {
        var trProp = layer.property('ADBE Time Remapping');
        if (trProp) snapshot.timeRemap = _serializeNode(trProp, opts, 0, 0);
      }
    } catch (eTR) {}
  }

  // audio
  if (on('audio', true)) {
    try {
      var ag = layer.property('ADBE Audio Group');
      if (ag) {
        var aud = _serializeNode(ag, opts, 0, 2);
        if (aud && aud.children && aud.children.length) snapshot.audio = aud;
      }
    } catch (eAu) {}
  }

  // markers
  if (on('markers', true)) {
    var markers = _collectMarkersFromLayer(layer);
    if (markers.length) snapshot.markers = markers;
  }

  // parentChain
  if (on('parentChain', true)) {
    var chain = _collectParentChain(layer, 10);
    if (chain.length) snapshot.parentChain = chain;
  }

  // trackMatte
  if (on('trackMatte', true)) {
    try {
      var tmt = layer.trackMatteType;
      if (tmt && tmt !== TrackMatteType.NO_TRACK_MATTE) {
        // Map enum back to canonical mode-name we can resolve on apply.
        var modeName = 'alpha';
        try {
          if      (tmt === TrackMatteType.ALPHA)          modeName = 'alpha';
          else if (tmt === TrackMatteType.ALPHA_INVERTED) modeName = 'alphaInverted';
          else if (tmt === TrackMatteType.LUMA)           modeName = 'luma';
          else if (tmt === TrackMatteType.LUMA_INVERTED)  modeName = 'lumaInverted';
        } catch (eMd) {}
        var matteName = null;
        try {
          var above = layer.index > 1 ? comp.layer(layer.index - 1) : null;
          if (above) matteName = _safeProp(above, 'name', null);
        } catch (eAb) {}
        snapshot.trackMatte = {
          mode: modeName,
          sourceLayerName: matteName
        };
        if (matteName) refsOut[matteName] = 1;
      }
    } catch (eTM) {}
  }

  // referencedLayerNames — dedup keys from refsOut, drop self-name
  var refList = [];
  for (var k in refsOut) {
    if (refsOut.hasOwnProperty(k) && k !== snapshot.source.layerName) refList.push(k);
  }
  if (refList.length) snapshot.referencedLayerNames = refList;

  return snapshot;
}

// ── Apply engine ──────────────────────────────────────────────────────────

function _findLayerByName(comp, name) {
  if (!name) return null;
  for (var i = 1; i <= comp.numLayers; i++) {
    try { if (comp.layer(i).name === name) return comp.layer(i); } catch (e) {}
  }
  return null;
}

function _findCompById(id) {
  if (id == null) return null;
  var p = app.project;
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      if (it instanceof CompItem && _safeProp(it, 'id', -1) === id) return it;
    } catch (e) {}
  }
  return null;
}

function _findCompByName(name) {
  if (!name) return null;
  var p = app.project;
  for (var i = 1; i <= p.numItems; i++) {
    try {
      var it = p.item(i);
      if (it instanceof CompItem && it.name === name) return it;
    } catch (e) {}
  }
  return null;
}

// Apply keyframes & static values for a single property by walking node.
function _applyAnimNode(prop, node, comp, opts, warningsOut) {
  if (!prop || !node) return;
  // Expression first (since setting value can break expression semantics)
  if (node.expression && opts.applyExpressions !== false) {
    try { prop.expression = node.expression; } catch (eEx) {
      warningsOut.push('Failed to set expression on ' + (node.name || node.matchName) + ': ' + (eEx.message || eEx));
    }
  }
  // Keyframes
  if (node.keyframes && node.keyframes.length) {
    for (var i = 0; i < node.keyframes.length; i++) {
      var k = node.keyframes[i];
      try { prop.setValueAtTime(k.time, k.value); } catch (eKv) { continue; }
      var kIdx = -1;
      try { kIdx = prop.nearestKeyIndex(k.time); } catch (eKi) {}
      if (kIdx > 0) {
        try {
          var iIn = (k.interpIn  === 'linear') ? KeyframeInterpolationType.LINEAR :
                    (k.interpIn  === 'hold')   ? KeyframeInterpolationType.HOLD   :
                                                 KeyframeInterpolationType.BEZIER;
          var iOut= (k.interpOut === 'linear') ? KeyframeInterpolationType.LINEAR :
                    (k.interpOut === 'hold')   ? KeyframeInterpolationType.HOLD   :
                                                 KeyframeInterpolationType.BEZIER;
          prop.setInterpolationTypeAtKey(kIdx, iIn, iOut);
        } catch (eIn) {}
        if (k.easeIn && k.easeOut && k.easeIn.length && k.easeOut.length) {
          try {
            var ins = [], outs = [];
            for (var ei = 0; ei < k.easeIn.length;  ei++) ins.push(_newEase(k.easeIn[ei].speed,  k.easeIn[ei].influence));
            for (var eo = 0; eo < k.easeOut.length; eo++) outs.push(_newEase(k.easeOut[eo].speed, k.easeOut[eo].influence));
            prop.setTemporalEaseAtKey(kIdx, ins, outs);
          } catch (eEs) {}
        }
      }
    }
  } else if (!node.expression && node.value !== undefined) {
    // Static value
    try { prop.setValue(node.value); } catch (eSv) {}
  }
}

// Walk a serialized group node (transform / effect-parade / animators) and
// apply leaf values onto matching properties of `targetGroup`.
function _applyGroupNode(targetGroup, sourceNode, comp, opts, warningsOut) {
  if (!sourceNode || !sourceNode.children) return;
  for (var i = 0; i < sourceNode.children.length; i++) {
    var child = sourceNode.children[i];
    var tProp = null;
    try { tProp = _findChild(targetGroup, child.matchName, 1) || _findChild(targetGroup, child.name, 1); } catch (eF) {}
    if (!tProp) {
      warningsOut.push('Property not found on target: ' + (child.name || child.matchName));
      continue;
    }
    var isLeaf = false;
    try { isLeaf = (tProp.propertyType === PropertyType.PROPERTY); } catch (eK) {}
    if (isLeaf) {
      _applyAnimNode(tProp, child, comp, opts, warningsOut);
    } else {
      _applyGroupNode(tProp, child, comp, opts, warningsOut);
    }
  }
}

function _wipeKeyframes(prop) {
  try {
    while (prop.numKeys > 0) prop.removeKey(1);
  } catch (e) {}
}

function _wipeGroupKeys(group) {
  if (!group) return;
  var n = 0; try { n = group.numProperties; } catch (e) { return; }
  for (var i = 1; i <= n; i++) {
    try {
      var c = group.property(i);
      if (!c) continue;
      if (c.propertyType === PropertyType.PROPERTY) {
        _wipeKeyframes(c);
        try { if (c.expression) c.expression = ''; } catch (eEx) {}
      } else {
        _wipeGroupKeys(c);
      }
    } catch (eIt) {}
  }
}

function _wipeEffectsOnLayer(layer) {
  try {
    var ep = layer.property('ADBE Effect Parade');
    while (ep && ep.numProperties > 0) ep.property(1).remove();
  } catch (e) {}
}

function _wipeMarkersOnLayer(layer) {
  try {
    var mp = layer.property('ADBE Marker');
    while (mp && mp.numKeys > 0) mp.removeKey(1);
  } catch (e) {}
}

function _addEffectFromNode(layer, effectNode, comp, opts, warningsOut) {
  var ep = null;
  try { ep = layer.property('ADBE Effect Parade'); } catch (e) { return null; }
  if (!ep) return null;
  var fx = null;
  try { fx = ep.addProperty(effectNode.matchName); } catch (e1) {
    try { fx = ep.addProperty(effectNode.name); } catch (e2) {
      warningsOut.push('Could not add effect: ' + (effectNode.matchName || effectNode.name));
      return null;
    }
  }
  if (effectNode.name && effectNode.name !== fx.name) {
    try { fx.name = effectNode.name; } catch (eN) {}
  }
  // Apply each child property
  if (effectNode.children) {
    for (var i = 0; i < effectNode.children.length; i++) {
      var ch = effectNode.children[i];
      var tp = null;
      try { tp = _findChild(fx, ch.matchName, 1) || _findChild(fx, ch.name, 1); } catch (eF) {}
      if (!tp) continue;
      try {
        if (tp.propertyType === PropertyType.PROPERTY) {
          _applyAnimNode(tp, ch, comp, opts, warningsOut);
        } else {
          _applyGroupNode(tp, ch, comp, opts, warningsOut);
        }
      } catch (eApp) {}
    }
  }
  return fx;
}

// Resolve all referencedLayerNames: ensure each exists in target comp.
// If missing — clone from source comp via recursive snapshot+apply.
function _resolveReferencedLayers(snapshot, targetComp, opts, warningsOut, clonedOut) {
  if (!snapshot.referencedLayerNames || !snapshot.referencedLayerNames.length) return;
  var sourceComp = _findCompById(snapshot.source.compId) || _findCompByName(snapshot.source.compName);
  if (!sourceComp) {
    warningsOut.push('Source comp for referenced layers not found; expression refs may break.');
    return;
  }
  for (var i = 0; i < snapshot.referencedLayerNames.length; i++) {
    var name = snapshot.referencedLayerNames[i];
    if (_findLayerByName(targetComp, name)) continue;
    var src = _findLayerByName(sourceComp, name);
    if (!src) { warningsOut.push('Referenced layer "' + name + '" not in source comp; skipped.'); continue; }
    // Clone: copy via duplicate then move; simplest is to use comp.layers methods + applyAnimation
    // We add a Null with the same name and apply the animation snapshot.
    try {
      var subSnap = _buildAnimationSnapshot(src, sourceComp, { include: {} });
      var cloned = null;
      // Best-effort: addNull keeps name; for AV-source layers we'd need source clone, skipped in v1.
      cloned = targetComp.layers.addNull(targetComp.duration);
      cloned.name = name;
      _applyToLayer(cloned, subSnap, targetComp, opts, warningsOut);
      clonedOut.push(name);
    } catch (eCl) {
      warningsOut.push('Failed to clone referenced layer "' + name + '": ' + (eCl.message || eCl));
    }
  }
}

function _resolveParentChain(snapshot, targetLayer, targetComp, opts, warningsOut, clonedOut) {
  if (!snapshot.parentChain || !snapshot.parentChain.length) return;
  // Walk from immediate parent up
  var prevChild = targetLayer;
  for (var i = 0; i < snapshot.parentChain.length; i++) {
    var pInfo = snapshot.parentChain[i];
    var existing = _findLayerByName(targetComp, pInfo.name);
    if (!existing) {
      try {
        existing = targetComp.layers.addNull(targetComp.duration);
        existing.name = pInfo.name;
        clonedOut.push(pInfo.name);
      } catch (eMk) {
        warningsOut.push('Failed to create parent "' + pInfo.name + '": ' + (eMk.message || eMk));
        return;
      }
    }
    try { prevChild.parent = existing; } catch (ePar) {
      warningsOut.push('Failed to link parent "' + pInfo.name + '": ' + (ePar.message || ePar));
    }
    prevChild = existing;
  }
}

function _applyToLayer(targetLayer, snapshot, targetComp, opts, warningsOut) {
  // 1. layerAttrs
  if (snapshot.layerAttrs) {
    for (var k in snapshot.layerAttrs) {
      if (!snapshot.layerAttrs.hasOwnProperty(k)) continue;
      if (!_DIRECT_LAYER_ATTRS.hasOwnProperty(k)) continue;
      try { targetLayer[k] = snapshot.layerAttrs[k]; } catch (e) {}
    }
  }
  // 2. wipe (transform keys + effects + markers + masks)
  if (opts.wipeExisting !== false) {
    try { _wipeGroupKeys(targetLayer.property('ADBE Transform Group')); } catch (e) {}
    _wipeEffectsOnLayer(targetLayer);
    _wipeMarkersOnLayer(targetLayer);
  }
  // 3. transform
  if (snapshot.transform) {
    try {
      var tg = targetLayer.property('ADBE Transform Group');
      _applyGroupNode(tg, snapshot.transform, targetComp, opts, warningsOut);
    } catch (eT) { warningsOut.push('Transform apply: ' + (eT.message || eT)); }
  }
  // 4. effects
  if (snapshot.effects && opts.applyEffects !== false && snapshot.effects.children) {
    for (var ei = 0; ei < snapshot.effects.children.length; ei++) {
      _addEffectFromNode(targetLayer, snapshot.effects.children[ei], targetComp, opts, warningsOut);
    }
  }
  // 5. markers
  if (snapshot.markers && opts.applyMarkers !== false) {
    try {
      var mp = targetLayer.property('ADBE Marker');
      for (var mi = 0; mi < snapshot.markers.length; mi++) {
        var spec = snapshot.markers[mi];
        var mv = new MarkerValue(spec.comment || '');
        if (typeof spec.duration === 'number') mv.duration = spec.duration;
        if (spec.chapter) mv.chapter = spec.chapter;
        if (spec.url)     mv.url = spec.url;
        if (typeof spec.label === 'number') mv.label = spec.label;
        try { mp.setValueAtTime(spec.time, mv); } catch (eMv) {}
      }
    } catch (eMk) {}
  }
  // 6. timeRemap
  if (snapshot.timeRemap && snapshot.timeRemap.keyframes) {
    try {
      targetLayer.timeRemapEnabled = true;
      var trp = targetLayer.property('ADBE Time Remapping');
      _wipeKeyframes(trp);
      _applyAnimNode(trp, snapshot.timeRemap, targetComp, opts, warningsOut);
    } catch (eTR) {}
  }
  // 7. audio (Audio Levels keyframes / mute / etc).
  if (snapshot.audio) {
    try {
      var ap = targetLayer.property('ADBE Audio Group');
      if (ap) {
        _wipeGroupKeys(ap);
        _applyGroupNode(ap, snapshot.audio, targetComp, opts, warningsOut);
      }
    } catch (eAu) { warningsOut.push('Audio apply: ' + (eAu.message || eAu)); }
  }
}

// One-call transfer: source → target inside a single bridge invocation.
// Critical advantage over get+apply: native AE objects (MarkerValue with
// hidden plugin payload like AC's TR In/TR Out parameters, Shape objects
// in mask paths, TextDocument internals) are copied BY REFERENCE without
// JSON round-trip, preserving data scripting can't read explicitly.
function _transferLayerAnimationOne(op) {
  op = op || {};
  // Resolve source
  var src = _resolveCompAndLayer({
    compIndex: op.sourceCompIndex,
    compName:  op.sourceCompName,
    layerIndex: op.sourceLayerIndex,
    layerName:  op.sourceLayerName
  });
  if (!src.layer) throw new Error('transferLayerAnimation: source layer required');

  // Resolve target
  var tgt = _resolveCompAndLayer({
    compIndex: op.targetCompIndex,
    compName:  op.targetCompName,
    layerIndex: op.targetLayerIndex,
    layerName:  op.targetLayerName
  });
  if (!tgt.layer) throw new Error('transferLayerAnimation: target layer required');

  var opts = op.options || {};
  var warnings = [];
  var cloned = [];

  // ADBE Layer Styles always exposes 10 placeholder slots on every layer —
  // check enabled per child instead of numProperties to avoid false warnings.
  try {
    var ls = src.layer.property('ADBE Layer Styles');
    if (ls) {
      var hasActiveStyle = false;
      for (var lsi = 1; lsi <= ls.numProperties; lsi++) {
        var styleProp = null;
        try { styleProp = ls.property(lsi); } catch (eLsi) { continue; }
        if (!styleProp) continue;
        var mn = '';
        try { mn = String(styleProp.matchName || ''); } catch (eMn) { mn = ''; }
        if (mn.indexOf('Blending Options') !== -1) continue;
        try {
          if (styleProp.enabled === true) { hasActiveStyle = true; break; }
        } catch (eEn) {}
      }
      if (hasActiveStyle) {
        warnings.push('Source has Layer Styles — they may not transfer fully (AE scripting limitation). ' +
                      'If target also comes from the same PSD, its own styles remain intact.');
      }
    }
  } catch (eLs) {}

  // Build snapshot for non-marker data + apply
  var snap = _buildAnimationSnapshot(src.layer, src.comp, { include: {} });
  // Strip markers from snapshot — we'll copy by reference below
  delete snap.markers;

  _resolveReferencedLayers(snap, tgt.comp, opts, warnings, cloned);
  if (opts.applyParents !== false) {
    _resolveParentChain(snap, tgt.layer, tgt.comp, opts, warnings, cloned);
  }
  _applyToLayer(tgt.layer, snap, tgt.comp, opts, warnings);

  // Copy markers BY REFERENCE — preserves AC's hidden parameters
  if (opts.applyMarkers !== false) {
    try {
      var srcMP = src.layer.property('ADBE Marker');
      var tgtMP = tgt.layer.property('ADBE Marker');
      if (srcMP && tgtMP) {
        // wipe target markers first
        try { while (tgtMP.numKeys > 0) tgtMP.removeKey(1); } catch (eW) {}
        for (var mi = 1; mi <= srcMP.numKeys; mi++) {
          try {
            var mt = srcMP.keyTime(mi);
            var mv = srcMP.keyValue(mi);  // native MarkerValue, hidden data intact
            tgtMP.setValueAtTime(mt, mv);
          } catch (eM) { warnings.push('Marker ' + mi + ' transfer failed: ' + (eM.message || eM)); }
        }
      }
    } catch (eMP) {}
  }

  // Track matte — auto-clone source matte layer if missing in target.
  if (opts.applyTrackMatte !== false && snap.trackMatte && snap.trackMatte.sourceLayerName) {
    try {
      var matteName = snap.trackMatte.sourceLayerName;
      var matteSrc = _findLayerByName(tgt.comp, matteName);

      // If missing in target, clone from source comp (same logic as
      // _resolveReferencedLayers for expression-refs).
      if (!matteSrc) {
        var sourceComp = _findCompById(snap.source.compId) || _findCompByName(snap.source.compName);
        if (sourceComp) {
          var srcMatte = _findLayerByName(sourceComp, matteName);
          if (srcMatte) {
            try {
              var matteSnap = _buildAnimationSnapshot(srcMatte, sourceComp, { include: {} });
              matteSrc = tgt.comp.layers.addNull(tgt.comp.duration);
              matteSrc.name = matteName;
              _applyToLayer(matteSrc, matteSnap, tgt.comp, opts, warnings);
              cloned.push(matteName);
              if (!(srcMatte instanceof AVLayer && srcMatte.nullLayer)) {
                warnings.push('Track matte source "' + matteName +
                  '" was a visual layer; cloned as null with animation only. ' +
                  'Re-link the original footage/precomp manually if visual is needed.');
              }
            } catch (eClone) {
              warnings.push('Failed to clone track matte source "' + matteName + '": ' + (eClone.message || eClone));
            }
          } else {
            warnings.push('Track matte source "' + matteName + '" not found in source comp; skipped.');
          }
        }
      }

      // Position above target + activate trackMatteType.
      if (matteSrc) {
        try { matteSrc.moveBefore(tgt.layer); } catch (eMb) {}
        try {
          var modeMap = {
            'alpha':         TrackMatteType.ALPHA,
            'alphaInverted': TrackMatteType.ALPHA_INVERTED,
            'luma':          TrackMatteType.LUMA,
            'lumaInverted':  TrackMatteType.LUMA_INVERTED
          };
          var resolvedMode = modeMap[snap.trackMatte.mode];
          if (resolvedMode) tgt.layer.trackMatteType = resolvedMode;
        } catch (eMode) { warnings.push('Track matte mode apply: ' + (eMode.message || eMode)); }
      }
    } catch (eTM) { warnings.push('Track matte: ' + (eTM.message || eTM)); }
  }

  // Zero-noise: omit warnings field entirely when empty so the model has no
  // hook to comment on a non-issue.
  var _result = {
    source: { compName: src.comp.name, layerIndex: src.layer.index, layerName: src.layer.name },
    target: { compName: tgt.comp.name, layerIndex: tgt.layer.index, layerName: tgt.layer.name },
    clonedLayers: cloned
  };
  if (warnings.length) _result.warnings = warnings;
  return _result;
}

AEAgent.transferLayerAnimation = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_transferLayerAnimationOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Remove markers from a layer.
// op: { layerIndex|layerName, compIndex?|compName?, mode: 'all'|'byTime'|'byIndex',
//       time?, keyIndex?, tolerance? }
function _removeMarkersOne(op) {
  op = op || {};
  var ctx = _requireLayer(op);
  var mp = null;
  try { mp = ctx.layer.property('ADBE Marker'); } catch (e) {}
  if (!mp) throw new Error('removeMarkers: layer has no marker property');

  var mode = op.mode || 'all';
  var removed = 0;

  if (mode === 'all') {
    while (mp.numKeys > 0) {
      try { mp.removeKey(1); removed++; } catch (e) { break; }
    }
  } else if (mode === 'byIndex') {
    var ki = op.keyIndex;
    if (typeof ki !== 'number' || ki < 1) throw new Error('removeMarkers: keyIndex required for mode "byIndex"');
    try { mp.removeKey(ki); removed = 1; } catch (eIk) { throw new Error('removeMarkers: invalid keyIndex'); }
  } else if (mode === 'byTime') {
    if (typeof op.time !== 'number') throw new Error('removeMarkers: time required for mode "byTime"');
    var tol = (typeof op.tolerance === 'number') ? op.tolerance : 0.05;
    for (var i = mp.numKeys; i >= 1; i--) {
      try {
        var t = mp.keyTime(i);
        if (Math.abs(t - op.time) <= tol) { mp.removeKey(i); removed++; }
      } catch (eIt) {}
    }
  } else {
    throw new Error('removeMarkers: mode must be "all", "byTime", or "byIndex"');
  }

  return {
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    mode: mode,
    removed: removed
  };
}

AEAgent.removeMarkers = function (args) {
  args = args || {};
  var ops = args.operations;
  if (!_isArray(ops) || ops.length === 0) return _errStr('operations: non-empty array required');
  var results = [];
  for (var i = 0; i < ops.length; i++) {
    try { results.push(_removeMarkersOne(ops[i])); }
    catch (e) {
      return _errStrRollback('Batch failed at op ' + (i + 1) + '/' + ops.length + ': ' +
                             (e && e.message || String(e)) +
                             '. Nothing applied; fix and retry the whole batch.');
    }
  }
  return _okStr(_stringify({ results: results, count: results.length }));
};

// Recursive walker that returns the full structural tree of a property —
// matchName, name, kind (group/property), numKeys, optionally value. Used as
// ground truth when building paths; eliminates guessing about AE's internal
// hierarchy.
function _dumpPropTree(prop, depth, maxDepth, includeValues) {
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
    node.canSetValue = _safeProp(prop, 'canSetValue', false);
    node.canSetExpression = _safeProp(prop, 'canSetExpression', false);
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
          node.children.push(_dumpPropTree(prop.property(i), depth + 1, maxDepth, includeValues));
        } catch (eIt) {}
      }
    }
  }
  return node;
}

// args: { layerIndex?|layerName?, compIndex?|compName?,
//         propertyPath?: string (optional — start from this sub-path; default
//                       starts from the layer root), maxDepth?: int (default 4),
//         includeValues?: bool (default false) }
AEAgent.dumpPropertyTree = function (args) {
  args = args || {};
  var ctx = _requireLayer(args);
  var maxDepth = (typeof args.maxDepth === 'number') ? args.maxDepth : 4;
  var includeValues = (args.includeValues === true);
  var startProp = ctx.layer;
  if (typeof args.propertyPath === 'string' && args.propertyPath.length) {
    startProp = _walkPropertyPath(ctx.layer, args.propertyPath);
  }
  var startName = (startProp === ctx.layer) ? ctx.layer.name : (_safeProp(startProp, 'name', '?'));
  return _okStr(_stringify({
    layer: { index: ctx.layer.index, name: ctx.layer.name },
    rootName: startName,
    rootMatchName: (startProp === ctx.layer) ? null : _safeProp(startProp, 'matchName', null),
    tree: _dumpPropTree(startProp, 0, maxDepth, includeValues)
  }));
};

function aeagent_call(method, argsJson, isMutation) {
  // isMutation is sourced from the mutation:bool field in tools_catalog.js
  // entry, propagated through mcp_server.js → cs.js → here. true → wrap in
  // beginUndoGroup so a single Ctrl+Z reverts the whole tool call.
  isMutation = (isMutation === true);
  if (isMutation) app.beginUndoGroup('AE-AI-Agent: ' + method);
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
    if (isMutation) {
      try { app.endUndoGroup(); } catch (eEnd) {}
      // If the method explicitly requested rollback (atomic-batch failure
      // with partial state applied), undo the group we just closed.
      if (result && result.indexOf('"rollback":true') !== -1) {
        try { app.executeCommand(app.findMenuCommandId('Undo')); } catch (eU) {}
      }
    }
  }
  return result;
}

function aeagent_loaded() { return 'aeagent_bridge_v33'; }

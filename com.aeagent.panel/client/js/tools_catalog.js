// Single source of truth for every panel-side aspect of an MCP tool.
// Adding a new tool = ONE entry here + one JSX method in host/bridge.jsx.
//
// Entry fields:
//   mutation     — REQUIRED. true wraps the call in app.beginUndoGroup (one Ctrl+Z
//                  reverts it); bridge.jsx keys undo off this flag, not a whitelist.
//   inputSchema  — fn(z) → Zod shape, built lazily once mcp_server.js loads zod.
//   labels       — active/done: Russian status-line text, <= 30 chars each.
//   waitingState — Lottie segment group in plugin_loops.json for the live indicator;
//                  defaults to 'working'. Player resolves `<value>_enter`/`_loop`/`_exit`.
//
// Entries with no `labels` fall back to generic "Выполняю «name»…" / "Готово: name".
(function (global) {
  'use strict';

  // Labels stay laconic (verb + noun, no args/paths) to keep the status row clean.
  // Effects are the exception: the effect name is informative, so clean it up
  // ("ADBE Gaussian Blur 2" → "Gaussian Blur") for the label.
  function effectFriendlyName(args) {
    if (!args) return '';
    var n = args.name || args.identifier || args.matchName || '';
    if (!n) return '';
    n = String(n)
      .replace(/^ADBE\s+/, '')
      .replace(/Custom$/, '')    // "CurvesCustom" → "Curves"
      .replace(/\s+\d+$/, '');   // drop trailing version " 2"
    return n;
  }

  var TOOLS = [
    // ── Read-only ───────────────────────────────────────────────────────────
    {
      name: 'ae_get_project_summary',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'getProjectSummary',
      title: 'AE: project summary',
      description: 'Returns a list of all project items (compositions, footage, ' +
                   'folders) with their parameters — use this to discover what comps ' +
                   'and footage exist in the project. Read-only.',
      inputSchema: function () { return {}; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_project_summary'); },
        done:   function () { return AEAgentL10n.t('status.done_get_project_summary'); }
      }
    },
    {
      name: 'ae_dump_property_tree',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'dumpPropertyTree',
      title: 'AE: dump property tree',
      description: 'Read-only introspection — returns the recursive property tree ' +
                   'of a layer (or sub-property if propertyPath is given). Each node has ' +
                   '`name`, `matchName`, `kind` (property/namedGroup/indexedGroup), ' +
                   '`childCount`, and for leaf properties also numKeys/canSetValue/canSetExpression. ' +
                   'USE THIS when you are unsure about AE\'s internal property hierarchy ' +
                   'before constructing paths for ae_set_keyframe / ae_set_property / etc. ' +
                   'For example, dump a text layer to see exact names of animator children ' +
                   '(Selectors group, Range Selector children) before animating.',
      inputSchema: function (z) { return {
        layerIndex:    z.number().int().positive().optional(),
        layerName:     z.string().optional(),
        compName:      z.string().optional(),
        compIndex:     z.number().int().positive().optional(),
        propertyPath:  z.string().optional().describe('Start from this path; omit for layer root.'),
        maxDepth:      z.number().int().min(1).max(8).optional().describe('Default 4.'),
        includeValues: z.boolean().optional().describe('Include current values for leaf properties. Default false.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_dump_property_tree'); },
        done:   function () { return AEAgentL10n.t('status.done_dump_property_tree'); }
      }
    },
    {
      name: 'ae_get_selection',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'getSelection',
      title: 'AE: get selection',
      description: 'Read-only. Returns the active comp and the layers the user ' +
                   'has currently selected in the timeline. Use this FIRST when ' +
                   'the user refers to "this layer", "these layers", "selected", ' +
                   '"выделенный", "выделенные" — to find out which layer(s) they ' +
                   'mean. Returns {comp:{id,name}, selectedCount, selectedLayers:[{index,name,kind}]}.',
      inputSchema: function () { return {}; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_selection'); },
        done:   function () { return AEAgentL10n.t('status.done_get_selection'); }
      }
    },
    {
      name: 'ae_get_comp_info',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'getCompInfo',
      title: 'AE: composition info',
      description: 'Read-only. Returns full metadata for ONE composition ' +
                   '(id, name, width, height, pixelAspect, frameRate, duration, ' +
                   'workArea, bgColor) plus a flat layer list with ' +
                   '{index, name, kind, enabled, inPoint, outPoint, parentIndex}. ' +
                   'Defaults to the active comp if compIndex/compName omitted. ' +
                   'Use ae_get_layer_info for per-layer detail (keyframes, effects, etc.). ' +
                   'NOTE on compIndex: it is the project-item-index — the position of the ' +
                   'item in the Project panel (compositions, footage, folders are all ' +
                   'numbered together). It is NOT "the Nth composition". If unsure of ' +
                   'the right index, call ae_get_project_summary first to see all items. ' +
                   'If the response has `resolved: false`, the requested item was not a ' +
                   'composition — pick an itemIndex from `available_compositions` and call again.',
      inputSchema: function (z) { return {
        compIndex: z.number().int().positive().optional().describe('Project-item-index (position in Project panel, mixed across all item types). Default: active comp.'),
        compName:  z.string().optional().describe('Comp name. Alternative to compIndex.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_comp_info'); },
        done:   function () { return AEAgentL10n.t('status.done_get_comp_info'); }
      }
    },
    {
      name: 'ae_get_layer_info',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'getLayerInfo',
      title: 'AE: layer info',
      description: 'Read-only. Returns info about a single layer. ' +
                   'WITHOUT `include` — lightweight base only (kind, name, ' +
                   'in/out, startTime, stretch, 3D flag, parent, etc.). ' +
                   'Pass `include` flags to pull deeper sections — Claude pays ' +
                   'tokens only for what it actually needs:\n' +
                   '  • transform — Transform group (Position/Scale/Rotation/Anchor/Opacity)\n' +
                   '  • effects — recursive effects tree with all properties\n' +
                   '  • masks — mask paths and properties\n' +
                   '  • text — text doc + text animators (TextLayer only)\n' +
                   '  • timeRemap — Time Remap property (only if enabled)\n' +
                   '  • audio — audio group (levels)\n' +
                   '  • keyframes — for any included section, also include keyframes per property: ' +
                   '[{keyIndex, time, value, easeIn[], easeOut[], interpIn, interpOut}]\n' +
                   '  • expressions — for any included section, also include expression text per property\n' +
                   'TYPICAL: for animation-clone or "describe everything" use include: ' +
                   '{transform:true, effects:true, keyframes:true, expressions:true}.',
      inputSchema: function (z) { return {
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compIndex:  z.number().int().positive().optional(),
        compName:   z.string().optional(),
        include:    z.object({
          transform:   z.boolean().optional(),
          effects:     z.boolean().optional(),
          masks:       z.boolean().optional(),
          text:        z.boolean().optional(),
          timeRemap:   z.boolean().optional(),
          audio:       z.boolean().optional(),
          keyframes:   z.boolean().optional().describe('Include keyframe arrays where present.'),
          expressions: z.boolean().optional().describe('Include expression text where present.')
        }).optional().describe('Scope flags. Omit for lightweight base info.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_layer_info'); },
        done:   function () { return AEAgentL10n.t('status.done_get_layer_info'); }
      }
    },

    // ── Base writes ─────────────────────────────────────────────────────────
    {
      name: 'ae_set_property',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setProperty',
      title: 'AE: set layer property',
      description: 'Sets one or more property values on layers. Batch independent property changes ' +
                   'via `operations`. propertyPath can be either: ' +
                   '(A) A DOTTED PATH through the AE property tree — e.g. "Transform.Position", ' +
                   '"Transform.Scale", "Opacity", "Effects.Gaussian Blur.Blurriness", ' +
                   '"Text.Animators.Animator 1.Selectors.1.Offset", "Masks.Mask 1.Mask Feather". ' +
                   'Value must match property type: number for scalar (Opacity, Rotation), ' +
                   '[x,y] for 2D, [x,y,z] for 3D, [r,g,b] for color. ' +
                   '(B) A SINGLE-SEGMENT layer-direct attribute name — e.g. "inPoint", "outPoint", ' +
                   '"startTime", "stretch", "name", "label", "enabled", "solo", "shy", "locked", ' +
                   '"motionBlur", "threeDLayer", "adjustmentLayer", "timeRemapEnabled", "audioEnabled", ' +
                   '"environmentLayer", "guideLayer", "collapseTransformation". ' +
                   'Mode: "auto" (default) sets keyframe at current time if property is animated, ' +
                   'else static value; "replace" clears all keyframes then sets value; ' +
                   '"atTime" forces setValueAtTime(comp.time, value). Mode applies to tree paths only. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          value:        z.any().describe('New value. Number, array [x,y] or [x,y,z], or [r,g,b].'),
          layerIndex:   z.number().int().positive().optional().describe('Layer index in comp (1-based).'),
          layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
          compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
          compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.'),
          mode:         z.enum(['auto', 'replace', 'atTime']).optional().describe('Default "auto".')
        })).min(1).describe('Array of property changes.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_set_property_multi', { count: n }) : AEAgentL10n.t('status.active_set_property_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_set_property_multi', { count: n }) : AEAgentL10n.t('status.done_set_property_one');
        }
      }
    },
    {
      name: 'ae_set_expression',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setExpression',
      title: 'AE: set expression',
      description: 'Sets or removes expressions on layer properties. Batch via `operations`. ' +
                   'Pass an empty string ("") in `expression` to REMOVE an existing expression. ' +
                   'Common patterns: `wiggle(freq, amp, octaves?, ampMult?)`, ' +
                   '`loopOut("cycle"|"pingpong"|"offset"|"continue", numKeyframes?)`, ' +
                   '`loopIn(...)`, `thisComp.layer("Null 1").transform.position`, `time*N`, ' +
                   '`thisComp.layer("Ctrl").effect("Slider")("Slider")` — rig-driven via Expression Control effects ' +
                   '(create those via ae_apply_effect with matchName "ADBE Slider Control" / "ADBE Point Control" / ' +
                   '"ADBE Angle Control" / "ADBE Checkbox Control" / "ADBE Color Control" / "ADBE Layer Control" / ' +
                   '"ADBE Point3D Control"). Property must support expressions (most do; checked via canSetExpression). ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          expression:   z.string().describe('Expression code. Empty string "" removes existing expression.'),
          layerIndex:   z.number().int().positive().optional().describe('Layer index (1-based).'),
          layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
          compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
          compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.')
        })).min(1).describe('Array of expression assignments.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_set_expression_multi', { count: n }) : AEAgentL10n.t('status.active_set_expression_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_set_expression_multi', { count: n }) : AEAgentL10n.t('status.done_set_expression_one');
        }
      }
    },
    {
      name: 'ae_eval_jsx',
      mutation: true,
      jsxMethod: 'evalRaw',
      title: 'AE: run raw JSX (escape hatch)',
      description: 'Executes raw ExtendScript code inside After Effects. ' +
                   'USE ONLY when no bounded tool fits — prefer the dedicated ae_* tools ' +
                   'for typical operations. ' +
                   'The code runs as a function body — return a value to get it back. ' +
                   'Has full AE scripting access (app.project, layers, render queue, etc.). ' +
                   'IMPORTANT: AE 26 ExtendScript on this user\'s machine has NO native JSON object — ' +
                   'do NOT use JSON.stringify or JSON.parse in your code. ' +
                   'IMPORTANT: AE collections are 1-based — use app.project.item(N) and comp.layer(N) directly; ' +
                   'do NOT subtract 1 from compIndex/layerIndex/itemIndex, they are already 1-based and pass straight to .item()/.layer().',
      inputSchema: function (z) { return {
        code: z.string().describe('ExtendScript code body. Last expression is returned.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_eval_jsx'); },
        done:   function () { return AEAgentL10n.t('status.done_eval_jsx'); }
      }
    },

    // ── Layer creation ──────────────────────────────────────────────────────
    {
      name: 'ae_create_text',
      mutation: true,
      category: 'Text & Create',
      jsxMethod: 'createText',
      title: 'AE: create text layer',
      description: 'Creates one or more text layers. Pass an array in `operations` — batch independent ' +
                   'creations in a single call. Color is RGB 0..1 (NOT 0..255). Position is [x, y] in ' +
                   'comp pixels. fontFamily uses PostScript names (e.g., "ArialMT", "HelveticaNeue-Bold"); ' +
                   'omit to use AE\'s default — do NOT guess "Arial" since it may not be installed. ' +
                   'alignment: left|center|right. The whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          text:       z.string().describe('Text content. Example: "Hello"'),
          fontFamily: z.string().optional().describe('PostScript font name. Omit if unsure.'),
          fontSize:   z.number().positive().optional().describe('Pixels. Default: AE default (~50).'),
          color:      z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] each 0..1. Default white.'),
          position:   z.array(z.number()).length(2).optional().describe('[x,y] in comp px. Default: comp center.'),
          alignment:  z.enum(['left', 'center', 'right']).optional(),
          startTime:  z.number().optional().describe('Layer start time in seconds.'),
          duration:   z.number().positive().optional().describe('Layer duration in seconds.'),
          compName:   z.string().optional().describe('Target comp name. If omitted, uses active comp.'),
          compIndex:  z.number().int().positive().optional().describe('Target comp index (1-based).')
        })).min(1).describe('Array of text layers to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_create_text_multi', { count: n }) : AEAgentL10n.t('status.active_create_text_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_create_text_multi', { count: n }) : AEAgentL10n.t('status.done_create_text_one');
        }
      }
    },
    {
      name: 'ae_create_shape',
      mutation: true,
      category: 'Shape & Create',
      jsxMethod: 'createShape',
      title: 'AE: create shape layer',
      description: 'Creates one or more shape layers, each with one primitive (rectangle, ellipse, ' +
                   'polygon, or star). Batch independent shapes via the `operations` array. ' +
                   'Colors are RGB 0..1. Size is [width, height] for rect/ellipse; for star/polygon ' +
                   'size[0]/2 is used as outer radius. strokeWidth=0 disables stroke. ' +
                   'For polygon/star, "points" sets number of corners (default 5). Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          shapeType:   z.enum(['rectangle', 'ellipse', 'polygon', 'star']),
          name:        z.string().optional().describe('Layer name.'),
          size:        z.array(z.number()).length(2).optional().describe('[w,h] in px. Default [200,200].'),
          position:    z.array(z.number()).length(2).optional().describe('[x,y]. Default comp center.'),
          fillColor:   z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1. Default red.'),
          strokeColor: z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1. Default black.'),
          strokeWidth: z.number().min(0).optional().describe('Stroke px. 0 = no stroke (default).'),
          points:      z.number().int().min(3).optional().describe('Polygon/star corner count. Default 5.'),
          startTime:   z.number().optional(),
          duration:    z.number().positive().optional(),
          compName:    z.string().optional(),
          compIndex:   z.number().int().positive().optional()
        })).min(1).describe('Array of shapes to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_create_shape_multi', { count: n }) : AEAgentL10n.t('status.active_create_shape_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_create_shape_multi', { count: n }) : AEAgentL10n.t('status.done_create_shape_one');
        }
      }
    },
    {
      name: 'ae_create_camera',
      mutation: true,
      category: '3D',
      jsxMethod: 'createCamera',
      title: 'AE: create camera',
      description: 'Creates one or more 3D cameras. Batch independent cameras via `operations`. ' +
                   'By default each is two-node (looks at point of interest). Pass oneNode=true for ' +
                   'a one-node camera (no point of interest). zoom is in pixels (focal length). ' +
                   'position/pointOfInterest are [x,y,z]. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:            z.string().optional().describe('Default "Camera".'),
          oneNode:         z.boolean().optional().describe('true = one-node, false (default) = two-node.'),
          zoom:            z.number().positive().optional().describe('Camera zoom in pixels.'),
          position:        z.array(z.number()).length(3).optional().describe('[x,y,z] camera position.'),
          pointOfInterest: z.array(z.number()).length(3).optional().describe('[x,y,z] target. Two-node only.'),
          startTime:       z.number().optional(),
          duration:        z.number().positive().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional()
        })).min(1).describe('Array of cameras to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_create_camera_multi', { count: n }) : AEAgentL10n.t('status.active_create_camera_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_create_camera_multi', { count: n }) : AEAgentL10n.t('status.done_create_camera_one');
        }
      }
    },
    {
      name: 'ae_create_light',
      mutation: true,
      category: '3D',
      jsxMethod: 'createLight',
      title: 'AE: create light',
      description: 'Creates one or more light layers. Batch independent lights via `operations`. ' +
                   'lightType: parallel (sun-like, directional), spot (cone), point (omnidirectional), ' +
                   'ambient (global, no position). color is RGB 0..1. intensity is percentage ' +
                   '(e.g., 100 = default brightness). Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:      z.string().optional().describe('Default "Light".'),
          lightType: z.enum(['parallel', 'spot', 'point', 'ambient']).optional().describe('Default "point".'),
          color:     z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1.'),
          intensity: z.number().optional().describe('Light intensity percent (default ~100).'),
          position:  z.array(z.number()).length(3).optional().describe('[x,y,z]. Ignored for ambient.'),
          startTime: z.number().optional(),
          duration:  z.number().positive().optional(),
          compName:  z.string().optional(),
          compIndex: z.number().int().positive().optional()
        })).min(1).describe('Array of lights to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_create_light_multi', { count: n }) : AEAgentL10n.t('status.active_create_light_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_create_light_multi', { count: n }) : AEAgentL10n.t('status.done_create_light_one');
        }
      }
    },

    // ── Keyframes ─────────────────────────────────────────────────────────────
    {
      name: 'ae_set_keyframe',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setKeyframe',
      title: 'AE: set keyframe',
      description: 'Creates/updates keyframes and/or configures their interpolation (ease). ' +
                   'Batch via `operations`. Three modes per op:\n' +
                   '1) Set value: pass `value` + `time`. Optionally include `interpolation` to ease ' +
                   'the new keyframe in the same call (saves a second turn for the common animation flow).\n' +
                   '2) Configure ease on existing keyframe: pass `interpolation` + `time` or `keyIndex` (no `value`).\n' +
                   '3) Apply ease to ALL keyframes on a property: pass `applyToAll: true` + `interpolation`.\n' +
                   'propertyPath uses the same dotted form as ae_set_property. time is in seconds. ' +
                   'value matches the property type (number/[x,y]/[x,y,z]/[r,g,b]). ' +
                   'interpolation.type: "easyEase" (F9), "easyEaseIn", "easyEaseOut", "linear", "hold". ' +
                   'For fine-tuning bezier, optionally pass interpolation.easeIn/easeOut {speed, influence} ' +
                   '(influence 0.1..100, F9 default = 33.333). Whole batch is atomic.',
      inputSchema: function (z) {
        var easeSpec = z.object({
          speed:     z.number(),
          influence: z.number().min(0.1).max(100)
        });
        var interpolationSpec = z.object({
          type:    z.enum(['easyEase', 'easyEaseIn', 'easyEaseOut', 'linear', 'hold']),
          easeIn:  easeSpec.optional(),
          easeOut: easeSpec.optional()
        });
        return {
          operations: z.array(z.object({
            propertyPath:  z.string().describe('Dotted path. Example: "Transform.Position"'),
            time:          z.number().optional().describe('Time in seconds. Required when setting value, or to locate keyframe.'),
            value:         z.any().optional().describe('New keyframe value (matches property type). Omit when only configuring ease.'),
            keyIndex:      z.number().int().positive().optional().describe('1-based keyframe index — alternative to time when configuring ease only.'),
            interpolation: interpolationSpec.optional().describe('Optional ease curve. Applied after setValueAtTime, or alone on existing keyframe.'),
            applyToAll:    z.boolean().optional().describe('With interpolation: applies ease to every keyframe on the property (F9-on-all).'),
            layerIndex:    z.number().int().positive().optional(),
            layerName:     z.string().optional(),
            compName:      z.string().optional(),
            compIndex:     z.number().int().positive().optional()
          })).min(1).describe('Array of keyframe operations.')
        };
      },
      labels: {
        active: function (a) {
          var ops = (a && a.operations) || [];
          var n = ops.length;
          var anyValue = false;
          for (var i = 0; i < ops.length; i++) {
            if (ops[i].value !== undefined) { anyValue = true; break; }
          }
          if (anyValue) return n > 1 ? AEAgentL10n.t('status.active_set_keyframe_value_multi', { count: n }) : AEAgentL10n.t('status.active_set_keyframe_value_one');
          return n > 1 ? AEAgentL10n.t('status.active_set_keyframe_ease_multi', { count: n }) : AEAgentL10n.t('status.active_set_keyframe_ease_one');
        },
        done: function (a) {
          var ops = (a && a.operations) || [];
          var n = ops.length;
          var anyValue = false;
          for (var i = 0; i < ops.length; i++) {
            if (ops[i].value !== undefined) { anyValue = true; break; }
          }
          if (anyValue) return n > 1 ? AEAgentL10n.t('status.done_set_keyframe_value_multi', { count: n }) : AEAgentL10n.t('status.done_set_keyframe_value_one');
          return n > 1 ? AEAgentL10n.t('status.done_set_keyframe_ease_multi', { count: n }) : AEAgentL10n.t('status.done_set_keyframe_ease_one');
        }
      }
    },

    // ── Effects ───────────────────────────────────────────────────────────────
    {
      name: 'ae_apply_effect',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'applyEffect',
      title: 'AE: apply effect',
      description: 'Applies one or more effects to layers. Batch via `operations`. ' +
                   'Each operation passes `matchName` (preferred — stable across AE versions/locales, ' +
                   'e.g. "ADBE Gaussian Blur 2", "ADBE Drop Shadow", "ADBE CurvesCustom") OR `name` ' +
                   '(display name) OR generic `identifier` (tried as both). ' +
                   'Optional `settings` — a {propertyName: value} dict applied right after creation. ' +
                   'Use ae_list_available_effects if unsure of the matchName. ' +
                   'For "add this effect with defaults" cases, just pass the matchName with the values you want — ' +
                   'no separate template tool exists. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          matchName:  z.string().optional().describe('Stable internal name. Preferred. e.g. "ADBE Gaussian Blur 2".'),
          name:       z.string().optional().describe('Display name. e.g. "Gaussian Blur".'),
          identifier: z.string().optional().describe('Generic — tried as matchName then name.'),
          settings:   z.record(z.any()).optional().describe('{propertyName: value} dict. e.g. {"Blurriness": 30}.'),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of effects to apply.')
      }; },
      labels: {
        active: function (a) {
          var ops = (a && a.operations) || [];
          if (ops.length > 1) return AEAgentL10n.t('status.active_apply_effect_multi', { count: ops.length });
          var n = effectFriendlyName(ops[0] || {});
          return n ? AEAgentL10n.t('status.active_apply_effect_one', { name: n }) : AEAgentL10n.t('status.active_apply_effect_noname');
        },
        done: function (a) {
          var ops = (a && a.operations) || [];
          if (ops.length > 1) return AEAgentL10n.t('status.done_apply_effect_multi', { count: ops.length });
          var n = effectFriendlyName(ops[0] || {});
          return n ? AEAgentL10n.t('status.done_apply_effect_one', { name: n }) : AEAgentL10n.t('status.done_apply_effect_noname');
        }
      }
    },
    {
      name: 'ae_set_effect_property',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'setEffectProperty',
      title: 'AE: set effect property',
      description: 'Sets property values INSIDE existing effects. Batch via `operations`. ' +
                   'Identify the effect by effectIndex/effectName/effectMatchName. ' +
                   'propertyName is either a leaf ("Blurriness", "Color", "Distance") or a dotted ' +
                   'sub-path like "Compositing Options.Effect Opacity". ' +
                   'mode: "auto" (default — keyframe if animated, else static), "replace" (clear keys + set), ' +
                   '"atTime" (keyframe at comp.time). Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyName:    z.string().describe('Leaf or dotted path inside the effect.'),
          value:           z.any().describe('Number, [x,y], [r,g,b], etc. — must match property type.'),
          effectIndex:     z.number().int().positive().optional(),
          effectName:      z.string().optional(),
          effectMatchName: z.string().optional(),
          mode:            z.enum(['auto', 'replace', 'atTime']).optional(),
          layerIndex:      z.number().int().positive().optional(),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional()
        })).min(1).describe('Array of effect-property changes.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_set_effect_property_multi', { count: n }) : AEAgentL10n.t('status.active_set_effect_property_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_set_effect_property_multi', { count: n }) : AEAgentL10n.t('status.done_set_effect_property_one');
        }
      }
    },
    {
      name: 'ae_list_available_effects',
      mutation: false,
      category: 'Effects & GetInfo',
      jsxMethod: 'listAvailableEffects',
      title: 'AE: list available effects',
      description: 'Read-only: lists every effect installed in this AE (built-ins + ' +
                   'third-party plugins) with their displayName / matchName / category. ' +
                   'Use this to discover the right matchName for ae_apply_effect when ' +
                   'unsure. Optional `query` filters by substring match against name+matchName+category.',
      inputSchema: function (z) { return {
        query:      z.string().optional().describe('Case-insensitive substring filter. e.g. "blur".'),
        maxResults: z.number().int().positive().optional().describe('Default 500.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_list_available_effects'); },
        done:   function () { return AEAgentL10n.t('status.done_list_available_effects'); }
      }
    },


    // ── Masks ─────────────────────────────────────────────────────────────────
    {
      name: 'ae_create_mask',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'createMask',
      title: 'AE: create mask',
      description: 'Creates one or more new masks on layers with paths and (optionally) initial ' +
                   'properties — all in one call per mask. Batch via `operations`. ' +
                   'vertices is required: array of [x, y] in LAYER-LOCAL coords. ' +
                   'For a rectangle: 4 corners. For an ellipse: 4 control points + tangents ' +
                   '(~0.5523 × radius for circle approximation). ' +
                   'Optional: name, closed (default true), mode (none/add/subtract/intersect/lighten/' +
                   'darken/difference, default add), inverted, feather [fx,fy], opacity 0..100, expansion px. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          vertices:    z.array(z.array(z.number()).length(2)).min(2).describe('[[x,y], …] in layer coords.'),
          inTangents:  z.array(z.array(z.number()).length(2)).optional(),
          outTangents: z.array(z.array(z.number()).length(2)).optional(),
          closed:      z.boolean().optional().describe('Closed path. Default true.'),
          name:        z.string().optional(),
          mode:        z.enum(['none','add','subtract','intersect','lighten','darken','difference']).optional(),
          inverted:    z.boolean().optional(),
          feather:     z.array(z.number().min(0)).length(2).optional(),
          opacity:     z.number().min(0).max(100).optional(),
          expansion:   z.number().optional(),
          layerIndex:  z.number().int().positive().optional(),
          layerName:   z.string().optional(),
          compName:    z.string().optional(),
          compIndex:   z.number().int().positive().optional()
        })).min(1).describe('Array of masks to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_create_mask_multi', { count: n }) : AEAgentL10n.t('status.active_create_mask_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_create_mask_multi', { count: n }) : AEAgentL10n.t('status.done_create_mask_one');
        }
      }
    },
    {
      name: 'ae_modify_mask_path',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'modifyMaskPath',
      title: 'AE: modify mask path',
      description: 'Sets mask vector paths. Batch via `operations`. Each operation: ' +
                   '`vertices` as [x,y] points (layer-local). Optional `inTangents`/`outTangents` ' +
                   '(same length, [tx,ty]) — omit for sharp corners. `closed` defaults to true. ' +
                   'Pass `time` to set a KEYFRAME at that time on Mask Path (path morphing). ' +
                   'Without `time`, sets the static value. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          vertices:    z.array(z.array(z.number()).length(2)).min(2).describe('[[x,y], …] in layer coords.'),
          inTangents:  z.array(z.array(z.number()).length(2)).optional(),
          outTangents: z.array(z.array(z.number()).length(2)).optional(),
          closed:      z.boolean().optional().describe('Closed path. Default true.'),
          time:        z.number().optional().describe('If passed, sets keyframe at this time.'),
          maskIndex:   z.number().int().positive().optional().describe('Default first mask.'),
          maskName:    z.string().optional(),
          layerIndex:  z.number().int().positive().optional(),
          layerName:   z.string().optional(),
          compName:    z.string().optional(),
          compIndex:   z.number().int().positive().optional()
        })).min(1).describe('Array of mask-path edits.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_modify_mask_path_multi', { count: n }) : AEAgentL10n.t('status.active_modify_mask_path_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_modify_mask_path_multi', { count: n }) : AEAgentL10n.t('status.done_modify_mask_path_one');
        }
      }
    },
    {
      name: 'ae_set_shape_path',
      mutation: true,
      category: 'Shape & Create',
      jsxMethod: 'setShapePath',
      title: 'AE: set shape path',
      description: 'Sets the vector path on a shape-layer Path property (the leaf under ' +
                   '"ADBE Vector Shape - Group", reached via a Pen-tool path). Batch via `operations`. ' +
                   'Each operation: `propertyPath` dotted path to the Path leaf inside Contents ' +
                   '(e.g. "Contents.Shape 1.Path 1.Path"); `vertices` as [x,y] points (layer-local). ' +
                   'Optional `inTangents`/`outTangents` (same length, [tx,ty]) — omit for sharp corners. ' +
                   '`closed` defaults to true. Pass `time` to set a KEYFRAME at that time (path morphing). ' +
                   'Without `time`, sets the static value. Whole batch is atomic. ' +
                   'NOTE: parametric primitives (rectangle/ellipse/star/polygon) are NOT paths — use ' +
                   'ae_set_property on Size/Position/etc. for those.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().min(1).describe('Dotted path to the Path leaf inside Contents.'),
          vertices:     z.array(z.array(z.number()).length(2)).min(2).describe('[[x,y], …] in layer coords.'),
          inTangents:   z.array(z.array(z.number()).length(2)).optional(),
          outTangents:  z.array(z.array(z.number()).length(2)).optional(),
          closed:       z.boolean().optional().describe('Closed path. Default true.'),
          time:         z.number().optional().describe('If passed, sets keyframe at this time.'),
          layerIndex:   z.number().int().positive().optional(),
          layerName:    z.string().optional(),
          compName:     z.string().optional(),
          compIndex:    z.number().int().positive().optional()
        })).min(1).describe('Array of shape-path edits.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_set_shape_path_multi', { count: n }) : AEAgentL10n.t('status.active_set_shape_path_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_set_shape_path_multi', { count: n }) : AEAgentL10n.t('status.done_set_shape_path_one');
        }
      }
    },
    {
      name: 'ae_set_mask_properties',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'setMaskProperties',
      title: 'AE: set mask properties',
      description: 'Sets mask attributes. Batch via `operations`. Only the keys you pass are applied. ' +
                   'mode: none/add/subtract/intersect/lighten/darken/difference. ' +
                   'inverted (bool). feather [fx,fy] px. opacity 0..100. expansion px (positive grows). ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          mode:       z.enum(['none','add','subtract','intersect','lighten','darken','difference']).optional(),
          inverted:   z.boolean().optional(),
          feather:    z.array(z.number().min(0)).length(2).optional().describe('[fx, fy] px.'),
          opacity:    z.number().min(0).max(100).optional(),
          expansion:  z.number().optional(),
          maskIndex:  z.number().int().positive().optional(),
          maskName:   z.string().optional(),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of mask property changes.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_set_mask_properties_multi', { count: n }) : AEAgentL10n.t('status.active_set_mask_properties_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_set_mask_properties_multi', { count: n }) : AEAgentL10n.t('status.done_set_mask_properties_one');
        }
      }
    },
    {
      name: 'ae_get_mask_info',
      mutation: false,
      category: 'Mask & GetInfo',
      jsxMethod: 'getMaskInfo',
      title: 'AE: get mask info',
      description: 'Read-only snapshot of a mask: vertices, tangents, mode, ' +
                   'inverted, feather, opacity, expansion, and whether path is animated. ' +
                   'If maskIndex/maskName is omitted, returns the LIST of all masks ' +
                   'on the layer (index + name + inverted) without the heavy path data.',
      inputSchema: function (z) { return {
        maskIndex:  z.number().int().positive().optional(),
        maskName:   z.string().optional(),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_mask_info'); },
        done:   function () { return AEAgentL10n.t('status.done_get_mask_info'); }
      }
    },

    // ── Text Animator ─────────────────────────────────────────────────────────
    {
      name: 'ae_add_text_animator',
      mutation: true,
      category: 'Text & Animation',
      jsxMethod: 'addTextAnimator',
      title: 'AE: add text animator',
      description: 'Adds Text Animator groups to TEXT layers. Batch via `operations`. Each operation: ' +
                   'one animatable property + default Range Selector — basis of motion typography. ' +
                   'propertyType: position (value [x,y,z]), scale ([sx,sy,sz] %), rotation (degrees), ' +
                   'opacity (0..100), color ([r,g,b] 0..1), stroke-color, stroke-width (px), ' +
                   'tracking (units), blur ([bx,by] px). ' +
                   '`value` is the value at 100% selector amount. ' +
                   'selectorStart/End/Offset and offsetKeyframes.value are PERCENT 0..100 (or -100..100 for offset). ' +
                   'For letter-by-letter reveal pass offsetKeyframes (e.g. [{time:0,value:0},{time:2,value:100}] ' +
                   'with selectorEnd=0). Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyType:    z.enum(['position','scale','rotation','opacity','color','stroke-color','stroke-width','tracking','blur']),
          value:           z.any().optional().describe('Value at full selector. Type matches property.'),
          animatorName:    z.string().optional(),
          selectorStart:   z.number().min(0).max(100).optional().describe('Default 0.'),
          selectorEnd:     z.number().min(0).max(100).optional().describe('Default 100.'),
          selectorOffset:  z.number().min(-100).max(100).optional().describe('Default 0 — static offset.'),
          offsetKeyframes: z.array(z.object({
            time:  z.number(),
            value: z.number().min(-100).max(100)
          })).optional().describe('Animate the selector offset over time.'),
          layerIndex:      z.number().int().positive().optional(),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional()
        })).min(1).describe('Array of text-animator additions.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_add_text_animator_multi', { count: n }) : AEAgentL10n.t('status.active_add_text_animator_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_add_text_animator_multi', { count: n }) : AEAgentL10n.t('status.done_add_text_animator_one');
        }
      }
    },


    // ── Time Remap ────────────────────────────────────────────────────────────
    {
      name: 'ae_animate_time_remap',
      mutation: true,
      category: 'Timeremap',
      jsxMethod: 'animateTimeRemap',
      title: 'AE: animate time remap',
      description: 'Sets keyframes on Time Remap properties — slow-motion, speed-up, freeze-frame, ' +
                   'scrubbing. Batch via `operations` (each operation animates one layer\'s Time Remap). ' +
                   'Auto-enables timeRemapEnabled if not yet on. ' +
                   'Each operation\'s keyframes: array of {time, value, interpolation?}: ' +
                   'time = comp time (s), value = source time mapping, ' +
                   'optional interpolation = ease curve applied to that keyframe (saves a second turn for smooth ramps). ' +
                   'Examples: [{time:0,value:0},{time:2,value:1}] = 50% speed. ' +
                   '[{time:0,value:0},{time:1,value:0}] = freeze first second. ' +
                   'replaceExisting=true wipes prior keyframes first. Whole batch is atomic.',
      inputSchema: function (z) {
        var easeSpec = z.object({
          speed:     z.number(),
          influence: z.number().min(0.1).max(100)
        });
        var interpolationSpec = z.object({
          type:    z.enum(['easyEase', 'easyEaseIn', 'easyEaseOut', 'linear', 'hold']),
          easeIn:  easeSpec.optional(),
          easeOut: easeSpec.optional()
        });
        return {
          operations: z.array(z.object({
            keyframes: z.array(z.object({
              time:          z.number().describe('Comp time (s) where the keyframe is placed.'),
              value:         z.number().describe('Source time (s) playing at that comp time.'),
              interpolation: interpolationSpec.optional().describe('Optional ease curve on this keyframe.')
            })).min(1),
            replaceExisting: z.boolean().optional().describe('Clear prior Time Remap keys first.'),
            layerIndex:      z.number().int().positive().optional(),
            layerName:       z.string().optional(),
            compName:        z.string().optional(),
            compIndex:       z.number().int().positive().optional()
          })).min(1).describe('Array of time-remap animations.')
        };
      },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_animate_time_remap_multi', { count: n }) : AEAgentL10n.t('status.active_animate_time_remap_one');
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.done_animate_time_remap_multi', { count: n }) : AEAgentL10n.t('status.done_animate_time_remap_one');
        }
      }
    },

    // ── Vision (рендер кадров компа как картинки для Claude) ──
    // Виден Claude'у только при включённом глаз-toggle (иначе отфильтрован в
    // registerTools, mcp_server.js). Качество рендера — server-side, не в schema.
    {
      name: 'ae_render_comp_frames',
      mutation: false,
      category: 'Vision',
      jsxMethod: 'renderCompFrames',
      waitingState: 'vision',
      title: 'AE: render comp frames (vision)',
      description:
        'Получает рендер N кадров композиции как картинки, которые ты ВИДИШЬ как image-блоки. ' +
        'Используй когда нужно реально увидеть результат\n\n',
      inputSchema: function (z) { return {
        times:     z.array(z.number().min(0)).min(1).max(4)
                    .describe('Array of timestamps in seconds. Use 1 element for spot checks, multiple for motion evaluation.'),
        compIndex: z.number().int().positive().optional()
                    .describe('Project-item-index of the comp. Default: active comp.'),
        compName:  z.string().optional()
                    .describe('Comp name. Alternative to compIndex.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.times && a.times.length) || 0;
          return n > 1 ? AEAgentL10n.t('status.active_render_comp_frames_multi', { count: n }) : AEAgentL10n.t('status.active_render_comp_frames_one');
        },
        done: function (a) {
          var n = (a && a.times && a.times.length) || 0;
          if (n > 1) return AEAgentL10n.t('status.done_render_comp_frames_multi', { count: n });
          return AEAgentL10n.t('status.done_render_comp_frames_single');
        }
      }
    },

    // ── Asking (диалог с юзером посреди задачи) ─────────────────────────────
    // Вопросы — discriminated union по `type` (single/multi/rank). No jsxMethod —
    // handler routes via AEAgentAskBus.
    {
      name: 'ae_ask_user',
      mutation: false,
      category: 'asking',
      waitingState: 'asking',
      title: 'AE: ask user',
      description: 'Этот инструмент нужен что бы уточнить у пользователя вектор выполнения запроса не прерывая его. Используй его в случае если стоит выбор из нескольких вариантов. Или при возникновении ошибки (решение которой ты знаешь, но нужно согласовать с пользователем) что бы предложить ему варианты решения. Вопрос задавай только тогда когда реально есть выбор и ты не можешь однозначно понять из контекста или логики какой вариант предпочтительнее. Если же выбор очевиден - просто выбери его и не отвлекай юзера вопросом',
      inputSchema: function (z) { return {
        questions: z.array(
          z.discriminatedUnion('type', [
            z.object({
              type: z.literal('single'),
              question: z.string().describe('Формулировка самого вопроса который ты задаешь.'),
              options: z.array(z.object({
                label: z.string().describe('Оглавление опции(то что юзер увидит в строке выбора), желательно 1-2 слова, потолок 3-4(Если по другому никак)'),
                description: z.string().optional().describe('Нейтрально опиши суть этого выбора, его плюсы и если есть минусы инлайн. Не более 3 коротких предложений.'),
                recommended: z.boolean().optional().describe('Если из контекста ты четко видишь какую-то из опций более выгодной отмечай её как true. Ты не обязан выделять какой-то из вариантов, если они все примерно равносильные — оставляй везде false.')
              })).min(2).max(4).describe('Количество опций делай оптимальное на твое усмотрение, но в пределах указанной нормы.')
            }).describe('Используй когда у тебя есть выбор из нескольких вариантов при условии что выбрать нужно ровно один вариант — среди взаимоисключающих по смыслу и последующему развитию выполнения задачи. Идеально подходит для развилок где от выбора полностью будет зависеть вектор дальнейших действий.'),
            z.object({
              type: z.literal('multi'),
              question: z.string().describe('Формулировка самого вопроса который ты задаешь.'),
              options: z.array(z.object({
                label: z.string().describe('Оглавление опции(то что юзер увидит в строке выбора), желательно 1-2 слова, потолок 3-4(Если по другому никак)'),
                description: z.string().optional().describe('Нейтрально опиши суть этого выбора, его плюсы и если есть минусы инлайн. Не более 2 коротких предложений.'),
                recommended: z.boolean().optional().describe('Если из контекста ты четко видишь какие-то из опций более выгодными отмечай их как true. Ты не обязан выделять какие-то из вариантов, если они все примерно равносильные — оставляй везде false.')
              })).min(2).max(6).describe('Количество опций делай оптимальное на твое усмотрение, но в пределах указанной нормы.')
            }).describe('Используй когда у тебя есть выбор при условии что выбрать можно любую комбинацию из предложеных вариантов и они не исключают друг друга.'),
            z.object({
              type: z.literal('rank'),
              question: z.string().describe('Описание того что конкретно нужно ранжировать.'),
              options: z.array(z.object({
                label: z.string().describe('Формулировка самого элемента который нужно ранжировать.'),
                description: z.string().optional().describe('Нейтрально опиши суть этого элемента. Не более чем 1 предложением.')
              })).min(2).max(6).describe('Количество опций для ранжирования делай оптимальное на твое усмотрение, но в пределах указанной нормы.')
            }).describe('Используй когда нужно определить только порядок чего либо, и этот порядок не очевиден из контекста или логики. В таком случае — юзер сам расставит предложенные тобой варианты по приоритету/последовательности.')
          ])
        ).min(1).max(3)
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_ask_user'); },
        done:   function () { return AEAgentL10n.t('status.done_ask_user'); }
      }
    }
  ];

  // Index for O(1) lookup by tool name (used by tool_labels.js resolver).
  var TOOLS_BY_NAME = {};
  for (var i = 0; i < TOOLS.length; i++) TOOLS_BY_NAME[TOOLS[i].name] = TOOLS[i];

  global.AEAgentTools        = TOOLS;
  global.AEAgentToolsByName  = TOOLS_BY_NAME;
})(window);

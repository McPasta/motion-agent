// Single source of truth for every panel-side aspect of an MCP tool.
// Adding a new tool = ONE entry here + one JSX method in host/bridge.jsx.
//
// Each entry shape:
//   {
//     name:         string        — MCP tool name, must start with 'ae_'.
//     mutation:     boolean       — true if the tool modifies the project (gets
//                                    wrapped in app.beginUndoGroup so one Ctrl+Z
//                                    reverts the whole call). false for read-only.
//                                    REQUIRED — bridge.jsx uses this flag instead
//                                    of a separate whitelist; forgetting it
//                                    breaks undo for the new tool.
//     jsxMethod:    string        — AEAgent.<method> in host/bridge.jsx.
//     title:        string (RU)   — short title shown in MCP listings.
//     description:  string (EN)   — tells the LLM how/when to use it.
//     inputSchema:  fn(z) → obj   — returns a Zod shape. Built lazily when
//                                   mcp_server.js has loaded the zod module.
//     labels: {
//       active:     fn(args) → str — Russian text shown WHILE the tool runs
//                                    in the chat status-line. <= 30 chars.
//       done:       fn(args) → str — text shown after success. <= 30 chars.
//     }
//     waitingState: string?       — optional. Lottie segment group name in
//                                    plugin_loops.json that the live status
//                                    indicator animates while this tool runs.
//                                    Defaults to 'working'. Use 'vision' for
//                                    ae_render_comp_frame, 'asking' for
//                                    ae_ask_user, etc. The player resolves
//                                    `<value>_enter` / `_loop` / `_exit`.
//   }
//
// The resolver in tool_labels.js looks up entries here for status-line text.
// Entries with no `labels` block fall back to generic "Выполняю «name»…" /
// "Готово: name", but every shipping tool SHOULD define labels for good UX.
(function (global) {
  'use strict';

  // Labels are deliberately laconic — verb + noun, no args / names / paths.
  // The user reads them in the chat status row; values like names/paths
  // would just clutter that row. If the user wants to see specifics, they
  // can expand the chain or read Claude's text response.
  //
  // Effects are an exception — apply_effect can apply any of ~700 effects, so
  // including the effect name in the label is genuinely informative. Cleanup
  // turns "ADBE Gaussian Blur 2" → "Gaussian Blur" so the row reads naturally.
  function effectFriendlyName(args) {
    if (!args) return '';
    var n = args.name || args.identifier || args.matchName || '';
    if (!n) return '';
    n = String(n)
      .replace(/^ADBE\s+/, '')   // strip ADBE prefix
      .replace(/Custom$/, '')    // "CurvesCustom" → "Curves"
      .replace(/\s+\d+$/, '');   // trailing version " 2" → drop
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
                   'folders) with their parameters. Read-only.',
      inputSchema: function () { return {}; },
      labels: {
        active: function () { return 'Изучаю проект…'; },
        done:   function () { return 'Изучен проект'; }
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
        active: function () { return 'Изучаю подробности…'; },
        done:   function () { return 'Подробности изучены'; }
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
        active: function () { return 'Смотрю что выделено…'; },
        done:   function () { return 'Получено выделение'; }
      }
    },
    {
      name: 'ae_list_compositions',
      mutation: false,
      category: 'GetInfo',
      jsxMethod: 'listCompositions',
      title: 'AE: list compositions',
      description: 'Read-only. Lists every composition in the project — ' +
                   '{itemIndex, id, name, numLayers}. Use this to discover ' +
                   'what comps exist before zooming into one with ae_get_comp_info. ' +
                   'Cheap call — does NOT include layers, fps, duration, etc.',
      inputSchema: function () { return {}; },
      labels: {
        active: function () { return 'Список композиций…'; },
        done:   function () { return 'Получен список композиций'; }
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
                   'the right index, call ae_list_compositions first. ' +
                   'If the response has `resolved: false`, the requested item was not a ' +
                   'composition — pick an itemIndex from `available_compositions` and call again.',
      inputSchema: function (z) { return {
        compIndex: z.number().int().positive().optional().describe('Project-item-index (position in Project panel, mixed across all item types). Default: active comp.'),
        compName:  z.string().optional().describe('Comp name. Alternative to compIndex.')
      }; },
      labels: {
        active: function () { return 'Изучаю композицию…'; },
        done:   function () { return 'Композиция изучена'; }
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
        active: function () { return 'Изучаю слой…'; },
        done:   function () { return 'Изучен слой'; }
      }
    },

    // ── Phase 5 — base writes ───────────────────────────────────────────────
    {
      name: 'ae_create_solid',
      mutation: true,
      category: 'Create',
      jsxMethod: 'createSolid',
      title: 'AE: create solid',
      description: 'Creates one or more solid color layers. Pass an array of solids to create in `operations` — ' +
                   'use multiple elements to batch independent creations in a single call. ' +
                   'RGB values are 0..1 (NOT 0..255). Width/height/duration default to the target comp\'s values. ' +
                   'The whole batch is atomic — if any element fails, nothing is applied.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:      z.string().describe('Layer name. Example: "BG Red"'),
          r:         z.number().min(0).max(1).describe('Red channel 0..1'),
          g:         z.number().min(0).max(1).describe('Green channel 0..1'),
          b:         z.number().min(0).max(1).describe('Blue channel 0..1'),
          width:     z.number().int().positive().optional().describe('Pixels. Defaults to comp width.'),
          height:    z.number().int().positive().optional().describe('Pixels. Defaults to comp height.'),
          duration:  z.number().positive().optional().describe('Seconds. Defaults to comp duration.'),
          compName:  z.string().optional().describe('Target comp name. If omitted, uses active comp.'),
          compIndex: z.number().int().positive().optional().describe('Target comp index (1-based).')
        })).min(1).describe('Array of solids to create. One element = one solid. Batch independent solids in one call.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создаю солиды (' + n + ')…' : 'Создаю солид…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано солидов: ' + n : 'Создан солид';
        }
      }
    },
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
          return n > 1 ? 'Меняю свойства (' + n + ')…' : 'Меняю свойство…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено свойств: ' + n : 'Изменено свойство';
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
          return n > 1 ? 'Применяю выражения (' + n + ')…' : 'Применяю выражение…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применено выражений: ' + n : 'Применено выражение';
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
                   'Wrapped in beginUndoGroup, so a single Ctrl+Z reverts the entire script.',
      inputSchema: function (z) { return {
        code:          z.string().describe('ExtendScript code body. Last expression is returned.'),
        undoGroupName: z.string().optional().describe('Optional name for the undo group (informational).')
      }; },
      labels: {
        active: function () { return 'Выполняю скрипт…'; },
        done:   function () { return 'Выполнен скрипт'; }
      }
    },

    // ── 7.1 Layer creation ──────────────────────────────────────────────────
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
          return n > 1 ? 'Создаю тексты (' + n + ')…' : 'Создаю текст…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано текстов: ' + n : 'Создан текст';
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
          return n > 1 ? 'Создаю shape\'ы (' + n + ')…' : 'Создаю shape…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано shape\'ов: ' + n : 'Создан shape';
        }
      }
    },
    {
      name: 'ae_create_null',
      mutation: true,
      category: 'Create',
      jsxMethod: 'createNull',
      title: 'AE: create null',
      description: 'Creates one or more null layers — invisible 100x100 layers typically used as ' +
                   'parents or rig controls. Batch independent nulls via `operations`. ' +
                   'Set parent on other layers via ae_set_layer_parent. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:      z.string().optional(),
          position:  z.array(z.number()).length(2).optional(),
          startTime: z.number().optional(),
          duration:  z.number().positive().optional(),
          compName:  z.string().optional(),
          compIndex: z.number().int().positive().optional()
        })).min(1).describe('Array of nulls to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создаю null\'ы (' + n + ')…' : 'Создаю null…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано null\'ов: ' + n : 'Создан null';
        }
      }
    },
    {
      name: 'ae_create_adjustment',
      mutation: true,
      category: 'Create',
      jsxMethod: 'createAdjustment',
      title: 'AE: create adjustment layer',
      description: 'Creates one or more adjustment layers (transparent layers that apply effects to ' +
                   'all layers below them). Batch independent adjustments via `operations`. ' +
                   'Default size = comp size, default duration = comp duration. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:      z.string().optional().describe('Default "Adjustment Layer".'),
          size:      z.array(z.number().positive()).length(2).optional().describe('[w,h]. Default = comp size.'),
          startTime: z.number().optional(),
          duration:  z.number().positive().optional(),
          compName:  z.string().optional(),
          compIndex: z.number().int().positive().optional()
        })).min(1).describe('Array of adjustment layers to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создаю adjustment\'ы (' + n + ')…' : 'Создаю adjustment…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано adjustment\'ов: ' + n : 'Создан adjustment';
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
          return n > 1 ? 'Создаю камеры (' + n + ')…' : 'Создаю камеру…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано камер: ' + n : 'Создана камера';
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
          return n > 1 ? 'Создаю свет (' + n + ')…' : 'Создаю свет…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано источников света: ' + n : 'Создан свет';
        }
      }
    },

    // ── 7.2 Layer management ─────────────────────────────────────────────────
    {
      name: 'ae_duplicate_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'duplicateLayer',
      title: 'AE: duplicate layer',
      description: 'Duplicates one or more layers. Batch via `operations`. The new layer appears ' +
                   'directly above the source. Optional newName overrides the auto-generated "<name> 2" name. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional(),
          newName:    z.string().optional().describe('Optional new name for the duplicate.')
        })).min(1).describe('Array of duplications.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Дублирую слои (' + n + ')…' : 'Дублирую слой…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Дублировано слоёв: ' + n : 'Дублирован слой';
        }
      }
    },
    {
      name: 'ae_delete_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'deleteLayer',
      title: 'AE: delete layer',
      description: 'Removes one or more layers. Batch via `operations`. Reversible via Ctrl+Z. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of deletions.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Удаляю слои (' + n + ')…' : 'Удаляю слой…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Удалено слоёв: ' + n : 'Удалён слой';
        }
      }
    },
    {
      name: 'ae_reorder_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'reorderLayer',
      title: 'AE: reorder layer',
      description: 'Reorders one or more layers in the comp\'s layer stack. Batch via `operations`. ' +
                   'position: "beginning" (top), "end" (bottom), "before" (above ref), "after" (below ref). ' +
                   'For "before"/"after" you MUST pass refLayerIndex or refLayerName. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          layerIndex:    z.number().int().positive().optional(),
          layerName:     z.string().optional(),
          compName:      z.string().optional(),
          compIndex:     z.number().int().positive().optional(),
          position:      z.enum(['beginning', 'end', 'before', 'after']),
          refLayerIndex: z.number().int().positive().optional(),
          refLayerName:  z.string().optional()
        })).min(1).describe('Array of reorderings.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переставляю слои (' + n + ')…' : 'Переставляю слой…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переставлено слоёв: ' + n : 'Переставлен слой';
        }
      }
    },
    {
      name: 'ae_set_layer_blend_mode',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerBlendMode',
      title: 'AE: set blend mode',
      description: 'Sets blend modes on layers. Batch via `operations`. Common values: ' +
                   'normal, multiply, screen, overlay, add, subtract, difference, ' +
                   'darken, lighten, colorBurn, colorDodge, softLight, hardLight, ' +
                   'hue, saturation, color, luminosity. Case-insensitive. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          blendMode:  z.string().describe('e.g. "multiply", "screen", "overlay".'),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of blend-mode changes.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Меняю blend mode (' + n + ')…' : 'Меняю blend mode…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено blend mode: ' + n : 'Изменён blend mode';
        }
      }
    },
    {
      name: 'ae_set_layer_parent',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerParent',
      title: 'AE: set layer parent',
      description: 'Parents layers to other layers (use parentLayerIndex or parentLayerName). ' +
                   'Pass unparent=true to remove parenting. A layer cannot be its own parent. ' +
                   'Batch via `operations`. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          layerIndex:       z.number().int().positive().optional(),
          layerName:        z.string().optional(),
          compName:         z.string().optional(),
          compIndex:        z.number().int().positive().optional(),
          parentLayerIndex: z.number().int().positive().optional(),
          parentLayerName:  z.string().optional(),
          unparent:         z.boolean().optional().describe('Pass true to clear the parent.')
        })).min(1).describe('Array of parent assignments.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Задаю родителя (' + n + ')…' : 'Задаю родителя…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Задано родителей: ' + n : 'Задан родитель';
        }
      }
    },
    {
      name: 'ae_set_layer_visibility',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerVisibility',
      title: 'AE: layer visibility / solo / shy / lock',
      description: 'Toggles layer visibility flags. Batch via `operations`. Pass only the keys you want ' +
                   'to change — others are left untouched. enabled=eye icon, solo=Solo, shy=Shy, locked=Lock. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional(),
          enabled:    z.boolean().optional(),
          solo:       z.boolean().optional(),
          shy:        z.boolean().optional(),
          locked:     z.boolean().optional()
        })).min(1).describe('Array of visibility changes.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Меняю видимость (' + n + ')…' : 'Меняю видимость…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено видимости: ' + n : 'Изменена видимость';
        }
      }
    },
    {
      name: 'ae_set_track_matte',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setTrackMatte',
      title: 'AE: set track matte',
      description: 'Sets track matte mode on layers. Batch via `operations`. The matte SOURCE is ' +
                   'the layer directly above each target in the stack. mode: none (off), alpha, ' +
                   'alphaInverted, luma, lumaInverted. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          mode:       z.enum(['none', 'alpha', 'alphaInverted', 'luma', 'lumaInverted']),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of track-matte assignments.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применяю track matte (' + n + ')…' : 'Применяю track matte…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применено track matte: ' + n : 'Применён track matte';
        }
      }
    },
    {
      name: 'ae_set_motion_blur',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setMotionBlur',
      title: 'AE: toggle motion blur',
      description: 'Toggles motion blur on layers. Batch via `operations`. Note: comp-level motion ' +
                   'blur must also be enabled for this to render visibly. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          enabled:    z.boolean(),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of motion-blur toggles.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключаю motion blur (' + n + ')…' : 'Переключаю motion blur…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключено motion blur: ' + n : 'Переключён motion blur';
        }
      }
    },
    {
      name: 'ae_set_3d_layer',
      mutation: true,
      category: '3D',
      jsxMethod: 'setThreeDLayer',
      title: 'AE: toggle 3D layer',
      description: 'Toggles the 3D switch on layers. Batch via `operations`. Only AV / Text / Shape ' +
                   'layers support this. Cameras and lights are inherently 3D. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          enabled:    z.boolean(),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of 3D toggles.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключаю 3D (' + n + ')…' : 'Переключаю 3D-слой…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключено 3D-слоёв: ' + n : 'Переключён 3D-слой';
        }
      }
    },
    {
      name: 'ae_center_layers',
      mutation: true,
      category: 'Base',
      jsxMethod: 'centerLayers',
      title: 'AE: center layers',
      description: 'Centers layers to comp center. Batch via `operations`. Each operation: ' +
                   'scope = "layer" (single — use layerIndex/layerName), "selected" (currently selected), ' +
                   '"all" (every layer in comp). axis: "x", "y", "both" (default). Preserves Z for 3D layers. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          scope:      z.enum(['layer', 'selected', 'all']).optional().describe('Default "layer" if layerIndex/Name passed, else "all".'),
          axis:       z.enum(['x', 'y', 'both']).optional().describe('Default "both".'),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of centerings.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Центрирую (' + n + ')…' : 'Центрирую слои…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Центрировано: ' + n : 'Центрированы слои';
        }
      }
    },

    // ── 7.3 Keyframes ────────────────────────────────────────────────────────
    {
      name: 'ae_set_keyframe',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setKeyframe',
      title: 'AE: set keyframe',
      description: 'Sets one or more keyframes on properties. Batch via `operations` — this is the ' +
                   'primary way to lay down N keyframes for an animation in a single call. ' +
                   'propertyPath uses the same dotted form as ae_set_property. ' +
                   'time is in seconds. value matches the property type (number/[x,y]/[x,y,z]/[r,g,b]). ' +
                   'If a keyframe already exists at that time, it is updated; otherwise a new one is created. ' +
                   'Whole batch is atomic — one failed keyframe rolls back the entire batch.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          time:         z.number().describe('Time in seconds.'),
          value:        z.any().describe('New keyframe value. Must match property type.'),
          layerIndex:   z.number().int().positive().optional(),
          layerName:    z.string().optional(),
          compName:     z.string().optional(),
          compIndex:    z.number().int().positive().optional()
        })).min(1).describe('Array of keyframes to set.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Ставлю keyframes (' + n + ')…' : 'Ставлю keyframe…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Поставлено keyframes: ' + n : 'Поставлен keyframe';
        }
      }
    },
    {
      name: 'ae_set_keyframe_interpolation',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setKeyframeInterpolation',
      title: 'AE: set keyframe interpolation',
      description: 'Sets the interpolation type and (optionally) ease curve on existing keyframes. ' +
                   'Batch via `operations`. Locate each keyframe by `time` (nearestKeyIndex) or ' +
                   '`keyIndex` (1-based). type covers both ease presets and non-ease types: ' +
                   '"easyEase" (F9 — both sides), "easyEaseIn", "easyEaseOut", ' +
                   '"linear" (no curve), "hold" (no interpolation, instant snap). ' +
                   'For fine-tuning bezier curves, optionally pass easeIn/easeOut {speed, influence}. ' +
                   'influence 0.1..100 (F9 default = 33.333). Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          type:         z.enum(['easyEase', 'easyEaseIn', 'easyEaseOut', 'linear', 'hold']),
          time:         z.number().optional().describe('Time in seconds — finds nearest key.'),
          keyIndex:     z.number().int().positive().optional().describe('1-based keyframe index.'),
          easeIn:       z.object({
            speed:     z.number().describe('Velocity at the keyframe; 0 = standard.'),
            influence: z.number().min(0.1).max(100).describe('Curve shape, 0.1..100. F9 default = 33.333.')
          }).optional().describe('Override the in-side ease curve.'),
          easeOut:      z.object({
            speed:     z.number(),
            influence: z.number().min(0.1).max(100)
          }).optional().describe('Override the out-side ease curve.'),
          layerIndex:   z.number().int().positive().optional(),
          layerName:    z.string().optional(),
          compName:     z.string().optional(),
          compIndex:    z.number().int().positive().optional()
        })).min(1).describe('Array of easing operations.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Настраиваю интерполяцию (' + n + ')…' : 'Настраиваю интерполяцию…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Настроена интерполяция: ' + n : 'Настроена интерполяция';
        }
      }
    },
    {
      name: 'ae_apply_easy_ease',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'applyEasyEase',
      title: 'AE: apply easy ease to all keyframes',
      description: 'Shortcut to apply easy-ease to ALL existing keyframes on a property at once ' +
                   '(the F9 equivalent for the whole timeline). Batch via `operations`. ' +
                   'type: "easyEase" (default — both sides), "easyEaseIn", "easyEaseOut". ' +
                   'Optionally pass easeIn/easeOut {speed, influence} to override F9 defaults. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          type:         z.enum(['easyEase', 'easyEaseIn', 'easyEaseOut']).optional().describe('Default "easyEase".'),
          easeIn:       z.object({
            speed:     z.number(),
            influence: z.number().min(0.1).max(100)
          }).optional().describe('Override in-side ease for all keyframes.'),
          easeOut:      z.object({
            speed:     z.number(),
            influence: z.number().min(0.1).max(100)
          }).optional().describe('Override out-side ease for all keyframes.'),
          layerIndex:   z.number().int().positive().optional(),
          layerName:    z.string().optional(),
          compName:     z.string().optional(),
          compIndex:    z.number().int().positive().optional()
        })).min(1).describe('Array of easy-ease applications.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применяю easy ease (' + n + ')…' : 'Применяю easy ease…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применено easy ease: ' + n : 'Применён easy ease';
        }
      }
    },

    // ── 7.5 Effects ──────────────────────────────────────────────────────────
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
                   'USE THIS (not ae_apply_effect_template) whenever the user specifies ANY custom value. ' +
                   'Whole batch is atomic.',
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
          if (ops.length > 1) return 'Применяю эффекты (' + ops.length + ')…';
          var n = effectFriendlyName(ops[0] || {});
          return 'Применяю эффект' + (n ? ' «' + n + '»' : '') + '…';
        },
        done: function (a) {
          var ops = (a && a.operations) || [];
          if (ops.length > 1) return 'Применено эффектов: ' + ops.length;
          var n = effectFriendlyName(ops[0] || {});
          return 'Применён эффект' + (n ? ' «' + n + '»' : '');
        }
      }
    },
    {
      name: 'ae_apply_effect_template',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'applyEffectTemplate',
      title: 'AE: apply effect template',
      description: 'Applies curated effect presets WITH GENERIC DEFAULTS. Batch via `operations`. ' +
                   'Use this only when the user just names the effect ("добавь drop shadow", "сделай glow") ' +
                   'WITHOUT specifying any custom value. If the user gives a specific value, use ae_apply_effect ' +
                   'with `settings` instead. ' +
                   'Available templates: gaussian-blur, directional-blur, drop-shadow, glow, ' +
                   'brightness-contrast, curves, color-balance, text-pop, cinematic-look. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          template:       z.enum([
            'gaussian-blur', 'directional-blur', 'drop-shadow', 'glow',
            'brightness-contrast', 'curves', 'color-balance',
            'text-pop', 'cinematic-look'
          ]),
          customSettings: z.record(z.any()).optional().describe('Override settings for the LAST effect of the template.'),
          layerIndex:     z.number().int().positive().optional(),
          layerName:      z.string().optional(),
          compName:       z.string().optional(),
          compIndex:      z.number().int().positive().optional()
        })).min(1).describe('Array of template applications.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применяю пресеты (' + n + ')…' : 'Применяю пресет…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Применено пресетов: ' + n : 'Применён пресет';
        }
      }
    },
    {
      name: 'ae_remove_effect',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'removeEffect',
      title: 'AE: remove effect',
      description: 'Removes effects from layers. Batch via `operations`. Each operation removes one ' +
                   'effect (by index/name/matchName) or ALL effects when removeAll=true. ' +
                   'Pass exactly one of effectIndex/effectName/effectMatchName, OR removeAll: true. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          effectIndex:     z.number().int().positive().optional(),
          effectName:      z.string().optional(),
          effectMatchName: z.string().optional(),
          removeAll:       z.boolean().optional().describe('Remove every effect on the layer.'),
          layerIndex:      z.number().int().positive().optional(),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional()
        })).min(1).describe('Array of effect removals.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Убираю эффекты (' + n + ')…' : 'Убираю эффект…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Убрано эффектов: ' + n : 'Убран эффект';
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
          return n > 1 ? 'Меняю свойства эффектов (' + n + ')…' : 'Меняю свойство эффекта…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено свойств эффектов: ' + n : 'Изменено свойство эффекта';
        }
      }
    },
    {
      name: 'ae_list_layer_effects',
      mutation: false,
      category: 'Effects & GetInfo',
      jsxMethod: 'listLayerEffects',
      title: 'AE: list layer effects',
      description: 'Read-only: returns the recursive tree of effects on a layer with ' +
                   'each property\'s name, matchName, value, numKeys, and expression (if any). ' +
                   'Use this to see what effects are already applied before tweaking. ' +
                   'includeValues defaults to true; maxDepth defaults to 2 (effect → its props).',
      inputSchema: function (z) { return {
        includeValues: z.boolean().optional().describe('Include current property values. Default true.'),
        maxDepth:      z.number().int().min(1).max(5).optional().describe('Recursion depth. Default 2.'),
        layerIndex:    z.number().int().positive().optional(),
        layerName:     z.string().optional(),
        compName:      z.string().optional(),
        compIndex:     z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Читаю эффекты слоя…'; },
        done:   function () { return 'Прочитаны эффекты слоя'; }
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
        active: function () { return 'Изучаю каталог эффектов…'; },
        done:   function () { return 'Изучен каталог эффектов'; }
      }
    },

    // ── 7.6 Compositions ─────────────────────────────────────────────────────
    {
      name: 'ae_create_composition',
      mutation: true,
      category: 'Composition & Create',
      jsxMethod: 'createComposition',
      title: 'AE: create composition',
      description: 'Creates one or more new compositions in the project. Batch independent comps ' +
                   'via `operations`. Required: name, width, height (px). Optional: frameRate ' +
                   '(default 30), duration (default 10s), pixelAspect (default 1), bgColor [r,g,b 0..1], ' +
                   'openInPanel (open the new comp in the Composition panel after creation). ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          name:        z.string().describe('Comp name. Example: "Main"'),
          width:       z.number().int().positive().describe('Pixels.'),
          height:      z.number().int().positive().describe('Pixels.'),
          frameRate:   z.number().positive().optional().describe('FPS. Default 30.'),
          duration:    z.number().positive().optional().describe('Seconds. Default 10.'),
          pixelAspect: z.number().positive().optional().describe('Default 1 (square).'),
          bgColor:     z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1.'),
          openInPanel: z.boolean().optional().describe('Open in Composition viewer after creation.')
        })).min(1).describe('Array of compositions to create.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создаю композиции (' + n + ')…' : 'Создаю композицию…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано композиций: ' + n : 'Создана композиция';
        }
      }
    },
    {
      name: 'ae_set_composition_properties',
      mutation: true,
      category: 'Composition',
      jsxMethod: 'setCompositionProperties',
      title: 'AE: set composition properties',
      description: 'Updates one or more comps\' properties. Batch via `operations`. ' +
                   'Each operation: name, dimensions, fps, duration, pixelAspect, bgColor, work area. ' +
                   'Pass only the keys you want changed. Defaults to active comp if compIndex/compName omitted. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          compIndex:        z.number().int().positive().optional(),
          compName:         z.string().optional(),
          name:             z.string().optional(),
          width:            z.number().int().positive().optional(),
          height:           z.number().int().positive().optional(),
          frameRate:        z.number().positive().optional(),
          duration:         z.number().positive().optional(),
          pixelAspect:      z.number().positive().optional(),
          bgColor:          z.array(z.number().min(0).max(1)).length(3).optional(),
          workAreaStart:    z.number().min(0).optional().describe('Work area start in seconds.'),
          workAreaDuration: z.number().positive().optional().describe('Work area duration in seconds.')
        })).min(1).describe('Array of composition updates.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Настраиваю композиции (' + n + ')…' : 'Настраиваю композицию…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Настроено композиций: ' + n : 'Настроена композиция';
        }
      }
    },

    // ── 7.7 Markers ──────────────────────────────────────────────────────────
    {
      name: 'ae_add_marker',
      mutation: true,
      category: 'Markers',
      jsxMethod: 'addMarker',
      title: 'AE: add marker',
      description: 'Adds one or more markers to layer timelines OR to comp timelines. ' +
                   'Batch via `operations` — use this for chapter tables, music beat markers, ' +
                   'scene boundaries. Per operation: if layerIndex/layerName is passed → layer marker; ' +
                   'else → comp marker. Required: time (in seconds). ' +
                   'Optional: comment, duration (span marker), chapter, url, label (0..16 colour). ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          time:       z.number().describe('Time in seconds.'),
          comment:    z.string().optional(),
          duration:   z.number().min(0).optional().describe('Span duration. 0 = point marker (default).'),
          chapter:    z.string().optional(),
          url:        z.string().optional(),
          label:      z.number().int().min(0).max(16).optional().describe('Label colour, 0..16.'),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of markers to add.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Добавляю маркеры (' + n + ')…' : 'Добавляю маркер…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Добавлено маркеров: ' + n : 'Добавлен маркер';
        }
      }
    },

    // ── 7.8 Masks ────────────────────────────────────────────────────────────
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
          return n > 1 ? 'Создаю маски (' + n + ')…' : 'Создаю маску…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Создано масок: ' + n : 'Создана маска';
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
          return n > 1 ? 'Меняю path масок (' + n + ')…' : 'Меняю path маски…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено path масок: ' + n : 'Изменён path маски';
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
          return n > 1 ? 'Меняю path shape\'ов (' + n + ')…' : 'Меняю path shape\'а…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Изменено path shape\'ов: ' + n : 'Изменён path shape\'а';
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
          return n > 1 ? 'Настраиваю маски (' + n + ')…' : 'Настраиваю маску…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Настроено масок: ' + n : 'Настроена маска';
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
        active: function () { return 'Читаю маску…'; },
        done:   function () { return 'Прочитана маска'; }
      }
    },

    // ── 7.9 Text Animator ────────────────────────────────────────────────────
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
          return n > 1 ? 'Добавляю text animators (' + n + ')…' : 'Добавляю text animator…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Добавлено text animators: ' + n : 'Добавлен text animator';
        }
      }
    },

    {
      name: 'ae_remove_markers',
      mutation: true,
      category: 'Markers',
      jsxMethod: 'removeMarkers',
      title: 'AE: remove markers',
      description: 'Removes markers from layers. Batch via `operations`. Each operation\'s mode: ' +
                   '"all" (clear every marker — default), "byTime" (markers near `time` ± `tolerance` ' +
                   'seconds, default 0.05s), "byIndex" (single marker by 1-based `keyIndex`). ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          mode:       z.enum(['all','byTime','byIndex']).optional().describe('Default "all".'),
          time:       z.number().optional().describe('Required for mode "byTime".'),
          tolerance:  z.number().min(0).optional().describe('Seconds, default 0.05.'),
          keyIndex:   z.number().int().positive().optional().describe('Required for mode "byIndex".'),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of marker removals.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Удаляю маркеры (' + n + ')…' : 'Удаляю маркеры…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Удалено наборов маркеров: ' + n : 'Удалены маркеры';
        }
      }
    },

    // ── 7.10 Time Remap ──────────────────────────────────────────────────────
    {
      name: 'ae_set_time_remapping',
      mutation: true,
      category: 'Timeremap',
      jsxMethod: 'setTimeRemapping',
      title: 'AE: toggle time remap',
      description: 'Toggles `timeRemapEnabled` on AV layers. Batch via `operations`. Must be enabled ' +
                   'BEFORE you can animate Time Remap. ae_animate_time_remap auto-enables it for you, ' +
                   'so use this only to disable. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          enabled:    z.boolean(),
          layerIndex: z.number().int().positive().optional(),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional()
        })).min(1).describe('Array of time-remap toggles.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключаю time remap (' + n + ')…' : 'Переключаю time remap…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Переключено time remap: ' + n : 'Переключён time remap';
        }
      }
    },
    {
      name: 'ae_animate_time_remap',
      mutation: true,
      category: 'Timeremap',
      jsxMethod: 'animateTimeRemap',
      title: 'AE: animate time remap',
      description: 'Sets keyframes on Time Remap properties — slow-motion, speed-up, freeze-frame, ' +
                   'scrubbing. Batch via `operations` (each operation animates one layer\'s Time Remap). ' +
                   'Auto-enables timeRemapEnabled if not yet on. ' +
                   'Each operation\'s keyframes: array of {time, value}: time = comp time (s), ' +
                   'value = source time mapping. ' +
                   'Examples: [{time:0,value:0},{time:2,value:1}] = 50% speed. ' +
                   '[{time:0,value:0},{time:1,value:0}] = freeze first second. ' +
                   'replaceExisting=true wipes prior keyframes first. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          keyframes: z.array(z.object({
            time:  z.number().describe('Comp time (s) where the keyframe is placed.'),
            value: z.number().describe('Source time (s) playing at that comp time.')
          })).min(1),
          replaceExisting: z.boolean().optional().describe('Clear prior Time Remap keys first.'),
          layerIndex:      z.number().int().positive().optional(),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional()
        })).min(1).describe('Array of time-remap animations.')
      }; },
      labels: {
        active: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Анимирую time remap (' + n + ')…' : 'Анимирую time remap…';
        },
        done: function (a) {
          var n = (a && a.operations && a.operations.length) || 0;
          return n > 1 ? 'Анимировано time remap: ' + n : 'Анимирован time remap';
        }
      }
    },

    // ── Asking (диалог с юзером посреди задачи) ─────────────────────────────
    // Один tool с массивом вопросов. Каждый вопрос — discriminated union по
    // полю `type` (single/multi/rank). No jsxMethod — handler routes via AEAgentAskBus.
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
        active: function () { return 'Задаю вопрос…'; },
        done:   function () { return 'Получил ответ'; }
      }
    }
  ];

  // Index for O(1) lookup by tool name (used by tool_labels.js resolver).
  var TOOLS_BY_NAME = {};
  for (var i = 0; i < TOOLS.length; i++) TOOLS_BY_NAME[TOOLS[i].name] = TOOLS[i];

  global.AEAgentTools        = TOOLS;
  global.AEAgentToolsByName  = TOOLS_BY_NAME;
})(window);

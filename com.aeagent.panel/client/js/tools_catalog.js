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
      description: 'Creates a solid color layer in the active composition ' +
                   '(or specified comp). RGB values are 0..1 (NOT 0..255). ' +
                   'Width/height/duration default to the comp\'s values. ' +
                   'Returns the new layer\'s index, name, and id.',
      inputSchema: function (z) { return {
        name:      z.string().describe('Layer name. Example: "BG Red"'),
        r:         z.number().min(0).max(1).describe('Red channel 0..1'),
        g:         z.number().min(0).max(1).describe('Green channel 0..1'),
        b:         z.number().min(0).max(1).describe('Blue channel 0..1'),
        width:     z.number().int().positive().optional().describe('Pixels. Defaults to comp width.'),
        height:    z.number().int().positive().optional().describe('Pixels. Defaults to comp height.'),
        duration:  z.number().positive().optional().describe('Seconds. Defaults to comp duration.'),
        compName:  z.string().optional().describe('Target comp name. If omitted, uses active comp.'),
        compIndex: z.number().int().positive().optional().describe('Target comp index (1-based).')
      }; },
      labels: {
        active: function () { return 'Создаю солид…'; },
        done:   function () { return 'Создан солид'; }
      }
    },
    {
      name: 'ae_set_property',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setProperty',
      title: 'AE: set layer property',
      description: 'Sets a property value on a layer. propertyPath can be either: ' +
                   '(A) A DOTTED PATH through the AE property tree — e.g. "Transform.Position", ' +
                   '"Transform.Scale", "Opacity", "Effects.Gaussian Blur.Blurriness", ' +
                   '"Text.Animators.Animator 1.Selectors.1.Offset", "Masks.Mask 1.Mask Feather". ' +
                   'Value must match property type: number for scalar (Opacity, Rotation), ' +
                   '[x,y] for 2D, [x,y,z] for 3D, [r,g,b] for color. ' +
                   '(B) A SINGLE-SEGMENT layer-direct attribute name — e.g. "inPoint", "outPoint", ' +
                   '"startTime", "stretch" (% — 200=half speed, 50=double speed), "name" (rename), ' +
                   '"label", "enabled", "solo", "shy", "locked", "motionBlur", "threeDLayer", ' +
                   '"adjustmentLayer", "timeRemapEnabled", "audioEnabled", "environmentLayer", ' +
                   '"guideLayer", "collapseTransformation". Use these for layer-level operations ' +
                   '(trim a clip via outPoint, slow-motion via stretch, rename, etc.) — they are ' +
                   'NOT in the property tree but are reachable here for convenience. ' +
                   'Mode: "auto" (default) sets keyframe at current time if property is animated, ' +
                   'else static value; "replace" clears all keyframes then sets value; ' +
                   '"atTime" forces setValueAtTime(comp.time, value). Mode applies to tree paths only.',
      inputSchema: function (z) { return {
        propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
        value:        z.any().describe('New value. Number, array [x,y] or [x,y,z], or [r,g,b].'),
        layerIndex:   z.number().int().positive().optional().describe('Layer index in comp (1-based).'),
        layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
        compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
        compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.'),
        mode:         z.enum(['auto', 'replace', 'atTime']).optional().describe('Default "auto".')
      }; },
      labels: {
        active: function () { return 'Меняю свойство…'; },
        done:   function () { return 'Изменено свойство'; }
      }
    },
    {
      name: 'ae_set_expression',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setExpression',
      title: 'AE: set expression',
      description: 'Sets or removes an expression on a layer property. ' +
                   'Pass an empty string ("") in `expression` to REMOVE an existing expression. ' +
                   'Common patterns the agent should write directly: ' +
                   '`wiggle(freq, amp, octaves?, ampMult?)` — random shake (e.g. "wiggle(2, 50)"); ' +
                   '`loopOut("cycle"|"pingpong"|"offset"|"continue", numKeyframes?)` — loop after last key; ' +
                   '`loopIn(...)` — loop before first key; ' +
                   '`thisComp.layer("Null 1").transform.position` — link to another layer property; ' +
                   '`time*N` — linear motion; ' +
                   '`thisComp.layer("Ctrl").effect("Slider")("Slider")` — rig-driven via Expression Control effects ' +
                   '(create those via ae_apply_effect with matchName "ADBE Slider Control" / "ADBE Point Control" / ' +
                   '"ADBE Angle Control" / "ADBE Checkbox Control" / "ADBE Color Control" / "ADBE Layer Control" / ' +
                   '"ADBE Point3D Control"). ' +
                   'Property must support expressions (most do; checked via canSetExpression).',
      inputSchema: function (z) { return {
        propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
        expression:   z.string().describe('Expression code. Empty string "" removes existing expression.'),
        layerIndex:   z.number().int().positive().optional().describe('Layer index (1-based).'),
        layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
        compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
        compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.')
      }; },
      labels: {
        active: function () { return 'Применяю выражение…'; },
        done:   function () { return 'Применено выражение'; }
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
      description: 'Creates a text layer in the active composition (or specified comp). ' +
                   'Color is RGB 0..1 (NOT 0..255). Position is [x, y] in comp pixels. ' +
                   'fontFamily uses PostScript names (e.g., "ArialMT", "HelveticaNeue-Bold"); ' +
                   'omit it to use AE\'s default — the LLM should NOT guess "Arial" since it may ' +
                   'not be installed. alignment: left|center|right.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Создаю текст…'; },
        done:   function () { return 'Создан текст'; }
      }
    },
    {
      name: 'ae_create_shape',
      mutation: true,
      category: 'Shape & Create',
      jsxMethod: 'createShape',
      title: 'AE: create shape layer',
      description: 'Creates a shape layer with one primitive (rectangle, ellipse, polygon, or star). ' +
                   'Colors are RGB 0..1. Size is [width, height] for rect/ellipse; for star/polygon ' +
                   'size[0]/2 is used as outer radius. strokeWidth=0 disables stroke. ' +
                   'For polygon/star, "points" sets number of corners (default 5).',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Создаю shape…'; },
        done:   function () { return 'Создан shape'; }
      }
    },
    {
      name: 'ae_create_null',
      mutation: true,
      category: 'Create',
      jsxMethod: 'createNull',
      title: 'AE: create null',
      description: 'Creates a null layer — an invisible 100x100 layer typically used as a parent ' +
                   'or rig control. Set parent on other layers via ae_set_layer_parent.',
      inputSchema: function (z) { return {
        name:      z.string().optional(),
        position:  z.array(z.number()).length(2).optional(),
        startTime: z.number().optional(),
        duration:  z.number().positive().optional(),
        compName:  z.string().optional(),
        compIndex: z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Создаю null…'; },
        done:   function () { return 'Создан null'; }
      }
    },
    {
      name: 'ae_create_adjustment',
      mutation: true,
      category: 'Create',
      jsxMethod: 'createAdjustment',
      title: 'AE: create adjustment layer',
      description: 'Creates an adjustment layer (transparent layer that applies effects to all ' +
                   'layers below it). Default size = comp size, default duration = comp duration.',
      inputSchema: function (z) { return {
        name:      z.string().optional().describe('Default "Adjustment Layer".'),
        size:      z.array(z.number().positive()).length(2).optional().describe('[w,h]. Default = comp size.'),
        startTime: z.number().optional(),
        duration:  z.number().positive().optional(),
        compName:  z.string().optional(),
        compIndex: z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Создаю adjustment…'; },
        done:   function () { return 'Создан adjustment'; }
      }
    },
    {
      name: 'ae_create_camera',
      mutation: true,
      category: '3D',
      jsxMethod: 'createCamera',
      title: 'AE: create camera',
      description: 'Creates a 3D camera. By default it is two-node (looks at point of interest). ' +
                   'Pass oneNode=true for a one-node camera (no point of interest). ' +
                   'zoom is in pixels (focal length). position/pointOfInterest are [x,y,z].',
      inputSchema: function (z) { return {
        name:            z.string().optional().describe('Default "Camera".'),
        oneNode:         z.boolean().optional().describe('true = one-node, false (default) = two-node.'),
        zoom:            z.number().positive().optional().describe('Camera zoom in pixels.'),
        position:        z.array(z.number()).length(3).optional().describe('[x,y,z] camera position.'),
        pointOfInterest: z.array(z.number()).length(3).optional().describe('[x,y,z] target. Two-node only.'),
        startTime:       z.number().optional(),
        duration:        z.number().positive().optional(),
        compName:        z.string().optional(),
        compIndex:       z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Создаю камеру…'; },
        done:   function () { return 'Создана камера'; }
      }
    },
    {
      name: 'ae_create_light',
      mutation: true,
      category: '3D',
      jsxMethod: 'createLight',
      title: 'AE: create light',
      description: 'Creates a light layer. lightType: parallel (sun-like, directional), ' +
                   'spot (cone), point (omnidirectional), ambient (global, no position). ' +
                   'color is RGB 0..1. intensity is percentage (e.g., 100 = default brightness).',
      inputSchema: function (z) { return {
        name:      z.string().optional().describe('Default "Light".'),
        lightType: z.enum(['parallel', 'spot', 'point', 'ambient']).optional().describe('Default "point".'),
        color:     z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1.'),
        intensity: z.number().optional().describe('Light intensity percent (default ~100).'),
        position:  z.array(z.number()).length(3).optional().describe('[x,y,z]. Ignored for ambient.'),
        startTime: z.number().optional(),
        duration:  z.number().positive().optional(),
        compName:  z.string().optional(),
        compIndex: z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Создаю свет…'; },
        done:   function () { return 'Создан свет'; }
      }
    },

    // ── 7.2 Layer management ─────────────────────────────────────────────────
    {
      name: 'ae_duplicate_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'duplicateLayer',
      title: 'AE: duplicate layer',
      description: 'Duplicates a layer in its composition. The new layer appears ' +
                   'directly above the source. Optional newName overrides the ' +
                   'auto-generated "<name> 2" name.',
      inputSchema: function (z) { return {
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional(),
        newName:    z.string().optional().describe('Optional new name for the duplicate.')
      }; },
      labels: {
        active: function () { return 'Дублирую слой…'; },
        done:   function () { return 'Дублирован слой'; }
      }
    },
    {
      name: 'ae_delete_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'deleteLayer',
      title: 'AE: delete layer',
      description: 'Removes a layer from its composition. Reversible via Ctrl+Z.',
      inputSchema: function (z) { return {
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Удаляю слой…'; },
        done:   function () { return 'Удалён слой'; }
      }
    },
    {
      name: 'ae_reorder_layer',
      mutation: true,
      category: 'Base',
      jsxMethod: 'reorderLayer',
      title: 'AE: reorder layer',
      description: 'Reorders a layer in the comp\'s layer stack. ' +
                   'position: "beginning" (top), "end" (bottom), "before" (above ref), "after" (below ref). ' +
                   'For "before"/"after" you MUST pass refLayerIndex or refLayerName.',
      inputSchema: function (z) { return {
        layerIndex:    z.number().int().positive().optional(),
        layerName:     z.string().optional(),
        compName:      z.string().optional(),
        compIndex:     z.number().int().positive().optional(),
        position:      z.enum(['beginning', 'end', 'before', 'after']),
        refLayerIndex: z.number().int().positive().optional(),
        refLayerName:  z.string().optional()
      }; },
      labels: {
        active: function () { return 'Переставляю слой…'; },
        done:   function () { return 'Переставлен слой'; }
      }
    },
    {
      name: 'ae_set_layer_blend_mode',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerBlendMode',
      title: 'AE: set blend mode',
      description: 'Sets a layer\'s blending mode. Common values: ' +
                   'normal, multiply, screen, overlay, add, subtract, difference, ' +
                   'darken, lighten, colorBurn, colorDodge, softLight, hardLight, ' +
                   'hue, saturation, color, luminosity. Case-insensitive.',
      inputSchema: function (z) { return {
        blendMode:  z.string().describe('e.g. "multiply", "screen", "overlay".'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Меняю blend mode…'; },
        done:   function () { return 'Изменён blend mode'; }
      }
    },
    {
      name: 'ae_set_layer_parent',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerParent',
      title: 'AE: set layer parent',
      description: 'Parents a layer to another layer (use parentLayerIndex or ' +
                   'parentLayerName). Pass unparent=true to remove parenting. ' +
                   'A layer cannot be its own parent.',
      inputSchema: function (z) { return {
        layerIndex:       z.number().int().positive().optional(),
        layerName:        z.string().optional(),
        compName:         z.string().optional(),
        compIndex:        z.number().int().positive().optional(),
        parentLayerIndex: z.number().int().positive().optional(),
        parentLayerName:  z.string().optional(),
        unparent:         z.boolean().optional().describe('Pass true to clear the parent.')
      }; },
      labels: {
        active: function () { return 'Задаю родителя…'; },
        done:   function () { return 'Задан родитель'; }
      }
    },
    {
      name: 'ae_set_layer_visibility',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setLayerVisibility',
      title: 'AE: layer visibility / solo / shy / lock',
      description: 'Toggles layer visibility flags. Pass only the keys you want ' +
                   'to change — others are left untouched. enabled=eye icon, ' +
                   'solo=Solo, shy=Shy, locked=Lock.',
      inputSchema: function (z) { return {
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional(),
        enabled:    z.boolean().optional(),
        solo:       z.boolean().optional(),
        shy:        z.boolean().optional(),
        locked:     z.boolean().optional()
      }; },
      labels: {
        active: function () { return 'Меняю видимость…'; },
        done:   function () { return 'Изменена видимость'; }
      }
    },
    {
      name: 'ae_set_track_matte',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setTrackMatte',
      title: 'AE: set track matte',
      description: 'Sets the track matte mode on a layer. The matte SOURCE is ' +
                   'the layer directly above this one in the stack — make sure ' +
                   'the desired matte layer is positioned above before calling this. ' +
                   'mode: none (off), alpha, alphaInverted, luma, lumaInverted.',
      inputSchema: function (z) { return {
        mode:       z.enum(['none', 'alpha', 'alphaInverted', 'luma', 'lumaInverted']),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Применяю track matte…'; },
        done:   function () { return 'Применён track matte'; }
      }
    },
    {
      name: 'ae_set_motion_blur',
      mutation: true,
      category: 'Base',
      jsxMethod: 'setMotionBlur',
      title: 'AE: toggle motion blur',
      description: 'Toggles motion blur on a layer. Note: comp-level motion blur ' +
                   'must also be enabled for this to render visibly.',
      inputSchema: function (z) { return {
        enabled:    z.boolean(),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Переключаю motion blur…'; },
        done:   function () { return 'Переключён motion blur'; }
      }
    },
    {
      name: 'ae_set_3d_layer',
      mutation: true,
      category: '3D',
      jsxMethod: 'setThreeDLayer',
      title: 'AE: toggle 3D layer',
      description: 'Toggles the 3D switch on a layer. Only AV / Text / Shape ' +
                   'layers support this. Cameras and lights are inherently 3D.',
      inputSchema: function (z) { return {
        enabled:    z.boolean(),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Переключаю 3D-слой…'; },
        done:   function () { return 'Переключён 3D-слой'; }
      }
    },
    {
      name: 'ae_center_layers',
      mutation: true,
      category: 'Base',
      jsxMethod: 'centerLayers',
      title: 'AE: center layers',
      description: 'Centers layers to comp center. ' +
                   'scope: "layer" (single — use layerIndex/layerName), ' +
                   '"selected" (currently selected), "all" (every layer in comp). ' +
                   'axis: "x", "y", "both" (default). Preserves Z for 3D layers.',
      inputSchema: function (z) { return {
        scope:      z.enum(['layer', 'selected', 'all']).optional().describe('Default "layer" if layerIndex/Name passed, else "all".'),
        axis:       z.enum(['x', 'y', 'both']).optional().describe('Default "both".'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Центрирую слои…'; },
        done:   function () { return 'Центрированы слои'; }
      }
    },

    // ── 7.3 Keyframes ────────────────────────────────────────────────────────
    {
      name: 'ae_set_keyframe',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setKeyframe',
      title: 'AE: set keyframe',
      description: 'Sets a keyframe on a property at a specific time. ' +
                   'propertyPath uses the same dotted form as ae_set_property ' +
                   '(e.g. "Transform.Position", "Transform.Scale", "Opacity"). ' +
                   'time is in seconds. value matches the property type ' +
                   '(number for scalar, [x,y] for 2D, [x,y,z] for 3D, [r,g,b] for color). ' +
                   'If a keyframe already exists at that time, it is updated; otherwise a new one is created.',
      inputSchema: function (z) { return {
        propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
        time:         z.number().describe('Time in seconds.'),
        value:        z.any().describe('New keyframe value. Must match property type.'),
        layerIndex:   z.number().int().positive().optional(),
        layerName:    z.string().optional(),
        compName:     z.string().optional(),
        compIndex:    z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Ставлю keyframe…'; },
        done:   function () { return 'Поставлен keyframe'; }
      }
    },
    {
      name: 'ae_set_keyframe_easing',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'setKeyframeEasing',
      title: 'AE: set keyframe easing',
      description: 'Applies an interpolation/easing type to a SINGLE existing keyframe. ' +
                   'Locate the keyframe by `time` (uses nearestKeyIndex) or by `keyIndex` (1-based). ' +
                   'type: "easyEase" (F9 — both sides), "easyEaseIn", "easyEaseOut", ' +
                   '"linear" (no curve), "hold" (no interpolation, instant snap). ' +
                   'For fine-tuning ANY ease type, optionally pass easeIn / easeOut objects ' +
                   'with {speed, influence} to override the F9 defaults. ' +
                   'speed: typically 0 for symmetric ease, positive for "shoot through" / overshoot. ' +
                   'influence: 0.1..100, default 33.333 — higher = curve hugs the value longer (snappier). ' +
                   'Examples: snappy overshoot → easeOut: {speed: 0, influence: 80}. ' +
                   'Linear/hold ignore the ease overrides. For ease-on-all-keys use ae_apply_easy_ease.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Применяю easing…'; },
        done:   function () { return 'Применён easing'; }
      }
    },
    {
      name: 'ae_apply_easy_ease',
      mutation: true,
      category: 'Animation',
      jsxMethod: 'applyEasyEase',
      title: 'AE: apply easy ease to all keyframes',
      description: 'Shortcut to apply easy-ease to ALL existing keyframes on a ' +
                   'property at once (the F9 equivalent for the whole timeline). ' +
                   'type: "easyEase" (default — both sides), "easyEaseIn", "easyEaseOut". ' +
                   'Optionally pass easeIn / easeOut {speed, influence} to override F9 defaults — ' +
                   'same semantics as ae_set_keyframe_easing.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Применяю easy ease…'; },
        done:   function () { return 'Применён easy ease'; }
      }
    },

    // ── 7.5 Effects ──────────────────────────────────────────────────────────
    {
      name: 'ae_apply_effect',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'applyEffect',
      title: 'AE: apply effect',
      description: 'Applies any effect to a layer. Pass `matchName` (preferred — ' +
                   'stable across AE versions and locales, e.g. "ADBE Gaussian Blur 2", ' +
                   '"ADBE Drop Shadow", "ADBE CurvesCustom") OR `name` (display name like ' +
                   '"Gaussian Blur") OR generic `identifier` (tried as both). ' +
                   'Optionally pass `settings` — a {propertyName: value} dict applied right after creation. ' +
                   'Use ae_list_available_effects if unsure of the matchName. ' +
                   'USE THIS (not ae_apply_effect_template) WHENEVER THE USER SPECIFIES ANY CUSTOM ' +
                   'VALUE — e.g. "blurriness 30", "distance 50", "opacity 80%". ' +
                   'ae_apply_effect_template is ONLY for pre-baked combinations with generic defaults.',
      inputSchema: function (z) { return {
        matchName:  z.string().optional().describe('Stable internal name. Preferred. e.g. "ADBE Gaussian Blur 2".'),
        name:       z.string().optional().describe('Display name. e.g. "Gaussian Blur".'),
        identifier: z.string().optional().describe('Generic — tried as matchName then name.'),
        settings:   z.record(z.any()).optional().describe('{propertyName: value} dict. e.g. {"Blurriness": 30}.'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function (a) {
          var n = effectFriendlyName(a);
          return 'Применяю эффект' + (n ? ' «' + n + '»' : '') + '…';
        },
        done: function (a) {
          var n = effectFriendlyName(a);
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
      description: 'Applies a curated effect preset (single or combo) WITH GENERIC DEFAULTS — ' +
                   'use this only when the user just names the effect ("добавь drop shadow", "сделай glow") ' +
                   'WITHOUT specifying any custom value. ' +
                   'If the user gives a specific value (blurriness, distance, opacity, etc.), use ae_apply_effect ' +
                   'with `settings` instead. ' +
                   'Available templates: gaussian-blur, directional-blur, drop-shadow, glow, ' +
                   'brightness-contrast, curves, color-balance, text-pop (drop-shadow + soft glow), ' +
                   'cinematic-look (curves + warm tint).',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Применяю пресет…'; },
        done:   function () { return 'Применён пресет'; }
      }
    },
    {
      name: 'ae_remove_effect',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'removeEffect',
      title: 'AE: remove effect',
      description: 'Removes one effect from a layer (by index / name / matchName) or ' +
                   'ALL effects when removeAll=true. Pass exactly one of effectIndex, ' +
                   'effectName, effectMatchName — or removeAll: true.',
      inputSchema: function (z) { return {
        effectIndex:     z.number().int().positive().optional(),
        effectName:      z.string().optional(),
        effectMatchName: z.string().optional(),
        removeAll:       z.boolean().optional().describe('Remove every effect on the layer.'),
        layerIndex:      z.number().int().positive().optional(),
        layerName:       z.string().optional(),
        compName:        z.string().optional(),
        compIndex:       z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Убираю эффект…'; },
        done:   function () { return 'Убран эффект'; }
      }
    },
    {
      name: 'ae_set_effect_property',
      mutation: true,
      category: 'Effects',
      jsxMethod: 'setEffectProperty',
      title: 'AE: set effect property',
      description: 'Sets a property value INSIDE an existing effect on a layer. ' +
                   'Identify the effect by effectIndex / effectName / effectMatchName. ' +
                   'propertyName is either a leaf ("Blurriness", "Color", "Distance") or a dotted ' +
                   'sub-path like "Compositing Options.Effect Opacity". ' +
                   'mode: "auto" (default — keyframe if animated, else static), "replace" (clear keys + set), "atTime" (keyframe at comp.time).',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Меняю свойство эффекта…'; },
        done:   function () { return 'Изменено свойство эффекта'; }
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
      description: 'Creates a new composition in the project. Required: name, ' +
                   'width, height (px). Optional: frameRate (default 30), ' +
                   'duration (default 10s), pixelAspect (default 1), bgColor [r,g,b 0..1], ' +
                   'openInPanel (open the new comp in the Composition panel after creation).',
      inputSchema: function (z) { return {
        name:        z.string().describe('Comp name. Example: "Main"'),
        width:       z.number().int().positive().describe('Pixels.'),
        height:      z.number().int().positive().describe('Pixels.'),
        frameRate:   z.number().positive().optional().describe('FPS. Default 30.'),
        duration:    z.number().positive().optional().describe('Seconds. Default 10.'),
        pixelAspect: z.number().positive().optional().describe('Default 1 (square).'),
        bgColor:     z.array(z.number().min(0).max(1)).length(3).optional().describe('[r,g,b] 0..1.'),
        openInPanel: z.boolean().optional().describe('Open in Composition viewer after creation.')
      }; },
      labels: {
        active: function () { return 'Создаю композицию…'; },
        done:   function () { return 'Создана композиция'; }
      }
    },
    {
      name: 'ae_set_composition_properties',
      mutation: true,
      category: 'Composition',
      jsxMethod: 'setCompositionProperties',
      title: 'AE: set composition properties',
      description: 'Updates an existing comp\'s properties (name, dimensions, fps, ' +
                   'duration, pixelAspect, bgColor, work area). Pass only the keys ' +
                   'you want changed. Defaults to active comp if compIndex/compName omitted.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Настраиваю композицию…'; },
        done:   function () { return 'Настроена композиция'; }
      }
    },

    // ── 7.7 Markers ──────────────────────────────────────────────────────────
    {
      name: 'ae_add_marker',
      mutation: true,
      category: 'Markers',
      jsxMethod: 'addMarker',
      title: 'AE: add marker',
      description: 'Adds a marker to a layer\'s timeline OR to the composition\'s ' +
                   'timeline. If layerIndex/layerName is passed → layer marker; ' +
                   'else → comp marker. Required: time (in seconds). ' +
                   'Optional: comment (text shown on marker), duration (length of ' +
                   'span marker), chapter (chapter name), url (clickable in published video), ' +
                   'label (0..16 — colour). For multiple at once use ae_add_markers_bulk.',
      inputSchema: function (z) { return {
        time:     z.number().describe('Time in seconds.'),
        comment:  z.string().optional(),
        duration: z.number().min(0).optional().describe('Span duration. 0 = point marker (default).'),
        chapter:  z.string().optional(),
        url:      z.string().optional(),
        label:    z.number().int().min(0).max(16).optional().describe('Label colour, 0..16.'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Добавляю маркер…'; },
        done:   function () { return 'Добавлен маркер'; }
      }
    },
    {
      name: 'ae_add_markers_bulk',
      mutation: true,
      category: 'Markers',
      jsxMethod: 'addMarkersBulk',
      title: 'AE: add markers in bulk',
      description: 'Adds an array of markers in one call. Each item has the same ' +
                   'shape as ae_add_marker (time required; comment/duration/chapter/url/label optional). ' +
                   'Per-item try/catch — partial success is reported. Useful for chapter ' +
                   'tables of contents, music beat markers, scene boundary lists.',
      inputSchema: function (z) { return {
        markers: z.array(z.object({
          time:     z.number(),
          comment:  z.string().optional(),
          duration: z.number().min(0).optional(),
          chapter:  z.string().optional(),
          url:      z.string().optional(),
          label:    z.number().int().min(0).max(16).optional()
        })).min(1).describe('Array of marker specs.'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Добавляю маркеры…'; },
        done:   function () { return 'Добавлены маркеры'; }
      }
    },

    // ── 7.8 Masks ────────────────────────────────────────────────────────────
    {
      name: 'ae_create_mask',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'createMask',
      title: 'AE: create mask',
      description: 'Creates a NEW mask on a layer with a path and (optionally) ' +
                   'initial properties — all in one call. ' +
                   'vertices is required: array of [x, y] in LAYER-LOCAL coords ' +
                   '(0,0 = layer top-left for AVLayer / shape layer\'s anchor for ShapeLayer). ' +
                   'For a rectangle: pass 4 corners. For an ellipse: 4 control points + ' +
                   'tangents (~0.5523 × radius for circle approximation). ' +
                   'Optional initial: name, closed (default true), mode (none/add/subtract/' +
                   'intersect/lighten/darken/difference, default add), inverted, ' +
                   'feather [fx,fy], opacity 0..100, expansion px.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Создаю маску…'; },
        done:   function () { return 'Создана маска'; }
      }
    },
    {
      name: 'ae_modify_mask_path',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'modifyMaskPath',
      title: 'AE: modify mask path',
      description: 'Sets a mask\'s vector path on a layer. Pass `vertices` as an ' +
                   'array of [x, y] points (layer-local coordinates). Optional ' +
                   '`inTangents` and `outTangents` (same length as vertices, ' +
                   'each [tx, ty]) — omit for sharp corners. `closed` defaults to true. ' +
                   'Pass `time` (seconds) to set a KEYFRAME at that time on Mask Path ' +
                   '(used for path morphing animation). Without `time`, sets the static value.',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Меняю path маски…'; },
        done:   function () { return 'Изменён path маски'; }
      }
    },
    {
      name: 'ae_set_mask_properties',
      mutation: true,
      category: 'Mask',
      jsxMethod: 'setMaskProperties',
      title: 'AE: set mask properties',
      description: 'Sets mask attributes — only the keys you pass are applied. ' +
                   'mode: none/add/subtract/intersect/lighten/darken/difference. ' +
                   'inverted (bool — flip what the mask reveals/hides). ' +
                   'feather: [x, y] in pixels (soften edge). ' +
                   'opacity: 0..100 (mask strength). ' +
                   'expansion: pixels (positive grows mask, negative shrinks).',
      inputSchema: function (z) { return {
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
      }; },
      labels: {
        active: function () { return 'Настраиваю маску…'; },
        done:   function () { return 'Настроена маска'; }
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
      description: 'Adds a Text Animator group to a TEXT layer with one ' +
                   'animatable property + a default Range Selector. This is the basis ' +
                   'of motion typography (letter-by-letter / word-by-word reveal, slide-up, scale-pop, etc.). ' +
                   'propertyType: position (value [x,y,z]), scale ([sx,sy,sz] %), ' +
                   'rotation (degrees), opacity (0..100), color ([r,g,b] 0..1), ' +
                   'stroke-color, stroke-width (px), tracking (units), blur ([bx,by] px). ' +
                   '`value` is the value at 100% selector amount — what the animated chars become. ' +
                   'selectorStart / selectorEnd / selectorOffset / offsetKeyframes.value are PERCENT ' +
                   'numbers 0..100 (or -100..100 for offset) — pass as-is, AE stores them directly. ' +
                   'TO ANIMATE characters appearing in sequence: easiest is to pass ' +
                   'offsetKeyframes here — array of {time, value} (e.g. ' +
                   '[{time:0,value:0},{time:2,value:100}] with selectorEnd=0 makes letters reveal ' +
                   'one by one over 2s). ' +
                   'Alternative for advanced cases: use ae_set_keyframe with path ' +
                   '"Text.Animators.<animator name>.Selectors.Range Selector 1.Offset" or ' +
                   'index form "Text.Animators.<animator name>.Selectors.1.Offset". ' +
                   'Selectors.Range Selector 1.Offset takes percent numbers directly (e.g. value: 50 for 50%).',
      inputSchema: function (z) { return {
        propertyType:    z.enum(['position','scale','rotation','opacity','color','stroke-color','stroke-width','tracking','blur']),
        value:           z.any().optional().describe('Value at full selector. Type matches property.'),
        animatorName:    z.string().optional(),
        selectorStart:   z.number().min(0).max(100).optional().describe('Default 0.'),
        selectorEnd:     z.number().min(0).max(100).optional().describe('Default 100.'),
        selectorOffset:  z.number().min(-100).max(100).optional().describe('Default 0 — static offset.'),
        offsetKeyframes: z.array(z.object({
          time:  z.number(),
          value: z.number().min(-100).max(100)
        })).optional().describe('Animate the selector offset over time — e.g. [{time:0,value:-100},{time:2,value:100}].'),
        layerIndex:      z.number().int().positive().optional(),
        layerName:       z.string().optional(),
        compName:        z.string().optional(),
        compIndex:       z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Добавляю text animator…'; },
        done:   function () { return 'Добавлен text animator'; }
      }
    },

    // ── 7.13 Animation Transfer ──────────────────────────────────────────────
    {
      name: 'ae_transfer_layer_animation',
      mutation: true,
      jsxMethod: 'transferLayerAnimation',
      title: 'AE: transfer layer animation (one-call)',
      description: 'Copies all animation parameters from a source layer onto a ' +
                   'target layer in one call. Both layers must be open in the ' +
                   'current AE session (same project). Transfers transform with ' +
                   'keyframes/expressions, effects (full tree with own keyframes), ' +
                   'masks, text + animators, time remap, audio levels, parent ' +
                   'chain (auto-creates missing parent layers in target comp), ' +
                   'track matte, and markers. Markers are copied BY REFERENCE — ' +
                   'preserving hidden plugin payload (Animation Composer TR markers, ' +
                   'other 3rd-party plugin data scripting cannot read). Use this ' +
                   'tool for any source→target animation copy. For bulk transfer ' +
                   'across many layers, call this tool repeatedly per pair. ' +
                   'Layer-styles emit a warning — AE scripting cannot fully ' +
                   'transfer them; if both source and target come from the same ' +
                   'PSD, target keeps its own styles and the result is visually ' +
                   'identical anyway.',
      inputSchema: function (z) { return {
        sourceLayerIndex: z.number().int().positive().optional(),
        sourceLayerName:  z.string().optional(),
        sourceCompIndex:  z.number().int().positive().optional(),
        sourceCompName:   z.string().optional(),
        targetLayerIndex: z.number().int().positive().optional(),
        targetLayerName:  z.string().optional(),
        targetCompIndex:  z.number().int().positive().optional(),
        targetCompName:   z.string().optional(),
        options: z.object({
          wipeExisting:      z.boolean().optional(),
          applyParents:      z.boolean().optional(),
          applyTrackMatte:   z.boolean().optional(),
          applyMarkers:      z.boolean().optional(),
          applyExpressions:  z.boolean().optional(),
          applyEffects:      z.boolean().optional()
        }).optional()
      }; },
      labels: {
        active: function () { return 'Переношу анимацию…'; },
        done:   function () { return 'Перенесена анимация'; }
      }
    },
    {
      name: 'ae_remove_markers',
      mutation: true,
      category: 'Markers',
      jsxMethod: 'removeMarkers',
      title: 'AE: remove markers',
      description: 'Removes markers from a layer. mode: "all" (clear every ' +
                   'marker — default), "byTime" (remove markers near `time` ' +
                   '± `tolerance` seconds, default tolerance 0.05s), "byIndex" ' +
                   '(remove a single marker by 1-based `keyIndex`). Returns ' +
                   '`{removed: N}` so you know how many were actually deleted.',
      inputSchema: function (z) { return {
        mode:       z.enum(['all','byTime','byIndex']).optional().describe('Default "all".'),
        time:       z.number().optional().describe('Required for mode "byTime".'),
        tolerance:  z.number().min(0).optional().describe('Seconds, default 0.05.'),
        keyIndex:   z.number().int().positive().optional().describe('Required for mode "byIndex".'),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Удаляю маркеры…'; },
        done:   function () { return 'Удалены маркеры'; }
      }
    },

    // ── 7.10 Time Remap ──────────────────────────────────────────────────────
    {
      name: 'ae_set_time_remapping',
      mutation: true,
      category: 'Timeremap',
      jsxMethod: 'setTimeRemapping',
      title: 'AE: toggle time remap',
      description: 'Toggles `timeRemapEnabled` on an AV layer (footage or pre-comp). ' +
                   'Must be enabled BEFORE you can animate Time Remap or set keyframes ' +
                   'on it. ae_animate_time_remap auto-enables it for you, so use this ' +
                   'tool only when you specifically want to disable it.',
      inputSchema: function (z) { return {
        enabled:    z.boolean(),
        layerIndex: z.number().int().positive().optional(),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Переключаю time remap…'; },
        done:   function () { return 'Переключён time remap'; }
      }
    },
    {
      name: 'ae_animate_time_remap',
      mutation: true,
      category: 'Timeremap',
      jsxMethod: 'animateTimeRemap',
      title: 'AE: animate time remap',
      description: 'Sets keyframes on a layer\'s Time Remap property — used for ' +
                   'slow-motion, speed-up, freeze-frame, scrubbing effects. Auto-enables ' +
                   'timeRemapEnabled if not yet on. ' +
                   'keyframes is an array of {time, value}: ' +
                   '`time` = comp time in seconds (where the keyframe goes), ' +
                   '`value` = source-time mapping (where in the original footage to play at that moment). ' +
                   'Examples: [{time:0,value:0},{time:2,value:1}] = play 1s of source over 2s comp time (50% speed). ' +
                   '[{time:0,value:0},{time:1,value:0}] = freeze first second. ' +
                   'replaceExisting=true wipes prior keyframes first.',
      inputSchema: function (z) { return {
        keyframes: z.array(z.object({
          time:  z.number().describe('Comp time (s) where the keyframe is placed.'),
          value: z.number().describe('Source time (s) playing at that comp time.')
        })).min(1),
        replaceExisting: z.boolean().optional().describe('Clear prior Time Remap keys first.'),
        layerIndex:      z.number().int().positive().optional(),
        layerName:       z.string().optional(),
        compName:        z.string().optional(),
        compIndex:       z.number().int().positive().optional()
      }; },
      labels: {
        active: function () { return 'Анимирую time remap…'; },
        done:   function () { return 'Анимирован time remap'; }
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

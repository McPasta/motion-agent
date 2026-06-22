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

  // ── ae_ask_user agent-visible texts ───────────────────────────────────────
  // The only tool with a localized description/schema. RU is hand-written by the
  // author; EN mirrors it 1:1 — keep the blocks in sync key-for-key. Which block
  // is used is decided by the chat's pinned promptLang (mcp_server registerTools),
  // so the texts never flip mid-chat and the prompt cache stays intact.
  var ASK_TEXTS = {
    ru: {
      description: 'Этот инструмент нужен что бы уточнить у пользователя вектор выполнения запроса не прерывая его. Используй его в случае если стоит выбор из нескольких вариантов. Или при возникновении ошибки (решение которой ты знаешь, но нужно согласовать с пользователем) что бы предложить ему варианты решения. Вопрос задавай только тогда когда реально есть выбор и ты не можешь однозначно понять из контекста или логики какой вариант предпочтительнее. Если же выбор очевиден - просто выбери его и не отвлекай юзера вопросом',
      question_wording:   'Формулировка самого вопроса который ты задаешь.',
      option_label:       'Оглавление опции(то что юзер увидит в строке выбора), желательно 1-2 слова, потолок 3-4(Если по другому никак)',
      single_option_desc: 'Нейтрально опиши суть этого выбора, его плюсы и если есть минусы инлайн. Не более 3 коротких предложений.',
      single_recommended: 'Если из контекста ты четко видишь какую-то из опций более выгодной отмечай её как true. Ты не обязан выделять какой-то из вариантов, если они все примерно равносильные — оставляй везде false.',
      options_count:      'Количество опций делай оптимальное на твое усмотрение, но в пределах указанной нормы.',
      single_use:         'Используй когда у тебя есть выбор из нескольких вариантов при условии что выбрать нужно ровно один вариант — среди взаимоисключающих по смыслу и последующему развитию выполнения задачи. Идеально подходит для развилок где от выбора полностью будет зависеть вектор дальнейших действий.',
      multi_option_desc:  'Нейтрально опиши суть этого выбора, его плюсы и если есть минусы инлайн. Не более 2 коротких предложений.',
      multi_recommended:  'Если из контекста ты четко видишь какие-то из опций более выгодными отмечай их как true. Ты не обязан выделять какие-то из вариантов, если они все примерно равносильные — оставляй везде false.',
      multi_use:          'Используй когда у тебя есть выбор при условии что выбрать можно любую комбинацию из предложеных вариантов и они не исключают друг друга.',
      rank_question:      'Описание того что конкретно нужно ранжировать.',
      rank_item_label:    'Формулировка самого элемента который нужно ранжировать.',
      rank_item_desc:     'Нейтрально опиши суть этого элемента. Не более чем 1 предложением.',
      rank_options_count: 'Количество опций для ранжирования делай оптимальное на твое усмотрение, но в пределах указанной нормы.',
      rank_use:           'Используй когда нужно определить только порядок чего либо, и этот порядок не очевиден из контекста или логики. В таком случае — юзер сам расставит предложенные тобой варианты по приоритету/последовательности.'
    },
    en: {
      description: 'This tool is for clarifying with the user which direction the request should take, without interrupting it. Use it when there is a choice between several options. Or when an error occurs (one whose solution you know, but it needs to be agreed with the user) — to offer them solution options. Only ask a question when there is a real choice and you cannot unambiguously tell from context or logic which option is preferable. If the choice is obvious — just pick it and don\'t distract the user with a question',
      question_wording:   'The wording of the question you are asking.',
      option_label:       'The option\'s heading (what the user will see in the choice row), preferably 1-2 words, 3-4 tops (only if there is no other way)',
      single_option_desc: 'Neutrally describe the essence of this choice, its pros and, if there are any, cons inline. No more than 3 short sentences.',
      single_recommended: 'If from the context you clearly see one of the options as more advantageous, mark it as true. You are not obliged to single out any option — if they are all roughly equal, leave false everywhere.',
      options_count:      'Pick the optimal number of options at your discretion, but within the stated limit.',
      single_use:         'Use when you have a choice between several options and exactly one must be chosen — among options that are mutually exclusive in meaning and in how the task will unfold afterwards. Ideal for forks where the entire direction of further actions depends on the choice.',
      multi_option_desc:  'Neutrally describe the essence of this choice, its pros and, if there are any, cons inline. No more than 2 short sentences.',
      multi_recommended:  'If from the context you clearly see some of the options as more advantageous, mark them as true. You are not obliged to single out any options — if they are all roughly equal, leave false everywhere.',
      multi_use:          'Use when you have a choice and any combination of the offered options can be selected — they do not exclude each other.',
      rank_question:      'A description of what exactly needs to be ranked.',
      rank_item_label:    'The wording of the item that needs to be ranked.',
      rank_item_desc:     'Neutrally describe the essence of this item. No more than 1 sentence.',
      rank_options_count: 'Pick the optimal number of options to rank at your discretion, but within the stated limit.',
      rank_use:           'Use when only the order of something needs to be determined, and that order is not obvious from context or logic. In that case the user will arrange the options you offered by priority/sequence.'
    }
  };

  var TOOLS = [
    // ── Read-only ───────────────────────────────────────────────────────────
    {
      name: 'ae_get_project_summary',
      mutation: false,
      jsxMethod: 'getProjectSummary',
      title: 'AE: project summary',
      description: 'Map of the project for orientation. By default returns the ' +
                   'project header (file, active item) plus every composition with ' +
                   'its key parameters (id, name, width, height, duration, frameRate, ' +
                   'numLayers), and counts of the remaining item types. Compositions ' +
                   'are the usual navigation target, so they come back in full; footage ' +
                   'and folders are summarized as counts and pulled in as full lists ' +
                   'only via the include flags, when their identities are needed. Read-only.',
      inputSchema: function (z) { return {
        include: z.object({
          footage: z.boolean().optional().describe('Also list footage items.'),
          folders: z.boolean().optional().describe('Also list folders.')
        }).optional().describe('Opt-in lists. Omit for the default skeleton.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_project_summary'); },
        done:   function () { return AEAgentL10n.t('status.done_get_project_summary'); }
      }
    },
    {
      name: 'ae_dump_property_tree',
      mutation: false,
      jsxMethod: 'dumpPropertyTree',
      title: 'AE: dump property tree',
      description: 'Read-only introspection — the recursive property tree of a layer ' +
                   '(or of a sub-property when propertyPath is given). Each node carries ' +
                   '`name`, `matchName`, `kind` (property/namedGroup/indexedGroup) and ' +
                   '`childCount`; leaf properties also report numKeys. This is the ground ' +
                   'truth for AE\'s internal property hierarchy — reach for it before ' +
                   'building paths for ae_set_keyframe / ae_set_property when the exact ' +
                   'child names are unknown (e.g. the names inside a text animator\'s ' +
                   'Selectors / Range Selector group). includeValues adds each leaf\'s ' +
                   'current value; includePermissions adds canSetValue / canSetExpression ' +
                   'flags per leaf when you need to know up front what is writable.',
      inputSchema: function (z) { return {
        layerIndex:    z.number().int().positive().optional(),
        layerId:       z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
        layerName:     z.string().optional(),
        compName:      z.string().optional(),
        compIndex:     z.number().int().positive().optional(),
        compId:        z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).'),
        propertyPath:  z.string().optional().describe('Start from this path; omit for layer root.'),
        maxDepth:      z.number().int().min(1).max(8).optional().describe('Default 4.'),
        includeValues: z.boolean().optional().describe('Include current values for leaf properties. Default false.'),
        includePermissions: z.boolean().optional().describe('Include canSetValue / canSetExpression per leaf. Default false.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_dump_property_tree'); },
        done:   function () { return AEAgentL10n.t('status.done_dump_property_tree'); },
        count:  function (n) { return AEAgentL10n.t('status.count_dump_property_tree', { n: n }); }
      }
    },
    {
      name: 'ae_get_selection',
      mutation: false,
      jsxMethod: 'getSelection',
      title: 'AE: get selection',
      description: 'Read-only. Reports the active comp and exactly which layers are ' +
                   'selected in the timeline right now — the ground truth for resolving any ' +
                   'reference to the current selection ("this layer", "these", "выделенные") ' +
                   'when no explicit name or index is given. Returns {comp:{id,name}, ' +
                   'selectedLayers:[{index,name,kind}]}; empty selectedLayers means nothing is selected.',
      inputSchema: function () { return {}; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_selection'); },
        done:   function () { return AEAgentL10n.t('status.done_get_selection'); }
      }
    },
    {
      name: 'ae_get_comp_info',
      mutation: false,
      jsxMethod: 'getCompInfo',
      title: 'AE: composition info',
      description: 'Read-only. Metadata for ONE composition: id, name, width, height, ' +
                   'pixelAspect, frameRate, duration, workArea, bgColor, and numLayers as a count. ' +
                   'The layer list is opt-in: set include.layers for the flat list ({index, name, ' +
                   'kind, enabled, inPoint, outPoint, parentIndex, plus source info for precomp/footage ' +
                   'layers}). include.precompDepth additionally expands precomp layers that many levels ' +
                   'deep in the same call, exposing each one\'s inner layers under `sourceLayers`; a ' +
                   'precomp layer already reports isPrecomp and sourceCompName without expansion, so ' +
                   'raise precompDepth only to work inside one. Defaults to the active comp when ' +
                   'compIndex/compName are omitted. This is comp-level shape; per-layer detail ' +
                   '(keyframes, effects, masks) comes from ae_get_layer_info.\n\n' +
                   'AE specifics: compIndex is the project-item-index — the position in the Project ' +
                   'panel where comps, footage and folders are numbered together — not "the Nth ' +
                   'composition"; ae_get_project_summary lists these indices. A nested layer\'s `index` ' +
                   'is relative to ITS OWN source comp (named in the parent\'s sourceCompName), not the ' +
                   'parent comp — to read or edit a nested layer, address that source comp by name. If ' +
                   'the response is `resolved: false`, the targeted item was not a composition — pick an ' +
                   'itemIndex from `available_compositions` and call again.',
      inputSchema: function (z) { return {
        compIndex: z.number().int().positive().optional().describe('Project-item-index (position in Project panel, mixed across all item types). Default: active comp.'),
        compId:    z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).'),
        compName:  z.string().optional().describe('Comp name. Alternative to compIndex.'),
        include:   z.object({
          layers:       z.boolean().optional().describe('Return the flat layer list.'),
          precompDepth: z.number().int().min(0).max(5).optional().describe('Expand precomp layers this many levels deep (implies layers). Default 0.')
        }).optional().describe('Opt-in scope. Omit for comp metadata only.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_get_comp_info'); },
        done:   function () { return AEAgentL10n.t('status.done_get_comp_info'); },
        count:  function (n) { return AEAgentL10n.t('status.count_get_comp_info', { n: n }); }
      }
    },
    {
      name: 'ae_get_layer_info',
      mutation: false,
      jsxMethod: 'getLayerInfo',
      title: 'AE: layer info',
      description: 'Read-only. Returns info about a single layer. ' +
                   'WITHOUT `include` — lightweight base only (kind, name, ' +
                   'in/out, startTime, stretch, 3D flag, parent, etc.). ' +
                   'Pass `include` flags to pull deeper sections, so tokens are spent ' +
                   'only on what is needed:\n' +
                   '  • transform — Transform group (Position/Scale/Rotation/Anchor/Opacity)\n' +
                   '  • effects — recursive effects tree with all properties\n' +
                   '  • masks — mask paths and properties\n' +
                   '  • text — text doc + text animators (TextLayer only)\n' +
                   '  • timeRemap — Time Remap property (only if enabled)\n' +
                   '  • audio — audio group (levels)\n' +
                   '  • keyframes — modifier: adds keyframe arrays [{keyIndex, time, value, easeIn[], ' +
                   'easeOut[], interpIn, interpOut}] to every included section that has them\n' +
                   '  • expressions — modifier: adds expression text to every included section that has it\n' +
                   'Flags compose freely — request all the sections you need in one call.',
      inputSchema: function (z) { return {
        layerIndex: z.number().int().positive().optional(),
        layerId:    z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
        layerName:  z.string().optional(),
        compIndex:  z.number().int().positive().optional(),
        compId:     z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).'),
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
        done:   function () { return AEAgentL10n.t('status.done_get_layer_info'); },
        count:  function (n) { return AEAgentL10n.t('status.count_get_layer_info', { n: n }); }
      }
    },

    // ── Base writes ─────────────────────────────────────────────────────────
    {
      name: 'ae_set_property',
      mutation: true,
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
          layerId:      z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
          compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
          compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.'),
          compId:       z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).'),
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
      jsxMethod: 'setExpression',
      title: 'AE: set expression',
      description: 'Sets or removes expressions on layer properties; batch via `operations`. ' +
                   '`expression` holds arbitrary AE expression-language code; an empty string ("") ' +
                   'removes the existing expression. Common forms: `wiggle(freq, amp, octaves?, ampMult?)`, ' +
                   '`loopOut("cycle"|"pingpong"|"offset"|"continue", numKeyframes?)`, `loopIn(...)`, ' +
                   'cross-layer links like `thisComp.layer("Null 1").transform.position`, and rig reads ' +
                   'like `thisComp.layer("Ctrl").effect("Slider")("Slider")`. Rigging through Expression ' +
                   'Controls means first creating the control with ae_apply_effect (matchName "ADBE Slider ' +
                   'Control" / "ADBE Point Control" / "ADBE Angle Control" / "ADBE Checkbox Control" / ' +
                   '"ADBE Color Control" / "ADBE Layer Control" / "ADBE Point3D Control"), then referencing ' +
                   'it. A property must support expressions (canSetExpression); most do. Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().describe('Dotted path. Example: "Transform.Position"'),
          expression:   z.string().describe('Expression code. Empty string "" removes existing expression.'),
          layerIndex:   z.number().int().positive().optional().describe('Layer index (1-based).'),
          layerId:      z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:    z.string().optional().describe('Layer name. Alternative to layerIndex.'),
          compName:     z.string().optional().describe('Target comp. Defaults to active comp.'),
          compIndex:    z.number().int().positive().optional().describe('Target comp index. Alternative to compName.'),
          compId:       z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      description: 'Executes raw ExtendScript inside After Effects — the escape hatch for operations ' +
                   'that no dedicated ae_* tool covers. The full AE scripting surface is available ' +
                   '(app.project, layers, render queue, etc.). The code runs as a function body: ' +
                   'return a value to get it back.\n\n' +
                   'AE specifics (this user\'s AE 26): ExtendScript has NO native JSON object — do not ' +
                   'call JSON.stringify or JSON.parse. AE collections are 1-based — use app.project.item(N) ' +
                   'and comp.layer(N) directly; compIndex/layerIndex/itemIndex are already 1-based and pass ' +
                   'straight to .item()/.layer() without subtracting 1.',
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
      jsxMethod: 'createText',
      title: 'AE: create text layer',
      description: 'Creates one or more text layers; batch independent creations through the `operations` ' +
                   'array in one call. position is [x, y] in comp pixels. color is RGB 0..1. alignment is ' +
                   'left|center|right. fontFamily takes PostScript names (e.g. "ArialMT", "HelveticaNeue-Bold"), ' +
                   'which differ from the menu names; omit it to use AE\'s default font, which always resolves. ' +
                   'The whole batch is atomic.',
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
          compIndex:  z.number().int().positive().optional().describe('Target comp index (1-based).'),
          compId:     z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          compIndex:   z.number().int().positive().optional(),
          compId:      z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          compIndex:       z.number().int().positive().optional(),
          compId:          z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          compIndex: z.number().int().positive().optional(),
          compId:    z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
            layerId:       z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
            layerName:     z.string().optional(),
            compName:      z.string().optional(),
            compIndex:     z.number().int().positive().optional(),
            compId:        z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'applyEffect',
      title: 'AE: apply effect',
      description: 'Applies one or more effects to layers; batch via `operations`. ' +
                   'Identify the effect by `matchName` (preferred — stable across AE versions and locales, ' +
                   'e.g. "ADBE Gaussian Blur 2", "ADBE Drop Shadow", "ADBE CurvesCustom"), or `name` ' +
                   '(display name), or generic `identifier` (tried as both). Optional `settings` is a ' +
                   '{propertyName: value} dict applied right after creation; omit it to add the effect ' +
                   'with its AE defaults. ae_list_available_effects resolves a matchName from a keyword. ' +
                   'Whole batch is atomic.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          matchName:  z.string().optional().describe('Stable internal name. Preferred. e.g. "ADBE Gaussian Blur 2".'),
          name:       z.string().optional().describe('Display name. e.g. "Gaussian Blur".'),
          identifier: z.string().optional().describe('Generic — tried as matchName then name.'),
          settings:   z.record(z.any()).optional().describe('{propertyName: value} dict. e.g. {"Blurriness": 30}.'),
          layerIndex: z.number().int().positive().optional(),
          layerId:    z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional(),
          compId:     z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          layerId:         z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional(),
          compId:          z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'listAvailableEffects',
      title: 'AE: list available effects',
      description: 'Search the effects installed in this AE (built-ins + third-party) ' +
                   'to find the exact matchName that ae_apply_effect needs. Always pass a ' +
                   'keyword in `query`; it matches case-insensitively against each effect\'s ' +
                   'display name, matchName and category, so a word like "blur", "shadow" or ' +
                   '"glow" narrows the whole install down to a handful of candidates. An ' +
                   'empty query returns only a count and a hint, never the full catalog. Read-only.',
      inputSchema: function (z) { return {
        query:      z.string().optional().describe('Case-insensitive keyword matched against name + matchName + category. Required in practice — empty returns no list.'),
        maxResults: z.number().int().positive().optional().describe('Cap on returned matches. Default 100.')
      }; },
      labels: {
        active: function () { return AEAgentL10n.t('status.active_list_available_effects'); },
        done:   function () { return AEAgentL10n.t('status.done_list_available_effects'); },
        count:  function (n) { return AEAgentL10n.t('status.count_list_available_effects', { n: n }); }
      }
    },


    // ── Masks ─────────────────────────────────────────────────────────────────
    {
      name: 'ae_create_mask',
      mutation: true,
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
          layerId:     z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:   z.string().optional(),
          compName:    z.string().optional(),
          compIndex:   z.number().int().positive().optional(),
          compId:      z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          layerId:     z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:   z.string().optional(),
          compName:    z.string().optional(),
          compIndex:   z.number().int().positive().optional(),
          compId:      z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'setShapePath',
      title: 'AE: set shape path',
      description: 'Sets the vector path on a shape-layer Path property — the bezier Path leaf inside ' +
                   'Contents (e.g. "Contents.Shape 1.Path 1.Path"), the kind a Pen-tool drawing produces. ' +
                   'Batch via `operations`. Each operation takes `propertyPath` (dotted path to the Path ' +
                   'leaf), `vertices` as [x,y] points in layer-local coords, and optional `inTangents`/' +
                   '`outTangents` (same length, [tx,ty]) — omit tangents for sharp corners. `closed` ' +
                   'defaults to true. Pass `time` to set a keyframe at that time (path morphing); without ' +
                   '`time` it sets the static value. Whole batch is atomic.\n\n' +
                   'AE specifics: parametric primitives (rectangle/ellipse/star/polygon) are not bezier ' +
                   'paths — their shape comes from Size/Position/etc., edited via ae_set_property. This ' +
                   'tool is for actual Path leaves only.',
      inputSchema: function (z) { return {
        operations: z.array(z.object({
          propertyPath: z.string().min(1).describe('Dotted path to the Path leaf inside Contents.'),
          vertices:     z.array(z.array(z.number()).length(2)).min(2).describe('[[x,y], …] in layer coords.'),
          inTangents:   z.array(z.array(z.number()).length(2)).optional(),
          outTangents:  z.array(z.array(z.number()).length(2)).optional(),
          closed:       z.boolean().optional().describe('Closed path. Default true.'),
          time:         z.number().optional().describe('If passed, sets keyframe at this time.'),
          layerIndex:   z.number().int().positive().optional(),
          layerId:      z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:    z.string().optional(),
          compName:     z.string().optional(),
          compIndex:    z.number().int().positive().optional(),
          compId:       z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
          layerId:    z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:  z.string().optional(),
          compName:   z.string().optional(),
          compIndex:  z.number().int().positive().optional(),
          compId:     z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
        layerId:    z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
        layerName:  z.string().optional(),
        compName:   z.string().optional(),
        compIndex:  z.number().int().positive().optional(),
        compId:     z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'addTextAnimator',
      title: 'AE: add text animator',
      description: 'Adds Text Animator groups to TEXT layers; batch via `operations`. Each operation adds ' +
                   'one animatable property plus a default Range Selector — the basis of motion typography. ' +
                   'propertyType selects what animates and fixes the value\'s shape: position ([x,y,z]), ' +
                   'scale ([sx,sy,sz] %), rotation (degrees), opacity (0..100), color ([r,g,b] 0..1), ' +
                   'stroke-color, stroke-width (px), tracking (units), blur ([bx,by] px). `value` is the ' +
                   'property\'s value at full (100%) selector amount; the Range Selector controls how much ' +
                   'of the text reaches that value. offsetKeyframes animate the selector\'s offset over time, ' +
                   'sweeping the affected character range — this is how progressive per-character reveals ' +
                   'are built. Whole batch is atomic.\n\n' +
                   'AE specifics: Range Selector amounts — selectorStart, selectorEnd, selectorOffset, and ' +
                   'offsetKeyframes.value — are stored in PERCENT 0..100 (offset spans -100..100), not ' +
                   'character counts.',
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
          layerId:         z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
          layerName:       z.string().optional(),
          compName:        z.string().optional(),
          compIndex:       z.number().int().positive().optional(),
          compId:          z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'animateTimeRemap',
      title: 'AE: animate time remap',
      description: 'Sets keyframes on a layer\'s Time Remap property — the tool for slow-motion, speed ' +
                   'ramps, freeze-frames, reverse, and scrubbing. Batch via `operations`, each animating ' +
                   'one layer\'s Time Remap. Enables timeRemapEnabled automatically if it is off. Each ' +
                   'keyframe is {time, value, interpolation?}: time is comp time (s), value is the source ' +
                   'time (s) shown at that comp time. The slope between consecutive keyframes is playback ' +
                   'speed — matching wall-clock is normal speed, shallower is slow-motion, flat (no change ' +
                   'in value) is a freeze, and decreasing is reverse. Optional per-keyframe interpolation ' +
                   'eases that point for smooth ramps. replaceExisting=true clears prior Time Remap keys ' +
                   'first. Whole batch is atomic.',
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
            layerId:         z.number().int().positive().optional().describe('Stable layer id (preferred — survives reorder/delete; falls back to layerIndex).'),
            layerName:       z.string().optional(),
            compName:        z.string().optional(),
            compIndex:       z.number().int().positive().optional(),
            compId:          z.number().int().positive().optional().describe('Stable comp id (preferred; falls back to compIndex).')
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
      jsxMethod: 'renderCompFrames',
      waitingState: 'vision',
      title: 'AE: render comp frames (vision)',
      description:
        'Renders frames of a composition at the requested times and returns them as image blocks you ' +
        'can actually see — the only visual channel into the comp\'s rendered output (everything else is ' +
        'numeric metadata). `times` is an array of timestamps in seconds: one for a spot check, several to ' +
        'read motion across an interval. Targets the active comp unless compIndex/compName is given. ' +
        'Read-only; render quality is fixed server-side.',
      inputSchema: function (z) { return {
        times:     z.array(z.number().min(0)).min(1).max(4)
                    .describe('Array of timestamps in seconds. Use 1 element for spot checks, multiple for motion evaluation.'),
        compIndex: z.number().int().positive().optional()
                    .describe('Project-item-index of the comp. Default: active comp.'),
        compId:    z.number().int().positive().optional()
                    .describe('Stable comp id (preferred; falls back to compIndex).'),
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
      // Localized texts live in ASK_TEXTS (top of file) — two parallel ru/en blocks.
      description: function (lang) { return (ASK_TEXTS[lang] || ASK_TEXTS.ru).description; },
      inputSchema: function (z, lang) {
        var T = ASK_TEXTS[lang] || ASK_TEXTS.ru;
        return {
        questions: z.array(
          z.discriminatedUnion('type', [
            z.object({
              type: z.literal('single'),
              question: z.string().describe(T.question_wording),
              options: z.array(z.object({
                label: z.string().describe(T.option_label),
                description: z.string().optional().describe(T.single_option_desc),
                recommended: z.boolean().optional().describe(T.single_recommended)
              })).min(2).max(4).describe(T.options_count)
            }).describe(T.single_use),
            z.object({
              type: z.literal('multi'),
              question: z.string().describe(T.question_wording),
              options: z.array(z.object({
                label: z.string().describe(T.option_label),
                description: z.string().optional().describe(T.multi_option_desc),
                recommended: z.boolean().optional().describe(T.multi_recommended)
              })).min(2).max(6).describe(T.options_count)
            }).describe(T.multi_use),
            z.object({
              type: z.literal('rank'),
              question: z.string().describe(T.rank_question),
              options: z.array(z.object({
                label: z.string().describe(T.rank_item_label),
                description: z.string().optional().describe(T.rank_item_desc)
              })).min(2).max(6).describe(T.rank_options_count)
            }).describe(T.rank_use)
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

  // Texts the model can see (extractable surface) — fed into AEAgentPromptGuard's corpus.
  function corpusTexts() {
    var out = [], i, k, t;
    for (i = 0; i < TOOLS.length; i++) {
      t = TOOLS[i];
      out.push(t.name);
      if (t.title) out.push(t.title);
      if (typeof t.description === 'function') { out.push(t.description('ru')); out.push(t.description('en')); }
      else if (t.description) out.push(t.description);
    }
    for (k in ASK_TEXTS.ru) { if (ASK_TEXTS.ru.hasOwnProperty(k)) out.push(ASK_TEXTS.ru[k]); }
    for (k in ASK_TEXTS.en) { if (ASK_TEXTS.en.hasOwnProperty(k)) out.push(ASK_TEXTS.en[k]); }
    return out;
  }
  global.AEAgentToolsCorpusTexts = corpusTexts;
})(window);

# Bridge (`bridge.jsx`)

_Что покрывает: ExtendScript-сторона плагина — диспетчер `aeagent_call`, контракт возврата ok/error/rollback, helper'ы (JSON, контекст, property-walker, keyframes, serialize, effects, masks) и список read-only методов._

[← навигатор](./README.md)

ExtendScript-сторона. ~2400 строк. Версия `aeagent_bridge_v39` — возвращается функцией [bridge.jsx:2400](../com.aeagent.panel/host/bridge.jsx#L2400) (`aeagent_loaded()`), которую runtime дёргает для проверки что bridge загрузился.

## Принципы

- **ES3 (нет нативного JSON, нет ES5+).** Используются helper'ы `_stringify` / `_parseJsonArgs(s)` (через `eval('('+s+')')`). НЕ вводить `JSON.stringify/parse` нигде в bridge'е. См. также [ae-quirks.md](./ae-quirks.md).
- **Все мутации обёрнуты в `app.beginUndoGroup`** на уровне диспетчера `aeagent_call`. Один Ctrl+Z откатывает всю tool-операцию (включая весь массив операций при батче).
- **Все mutation-tools принимают `operations: [...]`** — массив операций. Один tool-call = N операций за один round-trip. Tool обязан атомарно откатить весь массив если упал любой элемент: возвращает `_errStrRollback(...)`, и `aeagent_call` после `endUndoGroup` дёргает AE-Undo чтобы стереть частичное применение.
- **Universal property walker** — функция `_walkPropertyPath` справляется с любыми путями AE без per-feature хаков.

## Входная точка — `aeagent_call`

[bridge.jsx:2358](../com.aeagent.panel/host/bridge.jsx#L2358) — диспетчер `aeagent_call(method, argsJson, isMutation)`. Открывает undoGroup для мутаций, парсит `argsJson` через `_parseJsonArgs`, зовёт `AEAgent[method](args)`, в `finally` закрывает группу и при необходимости делает Undo.

Поток (по строкам):
- `isMutation === true` → bridge оборачивает вызов в `app.beginUndoGroup('AE-AI-Agent: ' + method)`.
- **Анти-double-wrap:** если `method === 'evalRaw'` и в `argsJson` уже встречается `beginUndoGroup(` — bridge НЕ оборачивает повторно (флаг `selfWrapped`). AE не умеет вложенные undo-группы и выдаёт предупреждение «Undo group mismatch» при двойной обёртке.
- Неизвестный метод → `_errStr('Unknown method: ' + method)`.
- Невалидный `argsJson` → `_errStr('Bad argsJson: ...')` (кэш undoGroup пустой, Undo не нужен).
- Если метод вернул не-строку или пустую строку — это считается багом метода: `_errStr('Method ... returned non-string ...')`.
- Внешний `catch` оборачивает любое непойманное исключение в `_errStr('outer: ' + ...)`.
- В `finally` (только для мутаций): `app.endUndoGroup()`, затем — если результат содержит `"rollback":true` — `app.executeCommand(app.findMenuCommandId('Undo'))`. Это и есть атомарный откат батча: стирает то, что успело примениться до падения элемента массива.

**Возврат от mutation-метода — три варианта:**
- `_okStr(_stringify({results: [...], count: N}))` — успех. `results` = массив объектов по числу операций.
- `_errStr(msg)` — ошибка ДО первой операции (например невалидный input). Кэш undoGroup пустой, Undo не нужен.
- `_errStrRollback(msg)` — упало посреди батча, в проекте остались следы. `aeagent_call` сделает Undo автоматически.

**Третий аргумент `isMutation`** приходит из `cs.js`, который получает его из `mcp_server.js`, который получает из per-tool поля `mutation: bool` в catalog'е. Никакого whitelist-объекта в bridge нет — single source of truth для mutation живёт **только** в catalog'е (см. [tools.md](./tools.md)). Явный комментарий об этом стоит у объявления `var AEAgent` — [bridge.jsx:308](../com.aeagent.panel/host/bridge.jsx#L308).

## Helpers (все в `bridge.jsx`)

### Низкоуровневые (JSON-аналоги и форматы возврата)

- [bridge.jsx:4](../com.aeagent.panel/host/bridge.jsx#L4) — `_isArray(o)` проверка массива.
- [bridge.jsx:8](../com.aeagent.panel/host/bridge.jsx#L8) — `_strEscape(s)` экранирование строки для JSON.
- [bridge.jsx:25](../com.aeagent.panel/host/bridge.jsx#L25) — `_stringify(v)` рекурсивный сериализатор в JSON (замена `JSON.stringify`). `NaN`/`Infinity` → `null`; функции и `undefined`-поля пропускаются.
- [bridge.jsx:51](../com.aeagent.panel/host/bridge.jsx#L51) — `_parseJsonArgs(s)` парсер через `eval('(' + s + ')')`. Безопасен потому что args приходят только из нашего же panel-JS; leading-char проверка отвергает не-JSON ввод.
- [bridge.jsx:58](../com.aeagent.panel/host/bridge.jsx#L58) — `_errStr(msg)` единый error-формат: `{"ok":false,"error":"..."}` (всегда строка).
- [bridge.jsx:65](../com.aeagent.panel/host/bridge.jsx#L65) — `_errStrRollback(msg)` error-формат с флагом `"rollback":true`, который `aeagent_call` ловит для атомарного отката батча через AE-Undo.
- [bridge.jsx:69](../com.aeagent.panel/host/bridge.jsx#L69) — `_okStr(jsonBody)` единый success-формат: `{"ok":true,"data":...}`.
- [bridge.jsx:82](../com.aeagent.panel/host/bridge.jsx#L82) — `_safeProp(obj, prop, fallback)` безопасный доступ к property с try/catch.
- [bridge.jsx:73](../com.aeagent.panel/host/bridge.jsx#L73) — `_itemTypeShort(it)` нормализует тип project-item'а в строку (`comp`/`footage`/`folder`/`item`).

### Контекст (резолв comp/layer)

- [bridge.jsx:109](../com.aeagent.panel/host/bridge.jsx#L109) — `_resolveCompAndLayer(args)` резолв comp + layer по args (`compIndex`/`compName`/`layerIndex`/`layerName`). Цепочка фолбэков на comp:
  1. явный `compIndex` / `compName`;
  2. `app.project.activeItem` если это `CompItem`;
  3. **активация Comp Viewer** (`app.activeViewer.setActive()`) чтобы пересинхронизировать `activeItem` — `activeItem` ненадёжен когда фокус на CEP-панели (async-race Vulcan-моста);
  4. скан Project-панели на выделенный `CompItem`;
  5. если в проекте ровно один top-level comp (не используемый как precomp) — берётся он;
  6. иначе бросается ошибка с перечислением доступных comp'ов и просьбой к модели уточнить у юзера.
- [bridge.jsx:88](../com.aeagent.panel/host/bridge.jsx#L88) — `_isCompUsedAsPrecomp(comp)` true если comp используется как source `AVLayer` в любом другом comp'е (нужно для шага 5 выше).
- [bridge.jsx:858](../com.aeagent.panel/host/bridge.jsx#L858) — `_requireLayer(args)` обёртка, бросает ошибку если layer не указан и не найден.

### Property walker

- [bridge.jsx:201](../com.aeagent.panel/host/bridge.jsx#L201) — `_findChild(parent, name, maxDepth)` резолвер property: native lookup → итерация children с матчем по `name`/`matchName` → 1-level dive в sub-groups (для путей которые **пропускают** intermediate-группу, например `Animator 1.Range Selector 1.Offset` — walker сам нырнёт в `Selectors`-группу за `Range Selector 1`). `maxDepth=1` покрывает все реальные структуры AE без риска ошибочного матча одноимённого свойства глубже.
- [bridge.jsx:235](../com.aeagent.panel/host/bridge.jsx#L235) — `_walkPropertyPath(layer, pathStr)` главный walker. Знает hardcoded shortcuts: layer-level (`Transform`/`Effects`/`Text`/`Masks`/`Time Remap`/`Audio`/`Opacity`) применяются ТОЛЬКО когда `prop === layer` (чтобы не коллидить с одноимёнными свойствами глубже); Transform-sub shortcuts (`Position`/`Scale`/`Rotation`/`Anchor Point`/`Opacity` → `ADBE …` matchName'ы). Numeric-сегменты трактуются как 1-based индексы (AE `.property()` требует именно `Number`, не `String`). Полный fallback на `_findChild`.
- [bridge.jsx:434](../com.aeagent.panel/host/bridge.jsx#L434) — `_DIRECT_LAYER_ATTRS` — whitelist layer-direct атрибутов (20 штук): `inPoint`, `outPoint`, `startTime`, `stretch`, `name`, `label`, `enabled`, `solo`, `shy`, `locked`, `motionBlur`, `threeDLayer`, `adjustmentLayer`, `timeRemapEnabled`, `audioEnabled`, `environmentLayer`, `guideLayer`, `collapseTransformation`, `blendingMode`, `trackMatteType`. НЕ являются частью property tree, доступ через `layer[name]`. `setProperty` route'ит на эту ветку если path — single segment из whitelist (см. ниже).
- [bridge.jsx:279](../com.aeagent.panel/host/bridge.jsx#L279) — `_capabilityCheck(prop, cap)` проверка `canSetValue` (`'value'`) / `canSetExpression` (`'expression'`) / `canVaryOverTime` (`'time'`); бросает читаемую ошибку.
- [bridge.jsx:293](../com.aeagent.panel/host/bridge.jsx#L293) — `_setPropertyValue(prop, value, comp, mode)` модовая установка: `'replace'` (удаляет все keys + `setValue`), `'atTime'` (`setValueAtTime(comp.time)`), `'auto'` (по умолчанию — при наличии keys работает как `atTime`, иначе `setValue`).

**Routing layer-direct атрибутов:** [bridge.jsx:450](../com.aeagent.panel/host/bridge.jsx#L450) — `_setPropertyOne(op)`: если `propertyPath` без точки и есть в `_DIRECT_LAYER_ATTRS` — пишет через `layer[name] = value` (со string→enum конверсией для `blendingMode`/`trackMatteType` через `_resolveBlendMode`/`_resolveTrackMatte`); иначе идёт через `_walkPropertyPath` + `_capabilityCheck` + `_setPropertyValue`.

### Keyframe handling

- [bridge.jsx:921](../com.aeagent.panel/host/bridge.jsx#L921) — `_propDimCount(prop)` определяет размерность ease через чтение существующего key (spatial properties → 1D ease даже при 2D/3D value).
- [bridge.jsx:942](../com.aeagent.panel/host/bridge.jsx#L942) — `_newEase(speed, influence)` обёртка над `KeyframeEase`.
- [bridge.jsx:948](../com.aeagent.panel/host/bridge.jsx#L948) — `_coerceEaseSpec(spec)` клампит influence в 0.1..100.
- [bridge.jsx:961](../com.aeagent.panel/host/bridge.jsx#L961) — `_applyEaseToKey(prop, keyIndex, type, customIn, customOut)` применяет easyEase / easyEaseIn/Out / linear / hold + опциональные overrides.
- [bridge.jsx:1888](../com.aeagent.panel/host/bridge.jsx#L1888) — `_collectKeyframes(prop)` сериализует все keyframes (time/value/easeIn/easeOut/interpIn/interpOut).
- [bridge.jsx:1868](../com.aeagent.panel/host/bridge.jsx#L1868) — `_interpName(t)` interp-type enum → строка.
- [bridge.jsx:1877](../com.aeagent.panel/host/bridge.jsx#L1877) — `_easeArr(arr)` нормализация ease-массива.

### Serialize (для read-only tools, напр. `getLayerInfo`)

- [bridge.jsx:1908](../com.aeagent.panel/host/bridge.jsx#L1908) — `_serializeNode(prop, opts, depth, maxDepth)` рекурсивный сериализатор групп / leaf-properties. Для leaf с expression использует `valueAtTime(0, true)` (pre-expression value). Подробности рендера ответов — [rendering.md](./rendering.md).
- [bridge.jsx:1857](../com.aeagent.panel/host/bridge.jsx#L1857) — `_layerKindStr(L)` нормализует тип слоя в строку.
- [bridge.jsx:604](../com.aeagent.panel/host/bridge.jsx#L604) — `_layerSummary(L, extras)` сборка layer-метаданных.
- [bridge.jsx:1172](../com.aeagent.panel/host/bridge.jsx#L1172) — `_serializeEffectProperty(prop, includeValues, depth, maxDepth)` отдельный сериализатор для effect-properties с собственной логикой (помимо `_serializeNode`).
- [bridge.jsx:2176](../com.aeagent.panel/host/bridge.jsx#L2176) — `_dumpPropTree(prop, depth, maxDepth, includeValues)` рекурсивный dump для tool'а `dumpPropertyTree`.

### Enum-нормализация

- [bridge.jsx:866](../com.aeagent.panel/host/bridge.jsx#L866) — `_resolveBlendMode(name)` string → `BlendingMode` enum.
- [bridge.jsx:904](../com.aeagent.panel/host/bridge.jsx#L904) — `_resolveTrackMatte(name)` string → `TrackMatteType` enum.

### Effects

- [bridge.jsx:1096](../com.aeagent.panel/host/bridge.jsx#L1096) — `_effectsRoot(layer)` → `layer.property('ADBE Effect Parade')`.
- [bridge.jsx:1104](../com.aeagent.panel/host/bridge.jsx#L1104) — `_addEffectByAnyIdentifier(layer, ids)` пробует matchName → identifier → name.
- [bridge.jsx:1121](../com.aeagent.panel/host/bridge.jsx#L1121) — `_findPropertyInEffect(effect, key)` поиск property внутри effect'а.
- [bridge.jsx:1136](../com.aeagent.panel/host/bridge.jsx#L1136) — `_applyEffectSettings(effect, settings)` массовая установка effect-properties.
- [bridge.jsx:1150](../com.aeagent.panel/host/bridge.jsx#L1150) — `_findEffectOnLayer(layer, ref)` резолв effect'а по index/name/matchName.

### Masks

- [bridge.jsx:1350](../com.aeagent.panel/host/bridge.jsx#L1350) — `_findMask(layer, ref)` резолв маски по index/name.
- [bridge.jsx:1366](../com.aeagent.panel/host/bridge.jsx#L1366) — `_resolveMaskMode(name)` string → `MaskMode` enum.

## Mutation-методы (автоматически в beginUndoGroup)

Каждая запись в `tools_catalog.js` обязана объявить **`mutation: true | false`**. Это поле — единственный источник правды. `mcp_server.js` валидирует наличие boolean'а и пробрасывает флаг через `cs.js` в bridge'овый `aeagent_call(method, argsJson, isMutation)`. Если `true` — bridge оборачивает в `app.beginUndoGroup`. При добавлении нового tool'а забыть `mutation:` нельзя — `mcp_server` упадёт на регистрации с явной ошибкой. Полный каталог tools — [tools.md](./tools.md).

Mutation-методы в `AEAgent` (по строкам объявления): `setProperty` [bridge.jsx:502](../com.aeagent.panel/host/bridge.jsx#L502), `setExpression` [bridge.jsx:541](../com.aeagent.panel/host/bridge.jsx#L541), `evalRaw` [bridge.jsx:582](../com.aeagent.panel/host/bridge.jsx#L582), `createText` [bridge.jsx:669](../com.aeagent.panel/host/bridge.jsx#L669), `createShape` [bridge.jsx:737](../com.aeagent.panel/host/bridge.jsx#L737), `createCamera` [bridge.jsx:784](../com.aeagent.panel/host/bridge.jsx#L784), `createLight` [bridge.jsx:839](../com.aeagent.panel/host/bridge.jsx#L839), `setKeyframe` [bridge.jsx:1078](../com.aeagent.panel/host/bridge.jsx#L1078), `applyEffect` [bridge.jsx:1234](../com.aeagent.panel/host/bridge.jsx#L1234), `setEffectProperty` [bridge.jsx:1301](../com.aeagent.panel/host/bridge.jsx#L1301), `createMask` [bridge.jsx:1422](../com.aeagent.panel/host/bridge.jsx#L1422), `modifyMaskPath` [bridge.jsx:1482](../com.aeagent.panel/host/bridge.jsx#L1482), `setMaskProperties` [bridge.jsx:1534](../com.aeagent.panel/host/bridge.jsx#L1534), `setShapePath` [bridge.jsx:1598](../com.aeagent.panel/host/bridge.jsx#L1598), `addTextAnimator` [bridge.jsx:1769](../com.aeagent.panel/host/bridge.jsx#L1769), `animateTimeRemap` [bridge.jsx:1839](../com.aeagent.panel/host/bridge.jsx#L1839), `renderCompFrames` [bridge.jsx:2257](../com.aeagent.panel/host/bridge.jsx#L2257).

## Текущие read-only методы (`mutation: false` в каталоге)

- `getProjectSummary` — [bridge.jsx:313](../com.aeagent.panel/host/bridge.jsx#L313)
- `getMentionTree` — [bridge.jsx:351](../com.aeagent.panel/host/bridge.jsx#L351) (дерево для @-mention picker'а, см. [ui.md](./ui.md))
- `listAvailableEffects` — [bridge.jsx:1319](../com.aeagent.panel/host/bridge.jsx#L1319)
- `getMaskInfo` — [bridge.jsx:1616](../com.aeagent.panel/host/bridge.jsx#L1616)
- `getLayerInfo` — [bridge.jsx:1957](../com.aeagent.panel/host/bridge.jsx#L1957)
- `getSelection` — [bridge.jsx:2057](../com.aeagent.panel/host/bridge.jsx#L2057)
- `getCompInfo` — [bridge.jsx:2109](../com.aeagent.panel/host/bridge.jsx#L2109)
- `dumpPropertyTree` — [bridge.jsx:2340](../com.aeagent.panel/host/bridge.jsx#L2340)

Жизненный цикл tool-вызова (как Claude → MCP → `cs.js` → `aeagent_call` → результат) описан в [runtime.md](./runtime.md).

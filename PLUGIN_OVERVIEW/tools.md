# Tools

_Что покрывает: устройство каталога MCP-инструментов (`tools_catalog.js`), полный перечень всех 25 tools и логика, по которой Claude выбирает нужный инструмент._

[← навигатор](./README.md)

---

## 1. Как устроен каталог (`tools_catalog.js`)

Single source of truth для всех panel-side аспектов MCP-инструмента. Добавить новый tool = ОДНА запись здесь + один JSX-метод в `host/bridge.jsx`.

### Shape одной записи

Каждая запись объявляет: `name` (имя для Claude), `mutation` (REQUIRED bool), опциональный `category`, `jsxMethod` (имя функции в AEAgent namespace), `title` (EN, для MCP listings), `description` (EN, для Claude), `inputSchema` (lazy-функция с инжектом zod), `labels` и опциональный `waitingState`.

- Структура файла и комментарий-описание полей записи: [tools_catalog.js:1](../com.aeagent.panel/client/js/tools_catalog.js#L1) — header-комментарий с расшифровкой `mutation` / `inputSchema` / `labels` / `waitingState`.
- Пример полной записи (read-only `ae_get_project_summary`): [tools_catalog.js:32](../com.aeagent.panel/client/js/tools_catalog.js#L32) — минимальная запись без операций.
- Пример записи c labels, принимающими args и решающими singular/plural: [tools_catalog.js:505](../com.aeagent.panel/client/js/tools_catalog.js#L505) — labels у `ae_apply_effect` смотрят на `operations.length`.

Поля по сути:

| Поле | Назначение |
|---|---|
| `name` | имя tool'а для Claude (`ae_create_solid` и т.п.) |
| `mutation` | **REQUIRED**, bool. Единственный источник правды для undo-обёртки. Без него `mcp_server` упадёт при регистрации с явной ошибкой |
| `category` | OPTIONAL, string. Для будущего tool-grouping'а. Tools без category — «всегда видимы», лежат вне групп |
| `jsxMethod` | имя функции в AEAgent namespace (`createSolid`) |
| `title` | EN title для MCP listings (видит Claude) |
| `description` | EN, основной канал коммуникации с Claude (см. [§3](#3-логика-выбора-toolа-claudeом)) |
| `inputSchema` | **функция** `fn(z)` → Zod shape, строится lazy в момент регистрации (когда `mcp_server.js` уже загрузил zod) |
| `labels` | `active` / `done` — RU-текст статус-строки, ≤30 символов; принимают `args` |
| `waitingState` | группа сегментов Lottie в `plugin_loops.json` для live-индикатора; default `'working'`. Плеер резолвит `<value>_enter`/`_loop`/`_exit` |

### Mutation-флаг — единственный источник правды

Каждая запись обязана объявить **`mutation: true | false`**. Это поле — единственный источник правды:

1. `mcp_server.js` валидирует наличие boolean'а (`typeof t.mutation !== 'boolean'` → loud failure) и пробрасывает флаг в handler: [mcp_server.js:126](../com.aeagent.panel/client/js/mcp_server.js#L126) — `registerTools` с проверкой и vision-фильтром.
2. Флаг летит через `cs.js` в bridge'овый `aeagent_call(method, argsJson, isMutation)`: [cs.js:26](../com.aeagent.panel/client/js/cs.js#L26) — `call` формирует ExtendScript-строку с третьим аргументом `true`/`false`.
3. Если `true` — bridge оборачивает вызов в `app.beginUndoGroup` / `app.endUndoGroup`: [bridge.jsx:2358](../com.aeagent.panel/host/bridge.jsx#L2358) — `aeagent_call` диспатчер, undo-grouping per-call по флагу.

При добавлении нового tool'а забыть `mutation:` нельзя — `mcp_server` упадёт на регистрации с явной ошибкой.

**Текущие read-only методы (`mutation: false`):** `getProjectSummary`, `getCompInfo`, `getLayerInfo`, `getSelection`, `dumpPropertyTree`, `getMaskInfo`, `listAvailableEffects`.

### Inputs всех mutation-tools — массивные

Единственное поле верхнего уровня — `operations: z.array(z.object({...})).min(1)`. Внутри элементы массива содержат то, что раньше было плоскими параметрами single-call версии.

- Пример массивной схемы: [tools_catalog.js:185](../com.aeagent.panel/client/js/tools_catalog.js#L185) — `ae_set_property` с `operations: z.array(...)`.

ОДИН tool-call = N операций за один round-trip к Anthropic API — кардинально снижает количество round-trips на тяжёлых задачах (создать 10 кейфреймов = 1 round-trip вместо 10). Атомарность гарантируется на уровне `aeagent_call` через `_errStrRollback` + AE-Undo (см. [bridge.md](./bridge.md)). Исключение — `ae_eval_jsx` (escape hatch, единственный mutation без массива).

Read-only tools оставлены single-call — они вызываются раз для сбора инфы, массив бессмыслен.

### Экспорт каталога

Каталог экспортирует две глобальные переменные: [tools_catalog.js:946](../com.aeagent.panel/client/js/tools_catalog.js#L946) — `global.AEAgentTools` (массив) и `global.AEAgentToolsByName` (мапа `name → запись`).

- `AEAgentTools` — массив записей, для итерации в `mcp_server.js` при регистрации.
- `AEAgentToolsByName` — мапа `name → запись`, для быстрого резолва в `tool_labels.js`.

### Где используется

- `mcp_server.js` — регистрация в MCP (loop по `AEAgentTools`, валидирует `typeof t.mutation === 'boolean'` с loud failure): [mcp_server.js:126](../com.aeagent.panel/client/js/mcp_server.js#L126).
- `tool_labels.js` — резолвер. Реальный публичный API: `AEAgentToolLabels.active(toolName, args)`, `AEAgentToolLabels.done(toolName, args)`, `AEAgentToolLabels.stripPrefix(toolName)`: [tool_labels.js:30](../com.aeagent.panel/client/js/tool_labels.js#L30). Использует `global.AEAgentToolsByName[stripPrefix(toolName)]` — учитывает MCP-префикс `mcp__aebridge__`, который CLI префиксует к имени: [tool_labels.js:6](../com.aeagent.panel/client/js/tool_labels.js#L6).

Внутри catalog'а лежит helper `effectFriendlyName(args)` (closure-локальный, используется только внутри label-функций `ae_apply_effect`): [tools_catalog.js:19](../com.aeagent.panel/client/js/tools_catalog.js#L19) — strip ADBE-префикса, «Custom»-суффикса, trailing-версии. Пример того, что labels могут делать нетривиальные трансформации.

### Правила добавления нового tool'а

1. Один метод в `bridge.jsx` (с правильным именем в AEAgent namespace).
2. Одна запись в `tools_catalog.js` с **обязательным** `mutation: true|false` + **опциональным** `category` (пропустить = «всегда видим») + схемой + labels.
3. Бамп `aeagent_loaded()` версии (pre-commit hook делает это автоматически при коммите) — см. [bridge.md](./bridge.md).
4. Никаких изменений в `mcp_server.js` или `tool_labels.js` не требуется.

---

## 2. Полный каталог tools

Текущий каталог — **25 инструментов** (24 базовых + 1 vision-tool, доступный только при включённом глазе в композере).

Удалены все тривиальные wrapper'ы, которые агент покрывает скриптом через `ae_eval_jsx` (creates солидов/null/adjustment/композиций, duplicate/delete/reorder/parent/center layers, remove_effect, add_marker/remove_markers, set_composition_properties), и все дубликаты, которые `ae_set_property` маршрутизирует напрямую через whitelist (`enabled`/`solo`/`shy`/`locked`, `motionBlur`, `threeDLayer`, `timeRemapEnabled`, `blendingMode`, `trackMatteType` — последние два с auto-resolve `string → enum`). Также убран `ae_apply_effect_template` (пресеты не нужны — агент использует `ae_apply_effect` с явными settings), `ae_list_compositions` (поглощено `ae_get_project_summary`), `ae_list_layer_effects` (поглощено `ae_get_layer_info` с `include:{effects:true}`).

### Read-only исследование

- `ae_get_project_summary` — список всех project items с метаданными. Также используется для discovery композиций. [tools_catalog.js:33](../com.aeagent.panel/client/js/tools_catalog.js#L33)
- `ae_get_comp_info` — детальная инфа об одной композиции (без аргументов = active comp). Слои с пометкой `isPrecomp`/`sourceCompName`. [tools_catalog.js:93](../com.aeagent.panel/client/js/tools_catalog.js#L93)
- `ae_get_layer_info` — инфа о слое с opt-in флагами `include: {transform, effects, masks, text, timeRemap, audio, keyframes, expressions}`. Без флагов — лёгкий base. Эффекты со свойствами достаются через `include:{effects:true}`. [tools_catalog.js:120](../com.aeagent.panel/client/js/tools_catalog.js#L120)
- `ae_get_selection` — что выделено в timeline. Зовётся когда юзер пишет «эти слои», «выделенный». [tools_catalog.js:76](../com.aeagent.panel/client/js/tools_catalog.js#L76)
- `ae_dump_property_tree` — рекурсивный дамп property-tree для discovery (когда не уверен в путях). Read-only «рентген», возвращает matchName + capability-флаги. [tools_catalog.js:48](../com.aeagent.panel/client/js/tools_catalog.js#L48)
- `ae_list_available_effects` — каталог установленных в AE эффектов (built-ins + 3rd-party). [tools_catalog.js:558](../com.aeagent.panel/client/js/tools_catalog.js#L558)
- `ae_get_mask_info` — snapshot маски или их список. [tools_catalog.js:736](../com.aeagent.panel/client/js/tools_catalog.js#L736)

### Создание слоёв (только сложные, которые без tool'а агент сделает с ошибкой)

- `ae_create_text` — text layer (TextDocument round-trip; PostScript font names; alignment-enum). Без tool'а агент промахнётся с первого раза. [tools_catalog.js:269](../com.aeagent.panel/client/js/tools_catalog.js#L269)
- `ae_create_shape` — rectangle / ellipse / polygon / star (matchName-плумбинг, type-quirk для звезды). [tools_catalog.js:305](../com.aeagent.panel/client/js/tools_catalog.js#L305)
- `ae_create_camera` — one/two-node, zoom в pixels, pointOfInterest через Anchor (AE quirk). [tools_catalog.js:343](../com.aeagent.panel/client/js/tools_catalog.js#L343)
- `ae_create_light` — parallel/spot/point/ambient. Использует direct attribute `light.lightType` (а не matchName, который у LightType не существует). [tools_catalog.js:377](../com.aeagent.panel/client/js/tools_catalog.js#L377)

### Свойства слоя

- `ae_set_property` — универсальный сеттер. [tools_catalog.js:165](../com.aeagent.panel/client/js/tools_catalog.js#L165). Принимает:
  - **(A)** dotted-path по property tree (`Transform.Position`, `Effects.Drop Shadow.Distance`, `Text.Animators.Animator 1.Selectors.1.Offset`), ИЛИ
  - **(B)** single-segment layer-direct-attribute. Whitelist B-режима: `inPoint`/`outPoint`/`startTime`/`stretch`, `name`/`label`, `enabled`/`solo`/`shy`/`locked`, `motionBlur`/`threeDLayer`/`adjustmentLayer`, `timeRemapEnabled`/`audioEnabled`, `environmentLayer`/`guideLayer`/`collapseTransformation`, `blendingMode` (string → BlendingMode enum), `trackMatteType` (string → TrackMatteType enum).

### Keyframes + интерполяция (объединённый tool)

- `ae_set_keyframe` — один инструмент покрывает три сценария: [tools_catalog.js:413](../com.aeagent.panel/client/js/tools_catalog.js#L413).
  - **set value:** `propertyPath + time + value` (+ optional `interpolation`) — ставит ключ и опционально сразу ease в том же turn'е.
  - **interpolation-only:** `propertyPath + (time или keyIndex) + interpolation` — настраивает ease на существующем ключе.
  - **applyToAll:** `propertyPath + applyToAll:true + interpolation` — F9 по всем ключам свойства.
  - `interpolation.type`: easyEase / easyEaseIn / easyEaseOut / linear / hold. Опционально `easeIn`/`easeOut` `{speed, influence}` для тонкой настройки bezier.

### Expressions

- `ae_set_expression` — единственный путь. [tools_catalog.js:208](../com.aeagent.panel/client/js/tools_catalog.js#L208). Принимает любой ExtendScript-expression: `wiggle(2, 50)`, `loopOut("cycle")`, `loopIn("pingpong", 2)`, `thisComp.layer("Ctrl").effect("Slider")("Slider")` и т.д. Пустая строка `""` = убрать. Expression Controls (Slider/Point/Angle/Checkbox/Color/Layer/Point3D) добавляются через обычный `ae_apply_effect` с matchName `ADBE Slider Control`/`ADBE Point Control`/etc — отдельного shortcut нет.

### Эффекты

- `ae_apply_effect` — любой effect по matchName / name / identifier. [tools_catalog.js:480](../com.aeagent.panel/client/js/tools_catalog.js#L480). Optional `settings` dict для применения значений сразу при создании (используется и для случая «добавь drop shadow с дефолтами» — просто передать matchName + явные значения).
- `ae_set_effect_property` — сеттер на конкретное property внутри эффекта (`Compositing Options.Effect Opacity` тоже работает). [tools_catalog.js:521](../com.aeagent.panel/client/js/tools_catalog.js#L521). Имеет защиту от типичной ошибки агента: ловит, когда вместо effect-path передан layer-path, и подсказывает правильное направление.

### Маски

- `ae_create_mask` — vertices + tangents + initial properties в одном вызове. [tools_catalog.js:580](../com.aeagent.panel/client/js/tools_catalog.js#L580)
- `ae_modify_mask_path` — изменить path (с опциональным keyframe at time). [tools_catalog.js:623](../com.aeagent.panel/client/js/tools_catalog.js#L623)
- `ae_set_mask_properties` — mode/inverted/feather/opacity/expansion. [tools_catalog.js:700](../com.aeagent.panel/client/js/tools_catalog.js#L700)

### Shape Layer internals

- `ae_set_shape_path` — задать vector path (vertices/tangents/closed) на Path-leaf внутри Contents shape-слоя. С опциональным `time` ставит keyframe (path morphing). Для параметрических примитивов (rectangle/ellipse/star/polygon) используется `ae_set_property` на Size/Position/etc. [tools_catalog.js:660](../com.aeagent.panel/client/js/tools_catalog.js#L660)

### Текст-аниматоры

- `ae_add_text_animator` — добавляет animator + property + дефолтный Range Selector. Поддерживает `offsetKeyframes` для letter-by-letter reveals. [tools_catalog.js:761](../com.aeagent.panel/client/js/tools_catalog.js#L761)

### Time Remap

- `ae_animate_time_remap` — ставит keyframes на Time Remap (auto-enable'ит time remap если нужно). [tools_catalog.js:808](../com.aeagent.panel/client/js/tools_catalog.js#L808). На каждый keyframe можно опционально передать `interpolation` — ease применится в том же turn'е (раньше требовался второй вызов через `ae_set_keyframe_interpolation`).

### Vision (зрение AI — рендер кадров комп'ы как картинки для Claude)

Один объединённый tool `ae_render_comp_frames(times: number[], compName?, compIndex?)` — массив таймстампов в секундах, 1-4 кадра за вызов. [tools_catalog.js:863](../com.aeagent.panel/client/js/tools_catalog.js#L863).

Видим Claude'у ТОЛЬКО когда юзер включил глаз-toggle в композере; при выключенном — отфильтрован при `registerTools` (system prompt не содержит vision-правила): [mcp_server.js:126](../com.aeagent.panel/client/js/mcp_server.js#L126) — `if (VISION_TOOLS[t.name] && !visionOn) continue`. Качество рендера — server-side из настроек юзера, в схеме tool'а отсутствует. Бюджета кадров на turn НЕТ — модель доверяем по описанию tool'а вызывать его экономно.

Описание tool'а в `tools_catalog.js` написано по-русски (главное поле `description`, которое читает модель), schema-описания полей (`times`, `compIndex`, `compName`) — по-английски. Дополнительно: когда vision включён, в `tool_selection` системного промпта между правилом 5 и блоком common_rules вставляется правило #6 про использование инструмента (через template-переменную `{{vision_rule}}`): [cli.js:58](../com.aeagent.panel/client/js/cli.js#L58) — `buildVisionRule()` рендерит правило заново каждый turn.

**Реализация в bridge** (`AEAgent.renderCompFrames`): `comp.saveFrameToPng` с правильным async-ожиданием: [bridge.jsx:2257](../com.aeagent.panel/host/bridge.jsx#L2257). Этот путь НЕ лезет в AE Render Queue, не зависит от установленных шаблонов output-модулей, не оставляет следов в очереди рендера, НЕ переключает активную комп'у пользователя.

**Ключевая деталь** (без которой 0-байтовые файлы): `comp.saveFrameToPng(time, file)` **асинхронный с AE CS6+**. Метод возвращает file-handle со свойством `_isReady`, которое становится `true`, когда AE завершил фоновую запись PNG на диск. Если читать файл сразу после возврата `saveFrameToPng`, PNG ещё пустой → `fs.readFileSync` возвращает пустой buffer → Anthropic отвечает «Image file is empty (0 bytes)».

Workaround в `_waitForPngReady(pngHandle, file, timeoutMs)`: [bridge.jsx:2230](../com.aeagent.panel/host/bridge.jsx#L2230).
1. Если `pngHandle._isReady` определено — поллим до `true` (`$.sleep(50)`, таймаут 30s).
2. Belt-and-suspenders: после флага дополнительно поллим `new File(path).length > 0` (на случай если `_isReady` соврёт или на конкретном билде AE его нет). `new File(path)` каждую итерацию — `.length` re-читается с диска.

Для batch'а — `comp.resolutionFactor` ставится один раз перед циклом, для каждого `times[k]` вызывается `saveFrameToPng → _waitForPngReady →` следующий кадр. Snap к frame-grid и дедупликация близких таймстампов делаются перед циклом. Дробные FPS обрабатываются через `comp.frameDuration` (не `1/frameRate` — иначе глюки на 23.976/29.97). Конвертация качества `scaleFactor (0..1) → resolutionFactor [N,N]` (AE берёт только целые: 25%→[4,4], 50%→[2,2], 100%→[1,1]): [bridge.jsx:2219](../com.aeagent.panel/host/bridge.jsx#L2219) — `_qualityToDivisor`.

Output dir передаётся в bridge через `args.outputDir` от panel-handler'а: `path.join(Config.PLUGIN_DATA_DIR, 'vision-tmp')` (тот же root, что для attachments): [mcp_server.js:82](../com.aeagent.panel/client/js/mcp_server.js#L82). Panel-side handler читает каждый PNG через `fs.readFileSync` → base64 → MCP image block, удаляет файл сразу после прочтения.

UI в композере: глаз-кнопка в bottom-bar справа от `[+] [/]`, отделена вертикальным разделителем. ЛКМ — toggle enabled. ПКМ — popup `vision-popover` с секцией «Качество рендера»: в одну строку надпись + поле ручного ввода % справа, ниже — слайдер (нативный `range`, белый бегунок, заливка до бегунка через `--pct`) для 1–100%. В поле % обычные стрелки ±1, Shift+↑/↓ = ±10 (как в Photoshop); поле и слайдер синхронны. Настройки persisted в `Settings.set('vision', {enabled, quality})`: [composer.js:402](../com.aeagent.panel/client/js/composer.js#L402) — click/contextmenu-хендлеры глаз-кнопки. Подробнее про UI композера — см. [ui.md](./ui.md).

Lottie-индикатор статуса: `waitingState: 'vision'` в catalog entry → плеер переключается на сегменты `vision_enter`/`vision_loop`/`vision_exit` (готовы в `plugin_loops.json`) при активации render-tool'а.

### Asking (диалог с юзером посреди задачи)

- `ae_ask_user` — задаёт юзеру 1-3 уточняющих вопроса. [tools_catalog.js:897](../com.aeagent.panel/client/js/tools_catalog.js#L897). Один tool с `z.discriminatedUnion('type', […])` принимает массив; каждый вопрос — `single` (выбор 1 из 2-4), `multi` (выбор нескольких из 2-6, чекбоксы) или `rank` (drag-to-reorder 2-6, FLIP-анимация). Поле `recommended: true` подсвечивает звёздочку у опции (single/multi). Поле `description` — нейтральное описание варианта. UI и async-механика — см. [chat.md](./chat.md).

### Escape hatch

- `ae_eval_jsx` — произвольный ExtendScript. [tools_catalog.js:245](../com.aeagent.panel/client/js/tools_catalog.js#L245). **Единственный mutation-tool без `operations`-массива** — code-блок и так может содержать произвольную логику, батч не нужен. Имеет `mutation: true` в catalog'е, обёрнут в beginUndoGroup. Также покрывает удалённые wrapper-tools: создание solid/null/adjustment/composition, duplicate/delete/reorder/parent/center layers, remove_effect, add_marker/remove_markers, set_composition_properties — это всё одна-три строчки JSX.

---

## 3. Логика выбора tool'а Claude'ом

Управляется через три механизма.

### 3.1. System prompt в `cli.js`

Блоки промпта рендерятся через `renderSystemPrompt()` с `{{var}}`-подстановками: [cli.js:26](../com.aeagent.panel/client/js/cli.js#L26) — `SYSTEM_PROMPT_BLOCKS` (`identification` / `tool_selection` / `common_rules`).

Содержание:
- Идентификация (моушн-дизайнер, отвечать по-русски).
- Биас на bounded `ae_*` tools перед `ae_eval_jsx` (последний — escape hatch).
- При неоднозначности выбора — звать `ae_ask_user` вместо угадывания.
- Не читать `.aep` файлы напрямую (бинарный формат) — использовать `ae_get_project_summary` / `ae_get_comp_info`.
- В коде `ae_eval_jsx` НЕ использовать `JSON.stringify` / `JSON.parse` (нет в этом ExtendScript) — см. [ae-quirks.md](./ae-quirks.md).
- AE-коллекции 1-based: `app.project.item(N)` и `comp.layer(N)`, **не вычитать 1** из `compIndex`/`layerIndex`/`itemIndex` — они уже 1-based.
- Все изменения автоматически в undo-group (плагин обернёт сам).
- RGB значения 0..1, не 0..255.

**Подсказки про конкретные tools** (например «звать `ae_get_selection` ПЕРВЫМ при упоминании выделенных слоёв», «использовать `ae_dump_property_tree` при неуверенности в путях») живут **НЕ в system prompt'е**, а в `description`-полях соответствующих tools в catalog'е. Например `ae_get_selection` description начинается с «Use this FIRST when the user refers to "this layer"...». Это паттерн «tool-level guidance» — Claude видит подсказки контекстно, когда рассматривает каждый tool, а не из глобального system prompt'а.

### 3.2. Description-тексты в `tools_catalog.js`

Каждое описание — компактный «учебник по применению»:
- Когда использовать (пример сценария).
- Какие args (типы, единицы — degrees / pixels / 0..1 / etc).
- Edge cases и запретные случаи (например в `ae_set_keyframe` — какие комбинации полей соответствуют какому из трёх режимов: set value / interpolation-only / applyToAll).

Description — основной канал коммуникации. Если Claude часто выбирает не тот tool — в первую очередь проверять текст описания.

### 3.3. Названия и схемы

Правильно подобранные имена + типизированные параметры через Zod уменьшают двусмысленность.

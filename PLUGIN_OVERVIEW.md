# AE-AI-Agent — техническое описание плагина (v1.0.1)

Документ для разработчика. Описывает архитектуру, устройство, поведение и важные технические детали плагина. Цель — единый источник правды, чтобы при будущих изменениях не сломать что-то незаметно.

Версии:
- Bridge ExtendScript: `aeagent_bridge_v30`
- Settings storage: `ae_settings_v1`
- Chat storage: `ae_chats_v1`

---

## §1. Что это

**AE-AI-Agent** — CEP-плагин для Adobe After Effects 2026 (Windows). Внутри AE появляется панель с чатом. Юзер пишет промпт на естественном языке, плагин общается с моделью **Claude** через локально установленный CLI-клиент Anthropic'а (`claude` в PATH), модель в свою очередь дёргает MCP-инструменты, которые исполняют действия внутри AE через ExtendScript-bridge.

**Целевой пользователь** — моушн-дизайнер, не программист. Промпты в стиле «сделай этот слой как тот», «перенеси анимацию», «создай фон», без необходимости знать ExtendScript или AE-property-paths.

**Главная отличительная черта v1.0.1** — авторизация **через OAuth Pro/Max-подписки Anthropic'а**, без API-ключа. Юзер уже вошёл в Claude CLI один раз — плагин использует его сессию.

**Что умеет на v1.0.1:**
- Создавать слои (solid, text, shape, null, adjustment, camera, light), композиции, прекомпы.
- Управлять transform, blend mode, parent-связями, видимостью, 3D, motion blur, track matte.
- Ставить keyframes и easing (включая custom speed/influence), менять интерполяцию.
- Применять и настраивать любые эффекты (~700+ из AE), включая 3rd-party.
- Работать с expressions (raw + shortcut'ы для wiggle, loop, expression controls).
- Создавать и анимировать маски (vertices/tangents/path keyframes).
- Создавать text animators с keyframes на selector offset (letter-by-letter reveals).
- Управлять Time Remap, time stretch, маркерами.
- **Animation Transfer** (флагман-фича): копировать всю анимацию между слоями, включая родителей-rig'и, эффекты с keyframes, expressions, маркеры с hidden plugin-payload (Animation Composer). One-call в пределах сессии или snapshot+apply через JSON для портативности.
- Read-only исследование проекта: список комп, дамп property tree, детальный snapshot слоя с opt-in флагами (transform, effects, masks, text, timeRemap, audio, keyframes, expressions, parentChain, trackMatte, markers).
- Escape hatch — `ae_eval_jsx` для произвольного ExtendScript когда нет подходящего bounded-tool.

---

## §2. Структура проекта

```
c:\Users\<user>\Desktop\AE-AI-Agent\
├── PLUGIN_OVERVIEW.md          ← этот файл
├── BACKLOG.md                   ← план будущих фич
├── AE-MCPs/                     ← reference-репозитории open-source AE-MCP проектов (для исследования)
└── com.aeagent.panel/           ← собственно CEP-extension
    ├── CSXS/manifest.xml        ← CEP-манифест: ID, версии, panel-параметры
    ├── index.html               ← UI shell, подключает скрипты в нужном порядке
    ├── host/
    │   ├── bridge.jsx           ← ExtendScript bridge (~2500 строк, ВСЕ AE-операции)
    │   └── jsx_includes/        ← вспомогательные JSX-фрагменты при необходимости
    └── client/
        ├── css/
        │   ├── tokens.css       ← дизайн-токены (цвета, отступы, шрифты)
        │   └── panel.css        ← общие стили компонентов
        └── js/
            ├── bootstrap.js     ← инициализация: detection node/cli, проверки авторизации
            ├── auth.js          ← UI поверх `claude /logout`, `claude` инфо
            ├── config.js        ← статичные конфиг-параметры (адрес MCP-сервера и т.д.)
            ├── cs.js            ← CSInterface helper (evalScript wrapper)
            ├── cli.js           ← запуск `claude` процесса, парсинг JSONL stream, system prompt
            ├── mcp_server.js    ← локальный HTTP MCP-сервер, регистрирует инструменты
            ├── tools_catalog.js ← single source of truth для всех MCP-tools (~38 шт)
            ├── tool_labels.js   ← резолвер RU-фраз для status-row из каталога
            ├── chat_store.js    ← персистенс чатов в localStorage (`ae_chats_v1`)
            ├── sidebar.js       ← drawer с провайдерами, аккаунтом, чатами, скриптами
            ├── composer.js      ← textarea + send, model picker, effort slider
            ├── chat.js          ← основная логика чата, status-row turn-based, send pipeline
            └── main.js          ← wire-up: связывает sidebar/composer/chat в одно
```

---

## §3. Bootstrap-флоу

При первой загрузке панели (открытие через AE menu Window → Extensions → AE-AI-Agent):

1. `index.html` подгружает скрипты в порядке: tokens.css → panel.css → cs.js → config.js → bootstrap.js → auth.js → cli.js → mcp_server.js → tools_catalog.js → tool_labels.js → chat_store.js → sidebar.js → composer.js → chat.js → main.js. Порядок важен (более низкоуровневые модули должны быть готовы к моменту инициализации высокоуровневых).

2. `bootstrap.js`:
   - Проверяет наличие Node.js окружения (CEP-плагины используют `cep_node`, ноду в Adobe-runtime).
   - Проверяет наличие `claude` CLI в PATH (через `child_process.spawnSync('claude', ['--version'])`).
   - Проверяет авторизацию (через `claude` info-команду или попытку запросить дешёвую операцию).
   - Если что-то не сработало — показывается `#state-error` с диагностикой и кнопкой Retry.
   - При успехе вызывается `Chat.init()` (главный старт чата).

3. Параллельно поднимается локальный MCP-сервер (`mcp_server.js`) на динамическом порту, готовый принимать вызовы инструментов от Claude.

---

## §4. Авторизация

Плагин **не использует Anthropic API-ключ**. Вместо этого:
- Юзер один раз делает `claude` в терминале и проходит OAuth в браузере (Pro/Max-подписка).
- CLI сохраняет refresh-токен в `~/.claude/` (стандартное поведение).
- Плагин при каждом запросе просто запускает `claude` процесс — он сам подтянет сохранённую сессию.

**UI:**
- В sidebar в account-card отображается email (читается через `claude` info или из хранилища).
- Кнопка «Выйти» вызывает `claude /logout` (внешняя команда), затем перезапускает bootstrap-проверку.

**Что делать если CLI не установлен:** в `#state-error` показывается ссылка на инструкции установки.

---

## §5. Чат-система

### Хранение
`chat_store.js` — модуль вокруг `localStorage`. Ключ: `ae_chats_v1`.

Сериализованная структура:
```js
{
  chats: [
    {
      id: 't<timestamp36><rand36>',
      title: 'Создай красный солид...',           // авто из первого user-message
      titleFromUser: true,
      createdAt: 1714521234567,
      sessionId: '<uuid>' | null,                  // Claude CLI session ID
      messages: [...]
    },
    ...
  ],
  activeId: '<id>' | null
}
```

### Типы сообщений (поле `role`)
- `user` — текст юзера. `{role:'user', text}`.
- `asst` — ответ Claude (стримится по дельтам через `appendToLastAssistant`). `{role:'asst', text, error?}`.
- `turn` — multi-event tool-row (см. §8). `{role:'turn', events:[...]}`.
- `interrupt` — короткая курсивная плашка «Процесс прерван» под turn'ом, появляется когда юзер нажал stop. `{role:'interrupt'}`.
- `status` — legacy single-event row из ранних версий, поддерживается на read-only в `rerenderFromStore`.

### Multi-turn (память Claude между сообщениями в одном чате)
Каждый чат хранит `sessionId`. Когда юзер пишет следующее сообщение в существующем чате, `cli.js` запускает `claude` с флагом `--resume <sessionId>`. Claude подгружает свой полный контекст разговора (буквально весь backlog turn'ов) и продолжает с того места.

`sessionId` извлекается из stream'а Claude'а:
- Из первого `system`-event: `system.session_id`.
- Из финального `result`-event: `result.session_id`.

Сохраняется через `Store.setSessionId(chatId, sid)` сразу после получения.

### Поведение при открытии панели и удалении чата
- **При открытии панели** — всегда создаётся новый чат через `Store.createChat()`. Старые чаты остаются в sidebar и доступны кликом.
- **При удалении активного чата** — также создаётся новый через `Store.createChat()`. Не падаем на соседний.

Это исключает «по привычке начал писать в старый чат». Логика в `chat.js` (init и `deleteChat`).

### Empty-chat hiding
Чат без сообщений в sidebar **не показывается**. Логика в `sidebar.js` (фильтрует `chats.filter(c => c.messages.length > 0)` при рендере списка). В storage он остаётся (это нормально).

### Очистка чата (веник)
Через bottom-bar `+` → «Очистить чат». Вызывает `Store.clearMessages(id)`:
- `messages = []`
- `sessionId = null` (теряем контекст у Claude)
- `title = 'Новый чат'`
- `titleFromUser = false`

---

## §6. UI и дизайн

### Структура DOM
```
.app
├── .topbar          ☰ menu  +  newChatBtn (правый край)
├── .body
│   └── #state-chat
│       ├── .messages    список сообщений
│       └── .composer    textarea + send-кнопка + bottom-bar
├── #sidebar.drawer  overlay drawer, всегда поверх (не inline)
└── #state-error     boot-time fallback
```

### Дизайн-токены
`client/css/tokens.css` (скопированы из дизайн-системы Claude). Тема `theme-purple` фиксированно установлена на `<body>`. Будущая поддержка тем — через смену класса.

Ключевые токены:
- `--bg-0`, `--bg-1`, `--surface-1`, `--surface-2` — слои фона
- `--text-1`, `--text-2`, `--text-mute` — иерархия текста
- `--accent` — фиолетовый бренд (актив, send-кнопка)
- `--error: #D9544E` — мягкий красный для ошибок (specifically softer than the original #F85149)

### Топ-бар
- ☰ — открывает sidebar drawer.
- `+` справа — создаёт новый чат (тот же `Store.createChat()`).

### Sidebar (drawer)
Открывается оверлеем. Содержит:
- **Provider tabs** — Anthropic (active), Gemini / OpenAI / Ollama (disabled с тултипом «Появится в v1.x»).
- **Account-card** — email юзера + кнопка «Выйти».
- **Заголовок «Чаты»** + `+` справа от него.
- **Список чатов** — каждая строка: title, trash-иконка справа.
  - Клик по строке → активирует этот чат.
  - Клик по trash → confirm + удаление.
  - Только чаты с `messages.length > 0` показываются.
- **Заголовок «Сохранённые скрипты»** — placeholder, реализация в backlog.

### Composer
- Textarea (multi-line, авто-resize до пары строк).
- Send-кнопка справа: квадрат с rounded corners. Серая когда textarea пуста, фиолетовая когда есть текст. **Превращается в красную stop-кнопку** во время отправки.
- **Bottom-bar:**
  - Слева `+` → popover-меню: «Очистить чат» (с веником) и «Диагностика» (с EKG-иконкой).
  - Справа model-pill (текстом «Sonnet 4.6», цветовая точка соответствует модели). Клик → popover с выбором модели и Усилием.

### Model picker (composer popover)
- **Opus 4.7** — gold + glow (брендовый «топ»). Доступны 5 уровней Усилия (None / Low / Medium / High / X-High).
- **Sonnet 4.6** — steel-blue. 4 уровня Усилия (без X-High).
- **Haiku 4.5** — dusty rose. Те же 4 уровня **но disabled** (`levelsActive: false` — слайдер серый, без подсветки активного уровня).
- Иконки моделей — 12px sparkle Q-curve (общая семантика моделей Anthropic).
- При hover на каждом уровне Усилия в slider'е — tooltip с цветной точкой и названием уровня.

### Settings persistence
`composer.js` хранит в `localStorage['ae_settings_v1']`:
```js
{ modelId: 'sonnet-4-6', effortLevel: 'high', thinkingEnabled: true }
```
Применяется при загрузке (refreshDotLevel применяет цвет точки на pill'е).

### Тултипы
Единый стиль через `.tt-wrap` + `.tt`. Варианты позиционирования: `tt-left`, `tt-right`, `tt-bottom`, `tt-bottom-right`.
- Фон `rgba(45,45,45,0.9)` (10% прозрачности).
- Скругление 8px.
- Без обводки.

### Диагностика
По умолчанию скрыта (`<details id="diagWrap" hidden>`). Открывается через `+` → Диагностика → центральная модалка. Внутри показывается лог bootstrap-проверок, версия CLI, выбранная модель, путь к `claude`.

### Empty state
Когда чат пустой — показывается «Добро пожаловать» + 3 chip-кнопки с примерами промптов («Создай красный солид TEST», «Расскажи что в моём проекте», «Применить wiggle на позицию активного слоя»). Клик по chip → подставляется в textarea.

---

## §7. Status row (turn-based UI для tool-вызовов)

Архитектурный стержень UX. Когда Claude вызывает инструменты, юзер видит **одну строку** на весь turn (= один промпт), а не множество отдельных карточек.

### Структура
```
.status-line
├── .status-line__head
│   ├── .status-marker (active|done|error|cancelled)
│   ├── .status-text (active label либо финальный текст)
│   └── .status-chevron (видна только если есть события)
└── .status-line__body
    └── .status-event[]  каждое событие — точка + label
```

### Состояния header'а
- **Live (turn идёт):** маркер в active-стейте (пульсация), текст показывает active-label текущего tool'а. **Не мигает на done-лейблы** между tools — обновление текста только когда стартует следующий `onToolUse` или приходит финал.
- **Финальное:**
  - Полный успех: `✓ Запрос выполнен успешно` (зелёная галочка).
  - Полный fail: `✗ Не удалось выполнить запрос` (красный крестик).
  - Stop юзером: `■ Запрос был остановлен` (серый stop). Перекрывает любой error/success.
  - Если в цепочке БЫЛИ error'ы (но в финале успех) — справа добавляется pill `❘ ● <N>` (красная точка + число ошибок). При cancelled pill не показывается — отмена «съедает» эту инфу.

### Body (events)
- `done` → зелёная точка + done-label из tool_labels (например «Создан солид»).
- `error` → красная точка + слово «Ошибка» + mono-окошко с текстом ошибки (фон `--surface-1`, border `--error`).
- `cancelled` → серая точка + «Процесс прерван» (без mono-бокса).

### Дубли tool'ов в одном turn'е
Если Claude в одном turn вызвал, например, `ae_create_solid` три раза, в body будут:
- «Создан солид 1»
- «Создан солид 2»
- «Создан солид 3»

Поле `indexInGroup` хранится в localStorage, переживает перезагрузку. Декорация номера — render-time (через `decorateLabelWithIndex`), базовый лейбл хранится без числа.

### Header click
Header кликается **только если** `events.length >= 1` (класс `has-events`). Пустой turn (например стейт «Думаю…» до первого tool-вызова) НЕ разворачивается.

```js
head.addEventListener('click', function () {
  if (el.classList.contains('has-events')) el.classList.toggle('expanded');
});
```

### Stop-handling (в `chat.js`)
- Юзер нажимает stop → `Cli.abort()` → `process.kill()`.
- Флаг `userAborted = true` подавляет ложный CLI-error «exited with code null», который иначе попал бы в bubble.
- Если на момент Stop активного tool нет (Claude писал текст) — в цепочку дописывается синтетический `cancelled`-event.
- Под turn'ом всегда показывается standalone мелкая курсивная серая строка `Процесс прерван` (`role: 'interrupt'`, persisted).

### Сохранение в storage
Каждое событие пишется в localStorage сразу:
- `Store.startTurn(chatId, firstEvent)` — при первом `onToolUse`.
- `Store.addEventToLastTurn(chatId, evt)` — для последующих.
- `Store.updateLastEventInLastTurn(chatId, patch)` — при `onToolResult` для смены state на done/error.

**Критический баг (исправлен):** `lastTurn(c)` в `chat_store.js` ранее останавливался на `'asst'`-сообщениях, что разрывало привязку turn'а ко всем последующим событиям если Claude писал прозу между tool-вызовами. Теперь `lastTurn` останавливается ТОЛЬКО на `'user'`, что корректно отражает «следующий разговорный turn».

---

## §8. CLI runner (`cli.js`)

Запускает процесс `claude` для каждого user-сообщения. Пайплайн:

1. Билдит флаги:
   - `--mcp-config <path>` — путь к временному JSON-конфигу MCP-сервера (записывается на диск перед запуском, содержит `{mcpServers: {ae: {command/args или url}}}`).
   - `--effort <level>` — выбранный effort из composer'а (none/low/medium/high/x-high).
   - `--model <id>` — выбранная модель (`opus-4-7`, `sonnet-4-6`, `haiku-4-5`).
   - `--permission-mode bypassPermissions` — Claude действует сразу, не спрашивает разрешений на tool-вызовы.
   - `--resume <sessionId>` — добавляется только если у текущего чата есть sessionId.
   - `--print` + JSONL output mode для парсинга stream'а.

2. Передаёт user-промпт через stdin.

3. Парсит JSONL-output по строкам. Каждая строка — JSON-объект с типом:
   - `system` (start of session, contains session_id) → событие `onSystem`.
   - `assistant` (text or tool-use chunks) → дельтами через `onText` / `onToolUse`.
   - `user` (tool-result чанки) → `onToolResult`.
   - `result` (финал turn'а) → `onResult`.

4. На stderr / нештатном exit → `onError` + `onExit`.

### System prompt
Внутри `cli.js` — большой текстовый блок с инструкциями для Claude:
- Биас на bounded tools, `ae_eval_jsx` только когда нет подходящего.
- Не использовать `JSON.stringify` / `JSON.parse` в коде `eval_jsx` (нет нативного JSON в этом ExtendScript).
- При запросах юзера про «выделенные слои» — звать `ae_get_selection` ПЕРВЫМ.
- При неуверенности в путях AE-property — звать `ae_dump_property_tree` для точной структуры.

### Cancellation
`Cli.abort()` → `process.kill()`. Флаг `userAborted` (см. §7) подавляет ложный exit-code-null error.

---

## §9. MCP server (`mcp_server.js`)

Локальный HTTP MCP-server (по протоколу Anthropic Model Context Protocol). Поднимается при старте панели на динамическом порту. Конфиг сохраняется во временный JSON и передаётся `claude` через `--mcp-config`.

### Регистрация tools
Сервер итерируется по `AEAgentTools` (массив из `tools_catalog.js`) и регистрирует каждую запись:
- `name` — имя инструмента, видимое Claude'у.
- `description` — что делает (полный текст из каталога).
- `inputSchema` — Zod-схема, конвертируется в JSON Schema для Claude.

### Жизненный цикл tool-вызова
1. Claude решает вызвать инструмент → отправляет `tools/call` через MCP.
2. Сервер находит запись в каталоге по name → берёт `jsxMethod` (имя функции в `AEAgent` namespace).
3. Через CSInterface evalScript: `aeagent_call('<jsxMethod>', '<argsJson>')`.
4. ExtendScript bridge выполняет операцию (см. §10), возвращает строку.
5. Сервер парсит JSON-результат и отдаёт Claude'у как tool-result.

Логика регистрации **зацикливание в один проход**, поэтому добавление нового tool'а не требует трогать `mcp_server.js` — только `tools_catalog.js` и `bridge.jsx`.

---

## §10. Bridge (`bridge.jsx`)

ExtendScript-сторона. ~2500 строк. Версия `aeagent_bridge_v27`.

### Принципы
- **ES3 (нет нативного JSON, нет ES5+).** Используются helper'ы `_stringify` / `_parseJsonArgs(s)` (через `eval('('+s+')')`). НЕ вводить `JSON.stringify/parse` нигде.
- **Все мутации обёрнуты в `app.beginUndoGroup`** на уровне диспетчера `aeagent_call`. Один Ctrl+Z откатывает всю tool-операцию.
- **Universal property walker** — функция `_walkPropertyPath` справляется с любыми путями AE без per-feature хаков.

### Входная точка
```js
function aeagent_call(method, argsJson) {
  var isMutation = _MUTATION_METHODS.hasOwnProperty(method);
  if (isMutation) app.beginUndoGroup('AE-AI-Agent: ' + method);
  try {
    var fn = AEAgent[method];
    var args = argsJson ? _parseJsonArgs(argsJson) : null;
    return fn(args);  // строка с _okStr(...) или _errStr(...)
  } catch (e) {
    return _errStr('outer: ' + e.message);
  } finally {
    if (isMutation) try { app.endUndoGroup(); } catch (_) {}
  }
}
```

### Helpers (все в `bridge.jsx`)

**Низкоуровневые:**
- `_isArray`, `_strEscape`, `_stringify`, `_parseJsonArgs` — JSON-аналоги.
- `_safeProp(obj, prop, fallback)` — безопасный доступ к property с try/catch.
- `_errStr(msg)` / `_okStr(jsonBody)` — единые форматы возврата (всегда строка).

**Контекст:**
- `_resolveCompAndLayer(args)` — резолв comp + layer по args (compIndex/compName/layerIndex/layerName). С фолбэком на `app.project.activeItem` и сканом selected CompItem в Project-панели если activeItem не comp (это случается когда CEP-панель в фокусе).
- `_requireLayer(args)` — обёртка, бросает ошибку если layer не указан и не найден.

**Property walker:**
- `_findChild(parent, name, maxDepth)` — резолвер property: native lookup → итерация children с матчем по name/matchName → 1-level dive в sub-groups (для путей `Animator 1.Selectors.1.Offset` где Selectors лежит внутри group).
- `_walkPropertyPath(layer, pathStr)` — главный walker. Знает hardcoded shortcuts (Transform/Effects/Text/Masks/Time Remap/Audio), numeric-сегменты как 1-based индексы, полный fallback на `_findChild`.
- `_DIRECT_LAYER_ATTRS` — whitelist layer-direct attributes (`outPoint`, `stretch`, `name`, `enabled`, и т.д. — 19 штук). НЕ являются частью property tree, доступ через `layer[name]`. `setProperty` route'ит на эту ветку если path — single segment из whitelist.
- `_capabilityCheck(prop, cap)` — проверка `canSetValue` / `canSetExpression` / `canSetTime`.
- `_setPropertyValue(prop, value, comp, mode)` — модовая установка: `auto` / `replace` / `atTime`.

**Keyframe handling:**
- `_propDimCount(prop)` — определяет размерность ease через чтение существующего key (spatial properties → 1D ease даже при 2D/3D value).
- `_newEase(speed, influence)` — обёртка над `KeyframeEase`.
- `_coerceEaseSpec(spec)` — клампит influence в 0.1..100.
- `_applyEaseToKey(prop, keyIndex, type, customIn, customOut)` — применяет easyEase / easyEaseIn/Out / linear / hold + опциональные overrides.
- `_collectKeyframes(prop)` — сериализует все keyframes (time/value/easeIn/easeOut/interpIn/interpOut).

**Snapshot/serialize:**
- `_serializeNode(prop, opts, depth, maxDepth)` — рекурсивный сериализатор групп/leaf-properties. Для leaf с expression использует `valueAtTime(0, true)` (pre-expression value) — критично для AC и других expression-based анимаций.
- `_layerKindStr(L)` — нормализует тип слоя в строку.
- `_buildAnimationSnapshot(layer, comp, args)` — главный сборщик slepok'а для Animation Transfer. **Zero-noise**: секции без контента отсутствуют в выдаче, не «hasParent: false».

**Animation Transfer specific:**
- `_collectMarkersFromLayer`, `_collectParentChain`, `_layerNameMap`, `_scanRefsFromExpression`, `_harvestRefs` (из expression text + LAYER_INDEX-properties эффектов типа Set Matte).
- Apply-engine: `_applyAnimNode`, `_applyGroupNode`, `_addEffectFromNode`, `_wipeKeyframes`, `_wipeGroupKeys`, `_wipeEffectsOnLayer`, `_wipeMarkersOnLayer`, `_resolveReferencedLayers` (auto-clone упомянутых слоёв в target comp), `_resolveParentChain`, `_applyToLayer`.

**Effects:**
- `_effectsRoot(layer)` — `layer.property('ADBE Effect Parade')`.
- `_addEffectByAnyIdentifier(layer, ids)` — пробует matchName → identifier → name.
- `_findPropertyInEffect`, `_applyEffectSettings`, `_findEffectOnLayer` — манипуляции над effect-properties.

**Markers:**
- `_buildMarkerValue(spec)` — собирает `MarkerValue` с comment/duration/chapter/url/label.
- `_markerProperty(args, ctx)` — получает marker-property слоя или comp.

**Masks:**
- `_findMask(layer, ref)` — резолв маски по index/name.
- `_resolveMaskMode(name)` — string → `MaskMode` enum.

### Mutation-методы (автоматически в beginUndoGroup)
Каждая запись в `tools_catalog.js` обязана объявить **`mutation: true | false`**. Это поле — единственный источник правды. `mcp_server.js` валидирует наличие boolean'а и пробрасывает флаг через `cs.js` в bridge'овый `aeagent_call(method, argsJson, isMutation)`. Если `true` — bridge оборачивает в `app.beginUndoGroup`. При добавлении нового tool'а забыть `mutation:` нельзя — `mcp_server` упадёт на регистрации с явной ошибкой.

### Текущие read-only методы (не в `_MUTATION_METHODS`)
- `getProjectSummary`
- `getCompInfo`, `listCompositions`
- `getLayerInfo`
- `getSelection`
- `dumpPropertyTree`
- `getMaskInfo`, `listLayerEffects`, `listAvailableEffects`

---

## §11. Tools catalog (`tools_catalog.js`)

Single source of truth. Каждая запись имеет shape:
```js
{
  name: 'ae_create_solid',                           // имя для Claude
  jsxMethod: 'createSolid',                          // имя функции в AEAgent namespace
  title: 'AE: создать солид',                        // RU title для MCP listings
  description: 'Creates a solid color layer ...',    // EN, для Claude
  inputSchema: function (z) { return { /* zod */ }; }, // схема входа
  labels: {
    active: function (args) { return 'Создаю солид…'; },  // текст в active-стейте
    done:   function (args) { return 'Создан солид'; }    // текст в done-стейте
  }
}
```

Используется:
- `mcp_server.js` — для регистрации в MCP (loop по AEAgentTools).
- `tool_labels.js` — резолвер: дёрнуть `getLabel(toolName, 'active'|'done', args)` для status-row.

**Правила добавления нового tool'а:**
1. Один метод в `bridge.jsx` (с правильным именем в AEAgent namespace).
2. При мутации — дописать имя в `_MUTATION_METHODS`.
3. Одна запись в `tools_catalog.js` со схемой + labels.
4. Бамп `aeagent_loaded()` версии (если меняется bridge).
5. Никаких изменений в `mcp_server.js` или `tool_labels.js` не требуется.

---

## §12. Полный каталог tools v1.0.1

### Read-only исследование
- `ae_get_project_summary` — список всех project items с метаданными.
- `ae_get_comp_info` — детальная инфа об одной композиции (без аргументов = active comp). Слои с пометкой `isPrecomp`/`sourceCompName`.
- `ae_list_compositions` — лёгкий список всех CompItem'ов.
- `ae_get_layer_info` — инфа о слое с opt-in флагами `include: {transform, effects, masks, text, timeRemap, audio, keyframes, expressions}`. Без флагов — лёгкий base.
- `ae_get_selection` — что выделено в timeline. Зовётся когда юзер пишет «эти слои», «выделенный».
- `ae_dump_property_tree` — рекурсивный дамп property-tree для discovery (когда не уверен в путях). Read-only «рентген».
- `ae_list_layer_effects` — текущие эффекты на слое.
- `ae_list_available_effects` — каталог установленных в AE эффектов (built-ins + 3rd-party).
- `ae_get_mask_info` — snapshot маски или их список.

### Создание слоёв
- `ae_create_solid` — solid с RGB 0..1.
- `ae_create_text` — text layer (PostScript font names; alignment).
- `ae_create_shape` — rectangle / ellipse / polygon / star.
- `ae_create_null`.
- `ae_create_adjustment`.
- `ae_create_camera` — one/two-node, zoom в pixels.
- `ae_create_light` — parallel/spot/point/ambient.

### Управление слоями
- `ae_duplicate_layer`.
- `ae_delete_layer`.
- `ae_reorder_layer` — beginning/end/before/after.
- `ae_set_layer_blend_mode`.
- `ae_set_layer_parent` — `unparent: true` для разлинковки.
- `ae_set_layer_visibility` — eye/solo/shy/lock.
- `ae_set_track_matte` — none/alpha/alphaInverted/luma/lumaInverted.
- `ae_set_motion_blur`.
- `ae_set_3d_layer`.
- `ae_center_layers` — single/selected/all, axis x/y/both.

### Свойства
- `ae_set_property` — универсальный сеттер. Принимает (A) dotted-path по property tree (`Transform.Position`, `Effects.Drop Shadow.Distance`, `Text.Animators.Animator 1.Selectors.1.Offset`) ИЛИ (B) single-segment layer-direct-attribute (`outPoint`, `stretch`, `enabled`, `name`, и т.д.).

### Keyframes
- `ae_set_keyframe` — на конкретное время.
- `ae_set_keyframe_easing` — на один key (по time или keyIndex). Типы: easyEase / easyEaseIn / easyEaseOut / linear / hold. Custom `easeIn` / `easeOut` с speed+influence.
- `ae_apply_easy_ease` — на ВСЕ keyframes property (F9-эквивалент по всему таймлайну).

### Expressions
- `ae_add_expression` — raw expression. Пустая строка = убрать.
- `ae_remove_expression` — explicit remove.
- `ae_add_wiggle` — shortcut.
- `ae_add_loop` — out/in × cycle/pingpong/offset/continue.
- `ae_add_expression_control` — slider/point/angle/checkbox/color/layer/point3d. Контрольные кнопки для rig'ов.

### Эффекты
- `ae_apply_effect` — любой effect по matchName / name / identifier. Optional `settings` dict для применения сразу. **Этот** инструмент для случаев когда юзер указал кастомные значения.
- `ae_apply_effect_template` — pre-baked комбо-пресеты с дефолтами. **Этот** для случаев когда юзер просто называет эффект без значений (gaussian-blur, drop-shadow, glow, brightness-contrast, curves, color-balance, text-pop, cinematic-look).
- `ae_remove_effect` — by index / name / matchName / `removeAll: true`.
- `ae_set_effect_property` — сеттер на конкретное property внутри эффекта (`Compositing Options.Effect Opacity` тоже работает).

### Композиции
- `ae_create_composition`.
- `ae_set_composition_properties` — настроить существующую (name/dims/fps/duration/work area/bg).

### Маркеры
- `ae_add_marker` — на слой или comp в зависимости от наличия layerIndex.
- `ae_add_markers_bulk` — массив за один вызов, partial-success.
- `ae_remove_markers` — mode: all / byTime / byIndex.

### Маски
- `ae_create_mask` — vertices + tangents + initial properties в одном вызове.
- `ae_modify_mask_path` — изменить path (с опциональным keyframe at time).
- `ae_set_mask_properties` — mode/inverted/feather/opacity/expansion.

### Текст-аниматоры
- `ae_add_text_animator` — добавляет animator + property + дефолтный Range Selector. Поддерживает `offsetKeyframes` для letter-by-letter reveals.

### Time Remap
- `ae_set_time_remapping` — toggle.
- `ae_animate_time_remap` — keyframes (auto-enable'ит time remap если нужно).

### Animation Transfer
- `ae_transfer_layer_animation` — единственный путь. One-call source→target внутри одной AE-сессии. Markers копируются по ссылке (preserves AC и любых других плагинов hidden payload). Bulk-сценарий — Claude вызывает циклом N раз для N пар.

### Escape hatch
- `ae_eval_jsx` — произвольный ExtendScript (есть в `_MUTATION_METHODS`, обёрнут в beginUndoGroup).

---

## §13. Animation Transfer (Phase 7.13 — флагман v1.0.1)

### Сценарий
Юзер сделал клёвую анимацию на одном слое (например, AC IN/FX/OUT с маркерами). Хочет перенести её на другой слой — в той же или соседней композиции, в одиночку или на массив. Без ручного Ctrl+C через keyframes-выделение и отдельных копирований эффектов.

### Один инструмент — `ae_transfer_layer_animation`
Один вызов bridge'а, source→target. Markers копируются **по ссылке** (`tgtMP.setValueAtTime(t, srcMP.keyValue(i))`), что сохраняет hidden plugin-payload Animation Composer'а (TR In / TR Out — невидимые через scripting `marker.parameters`, но переживают direct-копию). То же касается любых других 3rd-party плагинов с custom-данными в маркерах.

**Bulk-сценарий** (несколько пар по совпадающим именам слоёв) обрабатывается Claude'ом через цикл вызовов: `ae_get_comp_info` для двух comp'ов → matching по именам → N вызовов `ae_transfer_layer_animation`. Это даёт прозрачность в status-row (видно прогресс по парам) и не требует отдельного bulk-tool'а в каталоге.

**Удалено в v28:** ранее существовали `ae_get_layer_animation` + `ae_apply_layer_animation` (через JSON-snapshot) и `ae_clone_animations_by_name` (обёртка над ними). JSON-формат принципиально не передаёт скрытые данные нативных AE-объектов (это ограничение Adobe-сайда), поэтому AC-маркеры через эту пару теряли payload и анимация ломалась. Был риск что Claude выберет JSON-путь по ошибке для in-session задачи. Чтобы исключить — оставлен только надёжный one-call путь.

### Zero-noise snapshot
Принцип: bridge на ExtendScript-уровне сам пробегает по слою и проверяет каждую возможную секцию. **В выдачу попадают только непустые секции**.

- Нет родителя → ключа `parentChain` нет в snapshot.
- Нет масок → нет ключа `masks`.
- Нет track matte → нет ключа `trackMatte`.
- И так далее.

Не «hasParent: false» / «masks: []». Просто **отсутствие**. Claude получает компактный snapshot, не тратит токены на пустые отрицания.

### Auto-resolve referencedLayerNames
Bridge при сборке snapshot'а сканирует тексты выражений + LAYER_INDEX-параметры эффектов типа Set Matte. Собирает уникальные имена упомянутых слоёв в массив `referencedLayerNames`.

При apply:
- Для каждого имени из списка bridge проверяет существование в target comp.
- Если нет — bridge сам клонирует слой из source comp (создаёт null с тем же именем + рекурсивно применяет его snapshot).
- Если есть — ничего не делает, expression сам прицепится по имени.

Claude об этом не думает. Указал «перенеси анимацию» — bridge молча подтянул что нужно. В результате `clonedLayers: [...]` сообщает что было создано.

### Parent chain
`_collectParentChain(layer, maxDepth=10)` собирает рекурсивно вверх. При apply `_resolveParentChain` идёт от верхнего к нижнему: создаёт недостающих null'ов в target comp и линкует.

### Track matte
Snapshot хранит `{mode, sourceLayerName}`. При apply, если этот name есть в target comp, source matte перемещается над target слоем через `moveBefore`. Если нет — пропускается с warning (auto-clone source-matte-layer пока не реализован, в backlog).

### Pre-expression value (фикс v22)
Для leaf-property с expression `prop.value` возвращает evaluated current-time result, не базовое статичное значение. Для AC и подобных это ломалось — base position должна быть «истинной начальной», а не «где машина в данную секунду».

Решение: `_serializeNode` для property с expression использует `prop.valueAtTime(0, true)` (последний параметр = preExpression, true = до выражения). Это базовое значение, которое выражения видят через `thisProperty.value`.

### Что переносится
- ✅ Transform со всеми keyframes и expressions (pre-expression base value).
- ✅ Effects с keyframes и expressions внутри. Layer-index params auto-resolve.
- ✅ Masks — paths, vertices, tangents, mode, inverted, feather, opacity, expansion.
- ✅ Text source + animators.
- ✅ Time Remap (с auto-enable target).
- ✅ Audio levels.
- ✅ Markers (через transfer_layer_animation сохраняется AC-payload).
- ✅ Parent chain (recreate если отсутствует в target).
- ✅ Layer attrs (in/out/stretch/blend/3D/motionBlur/etc через `_DIRECT_LAYER_ATTRS`).
- ⚠️ Layer styles — best-effort (warning), AE scripting не даёт надёжно переносить.
- ❌ Shape Layer внутренние Contents (Path, Repeater со своими keyframes) — в backlog.
- ❌ Coord-remap для разных размеров comp/source — в backlog.

### Опции apply
- `wipeExisting` (default true) — очистить целевые transform-keyframes / effects / masks / markers перед применением.
- `applyParents` (default true).
- `applyTrackMatte` (default true).
- `applyMarkers` (default true).
- `applyExpressions` (default true).
- `applyEffects` (default true).

---

## §14. Permission и undo

- `--permission-mode bypassPermissions` для Claude CLI: Claude действует немедленно, не запрашивает у юзера каждый tool-вызов.
- Все mutation-tools обёрнуты в `app.beginUndoGroup('AE-AI-Agent: <method>')` / `app.endUndoGroup()` через диспатчер `aeagent_call`. **Один Ctrl+Z откатывает всю tool-операцию** (включая внутренние много-шаговые действия).
- Если у tool'а внутри несколько действий — они всё равно лумпятся в одну undo-операцию.

---

## §15. Error handling

### Bridge-side
Любой error внутри tool'а:
1. ловится в `aeagent_call` outer try/catch;
2. форматируется как `_errStr('outer: ' + e.message)`;
3. возвращается строкой.

Сервер MCP интерпретирует это как `is_error: true` tool-result.

### UI
В status-row body появляется красная точка + слово «Ошибка» + mono-окошко с текстом. Текст копируется один-в-один из ExtendScript exception.message.

### CLI-level errors
Если `claude` процесс падает с code !== 0 → `onError(err)`. Если turn открыт — формируется error-event и финализируется turn. Если turn'а нет — синтетический создаётся.

### Cancellation
- Send-кнопка → красная stop.
- `Cli.abort()` → `process.kill()`.
- Флаг `userAborted` подавляет ложный «exited with code null».
- Если активный tool успел запуститься — событие переходит в `cancelled` state. Иначе синтетический cancelled-event добавляется в turn.

### Bootstrap errors
`#state-error` показывает диагностику (Node not found / claude не в PATH / не авторизован) + кнопку Retry.

---

## §16. AE 2026 quirks (эмпирически проверено)

Эти факты противоречат части документации Adobe и/или другим AE-MCP проектам. Использовать как ground truth для AE 2026 на Windows.

### 1. Нет нативного `JSON` объекта в ExtendScript
В bridge'е используются собственные `_stringify` / `_parseJsonArgs(s)` (через `eval('(' + s + ')')`). НЕ вводить `JSON.stringify` / `JSON.parse` ни в одном новом методе. Если AI пишет в `ae_eval_jsx` код — system prompt предупреждает не использовать JSON.

### 2. Range Selector Percent properties хранят значение НАПРЯМУЮ как процент-число
Свойства типа `ADBE Text Percent Start/End/Offset`:
- `setValueAtTime(t, 100)` → отображается «100%».
- `setValueAtTime(t, 1)` → отображается «1%».

Старая AE-документация и некоторые агенты утверждают что это доли 0..1 — это **не** наш AE 2026. **Не делить на 100**.

### 3. AE auto-создаёт Range Selector при `addProperty('ADBE Text Animator')`
- Auto-name: `"Range Selector 1"`, matchName: `"ADBE Text Selector"`.
- Доступ: `animator.property('ADBE Text Selectors').property(1)` (или по имени).
- Прямой `animator.property('Range Selector 1')` НЕ работает — селектор не direct child animator'а.

### 4. Layer-level атрибуты живут на JS-объекте, НЕ в property tree
`layer.outPoint`, `layer.inPoint`, `layer.startTime`, `layer.stretch`, `layer.name`, `layer.enabled`, `layer.solo`, `layer.shy`, `layer.locked`, `layer.motionBlur`, `layer.threeDLayer`, `layer.adjustmentLayer`, `layer.timeRemapEnabled`, `layer.audioEnabled`, `layer.environmentLayer`, `layer.guideLayer`, `layer.collapseTransformation`, `layer.label` — **НЕ через property tree**.

`layer.property("outPoint")` НЕ работает.

В `ae_set_property` для одно-сегментных путей в whitelist `_DIRECT_LAYER_ATTRS` делается `layer[name] = value` напрямую.

### 5. Spatial properties имеют ОДНОМЕРНЫЙ ease (даже если value 2D/3D)
`Position`, `Anchor Point` — ease «скорость вдоль траектории», а не «по осям». `setTemporalEaseAtKey(idx, [easeIn], [easeOut])` ждёт массивы длины 1.

Non-spatial 2D/3D (Scale) — ease матчит размерность value.

Самое надёжное: читать существующий ease через `prop.keyInTemporalEase(1).length` чтобы узнать ожидаемую длину. Это и делает `_propDimCount`.

### 6. `.property()` принимает Number ИЛИ String, но интерпретирует по-разному
- `.property(1)` — Number → 1-based index lookup.
- `.property("1")` — String → ищет property с именем "1" (вероятно null).

В walker numeric-сегменты пути парсятся в Number перед вызовом.

### 7. Time Remap требует включения ДО доступа
`layer.timeRemapEnabled = true` ДО `layer.property("ADBE Time Remapping")`. Иначе error «property is hidden». `ae_animate_time_remap` auto-enable'ит.

### 8. Layer types restrictions
- 3D toggle (`layer.threeDLayer = true`) — только AVLayer / TextLayer / ShapeLayer. Для CameraLayer/LightLayer бросает (они уже 3D by nature).
- Time Remap — только AVLayer (footage / pre-comp).
- Text Animator — только TextLayer.

### 9. `app.project.activeItem` quirk
По документации должен возвращать «item active в Project panel ИЛИ comp displayed в foremost Composition panel». На практике в AE 2026 при фокусе CEP-панели (когда юзер печатает в чате) часто возвращает не-comp или null — тимлайн-comp теряется как активный.

Фолбэк в `_resolveCompAndLayer`: при отсутствии явного compIndex/compName и активного comp → сканирует Project items на selected CompItem. Если и там пусто — бросает ошибку со списком доступных comp'ов чтобы Claude мог выбрать.

### 10. AC marker hidden parameters
Animation Composer хранит TR In / TR Out / тип события **внутри `MarkerValue` объекта в недокументированной структуре**. `marker.parameters` через scripting возвращает null, но при прямом копировании объекта (`tgtMP.setValueAtTime(t, srcMP.keyValue(i))`) данные сохраняются. Распаковка-через-примитивы и пересборка через `new MarkerValue()` ТЕРЯЕТ payload.

В `transferLayerAnimation` маркеры копируются по ссылке внутри одного JSX-вызова. JSON-snapshot путь удалён (см. §13), потому что через JSON эти скрытые данные передать нельзя — это принципиальное ограничение JSON-формата.

### 11. Layer styles — частично read-only через scripting
`layer.property("ADBE Layer Styles")` существует, но многие sub-properties не дают надёжно записываться. Если у source есть Layer Styles, в snapshot добавляется warning. При apply Claude'у говорится что они могут не приехать.

В типичном кейсе («оба слоя из одного PSD с одинаковыми layer styles») это не проблема — target и так имеет свои стили из импорта PSD, мы их не трогаем (`wipeExisting` чистит keyframes/effects/markers, но не layer styles).

---

## §17. Логика выбора tool'а Claude'ом

Управляется через:

### 1. System prompt в `cli.js`
- Биас на bounded `ae_*` tools перед `ae_eval_jsx`.
- Не использовать `JSON.stringify`/`parse` в `eval_jsx` (нет в этом ExtendScript).
- При промпте про «выделенные слои» — звать `ae_get_selection` ПЕРВЫМ.
- При неуверенности в путях AE-property — `ae_dump_property_tree` для discovery.

### 2. Description-тексты в `tools_catalog.js`
Каждое описание — компактный «учебник по применению»:
- Когда использовать (пример сценария).
- Какие args (типы, единицы — degrees / pixels / 0..1 / etc).
- Edge cases и запретные случаи (например `ae_apply_effect` vs `ae_apply_effect_template` — последний только для дефолтных, первый когда юзер указал значения).

Description — основной канал коммуникации. Если Claude часто выбирает не тот tool — в первую очередь проверять текст описания.

### 3. Названия и схемы
Правильно подобранные имена + типизированные параметры через Zod уменьшают двусмысленность.

---

## §18. Известные ограничения и обходы

### Ограничения архитектуры
- **Один JSX-вызов = одна status-row активная фраза.** ExtendScript однопоточный, JS-сторона не получает callback'и пока bridge выполняется. Реальный мувинг прогресс-бар требует разбивки на N маленьких JSX-вызовов с UI-апдейтом между ними (в backlog).
- **Markers AC payload не переживает JSON roundtrip.** Решение — использовать `transferLayerAnimation` для in-session работы.
- **`activeItem` нестабилен при CEP-фокусе.** Фолбэк через scan selected CompItems.

### Не реализовано в v1.0.1 (в backlog)
- Shape Layer внутренние Contents.
- Layer styles → effects fallback.
- Coord-remap при разных размерах comp/source.
- Camera/3D scene transfer.
- Saved scripts library.
- Multi-provider (Gemini/OpenAI/Ollama).
- Real progress bar для долгих операций.

### Эстетика / UX
- Status-row label'ы статичные. Метка `done` не показывает счётчики результата (счётчики есть в backlog как «result-aware labels»).
- Sidebar и popover'ы не имеют анимированной иерархии (только базовые transitions). Намеренно, чтобы не отвлекать.

---

## §19. Recipes

### Bump product version (1.0.1 → 1.0.2 и т.д.)

**Текущая версия:** `v1.0.1`. При выпуске новой версии менять во ВСЕХ перечисленных местах (это сознательное решение).

Чеклист:
1. **`com.aeagent.panel/CSXS/manifest.xml`** — два атрибута:
   - `ExtensionBundleVersion="X.Y.Z"`
   - `<Extension Id="..." Version="X.Y.Z"/>`
2. **`com.aeagent.panel/client/index.html`** — `<span class="ver tabular">vX.Y.Z</span>` в топ-баре.
3. **`README.md`** — строка `> **Статус**: dev-mode vX.Y.Z.`
4. **`PLUGIN_OVERVIEW.md`** — заголовок (`# AE-AI-Agent — техническое описание плагина (vX.Y.Z)`) + все упоминания «vX.Y.Z» в тексте (grep по файлу).
5. **`BACKLOG.md`** — упоминания «vX.Y.Z» (grep).
6. **Секция «§20. Версии и история»** в этом файле — добавить новую строку с описанием изменений релиза.

После Git-релиза (когда репозиторий заведён) — это можно автоматизировать одним sed-скриптом или коммитом «bump version».

### Добавить новый bounded MCP-tool
1. В `bridge.jsx` — функция `AEAgent.<methodName> = function(args) {...}`. Возвращает `_okStr(_stringify(...))` или бросает Error.
2. Бамп `aeagent_loaded()` — `aeagent_bridge_v<N+1>`.
3. В `tools_catalog.js` — новая запись `{name: 'ae_xxx', mutation: true|false, jsxMethod: 'methodName', title, description, inputSchema, labels: {active, done}}`. **`mutation:` обязательно** — без него mcp_server упадёт при регистрации с явной ошибкой.
4. Готово. Перезагрузить панель.

### Изменить UI status-row
- Текст: `tool_labels.js` (резолвер) → читает из `tools_catalog.js`. Просто отредактируй `labels.active`/`labels.done` в нужной записи каталога.
- Поведение: `chat.js` — функции `setHeaderLive`, `setHeaderFinal`, `renderBody`, `renderEventRow`, `finalizeTurn`.
- Стили: `panel.css` — селекторы `.status-line`, `.status-event`, `.status-marker`, etc.

### Поправить something в чате-сторе
`chat_store.js` — все CRUD-функции экспонируются через `AEAgentChatStore`. **Внимание к `lastTurn(c)`** — это hot-path, любое изменение влияет на персистенс всех событий.

### Развернуть pre-expression снова в `prop.value` (если нужно)
В `_serializeNode` (около `if (hasExpr)` внутри isLeaf-ветки) — заменить `valueAtTime(0, true)` обратно на `prop.value`. Но это сломает Animation Transfer для AC и любых expression-driven анимаций — НЕ делать.

---

## §20. Версии и история

- v0..v6 — bootstrap, MCP, базовые write-tools.
- v7 — большой Phase 7 (28+ bounded tools, разделена на 7.1–7.13).
- v22 — добавлена `valueAtTime(0, true)` для pre-expression base values.
- v23 — Animation Transfer (3 базовых tool'а).
- v24 — `ae_transfer_layer_animation` (one-call с marker-by-ref) + `ae_remove_markers`.
- v25 → v26 — отказ от селект-фолбэка по умолчанию (только через явный tool `ae_get_selection`).
- v27 — удалён legacy `ae_get_active_comp` (полностью покрывается `ae_get_comp_info`).
- v28 — удалены `ae_get_layer_animation` / `ae_apply_layer_animation` / `ae_clone_animations_by_name` (JSON-snapshot путь принципиально не передавал hidden plugin payload). Остался единственный надёжный путь `ae_transfer_layer_animation`.
- v29 — заменён `_MUTATION_METHODS` whitelist в bridge.jsx на per-tool флаг `mutation:bool` в `tools_catalog.js`. mcp_server валидирует наличие явного boolean'а; забыть невозможно. `aeagent_call` принимает третьим аргументом `isMutation`.
- v30 — track matte source auto-clone. Если у source стоял track matte с именем X, и в target comp слоя X нет, bridge клонирует X из source comp (как null с анимацией) и активирует trackMatteType. Также правит хранение mode в snapshot (canonical 'alpha'/'luma'/etc вместо stringified enum).

---

## §21. Контакты по багам / ошибкам

При нестандартном поведении:
1. Открой Диагностику (через `+` в bottom-bar) — покажет версию CLI, bootstrap-лог.
2. Посмотри Cep DevTools (надо включить debug mode в Adobe — отдельная инструкция). Console там покажет все JS-ошибки и MCP-обмен.
3. Bridge errors всегда в формате `outer: <message>`. Если видишь это в status-row — скопируй текст.

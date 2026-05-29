# AE-AI-Agent — техническое описание плагина (v1.1.2)

Документ для разработчика. Описывает архитектуру, устройство, поведение и важные технические детали плагина. Цель — единый источник правды, чтобы при будущих изменениях не сломать что-то незаметно.

Версии:
- Bridge ExtendScript: `aeagent_bridge_v32` (pre-commit hook бампает автоматически)
- Settings storage: `ae_settings_v1`
- Chat storage: `ae_chats_v1`

---

## §1. Что это

**AE-AI-Agent** — CEP-плагин для Adobe After Effects 2026 (Windows). Внутри AE появляется панель с чатом. Юзер пишет промпт на естественном языке, плагин общается с моделью **Claude** через локально установленный CLI-клиент Anthropic'а (`claude` в PATH), модель в свою очередь дёргает MCP-инструменты, которые исполняют действия внутри AE через ExtendScript-bridge.

**Целевой пользователь** — моушн-дизайнер, не программист. Промпты в стиле «сделай этот слой как тот», «перенеси анимацию», «создай фон», без необходимости знать ExtendScript или AE-property-paths.

**Главная отличительная черта v1.0.1** — авторизация **через OAuth Pro/Max-подписки Anthropic'а**, без API-ключа. Юзер уже вошёл в Claude CLI один раз — плагин использует его сессию.

**Что умеет на v1.0.1:**
- Создавать слои (solid, text, shape, null, adjustment, camera, light) и новые композиции (precompose из выделенных пока не реализован).
- Управлять transform, blend mode, parent-связями, видимостью, 3D, motion blur, track matte.
- Ставить keyframes и easing (включая custom speed/influence), менять интерполяцию.
- Применять и настраивать любые эффекты (~700+ из AE), включая 3rd-party.
- Работать с expressions (raw + shortcut'ы для wiggle, loop, expression controls).
- Создавать и анимировать маски (vertices/tangents/path keyframes).
- Создавать text animators с keyframes на selector offset (letter-by-letter reveals).
- Управлять Time Remap, time stretch, маркерами.
- Read-only исследование проекта: список комп, дамп property tree, детальный snapshot слоя с opt-in флагами (`transform`, `effects`, `masks`, `text`, `timeRemap`, `audio`, `keyframes`, `expressions`).
- Escape hatch — `ae_eval_jsx` для произвольного ExtendScript когда нет подходящего bounded-tool.

---

## §2. Структура проекта

```
c:\Users\<user>\Desktop\AE-AI-Agent\
├── PLUGIN_OVERVIEW.md          ← этот файл
├── BACKLOG.md                   ← план будущих фич (пре-релизные задачи)
├── docs/                        ← дополнительная документация
├── scripts/                     ← install-dev.ps1, probe-claude.ps1, uninstall-dev.ps1
└── com.aeagent.panel/           ← собственно CEP-extension
    ├── CSXS/manifest.xml        ← CEP-манифест: ID, версии, panel-параметры
    ├── package.json             ← deps (MCP SDK / zod), version 0.1.0 (independent от plugin-version)
    ├── package-lock.json        ← npm lockfile
    ├── node_modules/            ← MCP SDK, zod (gitignored)
    ├── icons/                   ← иконки плагина для AE
    ├── scripts/smoke-mcp.js     ← smoke-тест MCP-сервера
    ├── mcp_bridge.js            ← stdio↔HTTP JSON-RPC прокси (~85 строк, без deps); CLI спавнит как stdio-клиент к локальному MCP-серверу. Зачем — §7.7/§9.
    ├── .debug                   ← debug-флаг для CEP
    ├── host/
    │   ├── bridge.jsx           ← ExtendScript bridge (~3165 строк, ВСЕ AE-операции)
    │   └── jsx_includes/        ← вспомогательные JSX-фрагменты при необходимости
    └── client/
        ├── index.html           ← UI shell, подключает скрипты в нужном порядке
        ├── lib/CSInterface.js   ← Adobe CEP-библиотека (включена в репо)
        ├── css/
        │   ├── tokens.css       ← дизайн-токены (цвета, отступы, шрифты)
        │   ├── panel.css        ← общие стили компонентов
        │   └── ask_block.css    ← стили ask-блока (single/multi/rank, табы, drag)
        └── js/
            ├── config.js        ← пути к Claude binary (PROBE_PATHS, BUNDLED_CLAUDE, BIN_DIR), MIN_CLAUDE_VERSION, install-PS1 URL
            ├── settings.js      ← централизованный AEAgentSettings store над localStorage['ae_settings_v1'] (get/set/setMany/migrate)
            ├── cs.js            ← CSInterface helper (evalScript wrapper, JSON parse + ok-validation)
            ├── bootstrap.js     ← probe Claude binary + auto-download через `irm | iex` если не найден
            ├── auth.js          ← OAuth-логин из панели, watcher на credentials.json, status detection
            ├── cli.js           ← запуск `claude` процесса, парсинг JSONL stream, system prompt (модульные блоки + template-substitution)
            ├── tools_catalog.js ← single source of truth для всех MCP-tools, глобалы AEAgentTools и AEAgentToolsByName
            ├── mcp_server.js    ← локальный HTTP MCP-сервер (stateless, server-per-request), loopback-only
            ├── tool_labels.js   ← резолвер RU-фраз для tool-chip / status-tail из каталога
            ├── chat_store.js    ← персистенс чатов в localStorage (`ae_chats_v1`), Store.subscribe + cleanupActiveOnBoot API
            ├── ask_bus.js       ← async pending-bus для ae_ask_user (Promise + listeners; см. §7.7)
            ├── ask_block.js     ← рендерер ask-блока (single/multi/rank + табы, FLIP drag-anim)
            ├── sidebar.js       ← drawer: блок аккаунта + блок чатов (со своим scroll'ом и fade'ом)
            ├── composer.js      ← contenteditable input + send, model picker, effort slider, thinking toggle
            ├── waiting_player.js← Lottie-плеер для статус-индикатора (state machine, см. §7.5)
            ├── typewriter.js    ← per-text-step char-by-char reveal с паузами (см. §7)
            ├── markdown.js      ← marked + DOMPurify обёртка для рендера ответов агента (см. §7.6)
            ├── chat.js          ← основная логика чата, asst-block timeline-рендер, send pipeline, multi-chat invariant (§7.7)
            └── main.js          ← wire-up: cep_node-чек, bootstrap, sidebar, composer, chat
```

Реальный порядок подключения скриптов в `index.html` (важен для зависимостей): `lib/CSInterface.js → lib/lottie.min.js → lib/marked.min.js → lib/purify.min.js → js/markdown.js → config.js → settings.js → cs.js → bootstrap.js → auth.js → cli.js → tools_catalog.js → mcp_server.js → tool_labels.js → chat_store.js → ask_bus.js → ask_block.js → sidebar.js → composer.js → waiting_player.js → chat.js → main.js`. Замечания: `config.js` ПЕРЕД `cs.js` (cs.js использует константы); `settings.js` ПЕРЕД `composer.js` (composer читает/пишет настройки через AEAgentSettings); `tools_catalog.js` ПЕРЕД `mcp_server.js` (иначе при регистрации каталог ещё не определён); `marked` + `purify` ПЕРЕД `markdown.js`; `ask_bus.js`+`ask_block.js` ПЕРЕД `chat.js` (chat.js подписывается на bus и вызывает renderer).

---

## §3. Bootstrap-флоу

При первой загрузке панели (открытие через AE menu Window → Extensions → AE-AI-Agent) выполняется последовательность из 7 шагов. Состояние UI переключается между несколькими `#state-*` div'ами в `index.html` — `state-probing`, `state-downloading`, `state-bootfailed`, `state-authchecking`, `state-loggedout`, `state-loggingin`, `state-loginfailed`, `state-chat`. Никакого единого `#state-error` нет.

1. **`main.js:181-186` проверяет `cep_node`.** Если undefined — fatal `state-bootfailed` (CEP-runtime не дал Node.js окружения, что-то поломано в Adobe или в `manifest.xml`).

2. **`Sidebar.init()`** — sidebar инициализируется ДО bootstrap'а (чтобы UI был готов на момент когда придут данные авторизации).

3. **Bootstrap probe** (`bootstrap.js`). Ищет Claude binary через `execFileSync(p, ['--version'])` по списку `Config.PROBE_PATHS`:
   - `BUNDLED_CLAUDE` (`PLUGIN_DATA_DIR/bin/claude.exe` — первый кандидат, проверяется через `fs.existsSync`)
   - `where claude` (PATH-резолв)
   - `~\.local\bin\claude.exe`
   - `%APPDATA%\npm\claude.cmd`
   
   Также проверяется `MIN_CLAUDE_VERSION = '2.0.0'` через regex по выводу.

4. **Auto-download** если бинарь не найден или старее минимума. UI переключается в `state-downloading`, в фоне через PowerShell-spawn запускается `irm https://claude.ai/install.ps1 | iex` с live-логом stdout. После завершения — re-probe. При неудаче — `state-bootfailed` с retry-кнопкой и подсказкой ручной установки.

5. **Auth-detect** (`Auth.detectAuth` → spawn `claude auth status --json`). Ответ — `{loggedIn, email, subscriptionType, orgId, orgName, authMethod}`. Если `loggedIn === false` — UI в `state-loggedout` с кнопкой «Войти». См. §4.

6. **`Mcp.start()` — последовательно после auth-success** (НЕ параллельно с bootstrap). Поднимает локальный HTTP-сервер на динамическом порту (`mcp_server.js`). Если падает — `doInitChat(null)` всё равно зовётся, чат запускается **без AE-tools** (graceful fallback — юзер может разговаривать с моделью, но Claude не сможет управлять AE).

7. **`Chat.init()`** через `enterChat() → doInitChat(mcpInfo)` в `main.js:69-103`. UI переключается в `state-chat`.

---

## §4. Авторизация

Плагин **не использует Anthropic API-ключ**. Авторизация — через OAuth Claude.ai Pro/Max-подписки.

**Логин из самой панели** (юзеру НЕ нужно идти в терминал):
- В `state-loggedout` есть кнопка «Войти». Клик → `Auth.triggerLogin()` → spawn `claude auth login --claudeai` с скрытой консолью.
- Параллельно запускаются **два независимых механизма** обнаружения завершения логина:
  1. **`fs.watch`** на **директории** `~/.claude/` (не на самом файле — у Windows fs.watch на конкретный файл нестабилен) с фильтром `filename.indexOf('credentials') !== -1`.
  2. **`setInterval(recheck, 2000)`** — поллер каждые 2 секунды как страховка если watcher пропустит событие.
- Общий таймаут — 180 секунд.
- При early-exit silent-процесса (в течение 3 секунд после spawn — `setTimeout(earlyExitTimer, 3000)`) или error-event'е — fallback на видимое console-окно (`claude auth login --claudeai` без скрытой консоли) для ручного завершения OAuth.
- Когда credentials.json появляется — UI переходит в `state-chat`, поднимается MCP, инициализируется чат.

**Detect статуса** через `claude auth status --json` (`Auth.detectAuth`). Враппер возвращает:
```js
{ state: 'LOGGED_IN' | 'LOGGED_OUT', email: string, subscriptionType: string, orgId: string, orgName: string, authMethod: string }
```
Поле `state` — строковый дискриминатор (НЕ boolean). Сырой ответ `claude auth status --json` имеет поле `loggedIn: bool`, но враппер транслирует его в `state` для удобства switch-case.

**Logout** — кнопка «Выйти» в sidebar account-card:
1. Если активен CLI-turn (`Cli.isBusy()`) — сразу обрывается через `Cli.abort()`.
2. Запускается `claude auth logout` (subcommand, НЕ `claude /logout`).
3. Если subcommand упал — fallback: rename `~/.claude/.credentials.json → .bak.<timestamp>`.
4. UI переключается в `state-loggedout`.

**Точное расположение creds** — `Config.CREDS_FILE = ~/.claude/.credentials.json` (с точкой в начале имени файла).

**Если CLI не установлен** — bootstrap сам **скачивает** через `irm https://claude.ai/install.ps1 | iex` (см. §3 шаг 4). Юзеру не нужно делать ничего вручную.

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
- `user` — текст юзера. `{role:'user', id, text, attachments?}`. `id` — уникальный per-message (используется как папка под `attachments/<chatId>/<msgId>/` на диске). `attachments?` — массив `{name, type, size, kind:'image'|'text'|'pdf', path, thumb?}` если юзер приложил файлы.
- `turn` — ответ Claude целиком (текст + tool calls, в хронологическом порядке). `{role:'turn', events:[...]}`. Каждый event имеет `kind: 'text' | 'tool'` (детали см. §7). Persist'ится сразу при старте turn-а (в `_continueSend`), даже до первого event'а — это позволяет восстанавливать live-состояние при переключении в processing-чат и обратно. Пустой turn удаляется в `onResult` через `Store.removeLastTurn`. **`'asst'`-роль больше не используется** — legacy чаты мигрируются на лету при `load()` (см. §7 «Миграция со старого формата»).
- `ask` — pending-вопрос от Claude (`ae_ask_user`). `{role:'ask', askId, questions:[{type, question, options}], answer}`. `answer` остаётся `null` пока юзер не ответил/не закрыл. Сохраняется в чате, который реально обрабатывается CLI (см. §7.7). В history не реплеется — `rerenderFromStore` пропускает.
- `interrupt` — короткая курсивная плашка «Процесс прерван» под turn'ом, появляется когда юзер нажал stop. `{role:'interrupt'}`.
- `status` — legacy single-event row из ранних версий, поддерживается на read-only в `rerenderFromStore`. Содержит поля `{label, state, errorDetails}`.

**Подписка на изменения** — `chat_store.js` экспортирует `Store.subscribe(callback)` API. Sidebar использует это чтобы перерисовываться когда чаты создаются/удаляются/обновляются.

### Multimodal attachments (картинки / текст / PDF в чате)

Юзер кладёт файлы в композер (кнопка `+` либо drag-and-drop на область композера). Поддерживаемые форматы — `image/*`, `text/*`, `application/json`, `application/pdf`. Drag неподдерживаемых форматов показывает курсор «стоп» (`dropEffect=none`), file picker фильтрует через `accept`.

**Поток данных при отправке:**
1. `composer.js` собирает `state.attachments` (HTML5 `File` объекты + сгенерированные thumbnails для картинок).
2. На send `chat.js` сначала вызывает `AEAgentAttachments.persist(chatId, msgId, attachments)` — копирует файлы на диск в `<PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/<filename>`. Получает обратно метаданные `{name, type, size, kind, path, thumb}` и кладёт их в `userMsg.attachments` в `chat_store` (localStorage).
3. Параллельно `cli.js` строит Anthropic content-блоки через `AEAgentAttachments.buildContentBlocks(text, attachments)`:
   - `image/*` → `{type:'image', source:{type:'base64', media_type, data}}`
   - `application/pdf` → `{type:'document', source:{type:'base64', media_type:'application/pdf', data}}`
   - `text/*` + `application/json` → `{type:'text', text:'--- File: <name> ---\n<content>\n--- end of file ---'}`
4. **Гибридный send-режим**: если есть attachments — CLI спавнится с `--input-format stream-json`, и user-сообщение пишется в stdin в виде одной строки NDJSON `{type:'user', message:{role:'user', content:[...blocks, {type:'text', text:<userText>}]}}`. Если attachments пустой — старый быстрый путь с `-p <text>` сохраняется.

**Рендеринг в истории чата:**
- Картинки → inline `<img>` тайл с превью.
- Текст / PDF → chip с иконкой + именем файла.
- Двойной клик: картинка → in-panel lightbox с full-resolution `file:///<path>`; текст → in-panel modal с моноширинным контентом из `readTextFile`; PDF → `start "" <path>` (открывается в дефолтном системном вьюере).

**Cleanup:** удаление чата (`chat.deleteChat`) или очистка чата (`clearCurrentChat`) → `AEAgentAttachments.cleanupChat(chatId)` сносит соответствующую папку рекурсивно. Per-message cleanup доступен но пока не вызывается — индивидуальные user-сообщения через UI не удаляются.

Модуль: [`attachments_store.js`](com.aeagent.panel/client/js/attachments_store.js).

### Multi-turn (память Claude между сообщениями в одном чате)
Каждый чат хранит `sessionId`. Когда юзер пишет следующее сообщение в существующем чате, `cli.js` запускает `claude` с флагом `--resume <sessionId>`. Claude подгружает свой полный контекст разговора (буквально весь backlog turn'ов) и продолжает с того места.

`sessionId` извлекается из stream'а Claude'а:
- Из первого `system`-event: `system.session_id`.
- Из финального `result`-event: `result.session_id`.

Сохраняется через `Store.setSessionId(chatId, sid)` сразу после получения.

### Поведение при открытии панели и удалении чата
- **При открытии панели** — `chat_store.js` сначала вызывает `cleanupActiveOnBoot()`: пробегается по всем сохранённым чатам, помечает любые `state: 'active'` события как `cancelled` + добавляет synthetic `_user_cancel` event с лейблом «Процесс прерван». Любой `ask`-message без `answer` → `answer: '[прервано закрытием плагина]'`. Это покрывает кейс, когда плагин/AE закрыли пока CLI работал — orphan'ы не висят как «живые».
- После cleanup — всегда создаётся новый чат через `Store.createChat()`. Старые чаты остаются в sidebar и доступны кликом.
- **При удалении активного чата** — также создаётся новый через `Store.createChat()`. Не падаем на соседний.

Это исключает «по привычке начал писать в старый чат». Логика в `chat.js` (init и `deleteChat`).

### Empty-chat hiding
Чат без сообщений в sidebar **не показывается**. Логика в `sidebar.js` (фильтрует `chats.filter(c => c.messages.length > 0)` при рендере списка). В storage он остаётся (это нормально).

### Очистка чата (веник)
Через `.composer-bar` `+` popover → «Очистить чат». Вызывает `Store.clearMessages(id)`:
- `messages = []`
- `sessionId = null` (теряем контекст у Claude)
- `title = 'Новый чат'`
- `titleFromUser = false`

### Стабильное расположение Claude-сессий
`cli.js` спавнит `claude` с явным `cwd: Config.PLUGIN_DATA_DIR` (`%LOCALAPPDATA%\AE-AI-Agent\`) — Claude CLI скоупит свои `.jsonl`-файлы сессий по cwd, и без пиннинга AE-процесс мог наследовать разные cwd (Support Files при запуске через ярлык, проект-папка при двойном клике по `.aep`), из-за чего сессии расползались по нескольким `~/.claude/projects/<encoded-cwd>/` папкам и `--resume` ловил «No conversation found». Перед спавном — `fs.mkdirSync(PLUGIN_DATA_DIR, {recursive: true})` для свежей установки.

---

## §5.5. @-mention picker

Когда юзер пишет `@` в композере — открывается выпадашка с иерархией проекта. После выбора в композер вставляется **chip** (фиолетовый pill-тэг) с readable-label-ом + скрытым structured reference, который на отправке разворачивается в полный адрес для Claude.

### Архитектура файлов
- `mention_picker.js` — UI picker'а + дерево comps/layers с lazy логикой.
- `composer.js` — `@`-trigger detection, вставка chip'а, walkText для display/structured режимов.
- `bridge.jsx` — `AEAgent.getMentionTree` один-разовый bulk-fetch при открытии picker'а.

### Структура picker'а
- **Глубина:** только **composition → layers**. Никаких Transform/Effects/Masks/properties — picker умышленно остановлен на уровне слоя, чтобы UX был простым (см. §17).
- **Прекомп-слои** раскрываются стрелочкой и показывают свои inner-слои (рекурсивно, в той же иерархии). Никакого дополнительного фетча — все CompItem'ы лежат в `getMentionTree`'е результате.

### Lazy-loading
- На `@` — один вызов `getMentionTree` (имена + id всех comps и top-level слоёв, никаких properties). Несколько килобайт независимо от размера проекта.
- При раскрытии прекомп-слоя — данные уже в `state.tree`, никакого дополнительного roundtrip'а.

### Фильтрация
- **Без `\` (single-segment)** — deep search по всему дереву: рекурсивно проходит ВСЕ комп-слои и precomp-источники, показывает совпадающие слои с авто-раскрытой цепочкой родителей. Через legacy `buildRows` с forceShow-propagation.
- **С `\` (path-aware)** — depth-by-depth: `segments[N-1]` фильтрует уровень N. Например `@MainComp\Layer1` ищет comp по первому сегменту, потом слой внутри. Через `buildRowsPathAware`.

### Атомарные chip'ы
Каждый chip-span помечен `contentEditable="false"`. Это значит:
- Каретку **физически нельзя поставить внутрь** chip'а.
- Mouse-select chip — селекция охватывает chip целиком как атом.
- Backspace справа от chip'а / Delete слева — сносит chip за один шаг.
- Никаких пустых `<span>` в DOM, никаких «фиолетовых хвостов» при редактировании рядом.

Trade-off: chip нередактируемый изнутри. Чтобы заменить — удалить целиком, вызвать `@` заново.

После chip'а вставляется текстовый node `' '` — это якорь для каретки и место под `\<word>`-drill-down фильтра (см. `detectAfterChipMention` в composer.js).

### Структура refData в chip'е
В `data-mref` лежит JSON одного из двух типов:
- `t: 'comp'` — `{compId, compIndex, compName}`
- `t: 'layer'` — `{compId, compIndex, compName, layerId, layerIndex, layerName, layerKind, isPrecomp, sourceCompId, sourceCompIndex, sourceCompName}`

Поля `compId` и `layerId` — стабильные item-IDs AE (для скриптов через `app.project.itemByID(<id>)`). Поля `compIndex` и `layerIndex` — 1-based itemIndex / layerIndex (для ae_* tool calls). `sourceCompIndex` + `sourceCompId` — позволяют адресовать **исходную композицию precomp-слоя** без `ae_list_compositions`.

### Отправка Claude'у
- `Composer.getDisplayText()` — chip как `@Comp\Layer` (для пузыря в чат-истории).
- `Composer.getStructuredText()` — chip развёрнут в `expandChipRef`-строку с полным адресом (`«MainComp» (compIndex: 3, compId: 17)` и т.д.).

### Условный блок в системном промпте
В `cli.js` `buildMentionsRule(hasMentions)` отдаёт пронумерованное правило в `tool_selection`-блоке системного промпта **только если в текущем сообщении есть chip'ы** (`Composer.hasMentions()` проверяет наличие `.mention-chip` в DOM). Когда нет chip'ов — Claude вообще не знает про их существование, промпт чище.

---

## §6. UI и дизайн

### Структура DOM
```
.app
├── .topbar
│   ├── ☰ menu
│   ├── .logo-lock        логотип + название «AE-AI-Agent»
│   ├── .ver              бейдж версии «v1.1.1»
│   └── newChatBtn        + (правый край)
├── .body
│   ├── #state-probing       boot: probe Claude binary
│   ├── #state-downloading   boot: auto-download CLI с live-логом PS-вывода
│   ├── #state-bootfailed    boot fail с retry + manual install hint
│   ├── #state-authchecking  detecting auth status
│   ├── #state-loggedout     login button
│   ├── #state-loggingin     ожидание OAuth (silent или console fallback)
│   ├── #state-loginfailed   login fail с retry
│   └── #state-chat
│       ├── .messages           список сообщений (очищается на rerender)
│       ├── #askArea            pinned-зона над композером для chat-scoped UI (ask-blocks; см. §7.7)
│       ├── .composer
│       │   ├── .composer-input-row     #chatInput (contenteditable div) + sendBtn + #composerPlaceholder
│       │   └── .composer-bar           + popover слева, model-pill справа
│       └── #chatLockOverlay    блокировка чата когда CLI работает в другом (см. §7.7)
└── <details id="diagWrap" hidden>      скрытый <pre id="diag"> с диагностическим логом

# Вне .app
#drawerSidebar.drawer-sidebar    overlay drawer, всегда поверх (не inline)
#drawerBackdrop.drawer-backdrop  затемняющий фон под drawer'ом
#modalBackdrop + #modal          для модалок (диагностика, потенциально другие)
```

### Дизайн-токены
`client/css/tokens.css`. Тема `theme-purple` установлена на `<body>` через CSS-класс. Будущая поддержка светлой темы — через смену класса.

Ключевые токены:
- **Фон/поверхности:** `--bg`, `--surface-1`, `--surface-2`, `--surface-3`, `--surface-4` (иерархия от самого низкого слоя к самому верхнему).
- **Текст:** `--text-primary`, `--text-secondary`, `--text-muted`, `--text-disabled`.
- **Акценты:** `--accent` (default = `var(--accent-orange)`), переключение в фиолетовый через класс `.theme-purple` на body. Также есть `--accent-teal` и `--accent-orange` напрямую.
- `--error: #D9544E` — мягкий красный для ошибок.

### Топ-бар
- ☰ — открывает sidebar drawer.
- `+` справа — создаёт новый чат (тот же `Store.createChat()`).

### Sidebar (drawer)
Открывается оверлеем. Архитектура — drawer как контейнер, внутри независимые блоки. Структура (по секциям в `sidebar.js`):
- **Drawer-head** — лейбл «Меню» + кнопка-крестик закрытия.
- **Блок «Аккаунт»** (`.sb-section` с `account-card`) — отдельный блок сверху, фиксирован. Содержит:
  - При залогиненном юзере: аватарка с инициалом + «Вошли как» + email + кнопка «Выйти».
  - При вылогиненном юзере: одна CTA-кнопка «Войти через Claude» (`account-card--out` вариант). Клик закрывает drawer и запускает `state.onLogin` → `startLogin` из `main.js`.
- **Блок «Чаты»** (`.chats-block`) — отдельный блок с жёсткой rectangular зоной. Внутри:
  - **Заголовок** — `Чаты` + `+` для нового чата (фиксирован сверху блока).
  - **Скроллируемый список** (`.chat-scroll`) — `overflow-y: auto`, скроллится только этот элемент (не весь drawer).
    - Каждый ряд: title, кнопка-меню (3 точки) — видна только при ховере на ряд или когда у ряда открыт popover.
    - Клик по ряду → активирует чат.
    - Клик по меню → popover с **Переименовать** (inline-input на месте title'а) / **Удалить** (red danger, confirm).
    - Popover **flip'ается вверх** если в drawer'е снизу не хватает места под popup'ом; **репозиционируется** при скролле через capture-phase scroll listener на `window`.
    - Только чаты с `messages.length > 0` показываются.

Layout drawer-body — CSS grid (`grid-template-rows: auto minmax(0, 1fr)`) — account-блок auto, chats-блок 1fr. minmax(0, 1fr) критичен, иначе chats-блок раздуется под высоту всего списка и список не получит overflow.

**Жёсткая граница chats-блока — 90px от низа сайдбара.** Реализовано через `padding-bottom: 90px` на drawer-body. Под блоком — пустое пространство для будущих блоков (saved scripts, etc.).

**Визуальное завершение списка:**
- **Mask-image fade** на `.chat-scroll` — последние ~28px чатов плавно становятся прозрачными (CSS `mask-image: linear-gradient(black ..., transparent 100%)`). Маска на scroll-контейнере, поэтому fade всегда в одном месте независимо от scroll-позиции.
- **Click-blocker** (`.chats-block::after`) — невидимый прямоугольник 28px на нижней границе chats-блока. Перехватывает pointer-events, чтобы полупрозрачные чаты в fade-зоне не были кликабельными/hoverable.
- **Полная-ширины линия-разделитель** (`drawer-sidebar::before`) — `bottom: 85px` от низа сайдбара. Привязана к sidebar'у (не chats-блоку), поэтому растягивается на всю ширину независимо от padding'а drawer-body.

Прежние **провайдер-табы** (Anthropic/Gemini/OpenAI/Ollama) и секция **Сохранённые скрипты** удалены — после Stage 7 решили что multi-provider в этой ветке плагина не реализуется, а saved scripts отложены до отдельного этапа.

Sidebar подписывается на изменения chat-стора через `Store.subscribe(callback)` API (chat_store.js).

**Тонкость:** `appendTextToLastTurn` (для дельт текста ассистента) намеренно НЕ вызывает `notify()` — иначе sidebar бы перерисовывался на каждой токен-дельте, что дорого. Поэтому подписчики получают апдейт только когда turn завершён (или заголовок чата меняется), не на streaming.

### Composer
- **`#chatInput`** — `<div contenteditable="true">` в `.composer-input-row` (multi-line, авто-rost от min-height 38px до max-height 120px ≈ 5-6 строк, дальше внутренний скролл). Не `<textarea>` потому что в поле живут inline chip-теги от `@`-mention picker'а (см. §5.5) — HTML-элементы посреди строки в textarea невозможны.
  - Чтение значения — через `.innerText` (Chromium вставляет `<br>` на Shift+Enter, `textContent` их теряет, `innerText` нормально конвертирует обратно в `\n`).
  - Paste-handler через `execCommand('insertText')` — режет rich-HTML из буфера до plain text, чтобы вставка из браузера не тащила шрифты/цвета/span'ы.
  - Disable во время стриминга — через `el.contentEditable = 'false'` (атрибут `disabled` для div'ов не работает).
- **`#composerPlaceholder`** — кастомный div поверх `#chatInput` (показывается/прячется в зависимости от `inputText().length`).
- **Send-кнопка** справа в `.composer-input-row`: квадрат с rounded corners. Серая когда поле пусто, акцентная (фиолетовая) когда есть текст. **Превращается в красную stop-кнопку** во время отправки.
- **Streaming-визуалы** (когда turn идёт):
  - Класс `.composer.is-streaming` ставится в `setSending(true)`.
  - **Halo** — вращающийся фиолетовый conic-gradient на 1px-рамке композера через background-clip padding-box/border-box trick + box-shadow-пульсация. См. `@property --aeagent-glow-angle` в panel.css.
  - **Dim + блокировка** — полупрозрачный overlay через `.composer.is-streaming::before` (`position: absolute; inset: 0`) поверх всего содержимого: тускнит И **ловит клики** (`pointer-events: auto`, `cursor: not-allowed`), так что во время запроса контролы реально неактивны. Stop-кнопка остаётся живой (`z-index: 3` над overlay'ем, и она вне `.composer-bar`). Дополнительно `.composer-bar` на время хода получает атрибут `inert` (глушит и клавиатуру Tab+Enter; no-op на Chromium <102, где клики всё равно перекрыты overlay'ем). Будущие кнопки внутри композера получают это бесплатно.
- **`.composer-bar`** (НЕ «bottom-bar» как класс):
  - Слева `[+]` (прикрепить файл) и `[/]` — кнопка popover-меню (`plus-popover` класс). Пункты меню сверху вниз: «Очистить чат» (веник, **красная** — деструктив), «Диагностика» (EKG-иконка), «Контекст» (показывает накопленные токены текущего чата с разбивкой cache_read / cache_create / input / output / turns / cache hit ratio в модалке — данные из `usage` блока `result` event'а stream-json, хранятся на `chat.usage`), «Упомянуть слой» (глиф `@`) — печатает `@` в поле и открывает пикер тегов (`insertMentionTrigger` → `execCommand('insertText')`, ведёт себя ровно как ручной ввод). Между «Диагностика» и «Контекст» разделителя нет.
  - Справа model-pill (текстом «Sonnet 4.6», цветовая точка с пульсацией idle/streaming, цвет соответствует **уровню Усилия** через `data-level` атрибут — НЕ модели). Клик → popover с выбором модели + toggle «Мышление» + слайдер Усилия.

### Model picker (composer popover)
Popover содержит **три секции**:

1. **Выбор модели** (три кнопки):
   - **Opus 4.7** (id `claude-opus-4-7`) — gold + glow (брендовый «топ»).
   - **Sonnet 4.6** (id `claude-sonnet-4-6`) — steel-blue.
   - **Haiku 4.5** (id `claude-haiku-4-5-20251001`) — dusty rose / soft coral.
   
   Иконки моделей — 12px sparkle Q-curve (общая семантика моделей Anthropic).

2. **Toggle «Мышление»** — вкл/выкл extended thinking. При выкл слайдер Усилия становится `disabled` (opacity 0.4, pointer-events none).

3. **Слайдер «Усилие»** — уровни зависят от модели:
   - **Opus**: `low / medium / high / xhigh / max` — 5 уровней. Уровень `max` отображается с glow-эффектом (брендовый топ).
   - **Sonnet**: `low / medium / high / max` — 4 уровня (без xhigh).
   - **Haiku**: те же 4 уровня **но disabled** (`levelsActive: false` — слайдер серый, без подсветки активного уровня). Цветная точка в pill зафиксирована на `medium` (отражает реальный уровень модели, а не последний выбранный на Opus/Sonnet).

При hover на каждом уровне в slider'е — tooltip с цветной точкой и названием уровня.

### Settings persistence
Все настройки живут в `localStorage['ae_settings_v1']` и читаются/пишутся через **`AEAgentSettings`** (`client/js/settings.js`) — централизованный модуль с API:
- `Settings.get(key, fallback)` — read одного поля.
- `Settings.set(key, value)` — read-modify-write одного поля.
- `Settings.setMany({key1:..., key2:...})` — read-modify-write нескольких полей одной операцией.
- `Settings.migrate(mapper)` — для shape-миграций когда схема меняется.

Read-modify-write — критично: модуль никогда не перезаписывает целый объект, только меняет указанные поля. Это значит что добавления будущих этапов (`vision: {...}` в этапе 8, `mode` в 12a) не затрутся при сохранении настроек композера.

Текущие поля в `ae_settings_v1`:
```js
{
  modelId:         'claude-sonnet-4-6',
  thinkingEnabled: false,
  modelStates:     { 'claude-opus-4-7': 'high', 'claude-sonnet-4-6': 'medium' }
}
```

**Toggle «Мышление» (on/off) — глобальный**, одно поле `thinkingEnabled` для всех моделей.

**Уровень мышления (effort) — per-модель.** Карта `modelStates: { modelId: levelString }` хранит последний выбранный уровень для каждой модели. При переключении модели — её уровень читается из карты (fallback `medium` если впервые). При смене уровня в слайдере — пишется в карту под текущей моделью.

Дефолты при первом запуске: Sonnet, thinking off, карта пустая (все модели начинают с `medium`).

При загрузке (`loadPersistedState()`):
- `modelId`, `thinkingEnabled` — читаются напрямую с fallback'ами.
- `modelStates` — читается как карта. Если её нет (миграция со старой single-state схемы) — старое поле `effortLevel` переносится в слот текущей модели; остальные модели стартуют с дефолта при первом касании.
- `applyModelStateToActive()` синхронизирует активные `state.effortLevel/Label` со слотом текущей модели; невалидный уровень → fallback на первый допустимый для этой модели.

### Тултипы
Единый стиль через `.tt-wrap` + `.tt`. Варианты позиционирования: `tt-left`, `tt-right`, `tt-bottom`, `tt-bottom-right`.
- Фон `rgba(45,45,45,0.9)` (10% прозрачности).
- Скругление 8px.
- Без обводки.

### Диагностика
По умолчанию скрыта (`<details id="diagWrap" hidden>`). Открывается через `+` → Диагностика → центральная модалка (`#modalBackdrop` + `#modal`, рендерятся вне `.app`). Внутри показывается `textContent` из скрытого `<pre id="diag">`, который заполняется через `diag()` в `main.js`. Содержит: host info, `node:`, `plugin-data:`, `creds-file:`, `bootstrap` (версия CLI + путь), `mcp ready` (порт), boot-логи. **Выбранной модели нет** в diag-выводе (она живёт в settings отдельно).

### Empty state
Когда чат пустой — показывается «Добро пожаловать» + 3 chip-кнопки с примерами промптов («Создай красный солид TEST», «Расскажи что в моём проекте», «Применить wiggle на позицию активного слоя»). Клик по chip → подставляется в `#chatInput`, курсор ставится в конец через Selection API.

---

## §7. Assistant block — timeline-рендер ответа агента

Архитектурный стержень UX. Один turn = один `.asst-block` в `#messages`. Внутри блока — `.asst-steps`: вертикальная хронология шагов агента (что он сказал, потом что сделал, потом что сказал ещё, …). Под лентой — `.asst-status-tail` со статусом текущего действия и Lottie-индикатором; снимается после завершения turn'а.

### Структура DOM
```
.asst-block
├── .asst-steps
│   ├── .asst-step.asst-step--text              ← блок текста агента
│   │   ├── .asst-step__marker                  ← точка-маркер слева
│   │   └── .asst-step__content                 ← markdown + typewriter cursor
│   ├── .asst-step.asst-step--tool              ← успешно выполненный tool
│   │   └── .asst-tool-chip
│   │       ├── .asst-tool-chip__icon.ok        ← зелёная галочка ✓
│   │       └── .asst-tool-chip__label          ← done-label из tool_labels
│   ├── …другие шаги в хронологическом порядке…
│   └── .asst-step.asst-step--summary           ← только после finalize
│       └── .asst-tool-chip.summary             ← «Успешно выполнено N действий»
└── .asst-status-tail                            ← только пока turn live
    ├── .asst-status-tail__icon                  ← хост Lottie waiting_player
    └── .asst-status-tail__text                  ← текущий active-label
```

### Хранение в store
`chat_store.js` хранит весь ответ агента в одном сообщении `role: 'turn'` со смешанным массивом `events`. Каждый event имеет `kind: 'text' | 'tool'`:
- `{ kind: 'text', text, error? }` — фрагмент прозы. Расширяется по мере прихода стрима.
- `{ kind: 'tool', toolName, args, state, activeLabel, doneLabel, errorText? }` — вызов инструмента.

Helper'ы:
- `Store.startTurn(chatId, null)` — сразу в `_continueSend` после создания live-блока.
- `Store.appendTextToLastTurn(chatId, delta, opts?)` — для `onText`. Дополняет последний text-event либо создаёт новый, если предыдущий event — tool. `opts.forceNew/error` — для CLI-ошибок (отдельный красный text-event).
- `Store.addEventToLastTurn(chatId, evt)` — для `onToolUse`. Автопроставляет `kind: 'tool'`.
- `Store.updateLastEventInLastTurn(chatId, patch)` — при `onToolResult`. **Скипает trailing text-events** (Claude может писать прозу прямо во время работы tool'а — патч должен лечь на сам tool-event, а не на текст за ним).
- `Store.removeLastTurn(chatId)` — в `onResult` если turn пустой (ничего не пришло).

### Поток рендера (`chat.js`)
- `_continueSend` → `addAssistantBlock()` создаёт DOM-блок, `setStatusTail(block, 'Думаю…', 'thinking')` запускает Lottie.
- `onText(delta)` → store + `appendTextStepDelta(block, delta)`. В DOM последний text-step получает дельту через свой typewriter (`activeTypewriter.push(delta)`). Если последний step — tool, открывается новый text-step с новым streamer'ом.
- `onToolUse(tool)` → store + `addPendingToolStep(block, ev)`. Chip создаётся **скрытым** (`.pending` → `display: none`), параллельно `setStatusTailText` показывает active-label под лентой. Также закрывается `activeTypewriter` (`done()` → курсор уйдёт когда очередь догонит).
- `onToolResult(res)`:
  - success → `revealPendingToolStep(block)` (снимает `.pending` → chip раскрывается в ленте).
  - error → `removePendingToolStep(block)` (удаляет DOM-узел; **failed tools в ленту не попадают** — намеренно, чтобы юзер видел только успешные действия).
- `onResult` → `finalizeBlock(block)`. Удаляет status-tail (отвязывает Lottie), удаляет все done tool-step'ы и приклеивает в конец **один summary chip**: `Успешно выполнено N действий` (русский плюрал через `formatDoneSummary`). Если все tool'ы зафейлились — красный chip «Не удалось выполнить запрос» + кнопка-заглушка «Отправить репорт».
- `stop()` (юзер) → `finalizeBlock(block, { cancelled: true })` — summary меняется на «Запрос остановлен», под блоком появляется курсивная серая строка «Процесс прерван» (`role: 'interrupt'`, persisted).

### Typewriter (`typewriter.js`)
Каждый text-step имеет свой `Typewriter` — буферизированный per-char reveal:
- Скорость ~75 cps (~13 мс на символ).
- После `.` `!` `?` (если за ними whitespace/конец) — пауза 250 мс.
- После `\n\n` (абзац) — пауза 300 мс.
- После `,` `;` `:` — короткая пауза 80 мс.
- Стрим опережает печать → **не догоняем**, печать «дотикивает» уже после конца стрима.
- Курсор `▌` (CSS `@keyframes tw-blink`) рисуется в конце набираемого текста, пропадает когда streamer помечен finished.
- API: `push(delta)`, `done()` (стрим закончен — догнать очередь и убрать курсор), `flush()` (мгновенный показ + finished — для replay завершённых turn'ов), `seed(text)` (мгновенный показ БЕЗ finished — для replay живого turn'а на возврате в обрабатывающий чат).

### Markdown во время typewriter
Markdown ре-рендерится каждый раз когда добавляется символ. DOM может временно «прыгать»: незакрытый `**` мерцает не-жирным, таблица пересобирается при появлении новой строки. Это приемлемая цена за живой эффект — финальный вид всегда корректный. `markdown.js._closeUnclosed()` приклеивает синтетический `\n\`\`\`` если стрим оборвался посреди code-блока, чтобы не залить весь хвост кодом.

### Failed-tool policy
Tools, упавшие с ошибкой, **не отображаются в ленте**. В store они остаются с `state: 'error'` — для диагностики и истории, но в DOM их шага нет. Если Claude ошибся, обдумал и сделал правильно — юзер увидит только финальный успех. Если все попытки tool'ов в turn'е упали и нет ни одной успешной — рисуем красный summary chip с заглушкой кнопки репорта.

### Re-entry в обрабатывающий чат (rebuildLiveBlock)
Когда юзер уходил из чата с активным turn'ом и вернулся, `rerenderFromStore` находит открытый `'turn'` в истории и вызывает `rebuildLiveBlock(events)`. Функция:
- Создаёт новый `.asst-block` (со status-tail и Lottie).
- Воспроизводит все past шаги мгновенно: done-tool'ы как раскрытые chip'ы, прошлые text-event'ы — через `streamer.flush()` (без курсора).
- Для последнего text-event (если стрим всё ещё открыт) — `streamer.seed(text)` (с курсором, готов принимать новые дельты).
- Восстанавливает status-tail на actual active-label или «Думаю…»/«Задаю вопрос…».

### Миграция со старого формата
Чаты, созданные до v1.1.2, лежали в `localStorage['ae_chats_v1']` с отдельными `'asst'`-сообщениями (сплошной текст) и `'turn'`-сообщениями (только tool events). Миграция выполняется один раз при `load()` в `chat_store.js` → `migrateMessages()`:
- К каждому legacy `'turn'`-event'у приписывается `kind: 'tool'`.
- Каждое `'asst'`-сообщение разворачивается в `kind: 'text'`-event и приклеивается к ближайшему предшествующему открытому turn'у (создаётся новый, если такого нет).
- `'asst'`-сообщения удаляются из чата. Хронология сохраняется на уровне последовательности turn'ов, но внутри одного turn'а текст ложится в конец events-массива (а не вперемешку с tools — для legacy это неустранимо без потерянной семантики).

---

## §7.5. Lottie-индикатор ожидания (state machine)

Маркер в активном turn'е не статичен — это Lottie-плеер (`waiting_player.js` + `lib/lottie.min.js`), который проигрывает разные анимации в зависимости от того, что агент сейчас делает.

### Источник анимаций
Один файл `client/assets/plugin_loops.json`. Внутри — несколько именованных сегментов на одном таймлайне (через стандартные Lottie-маркеры в массиве `markers`). Каждое «состояние» представлено тремя сегментами:
- `<state>_enter` — вход из нейтральной позы (статичный кружок) в форму состояния.
- `<state>_loop` — лупающаяся часть. Бесшовный цикл.
- `<state>_exit` — возврат в нейтральную позу.

Все `_exit` всех состояний заканчиваются в одной и той же нейтральной позе, все `_enter` начинаются с неё. Это и обеспечивает плавный переход между любой парой состояний.

### Текущие состояния
- `thinking` — агент думает над запросом или пишет текстовый ответ.
- `working` — выполняется обычный инструмент.
- `recovering` — последний инструмент вернул ошибку, агент анализирует.
- `asking` — Claude вызвал `ae_ask_user` и ждёт ответа от юзера (см. §7.7).
- `vision` — `ae_render_comp_frames` рендерит кадр(ы) комп'ы.

### Кто и когда переключает (`chat.js`)
Триггеры — конкретные события стрима Claude:
- Старт turn'а → `setState('thinking')`.
- `onToolUse` → читает поле `waitingState` записи tool'а в `tools_catalog.js` (если поля нет — `'working'` по дефолту), вызывает `setState(<это значение>)`.
- `onToolResult` с ошибкой → `setState('recovering')`.
- `onToolResult` без ошибки → ничего (loop текущего состояния продолжается).
- `onText` → `setState('thinking')`.
- `finalizeBlock` → `Waiting.detach()` мгновенно. Lottie host-элемент один, при следующем turn'е `addAssistantBlock` сделает `Waiting.attachTo(newTail.icon)` и стартует свежий `_enter`.

### Логика плеера (`waiting_player.js`)
- `currentVisit` — состояние которое играет прямо сейчас.
- `pendingState` — куда перейти на следующей границе сегмента (если запросили смену).
- При `setState(X)` сравнивается **только с `currentVisit`**. Если равно — `pendingState` сбрасывается, loop продолжается. Если не равно — записывается в `pendingState`.
- На границе `_loop` (или `_enter`, если pending уже стоит): если `pendingState` отличается от текущего — играет `_exit`, иначе зацикливает `_loop` ещё раз.
- После `_exit`: если был запрошен новый state — играет его `_enter`, иначе плеер замирает на нейтральном кадре (статичная точка).

Принцип: реакция только на **смену** состояния. 20 working-инструментов подряд — loop крутится без перерыва, никаких exit/enter между ними.

### Как добавить новое состояние
1. Сделать в редакторе анимации три новых сегмента и добавить их к существующим в `plugin_loops.json` (имена `<state>_enter` / `<state>_loop` / `<state>_exit` — обязательно). Все стыки нейтральной позы попиксельно идентичные первому/последнему кадру существующих.
2. В записи нужного tool'а в `tools_catalog.js` указать `waitingState: '<state>'`.

Никаких правок в `chat.js` или `waiting_player.js` не требуется.

### Как заменить существующую анимацию
Прислать новый `plugin_loops.json` с теми же именами маркеров — заменяется один файл, всё продолжает работать.

---

## §7.6. Markdown-рендеринг ответов агента

Текст агента в `.asst-step__content` рендерится как markdown через `Markdown.render(text)` (см. §7 поток рендера + typewriter). Юзерские сообщения, статус-tail, interrupt-строки — plain text без markdown.

### Стек
- **`marked`** (lib/marked.min.js, ~40KB) — GFM-парсер: bold/italic/code/lists/links/headings/tables/strikethrough.
- **`DOMPurify`** (lib/purify.min.js, ~25KB) — sanitize parsed HTML, белый список тегов и атрибутов.
- **`client/js/markdown.js`** — обёртка, экспортирует `Markdown.render(text) → safeHTML`.

### Re-parse на каждом символе typewriter'а
Каждый шаг typewriter'а (см. §7) дёргает `Markdown.render(shown)` и заменяет `innerHTML` своего text-step'а. Re-parse дешёвый, message-volume небольшой. DOM может временно «прыгать» (незакрытый `**` мерцает не-жирным, таблица пересобирается по мере появления строк) — это принятая цена за живой эффект; финальный вид всегда корректный.

### Незакрытые `````-блоки во время стрима
Если модель только начала писать ` ```js ` и пока не закрыла — без preprocessing'а весь дальнейший текст бы рендерился как code. `_closeUnclosed()` подсчитывает чётность fence-маркеров и при необходимости приклеивает синтетический `\n\`\`\`` перед парсом. Когда настоящий closer прилетает — preprocessing его пропускает.

### Sanitize whitelist
DOMPurify пропускает только: `p, br, strong, em, code, pre, a, ul, ol, li, blockquote, h1-h6, table, thead, tbody, tr, td, th, hr, del, span, div`. Атрибуты — `href, class, title`. `<script>`, `<iframe>`, `on*=`, `javascript:`-URI, `style` — режутся (XSS).

### Ссылки через CEP
DOMPurify-hook принудительно ставит на каждую `<a>` атрибуты `target="_blank" rel="noopener noreferrer"`. Click-delegate в `chat.js` (на `els.messages`) перехватывает клики на `a[href]`, `preventDefault()` и зовёт `csInterface.openURLInDefaultBrowser(href)`. Без этого CEP webview либо проигнорирует клик, либо попытается навигироваться внутри панели.

### Таблицы на узкой панели
После DOMPurify post-process `_wrapTables()` оборачивает каждую `<table>` в `<div class="md-table-wrap">` с `overflow-x: auto`. Широкая таблица не разъезжает шаг — внутри обёртки горизонтальный скролл.

### Persistence через перезагрузку
В store сохраняется raw markdown в text-event'ах turn'а. При `rerenderFromStore` для финализированных turn'ов `renderFinalizedBlock(events)` рисует каждый text-event сразу через `Markdown.render(text)` (без typewriter), для активных — `rebuildLiveBlock` использует `streamer.flush()` для прошлых text'ов и `streamer.seed()` для последнего (продолжается стрим).

---

## §7.7. Ask-block + multi-chat invariant

Один CLI работает за раз (singleton `currentChild` в `cli.js`). Юзер при этом может переключаться между чатами. Все «живые» UI-элементы (asst-block со status-tail, composer streaming-state, ask-blocks) обязаны быть видны ТОЛЬКО в чате, который CLI реально обрабатывает (`processingChatId`).

### Lock overlay
`#chatLockOverlay` лежит абсолютно внутри `#state-chat`, `z-index: 50`, полупрозрачный (`rgba(0,0,0,0.55)` + `backdrop-filter: blur(2px)`). Внутри — текст «В другом чате идёт запрос…» + accent-кнопка «Перейти к активному чату». Контролируется `updateLockOverlay()` в `chat.js`: показывается если `sending && processingChatId && active.id !== processingChatId`. Покрывает messages, askArea и composer — кликнуть ничего нельзя кроме CTA. Кнопка зовёт `switchChat(processingChatId)`.

### `markChatScoped(el, chatId)` — общий контракт chat-scoped UI
Любой DOM-элемент, который относится к ОДНОМУ чату и живёт ВНЕ `els.messages` (т.е. не очищается на rerender), должен быть помечен через хелпер:
```js
markChatScoped(askRow, processingChatId);
```
Хелпер ставит `class="chat-scoped"` + `data-chat-id="<id>"` и сразу прячет элемент (`display: none`), если юзер не в этом чате.

`Store.subscribe` handler в `chat.js` при смене активного чата делает один общий проход:
```js
document.querySelectorAll('.chat-scoped[data-chat-id]')
        .forEach(el => el.style.display = (el.dataset.chatId === newId) ? '' : 'none');
```
Любой будущий pinned UI (file-attachment превью, multi-step wizard и т.п.) — один вызов `markChatScoped` и видимость работает автоматически.

`killCli()` (вызывается при удалении/clears processing chat) удаляет все `.chat-scoped[data-chat-id="<killedId>"]` через тот же селектор.

### `ae_ask_user` и ask-block UI
Tool из категории `asking` ([tools_catalog.js](com.aeagent.panel/client/js/tools_catalog.js)). Один tool с `z.discriminatedUnion('type', […])` принимает массив 1-3 вопросов, каждый — `single` / `multi` / `rank`:
- **single** — выбор одного варианта из 2-4 опций. Опции с цифровыми бейджами (1-N), digit-shortcut на клавиатуре. Поддерживает `recommended: true` (★-маркер) и `description`.
- **multi** — выбор нескольких из 2-6. Чекбоксы 18×18 (вместо бейджей), accent fill при выборе. Other-text сосуществует с галочками.
- **rank** — drag-to-reorder список 2-6. Цифры белые слева (динамические — обновляются при перестановке), grip-handle справа (декоративный, не кликабельный — drag по всей строке). FLIP-анимация остальных строк при перестановке. Other-text взаимоисключающий с порядком.

Несколько вопросов в одном вызове рендерятся в табах с pill-индикатором + slide-анимацией контента (направление зависит от стороны переключения, плавный resize высоты).

### Pending-bus (`ask_bus.js`)
MCP-handler `ae_ask_user` вызывает `Bus.emit({questions})` и `await`-ит Promise. UI подписан на Bus, рендерит ask-block через `renderAskBlock(msg, processingChatId)` и резолвит Promise через `Bus.answer(askId, value)` когда юзер ответил/закрыл.

`renderAskBlock` берёт `chatId` явным параметром (не `Store.getActive()`) и помечает row через `markChatScoped`. Это гарантирует что ask «приземлится» именно в processing chat, даже если в момент `Bus.emit` юзер смотрит другой чат.

### CLI callbacks: гейт DOM, store всегда
Все callbacks в `Cli.runTurn` (`onText`, `onToolUse`, `onToolResult`, `onResult`, `onError`) делают **store-операции по closured `chat.id` всегда** (источник правды — store), но **DOM-операции гейтнуты** через `isViewingProcessingChat()`. Если юзер в другом чате — store обновляется молча, при возврате в processing-чат `rerenderFromStore` отстраивает всё с нуля + `rebuildLiveBlock(events)` восстанавливает живой asst-block: timeline шагов воспроизводится мгновенно, последний text-event через `streamer.seed()` принимает новые дельты, status-tail + Lottie возвращаются.

### `Store.cleanupActiveOnBoot` (см. §5)
При загрузке плагина все orphan'ные `state: 'active'` events во всех чатах помечаются `cancelled` + `_user_cancel` event добавляется в конец turn'а; pending asks без `answer` получают `'[прервано закрытием плагина]'`. Это предотвращает зомби-«живые» turn'ы после закрытия плагина/AE.

### Stdio bridge для MCP (`mcp_bridge.js`)
Claude CLI имеет hardcoded ~60 секунд timeout на любой MCP tool через HTTP transport — то есть `ae_ask_user`, который ждёт ответа юзера минутами, по HTTP не работает. Решение: CLI запускает `node mcp_bridge.js --panel-url http://127.0.0.1:<port>/mcp` как stdio-процесс. Bridge — крошечный JSON-RPC ↔ HTTP прокси (~85 строк, без зависимостей). Stdio transport не имеет timeout-а вовсе.

В `mcp_server.js` MCP-config теперь:
```js
{ command: 'node', args: [bridgePath, '--panel-url', panelUrl] }
```
вместо прямого `transport: 'http'` config.

---

## §8. CLI runner (`cli.js`)

Запускает процесс `claude` для каждого user-сообщения. Пайплайн:

1. **Билдит флаги:**
   - `-p <userText>` — promot в командной строке (НЕ через stdin).
   - `--output-format stream-json` — JSONL стрим в stdout.
   - `--include-partial-messages` — content-block-deltas, чтобы можно было показывать текст по мере генерации.
   - `--verbose` — для парсинга всех событий.
   - `--append-system-prompt <SYSTEM_PROMPT>` — наш дополнительный system prompt поверх дефолтного у Claude CLI.
   - `--disallowed-tools <DISALLOWED_BUILTIN_TOOLS>` — **критическая безопасность**: список встроенных Claude-tools которые отрезаются (см. ниже).
   - `--permission-mode bypassPermissions` — Claude действует сразу, не спрашивает разрешений.
   - `--mcp-config <path>` + `--strict-mcp-config` — путь к временному JSON-конфигу MCP-сервера (формат `{type: 'http', url: 'http://127.0.0.1:<port>/mcp'}` под именем `aebridge`). Strict-флаг отключает дефолтные MCP-серверы Claude CLI.
   - `--model <id>` — опционально, выбранная модель (`claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5`).
   - `--effort <level>` — опционально, добавляется только если truthy (`low/medium/high/xhigh/max`).
   - `--resume <sessionId>` — добавляется только если у текущего чата есть sessionId.

2. **DISALLOWED_BUILTIN_TOOLS** (`cli.js:17-24`) — отрезаемые встроенные tools Claude'а: `Bash, BashOutput, KillShell, Read, Write, Edit, NotebookEdit, Glob, Grep, WebSearch, WebFetch, Task, SlashCommand, TodoWrite, ToolSearch`. Без этого Claude мог бы читать произвольные файлы юзера или сёрфить интернет — нам не нужно ни то ни другое.

3. **Парсит JSONL stream** по строкам:
   - **Текст-дельты** идут через `stream_event` с `inner.type === 'content_block_delta'` и `inner.delta.type === 'text_delta'` → callback `onText`. **НЕ через `assistant`-event**.
   - `assistant`-event несёт ТОЛЬКО `tool_use` блоки (→ `onToolUse`) и финал → `onAssistantDone`.
   - `user`-event несёт `tool_result` чанки → `onToolResult`. Также есть top-level fallback для `tool_use`/`tool_result` events (`cli.js:187-202`).
   - `system`-event на старте сессии содержит `session_id` → callback `onSessionId`. `result`-event на финале turn'а тоже эмитит `session_id` через `onSessionId`.
   - `result` → `onResult`.

4. На stderr / нештатном exit → `onError` + `onExit`.

### System prompt
Текст по-русски (юзер русский, моушн-дизайнер). С v1.0.x храним **не как монолитную строку**, а как **именованные блоки** в объекте `SYSTEM_PROMPT_BLOCKS` в `cli.js`. Финальный промпт собирается функцией `renderSystemPrompt()` склейкой блоков через `\n\n` + подстановка template-переменных из `SYSTEM_PROMPT_VARS`.

Блоки сейчас три:
1. **`identification`** — идентификация, целевой пользователь, формат ответа.
2. **`tool_selection`** — РАБОТА С AE + ВЫБОР ИНСТРУМЕНТА (5 пунктов): сначала просмотри весь список `ae_*` tools и выбери самый подходящий bounded; читай descriptions сопоставляя с задачей; батчи в один вызов с массивом; при неоднозначности — `ae_ask_user`; `ae_eval_jsx` как последний ресорт. Когда vision включён, **6-м пунктом** вставляется правило про `ae_render_comp_frames` (через template-переменную `{{vision_rule}}` в конце блока).
3. **`common_rules`** — НЕ читать `.aep` напрямую; НЕ использовать `JSON.stringify/parse` в `ae_eval_jsx`; все изменения в undo-group; RGB 0..1.

Будущие этапы добавляют новые блоки в этот же объект:
- Этап 12a (Режимы) → блок `mode_block` с правилами Plan/Normal/Q&A.

**Template-переменные.** Поддерживается подстановка `{{var}}` по любому ключу из `SYSTEM_PROMPT_VARS`. Сейчас зарегистрирована только `user_language: 'Russian'` — но в текущем русском тексте промпта **не используется** (русское склонение «по-русски» не подменяется через простой `replace`). Переменная активируется в этапе 1c когда промпт переведут на английский (`User speaks {{user_language}}. Always respond in {{user_language}}.`).

**Подсказки про конкретные tools** («звать `ae_get_selection` ПЕРВЫМ при упоминании выделенных», «использовать `ae_dump_property_tree` при неуверенности в путях») живут **НЕ в system prompt'е**, а в `description`-полях соответствующих tools в catalog'е. Например `ae_get_selection` description начинается с «Use this FIRST when the user refers to "this layer"...». Это паттерн tool-level guidance — Claude видит подсказки контекстно когда рассматривает каждый tool.

### Cancellation
`Cli.abort()` живёт в `cli.js`, флаг `userAborted` живёт в `chat.js` (`chat.js:22, 99, 185, 322`). При abort вызывается `child.kill()` (на Windows = SIGTERM-эквивалент). Реальный exit-code зависит от платформы — flag `userAborted` подавляет ложный error в обработчике `onError` через `if (userAborted) return;`.

**Mid-tool отмена:** ExtendScript-сторона **не прерывается** (CSInterface не имеет cancellation API) — `evalScript` промис всё равно завершится. `userAborted=true` просто игнорирует результат когда он придёт.

---

## §9. MCP server (`mcp_server.js`)

Локальный HTTP MCP-server (по протоколу Anthropic Model Context Protocol). Поднимается при старте панели на динамическом порту. **Server name в конфиге — `aebridge`** (НЕ `ae`), endpoint — `/mcp`.

CLI обращается к серверу не напрямую по HTTP, а через **stdio-прокси** [mcp_bridge.js](com.aeagent.panel/mcp_bridge.js) (~85 строк, без зависимостей). Конфиг для CLI:
```js
{ command: 'node', args: [bridgePath, '--panel-url', panelUrl] }
```
Bridge читает JSON-RPC сообщения с stdin, форвардит их POST-ом на `/mcp`, ответ пишет в stdout. Зачем: Claude CLI имеет hardcoded ~60-секундный timeout на любой MCP tool call через HTTP transport — а `ae_ask_user` ждёт ответа юзера минутами. Stdio transport timeout-а не имеет, поэтому ask-tool работает корректно. См. §7.7.

### Stateless архитектура
Свежий `McpServer` + `transport` создаются на **каждый HTTP-запрос** (`mcp_server.js:91-115`) — это требование MCP SDK для stateless-режима. Никаких persistent-сессий между запросами.

### Loopback-only guard
Сервер отвергает запросы не с loopback с HTTP 403. Допустимые: `127.0.0.1`, `::1`, и `::ffff:127.0.0.1` (IPv4-mapped IPv6 — Windows иногда так представляет 127.0.0.1 в Node http server). Защита от случайного попадания на чужие машины при misconfiguration.

### Версия MCP-сервера
Захардкожена как `'0.1.0'` в `mcp_server.js` при создании `new sdk.McpServer({...})`. Не bump'ится синхронно с версией плагина — это намеренно, версия здесь имеет смысл «версия MCP-API нашего bridge'а», не продукт-версия.

### Cleanup
При `beforeunload` (закрытие панели) удаляется временный mcp-config файл (`mcp_server.js:163-167`).

### Регистрация tools
Сервер итерируется по `AEAgentTools` (массив из `tools_catalog.js`) и для каждой записи:
1. **Валидирует** `typeof t.mutation === 'boolean'` — иначе бросает с явной ошибкой `'Tool ' + t.name + ' is missing mutation:bool field'`. Это central single-source-of-truth механизм для undo.
2. Вызывает `t.inputSchema(z)` — `inputSchema` это **функция** `(z) => shape` (lazy-вызов с инжектом zod). Не Zod-схема как `z.object({...})`, а plain object с zod-полями (`{ layerName: z.string().optional(), ... }`).
3. Регистрирует через `server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: schema }, makeHandler(t.jsxMethod, t.mutation))`.

`makeHandler(jsxMethod, isMutation)` — closure-safe factory. Важно из-за var-scope в for-loop при регистрации catalog'а (без factory все handler'ы получили бы последнее значение jsxMethod).

### Жизненный цикл tool-вызова
1. Claude решает вызвать инструмент → отправляет `tools/call` через MCP HTTP.
2. Сервер вызывает зарегистрированный handler → `cs.call(jsxMethod, args, isMutation)`.
3. **`cs.js`** через CSInterface evalScript выполняет: `aeagent_call('<jsxMethod>', '<argsJson>', <isMutation>)` — **3 аргумента**, третий — boolean флаг для beginUndoGroup.
4. ExtendScript bridge выполняет операцию (см. §10), возвращает строку.
5. **`cs.js` парсит JSON** через `JSON.parse(raw)`, валидирует поле `parsed.ok`. Если `ok === false` — бросает ошибку (MCP SDK сам форматирует error tool-result). Если `ok === true` — возвращает `parsed.data`.
6. Handler в `mcp_server.js` оборачивает: `{content: [{type: 'text', text: JSON.stringify(data, null, 2)}]}` и отдаёт Claude'у.

### Graceful Mcp failure
Если `Mcp.start()` падает на старте — `main.js:81-84` всё равно зовёт `doInitChat(null)`, чат запускается без AE-tools (юзер хотя бы может разговаривать с моделью).

Добавление нового tool'а не требует трогать `mcp_server.js` — только `tools_catalog.js` и `bridge.jsx`.

---

## §10. Bridge (`bridge.jsx`)

ExtendScript-сторона. ~3165 строк. Версия `aeagent_bridge_v30`.

### Принципы
- **ES3 (нет нативного JSON, нет ES5+).** Используются helper'ы `_stringify` / `_parseJsonArgs(s)` (через `eval('('+s+')')`). НЕ вводить `JSON.stringify/parse` нигде.
- **Все мутации обёрнуты в `app.beginUndoGroup`** на уровне диспетчера `aeagent_call`. Один Ctrl+Z откатывает всю tool-операцию (включая весь массив операций при батче).
- **Все mutation-tools принимают `operations: [...]`** — массив операций. Один tool-call = N операций за один round-trip. Tool обязан атомарно откатить весь массив если упал любой элемент: возвращает `_errStrRollback(...)`, и `aeagent_call` после `endUndoGroup` дёргает AE-Undo чтобы стереть частичное применение.
- **Universal property walker** — функция `_walkPropertyPath` справляется с любыми путями AE без per-feature хаков.

### Входная точка
Псевдокод (упрощённый):
```js
function aeagent_call(method, argsJson, isMutation) {
  isMutation = (isMutation === true);
  if (isMutation) app.beginUndoGroup('AE-AI-Agent: ' + method);
  var result;
  try {
    var fn = AEAgent[method];
    if (typeof fn !== 'function') result = _errStr('Unknown method: ' + method);
    else {
      var args;
      try { args = argsJson ? _parseJsonArgs(argsJson) : null; }
      catch (eParse) { result = _errStr('Bad argsJson: ' + eParse.message); }
      if (!result) result = fn(args);  // строка _okStr(...) / _errStr(...) / _errStrRollback(...)
    }
  } catch (e) {
    result = _errStr('outer: ' + e.message);
  } finally {
    if (isMutation) {
      try { app.endUndoGroup(); } catch (_) {}
      // Атомарный откат батча: если tool вернул _errStrRollback (с флагом
      // "rollback":true в JSON), сразу же дёргаем AE-Undo — стираем то
      // что успело примениться до падения элемента массива.
      if (result && result.indexOf('"rollback":true') !== -1) {
        try { app.executeCommand(app.findMenuCommandId('Undo')); } catch (_) {}
      }
    }
  }
  return result;
}
```

**Возврат от mutation-метода — три варианта:**
- `_okStr(_stringify({results: [...], count: N}))` — успех. `results` = массив объектов по числу операций.
- `_errStr(msg)` — ошибка ДО первой операции (например невалидный input). Кэш undoGroup пустой, Undo не нужен.
- `_errStrRollback(msg)` — упало посреди батча, в проекте остались следы. `aeagent_call` сделает Undo автоматически.

**Третий аргумент `isMutation`** приходит из `cs.js` который получает его из `mcp_server.js` который получает из per-tool поля `mutation: bool` в catalog'е. Никакого whitelist-объекта в bridge нет — single source of truth для mutation живёт **только** в catalog'е (см. §11).

### Helpers (все в `bridge.jsx`)

**Низкоуровневые:**
- `_isArray`, `_strEscape`, `_stringify`, `_parseJsonArgs` — JSON-аналоги.
- `_safeProp(obj, prop, fallback)` — безопасный доступ к property с try/catch.
- `_errStr(msg)` / `_okStr(jsonBody)` — единые форматы возврата (всегда строка). `_errStrRollback(msg)` — error-формат с флагом `"rollback":true`, который `aeagent_call` ловит для атомарного отката батча через AE-Undo.

**Контекст:**
- `_resolveCompAndLayer(args)` — резолв comp + layer по args (compIndex/compName/layerIndex/layerName). С фолбэком на `app.project.activeItem` и сканом selected CompItem в Project-панели если activeItem не comp (это случается когда CEP-панель в фокусе).
- `_requireLayer(args)` — обёртка, бросает ошибку если layer не указан и не найден.

**Property walker:**
- `_findChild(parent, name, maxDepth)` — резолвер property: native lookup → итерация children с матчем по name/matchName → 1-level dive в sub-groups (для путей которые **пропускают** intermediate-группу, например `Animator 1.Range Selector 1.Offset` — walker сам нырнёт в `Selectors`-группу за `Range Selector 1`).
- `_walkPropertyPath(layer, pathStr)` — главный walker. Знает hardcoded shortcuts (Transform/Effects/Text/Masks/Time Remap/Audio), numeric-сегменты как 1-based индексы, полный fallback на `_findChild`.
- `_DIRECT_LAYER_ATTRS` — whitelist layer-direct attributes (`inPoint`, `outPoint`, `startTime`, `stretch`, `name`, `label`, `enabled`, `solo`, `shy`, `locked`, `motionBlur`, `threeDLayer`, `adjustmentLayer`, `timeRemapEnabled`, `audioEnabled`, `environmentLayer`, `guideLayer`, `collapseTransformation`, `blendingMode` — 19 штук). НЕ являются частью property tree, доступ через `layer[name]`. `setProperty` route'ит на эту ветку если path — single segment из whitelist.
- `_capabilityCheck(prop, cap)` — проверка `canSetValue` / `canSetExpression` / `canSetTime`.
- `_setPropertyValue(prop, value, comp, mode)` — модовая установка: `auto` / `replace` / `atTime`.

**Keyframe handling:**
- `_propDimCount(prop)` — определяет размерность ease через чтение существующего key (spatial properties → 1D ease даже при 2D/3D value).
- `_newEase(speed, influence)` — обёртка над `KeyframeEase`.
- `_coerceEaseSpec(spec)` — клампит influence в 0.1..100.
- `_applyEaseToKey(prop, keyIndex, type, customIn, customOut)` — применяет easyEase / easyEaseIn/Out / linear / hold + опциональные overrides.
- `_collectKeyframes(prop)` — сериализует все keyframes (time/value/easeIn/easeOut/interpIn/interpOut).

**Serialize (для read-only tools типа `ae_get_layer_info`):**
- `_serializeNode(prop, opts, depth, maxDepth)` — рекурсивный сериализатор групп/leaf-properties. Для leaf с expression использует `valueAtTime(0, true)` (pre-expression value).
- `_layerKindStr(L)` — нормализует тип слоя в строку.

**Прочие helpers:**
- `_serializeEffectProperty` — отдельный сериализатор для effects properties с собственной логикой (помимо `_serializeNode`).
- `_layerSummary`, `_resolveBlendMode`, `_resolveTrackMatte` — helpers для нормализации layer-метаданных и mode-enum'ов.
- `_interpName`, `_easeArr` — helpers вокруг keyframes (interp-type → строка, ease-array нормализация).
- `_dumpPropTree` — рекурсивный dump для tool'а `dumpPropertyTree`.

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

### Текущие read-only методы (`mutation: false` в каталоге)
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
  mutation: true,                                    // REQUIRED — bool. Без него mcp_server упадёт при регистрации с явной ошибкой.
  category: 'Create',                                // OPTIONAL — string. Для будущего tool-grouping'а (этап 12b). Tools без category — «всегда видимы», лежат вне групп. Сейчас в каталоге без категории: ae_eval_jsx.
  jsxMethod: 'createSolid',                          // имя функции в AEAgent namespace
  title: 'AE: create solid',                         // EN title для MCP listings (видит Claude)
  description: 'Creates one or more solid layers. Batch via `operations`...',  // EN, для Claude
  inputSchema: function (z) { return {               // ФУНКЦИЯ — lazy-вызов с инжектом zod в момент регистрации
    operations: z.array(z.object({                   // ВСЕ mutation-tools имеют единственное поле верхнего уровня — operations.
      // ... per-op params ...
    })).min(1)
  }; },
  labels: {
    active: function (args) {                        // labels принимают args и сами решают singular/plural
      var n = (args && args.operations && args.operations.length) || 0;
      return n > 1 ? 'Создаю солиды (' + n + ')…' : 'Создаю солид…';
    },
    done: function (args) {
      var n = (args && args.operations && args.operations.length) || 0;
      return n > 1 ? 'Создано солидов: ' + n : 'Создан солид';
    }
  }
}
```

**Inputs всех mutation-tools — массивные.** Единственное поле верхнего уровня — `operations: z.array(z.object({...})).min(1)`. Внутри элементы массива содержат то что раньше было плоскими параметрами single-call версии. ОДИН tool-call = N операций за один round-trip к Anthropic API — кардинально снижает количество round-trips на тяжёлых задачах (создать 10 кейфреймов = 1 round-trip вместо 10). Атомарность гарантируется на уровне `aeagent_call` через `_errStrRollback` + AE-Undo (см. §10). Исключение — `ae_eval_jsx` (escape hatch, единственный mutation без массива).

Read-only tools оставлены single-call — они вызываются раз для сбора инфы, массив бессмыслен.

Каталог экспортирует **две** глобальные переменные:
- `AEAgentTools` — массив записей, для итерации в `mcp_server.js` при регистрации.
- `AEAgentToolsByName` — мапа `name → запись`, для быстрого резолва в `tool_labels.js`.

Используется:
- `mcp_server.js` — для регистрации в MCP (loop по `AEAgentTools`, валидирует `typeof t.mutation === 'boolean'` с loud failure).
- `tool_labels.js` — резолвер. Реальный публичный API: `AEAgentToolLabels.active(toolName, args)`, `AEAgentToolLabels.done(toolName, args)`, `AEAgentToolLabels.stripPrefix(toolName)`. Использует `global.AEAgentToolsByName[stripPrefix(toolName)]` (учитывает MCP-префикс `mcp__aebridge__` который CLI префиксует к имени). Внутри catalog'а лежит helper `effectFriendlyName(args)` (closure-локальный, используется только внутри label-функций apply_effect — пример того что labels могут делать нетривиальные трансформации: strip ADBE-префикса, "Custom"-суффикса).

**Правила добавления нового tool'а:**
1. Один метод в `bridge.jsx` (с правильным именем в AEAgent namespace).
2. Одна запись в `tools_catalog.js` с **обязательным** полем `mutation: true|false` + **опциональным** `category` (для будущей tool-grouping'и; пропустить = «всегда видим») + схемой + labels.
3. Бамп `aeagent_loaded()` версии (см. recipe в §18; pre-commit hook автоматически делает это при коммите).
4. Никаких изменений в `mcp_server.js` или `tool_labels.js` не требуется.

---

## §12. Полный каталог tools

Текущий каталог — **25 инструментов** (24 базовых + 1 vision-tool, доступный только при включённом глазе в композере). Удалены все тривиальные wrapper'ы, которые агент может покрыть скриптом через `ae_eval_jsx` (creates солидов/null/adjustment/композиций, duplicate/delete/reorder/parent/center layers, remove_effect, add_marker/remove_markers, set_composition_properties), и все дубликаты, которые `ae_set_property` маршрутизирует напрямую через whitelist (`enabled`/`solo`/`shy`/`locked`, `motionBlur`, `threeDLayer`, `timeRemapEnabled`, `blendingMode`, `trackMatteType` — последние два с auto-resolve `string → enum`). Также убран `ae_apply_effect_template` (пресеты не нужны — агент использует `ae_apply_effect` с явными settings), `ae_list_compositions` (поглощено `ae_get_project_summary`), `ae_list_layer_effects` (поглощено `ae_get_layer_info` с `include:{effects:true}`).

### Read-only исследование
- `ae_get_project_summary` — список всех project items с метаданными. Также используется для discovery композиций.
- `ae_get_comp_info` — детальная инфа об одной композиции (без аргументов = active comp). Слои с пометкой `isPrecomp`/`sourceCompName`.
- `ae_get_layer_info` — инфа о слое с opt-in флагами `include: {transform, effects, masks, text, timeRemap, audio, keyframes, expressions}`. Без флагов — лёгкий base. Эффекты со свойствами достаются через `include:{effects:true}`.
- `ae_get_selection` — что выделено в timeline. Зовётся когда юзер пишет «эти слои», «выделенный».
- `ae_dump_property_tree` — рекурсивный дамп property-tree для discovery (когда не уверен в путях). Read-only «рентген», возвращает matchName + capability-флаги.
- `ae_list_available_effects` — каталог установленных в AE эффектов (built-ins + 3rd-party).
- `ae_get_mask_info` — snapshot маски или их список.

### Создание слоёв (только сложные, которые без tool'а агент сделает с ошибкой)
- `ae_create_text` — text layer (TextDocument round-trip; PostScript font names; alignment-enum). Без tool'а агент промахнётся с первого раза.
- `ae_create_shape` — rectangle / ellipse / polygon / star (matchName-плумбинг, type-quirk для звезды).
- `ae_create_camera` — one/two-node, zoom в pixels, pointOfInterest через Anchor (AE quirk).
- `ae_create_light` — parallel/spot/point/ambient. Использует direct attribute `light.lightType` (а не matchName, который у LightType не существует).

### Свойства слоя
- `ae_set_property` — универсальный сеттер. Принимает (A) dotted-path по property tree (`Transform.Position`, `Effects.Drop Shadow.Distance`, `Text.Animators.Animator 1.Selectors.1.Offset`) ИЛИ (B) single-segment layer-direct-attribute. Whitelist B-режима: `inPoint`/`outPoint`/`startTime`/`stretch`, `name`/`label`, `enabled`/`solo`/`shy`/`locked`, `motionBlur`/`threeDLayer`/`adjustmentLayer`, `timeRemapEnabled`/`audioEnabled`, `environmentLayer`/`guideLayer`/`collapseTransformation`, `blendingMode` (string → BlendingMode enum), `trackMatteType` (string → TrackMatteType enum).

### Keyframes + интерполяция (объединённый tool)
- `ae_set_keyframe` — один инструмент покрывает три сценария:
  - **set value:** `propertyPath + time + value` (+ optional `interpolation`) — ставит ключ и опционально сразу ease в том же turn'е.
  - **interpolation-only:** `propertyPath + (time или keyIndex) + interpolation` — настраивает ease на существующем ключе.
  - **applyToAll:** `propertyPath + applyToAll:true + interpolation` — F9 по всем ключам свойства.
  - `interpolation.type`: easyEase / easyEaseIn / easyEaseOut / linear / hold. Опционально `easeIn`/`easeOut` `{speed, influence}` для тонкой настройки bezier.

### Expressions
- `ae_set_expression` — единственный путь. Принимает любой ExtendScript-expression: `wiggle(2, 50)`, `loopOut("cycle")`, `loopIn("pingpong", 2)`, `thisComp.layer("Ctrl").effect("Slider")("Slider")` и т.д. Пустая строка `""` = убрать. Expression Controls (Slider/Point/Angle/Checkbox/Color/Layer/Point3D) добавляются через обычный `ae_apply_effect` с matchName `ADBE Slider Control`/`ADBE Point Control`/etc — отдельного shortcut нет.

### Эффекты
- `ae_apply_effect` — любой effect по matchName / name / identifier. Optional `settings` dict для применения значений сразу при создании (используется и для случая «добавь drop shadow с дефолтами» — просто передать matchName + явные значения).
- `ae_set_effect_property` — сеттер на конкретное property внутри эффекта (`Compositing Options.Effect Opacity` тоже работает). Имеет защиту от типичной ошибки агента: ловит когда вместо effect-path передан layer-path и подсказывает правильное направление.

### Маски
- `ae_create_mask` — vertices + tangents + initial properties в одном вызове.
- `ae_modify_mask_path` — изменить path (с опциональным keyframe at time).
- `ae_set_mask_properties` — mode/inverted/feather/opacity/expansion.

### Shape Layer internals
- `ae_set_shape_path` — задать vector path (vertices/tangents/closed) на Path-leaf внутри Contents shape-слоя. С опциональным `time` ставит keyframe (path morphing). Для параметрических примитивов (rectangle/ellipse/star/polygon) используется `ae_set_property` на Size/Position/etc.

### Текст-аниматоры
- `ae_add_text_animator` — добавляет animator + property + дефолтный Range Selector. Поддерживает `offsetKeyframes` для letter-by-letter reveals.

### Time Remap
- `ae_animate_time_remap` — ставит keyframes на Time Remap (auto-enable'ит time remap если нужно). На каждый keyframe можно опционально передать `interpolation` — ease применится в том же turn'е (раньше требовался второй вызов через `ae_set_keyframe_interpolation`).

### Vision (зрение AI — рендер кадров комп'ы как картинки для Claude)
Один объединённый tool `ae_render_comp_frames(times: number[], compName?, compIndex?)` — массив таймстампов в секундах, 1-4 кадра за вызов. Видим Claude'у ТОЛЬКО когда юзер включил глаз-toggle в композере; при выключенном — отфильтрован при `registerTools` (`mcp_server.js`), system prompt не содержит vision-правила. Качество рендера — server-side из настроек юзера, в схеме tool'а отсутствует. Бюджета кадров на turn НЕТ — модель доверяем по описанию tool'а вызывать его экономно.

Описание tool'а в `tools_catalog.js` написано по-русски (главное поле `description`, которое читает модель), schema-описания полей (`times`, `compIndex`, `compName`) — по-английски. Дополнительно: когда vision включён, в `tool_selection` системного промпта между правилом 5 и блоком common_rules вставляется правило #6 про использование инструмента (через template-переменную `{{vision_rule}}`).

Реализация в bridge (`AEAgent.renderCompFrames`): `comp.saveFrameToPng` с правильным async-ожиданием. Этот путь НЕ лезет в AE Render Queue, не зависит от установленных шаблонов output-модулей, не оставляет следов в очереди рендера, НЕ переключает активную комп'у пользователя.

**Ключевая деталь** (без которой 0-байтовые файлы): `comp.saveFrameToPng(time, file)` **асинхронный с AE CS6+**. Метод возвращает file-handle со свойством `_isReady`, которое становится `true` когда AE завершил фоновую запись PNG на диск. Если читать файл сразу после возврата saveFrameToPng (как мы делали изначально), PNG ещё пустой → `fs.readFileSync` возвращает пустой buffer → Anthropic отвечает «Image file is empty (0 bytes)».

Workaround в `_waitForPngReady(pngHandle, file, timeoutMs)`:
1. Если `pngHandle._isReady` определено — поллим до true (`$.sleep(50)`, таймаут 30s).
2. Belt-and-suspenders: после флага дополнительно поллим `new File(path).length > 0` (на случай если `_isReady` соврёт или на конкретном билде AE его нет). `new File(path)` каждую итерацию — `.length` re-читается с диска.

Для batch'а — `comp.resolutionFactor` ставится один раз перед циклом, для каждого `times[k]` вызывается saveFrameToPng → _waitForPngReady → следующий кадр. Snap к frame-grid и дедупликация близких таймстампов делаются перед циклом. Дробные FPS обрабатываются через `comp.frameDuration` (не `1/frameRate` — иначе глюки на 23.976/29.97).

Output dir передаётся в bridge через `args.outputDir` от panel-handler'а: `path.join(Config.PLUGIN_DATA_DIR, 'vision-tmp')` (тот же root что для attachments). Panel-side handler читает каждый PNG через `fs.readFileSync` → base64 → MCP image block, удаляет файл сразу после прочтения.

UI в композере (`composer.js`): глаз-кнопка в bottom-bar справа от `[+] [/]`, отделена вертикальным разделителем. ЛКМ — toggle enabled. ПКМ — popup `vision-popover` с секцией «Качество рендера»: в одну строку надпись + поле ручного ввода % справа, ниже — слайдер (нативный `range`, белый бегунок, заливка до бегунка через `--pct`) для 1–100%. В поле % обычные стрелки ±1, Shift+↑/↓ = ±10 (как в Photoshop); поле и слайдер синхронны. Настройки persisted в `Settings.set('vision', {enabled, quality})`.

Lottie-индикатор статуса: `waitingState: 'vision'` в catalog entry → плеер переключается на сегменты `vision_enter`/`vision_loop`/`vision_exit` (готовы в `plugin_loops.json`) при активации render-tool'а.

### Asking (диалог с юзером посреди задачи)
- `ae_ask_user` — задаёт юзеру 1-3 уточняющих вопроса. Один tool с `z.discriminatedUnion('type', […])` принимает массив; каждый вопрос — `single` (выбор 1 из 2-4), `multi` (выбор нескольких из 2-6, чекбоксы) или `rank` (drag-to-reorder 2-6, FLIP-анимация). Поле `recommended: true` подсвечивает звёздочку у опции (single/multi). Поле `description` — нейтральное описание варианта. UI и async-механика — см. §7.7.

### Escape hatch
- `ae_eval_jsx` — произвольный ExtendScript. **Единственный mutation-tool без `operations`-массива** — code-блок и так может содержать произвольную логику, батч не нужен. Имеет `mutation: true` в catalog'е, обёрнут в beginUndoGroup. Также покрывает удалённые wrapper-tools: создание solid/null/adjustment/composition, duplicate/delete/reorder/parent/center layers, remove_effect, add_marker/remove_markers, set_composition_properties — это всё одна-три строчки JSX.

---


## §13. Permission и undo

- `--permission-mode bypassPermissions` для Claude CLI: Claude действует немедленно, не запрашивает у юзера каждый tool-вызов.
- Все mutation-tools обёрнуты в `app.beginUndoGroup('AE-AI-Agent: <method>')` / `app.endUndoGroup()` через диспатчер `aeagent_call`. **Один Ctrl+Z откатывает всю tool-операцию** (включая внутренние много-шаговые действия).
- Если у tool'а внутри несколько действий — они всё равно лумпятся в одну undo-операцию.

---

## §14. Error handling

### Bridge-side
Любой error внутри tool'а:
1. ловится в `aeagent_call` outer try/catch;
2. форматируется как `_errStr('outer: ' + e.message)`;
3. возвращается строкой.

Сервер MCP интерпретирует это как `is_error: true` tool-result.

**Soft-fail паттерн** (для случаев когда «ошибка» — это нормальная развилка, а не сбой). Tool возвращает **успешный** результат через `_okStr` со структурой типа `{resolved: false, reason: '...', <данные для recovery>}`. UI рендерит зелёную точку (никакой красной плашки), Claude по convention читает `resolved: false` и сам решает что делать (повторный вызов с другими аргументами, обращение к юзеру, etc). Применяется в `ae_get_comp_info` при невалидном `compIndex` — возвращается `{resolved: false, reason, available_compositions: [...]}`. Юзер красное не видит, Claude автоматически восстанавливается.

### UI
Failed tool-вызовы в ленту **не попадают** (см. §7 «Failed-tool policy»). Юзер видит только успешные действия. Если в одном turn'е ВСЕ попытки tools зафейлились — рисуется красный summary chip «Не удалось выполнить запрос» с заглушкой кнопки «Отправить репорт». Сами `errorText` сохраняются в store-events для диагностики.

### CLI-level errors
Если `claude` процесс падает с code !== 0 → `onError(err)`. Если turn открыт — формируется error-event и финализируется turn. Если turn'а нет — синтетический создаётся.

### Cancellation
- Send-кнопка → красная stop.
- `Cli.abort()` → `process.kill()`.
- Флаг `userAborted` подавляет ложный «exited with code null».
- Если активный tool успел запуститься — событие переходит в `cancelled` state. Иначе синтетический cancelled-event добавляется в turn.

### Bootstrap errors
Восемь boot-state div'ов (см. §3) переключаются в зависимости от стадии. При фатальной ошибке probe — `state-bootfailed` с диагностикой + retry-кнопкой. При фейле логина — `state-loginfailed` с retry. Auto-download CLI имеет свой `state-downloading` с live-логом PS-вывода.

---

## §15. AE 2026 quirks (эмпирически проверено)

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
По документации должен возвращать «item active в Project panel ИЛИ comp displayed в foremost Composition panel». На практике в AE 2026 при первом обращении из CEP-панели после старта AE / re-open плагина возвращает null или не-CompItem — Vulcan-мост между CEP и ExtendScript асинхронный, на момент первого вызова state ещё не синхронизирован. После любого user-action в AE (или после `Viewer.setActive()`) — синхронизация происходит и activeItem начинает работать.

Цепочка фолбэков в `_resolveCompAndLayer` при отсутствии явных compIndex/compName:
1. `app.project.activeItem` — если уже синхронизирован.
2. **`app.activeViewer`** — если есть активный Composition Viewer (`type === ViewerType.VIEWER_COMPOSITION`), вызываем `viewer.setActive()` (это форсирует AE считать viewer-comp активной), затем повторно читаем `activeItem`. Закрывает основной race-кейс при старте.
3. CompItem с флагом `selected` в Project panel — если юзер выделил комп в списке.
4. Единственная **main composition** — CompItem не используется как source ни в одном AVLayer другой комп (то есть не precomp). Если main одна — берём её. Helper `_isCompUsedAsPrecomp(comp)` определяет этот статус.
5. Иначе бросаем ошибку: `"Couldn't determine the working composition. Available: ..."` (если comp'ы есть) либо `"The project has no compositions. Ask the user to clarify."` (если нет). Тексты нейтральные — не диктуют конкретный recovery-путь, чтобы Claude сам выбрал между «попробовать одну из списка» и «спросить юзера» (через `ae_ask_user` после этапа 4).

Side-effect шага 2: `setActive()` переключает фокус Adobe-приложения на Composition panel. Acceptable trade-off — юзер уже отправил промпт и ждёт ответа, фокус в чате не критичен.

### 10. `prop.value` для leaf-property с expression возвращает evaluated current-time, не базовое значение
Если на свойство навешан expression, обращение к `prop.value` возвращает **результат вычисления выражения для текущего времени**, не статичное «базовое» значение. Для AC и подобных систем это ломается — нужно базовое (то, что выражения видят через `thisProperty.value`).

Решение: `prop.valueAtTime(0, true)` где **последний аргумент `preExpression: true`** — возвращает значение **до** применения expression. Это и есть «базовое». Используется в `_serializeNode` для всех leaf-properties с expression при сборке snapshot'а.

### 13. `addProperty(matchName)` vs `addProperty(name)` для эффектов
Когда добавляешь эффект на слой через скрипт, `addProperty()` принимает либо matchName, либо локализованное name. **matchName стабилен между языками AE** (`'ADBE Drop Shadow'` всегда), **name локализован** (`'Drop Shadow'` в EN, `'Тень'` в RU, иной текст в JP/etc).

`_addEffectByAnyIdentifier` (`bridge.jsx:1216`) пробует сначала matchName, потом name — для совместимости с любой локалью AE.

### 14. `_findChild` 1-level dive в sub-groups
Для добраться до Selectors внутри Text Animator'а walker иногда ныряет на один уровень глубже. Это связано со структурой Text Animators где `Range Selector` лежит в группе `Selectors` под Animator-группой:
```
ADBE Text Animator
└── ADBE Text Selectors  ← group, walker должен нырнуть сюда
    └── Selector 1       ← actual selector
```
Поэтому `_findChild` после провала прямого lookup'а в children делает 1-level dive в sub-groups перед тем как сдаться.

---

## §16. Логика выбора tool'а Claude'ом

Управляется через:

### 1. System prompt в `cli.js`
- Идентификация (моушн-дизайнер, отвечать по-русски).
- Биас на bounded `ae_*` tools перед `ae_eval_jsx` (последний — escape hatch).
- При неоднозначности выбора — звать `ae_ask_user` вместо угадывания.
- Не читать `.aep` файлы напрямую (бинарный формат).
- В коде `ae_eval_jsx` НЕ использовать `JSON.stringify` / `JSON.parse` (нет в этом ExtendScript).
- AE-коллекции 1-based: `app.project.item(N)` и `comp.layer(N)`, **не вычитать 1** из `compIndex`/`layerIndex`/`itemIndex` — они уже 1-based.
- Все изменения автоматически в undo-group (плагин обернёт сам).
- RGB значения 0..1, не 0..255.

**Подсказки про конкретные tools** (например «звать `ae_get_selection` ПЕРВЫМ при упоминании выделенных слоёв», «использовать `ae_dump_property_tree` при неуверенности в путях») живут **НЕ в system prompt'е**, а в `description`-полях соответствующих tools в catalog'е. Например `ae_get_selection` description начинается с «Use this FIRST when the user refers to "this layer"...». Это паттерн «tool-level guidance» — Claude видит подсказки контекстно когда рассматривает каждый tool, а не из глобального system prompt'а.

### 2. Description-тексты в `tools_catalog.js`
Каждое описание — компактный «учебник по применению»:
- Когда использовать (пример сценария).
- Какие args (типы, единицы — degrees / pixels / 0..1 / etc).
- Edge cases и запретные случаи (например в `ae_set_keyframe` — какие комбинации полей соответствуют какому из трёх режимов: set value / interpolation-only / applyToAll).

Description — основной канал коммуникации. Если Claude часто выбирает не тот tool — в первую очередь проверять текст описания.

### 3. Названия и схемы
Правильно подобранные имена + типизированные параметры через Zod уменьшают двусмысленность.

---

## §17. Известные ограничения и обходы

### Архитектурные ограничения
- **Один JSX-вызов = одна activeLabel в status-tail.** ExtendScript однопоточный, JS-сторона не получает callback'и пока bridge выполняется. Real progress-bar для долгих операций решено не делать — status-tail (Lottie + текущий activeLabel) и pending tool-chip покрывают потребность.
- **`activeItem` нестабилен при первом обращении после старта AE / re-open плагина** (Vulcan-мост async race). Многоступенчатая цепочка фолбэков в `_resolveCompAndLayer` (см. §15 quirk #9) закрывает основные сценарии — `Viewer.setActive()` → selected в Project panel → единственная main comp → ошибка.

### Продуктовый backlog
Список будущих задач (Hotkeys, авто-suggestions, локализация UI, Multi-provider, Mac-версия, ZXP-релиз, GitHub-репо для бэкапа) — в отдельном файле **`BACKLOG.md`** в корне проекта.

### Эстетика / UX
- Sidebar и popover'ы не имеют анимированной иерархии (только базовые transitions). Намеренно, чтобы не отвлекать.

---

## §18. Recipes

### Bump product version (1.1.2 → 1.1.3 и т.д.)

**Текущая версия:** `v1.1.2`. При выпуске новой версии менять во ВСЕХ перечисленных местах (это сознательное решение).

Чеклист:
1. **`com.aeagent.panel/CSXS/manifest.xml`** — два атрибута:
   - `ExtensionBundleVersion="X.Y.Z"`
   - `<Extension Id="..." Version="X.Y.Z"/>`
2. **`com.aeagent.panel/client/index.html`** — `<span class="ver tabular">vX.Y.Z</span>` в топ-баре.
3. **`PLUGIN_OVERVIEW.md`** — заголовок (`# AE-AI-Agent — техническое описание плагина (vX.Y.Z)`) + все упоминания «vX.Y.Z» в тексте (grep по файлу).

**Что НЕ менять:**
- `com.aeagent.panel/package.json` — это `version` MCP-зависимостей, имеет независимую версию `0.1.0`. Не относится к продукт-версии.
- `BACKLOG.md` — там есть только историческая ссылка `baseline v1.0.1` в одном месте, она маркер git-baseline и не должна обновляться.

После Git-релиза (когда репозиторий заведён) — это можно автоматизировать одним sed-скриптом или коммитом «bump version».

### Добавить новый bounded MCP-tool
1. В `bridge.jsx` — функция `AEAgent.<methodName> = function(args) {...}`. Возвращает `_okStr(_stringify(...))` или бросает Error.
2. Бамп `aeagent_loaded()` — `aeagent_bridge_v<N+1>` происходит **автоматически** через pre-commit hook (`.git/hooks/pre-commit`) при коммите изменений в `bridge.jsx`. Вручную бампать не нужно.
3. В `tools_catalog.js` — новая запись `{name: 'ae_xxx', mutation: true|false, jsxMethod: 'methodName', title, description, inputSchema, labels: {active, done}}`. **`mutation:` обязательно** — без него mcp_server упадёт при регистрации с явной ошибкой.
4. Готово. Перезагрузить панель.

### Изменить UI assistant-block / timeline
- Текст подписей tool-chip'ов и status-tail: `tool_labels.js` (резолвер) → читает из `tools_catalog.js`. Просто отредактируй `labels.active`/`labels.done` в нужной записи каталога.
- Поведение: `chat.js` — функции `addAssistantBlock`, `appendTextStepDelta`, `addPendingToolStep` / `revealPendingToolStep` / `removePendingToolStep`, `finalizeBlock`, `rebuildLiveBlock`, `renderFinalizedBlock`.
- Typewriter (скорость, паузы, курсор): `typewriter.js` — параметры `cps` / `pauseSentenceMs` / `pauseParaMs`.
- Стили: `panel.css` — селекторы `.asst-block`, `.asst-steps`, `.asst-step`, `.asst-tool-chip`, `.asst-status-tail`, `.tw-cursor`.

### Поправить something в чате-сторе
`chat_store.js` — все CRUD-функции экспонируются через `AEAgentChatStore`. **Внимание к `lastTurn(c)`** — это hot-path, любое изменение влияет на персистенс всех событий (как text-, так и tool-event'ов одного turn'а). Миграция со старого формата (separate `'asst'` messages) выполняется в `migrateMessages()` при `load()` — если будешь менять схему ещё раз, добавь новую ступень миграции, не ломая существующую.

### Развернуть pre-expression снова в `prop.value` (если нужно)
В `_serializeNode` (около `if (hasExpr)` внутри isLeaf-ветки) — заменить `valueAtTime(0, true)` обратно на `prop.value`. Сломает чтение expression-driven свойств в `ae_get_layer_info` — НЕ делать без надобности.

---

## §19. Контакты по багам / ошибкам

При нестандартном поведении:
1. Открой Диагностику (через `+` в `.composer-bar`) — покажет host info, путь к Claude binary, версию, mcp port, bootstrap-лог.
2. Посмотри CEP DevTools. Чтобы включить — нужен registry-флаг `PlayerDebugMode = 1` (на Windows: `HKEY_CURRENT_USER\Software\Adobe\CSXS.<version>`). Это делает `scripts/install-dev.ps1` автоматически при установке dev-версии. Console в DevTools покажет все JS-ошибки и MCP-обмен.
3. Bridge errors всегда в формате `outer: <message>`. Их можно достать через DevTools console (failed tool-event'ы остаются в store с `errorText`).

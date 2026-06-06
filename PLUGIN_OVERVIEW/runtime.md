# Runtime

_Что покрывает: жизненный цикл панели от загрузки до готового чата — bootstrap-проба бинаря, OAuth-авторизация, CLI runner, MCP-сервер, модель permission/undo и обработка ошибок._

[← навигатор](./README.md)

---

## Bootstrap-флоу

При первой загрузке панели (открытие через AE menu Window → Extensions → AE-AI-Agent) выполняется последовательность шагов. Состояние UI переключается между несколькими `#state-*` div'ами в `index.html` — `state-probing`, `state-downloading`, `state-bootfailed`, `state-authchecking`, `state-loggedout`, `state-loggingin`, `state-loginfailed`, `state-chat`. Никакого единого `#state-error` нет — состояний именно восемь.

1. **Проверка `cep_node`.** Если `typeof cep_node === 'undefined'` — fatal `state-bootfailed` (CEP-runtime не дал Node.js окружения, что-то поломано в Adobe или в `manifest.xml`; нужен `--enable-nodejs`).
   - [main.js:197-202](../com.aeagent.panel/client/js/main.js#L197) — guard на `cep_node`, при отсутствии показывает `state-bootfailed`.

2. **`Sidebar.init()`** — sidebar инициализируется ДО bootstrap'а (чтобы UI был готов на момент когда придут данные авторизации).
   - [main.js:213-220](../com.aeagent.panel/client/js/main.js#L213) — вызов `Sidebar.init(...)` до `bootstrapStart()`.

3. **Bootstrap probe.** Ищет Claude binary через `execFileSync(p, ['--version'])` по списку `Config.PROBE_PATHS`:
   - `BUNDLED_CLAUDE` (`PLUGIN_DATA_DIR/bin/claude.exe` — первый кандидат, проверяется через `fs.existsSync`)
   - `null` → резолв через `where claude` в рантайме (PATH-резолв)
   - `~\.local\bin\claude.exe`
   - `%APPDATA%\npm\claude.cmd`

   Также проверяется `MIN_CLAUDE_VERSION = '2.0.0'` через regex `(\d+\.\d+\.\d+)` по выводу `--version` (semver-lite сравнение только мажор.минор.патч).
   - [config.js:37-42](../com.aeagent.panel/client/js/config.js#L37) — массив `PROBE_PATHS` (индекс `null` = «зарезолвить через `where claude`»).
   - [config.js:27](../com.aeagent.panel/client/js/config.js#L27) — `MIN_CLAUDE_VERSION = '2.0.0'`.
   - [bootstrap.js:58-74](../com.aeagent.panel/client/js/bootstrap.js#L58) — `probe()`: перебор путей, existsSync, version-check, сравнение с минимумом.

4. **Auto-download** если бинарь не найден или старее минимума. UI переключается в `state-downloading`, в фоне через PowerShell-spawn запускается `Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression` с live-логом stdout. Переменная `CLAUDE_INSTALL_DIR` передаётся best-effort (`install.ps1` может её игнорировать). После завершения — re-probe. При неудаче — `state-bootfailed` с retry-кнопкой и подсказкой ручной установки.
   - [bootstrap.js:78-112](../com.aeagent.panel/client/js/bootstrap.js#L78) — `downloadClaude()`: spawn PowerShell с `irm | iex`, live stdout, reject по ненулевому коду.
   - [bootstrap.js:128-138](../com.aeagent.panel/client/js/bootstrap.js#L128) — re-probe после установки, при провале — `FAILED`.

5. **Auth-detect** (`Auth.detectAuth` → `claude auth status --json`). Ответ — `{loggedIn, email, subscriptionType, orgId, orgName, authMethod}`. Если не залогинен — UI в `state-loggedout` с кнопкой «Войти». См. раздел [Авторизация](#авторизация) ниже.
   - [main.js:121-131](../com.aeagent.panel/client/js/main.js#L121) — `startAuthCheck()`: показывает `authchecking`, через 200мс вызывает `detectAuth`, ветвится на `enterChat` / `loggedout`.

6. **`Mcp.start()` — последовательно после auth-success** (НЕ параллельно с bootstrap). Поднимает локальный HTTP-сервер на динамическом порту. Если падает — `doInitChat(null)` всё равно зовётся, чат запускается **без AE-tools** (graceful fallback — юзер может разговаривать с моделью, но Claude не сможет управлять AE).
   - [main.js:87-93](../com.aeagent.panel/client/js/main.js#L87) — `Mcp.start().then(...).catch(...)`: при ошибке логирует «chat без AE-tools» и зовёт `doInitChat(null)`.

7. **`Chat.init()`** через `enterChat() → doInitChat(mcpConfigPath)`. UI переключается в `state-chat`.
   - [main.js:96-118](../com.aeagent.panel/client/js/main.js#L96) — `doInitChat()`: собирает все DOM-узлы композера и вызывает `Chat.init(...)`.

---

## Авторизация

Плагин **не использует Anthropic API-ключ**. Авторизация — через OAuth Claude.ai Pro/Max-подписки.

### Логин из самой панели

Юзеру НЕ нужно идти в терминал.

- В `state-loggedout` есть кнопка «Войти». Клик → `Auth.triggerLogin()` → spawn `claude auth login --claudeai` со скрытой консолью.
  - [auth.js:56-80](../com.aeagent.panel/client/js/auth.js#L56) — `spawnLoginSilent()`: `stdio:['ignore','pipe','pipe']` + `windowsHide:true` и **без `detached`** — чтобы child унаследовал «input boost» панели и Windows дал ему поднять браузер на передний план без анти-focus-steal.
- Параллельно запускаются **два независимых механизма** обнаружения завершения логина:
  1. **`fs.watch`** на **директории** `~/.claude/` (не на самом файле — у Windows `fs.watch` на конкретный файл нестабилен) с фильтром `filename.indexOf('credentials') !== -1`. После события даётся 300мс на финализацию файла перед re-check.
  2. **`setInterval(recheck, 2000)`** — поллер каждые 2 секунды как страховка если watcher пропустит событие (2с, а не 1с — `auth status` дороговат для частого вызова).
  - [auth.js:142-155](../com.aeagent.panel/client/js/auth.js#L142) — `fs.watch` на директории + поллер каждые 2с.
  - [auth.js:120-134](../com.aeagent.panel/client/js/auth.js#L120) — `recheck()`: проверяет `LOGGED_IN` и что mtime credentials свежее initial (защита от ложного срабатывания).
- Общий таймаут — **180 секунд** (`LOGIN_TIMEOUT_MS = 180 * 1000`).
  - [auth.js:157-163](../com.aeagent.panel/client/js/auth.js#L157) — `setTimeout`, по таймауту reject с русским сообщением.
- При early-exit silent-процесса (ненулевой exit-code в течение 3 секунд после spawn — `earlyExitTimer`) или error-event'е — fallback на **видимое console-окно** (`start "..." claude auth login --claudeai` через shell) для ручного завершения OAuth.
  - [auth.js:173-196](../com.aeagent.panel/client/js/auth.js#L173) — `earlyExitTimer` (3с) + обработчики `exit`/`error`, fallback на console.
  - [auth.js:83-96](../com.aeagent.panel/client/js/auth.js#L83) — `spawnLoginConsoleFallback()`: видимое окно через `shell:true`, `detached:true`, `unref()`.
- Когда credentials.json появляется — UI переходит в `state-chat`, поднимается MCP, инициализируется чат.

### Detect статуса

`claude auth status --json` (`Auth.detectAuth`). Враппер возвращает объект с **строковым дискриминатором** `state` (НЕ boolean): `LOGGED_IN` / `LOGGED_OUT`, плюс `email`, `subscriptionType`, `orgId`, `orgName`, `authMethod`. Сырой ответ CLI имеет поле `loggedIn: bool`, но враппер транслирует его в `state` для удобства switch-case.

- [auth.js:40-51](../com.aeagent.panel/client/js/auth.js#L40) — `detectAuth()`: мапит `loggedIn` → `state`, копирует поля профиля.
- [auth.js:24-38](../com.aeagent.panel/client/js/auth.js#L24) — `getStatus()`: `execFileSync claude auth status --json` с таймаутом 5с, `JSON.parse` (panel-сторона имеет нативный JSON, в отличие от bridge.jsx — см. [ae-quirks.md](./ae-quirks.md)).

### Logout

Кнопка «Выйти» в sidebar account-card:

1. Если активен CLI-turn (`Cli.isBusy()`) — сразу обрывается через `Cli.abort()`.
2. Запускается `claude auth logout` (subcommand, НЕ `claude /logout`).
3. Если subcommand упал — fallback: rename `~/.claude/.credentials.json → .bak.<timestamp>`.
4. UI переключается в `state-loggedout`.

- [main.js:147-154](../com.aeagent.panel/client/js/main.js#L147) — `doLogout()`: при busy зовёт `Cli.abort()`, затем `Auth.logout()`, чистит email, перезапускает auth-check.
- [auth.js:204-230](../com.aeagent.panel/client/js/auth.js#L204) — `logout()`: предпочитает CLI-subcommand, fallback на rename credentials с `.bak.<timestamp>`.

### Расположение creds и установка CLI

- **Точное расположение creds** — `Config.CREDS_FILE = ~/.claude/.credentials.json` (с точкой в начале имени файла).
  - [config.js:24](../com.aeagent.panel/client/js/config.js#L24) — `CREDS_FILE`.
- **Если CLI не установлен** — bootstrap сам **скачивает** через `irm https://claude.ai/install.ps1 | iex` (см. шаг 4 выше). Юзеру не нужно делать ничего вручную.

---

## CLI runner (`cli.js`)

Запускает процесс `claude` для каждого user-сообщения.

### Пайплайн

1. **Билдит флаги:**
   - `-p <userText>` — промпт в командной строке (НЕ через stdin). Исключение: при наличии вложений `-p` становится пустым, а сообщение пайпится через stdin как multimodal (`--input-format stream-json`).
   - `--output-format stream-json` — JSONL стрим в stdout.
   - `--include-partial-messages` — content-block-deltas, чтобы показывать текст по мере генерации.
   - `--verbose` — для парсинга всех событий.
   - `--append-system-prompt <SYSTEM_PROMPT>` — наш дополнительный system prompt поверх дефолтного у Claude CLI.
   - `--disallowed-tools <DISALLOWED_BUILTIN_TOOLS>` — **критическая безопасность**: список встроенных Claude-tools которые отрезаются (см. ниже).
   - `--permission-mode bypassPermissions` — Claude действует сразу, не спрашивает разрешений.
   - `--mcp-config <path>` + `--strict-mcp-config` — путь к временному JSON-конфигу MCP-сервера. Strict-флаг отключает дефолтные MCP-серверы Claude CLI.
   - `--model <id>` — опционально, выбранная модель.
   - `--effort <level>` — опционально, добавляется только если truthy (`low/medium/high/xhigh/max`).
   - `--resume <sessionId>` — добавляется только если у текущего чата есть sessionId.
   - [cli.js:131-151](../com.aeagent.panel/client/js/cli.js#L131) — сборка массива `args` + условное добавление model/effort/mcp-config/resume.
   - [cli.js:161-166](../com.aeagent.panel/client/js/cli.js#L161) — `cp.spawn` с `shell:false`, `windowsHide:true`, `cwd: PLUGIN_DATA_DIR`.

   **cwd пинуется на `PLUGIN_DATA_DIR`** намеренно: Claude CLI скоупит файлы сессий по cwd, а cwd у AE меняется (ярлык vs двойной клик по `.aep`) — без пина сессии разлетелись бы по `~/.claude/projects/<cwd>/` и прошлые чаты терялись бы при перезапуске.
   - [cli.js:155-158](../com.aeagent.panel/client/js/cli.js#L155) — комментарий-WHY про пин cwd + `mkdirSync(PLUGIN_DATA_DIR)`.

2. **`DISALLOWED_BUILTIN_TOOLS`** — отрезаемые встроенные tools Claude'а: `Bash, BashOutput, KillShell, Read, Write, Edit, NotebookEdit, Glob, Grep, WebSearch, WebFetch, Task, SlashCommand, TodoWrite, ToolSearch`. Без этого Claude мог бы читать произвольные файлы юзера или сёрфить интернет — нам не нужно ни то ни другое. Claude работает с AE строго через наши `ae_*` MCP-tools.
   - [cli.js:16-23](../com.aeagent.panel/client/js/cli.js#L16) — массив `DISALLOWED_BUILTIN_TOOLS` (склеивается через запятую).

3. **Парсит JSONL stream** по строкам (буфер + split по `\n`):
   - **Текст-дельты** идут через `stream_event` с `inner.type === 'content_block_delta'` и `inner.delta.type === 'text_delta'` → callback `onText`. **НЕ через `assistant`-event**.
   - `assistant`-event несёт ТОЛЬКО `tool_use` блоки (→ `onToolUse`) и финал → `onAssistantDone`.
   - `user`-event несёт `tool_result` чанки → `onToolResult`. Также есть top-level fallback для `tool_use`/`tool_result` events.
   - `system`-event на старте сессии содержит `session_id` → callback `onSessionId`. `result`-event на финале turn'а тоже эмитит `session_id` через `onSessionId`.
   - `result` → `onResult`.
   - [cli.js:192-204](../com.aeagent.panel/client/js/cli.js#L192) — построчное чтение stdout, `JSON.parse` каждой строки → `handleEvent`.
   - [cli.js:231-316](../com.aeagent.panel/client/js/cli.js#L231) — `handleEvent`: switch по `evt.type` (system / stream_event / assistant / user / tool_use / tool_result / result / error).

4. На stderr / нештатном exit → `onError` + `onExit`.
   - [cli.js:206-226](../com.aeagent.panel/client/js/cli.js#L206) — обработчики `stderr` / `error` / `exit` (на `code !== 0` формирует Error с хвостом stderr).

### System prompt

Текст по-русски (юзер русский, моушн-дизайнер). Хранится **не как монолитная строка**, а как **именованные блоки** в объекте `SYSTEM_PROMPT_BLOCKS`. Финальный промпт собирается функцией `renderSystemPrompt()` склейкой блоков через `\n\n` + подстановка template-переменных.

Блоки сейчас три:
1. **`identification`** — идентификация, целевой пользователь, формат ответа.
2. **`tool_selection`** — РАБОТА С AE + ВЫБОР ИНСТРУМЕНТА (5 пунктов): сначала просмотри весь список `ae_*` tools и выбери самый подходящий bounded; читай descriptions сопоставляя с задачей; батчи одинаковые операции в один вызов с массивом; при неоднозначности — `ae_ask_user`; `ae_eval_jsx` для операций без специализированного tool'а. Когда vision включён, **6-м пунктом** вставляется правило про `ae_render_comp_frames` (через template-переменную `{{vision_rule}}`). При наличии @-mention chips добавляется правило про structured-ссылки (`{{mentions_rule}}`).
3. **`common_rules`** — НЕ читать `.aep` напрямую (бинарный формат); RGB значения везде 0..1 (НЕ 0..255).

- [cli.js:26-48](../com.aeagent.panel/client/js/cli.js#L26) — объект `SYSTEM_PROMPT_BLOCKS` (три блока с `{{vision_rule}}` / `{{mentions_rule}}`-плейсхолдерами).
- [cli.js:82-100](../com.aeagent.panel/client/js/cli.js#L82) — `renderSystemPrompt(ctx)`: склейка блоков + замена всех `{{var}}` через regex.
- [cli.js:58-66](../com.aeagent.panel/client/js/cli.js#L58) — `buildVisionRule()`: рендерится свежим на каждый turn, чтобы переключение vision-тоггла применилось со следующего сообщения без рестарта панели; пусто когда vision off.
- [cli.js:70-80](../com.aeagent.panel/client/js/cli.js#L70) — `buildMentionsRule(hasMentions)`: номер пункта (6 или 7) зависит от того, включён ли vision.

**Template-переменные.** Поддерживается подстановка `{{var}}` по любому ключу из `SYSTEM_PROMPT_VARS`. Сейчас зарегистрирована только `user_language: 'Russian'` — но в текущем русском тексте промпта **не используется** (русское склонение «по-русски» не подменяется через простой `replace`). Зарезервирована под будущий перевод промпта на английский.
- [cli.js:52-54](../com.aeagent.panel/client/js/cli.js#L52) — `SYSTEM_PROMPT_VARS` с комментарием-WHY про резерв `user_language`.

**Подсказки про конкретные tools** («звать `ae_get_selection` ПЕРВЫМ при упоминании выделенных», «использовать `ae_dump_property_tree` при неуверенности в путях») живут **НЕ в system prompt'е**, а в `description`-полях соответствующих tools в каталоге (паттерн tool-level guidance — Claude видит подсказки контекстно когда рассматривает каждый tool). См. [tools.md](./tools.md).

### Cancellation

`Cli.abort()` живёт в `cli.js`, флаг `userAborted` живёт в `chat.js`. При abort вызывается `child.kill()` (на Windows = SIGTERM-эквивалент). Реальный exit-code зависит от платформы — флаг `userAborted` подавляет ложный error в обработчике `onError`.

- [cli.js:318-322](../com.aeagent.panel/client/js/cli.js#L318) — `abort()`: `currentChild.kill()` + сброс ссылки.
- [chat.js:37](../com.aeagent.panel/client/js/chat.js#L37) — объявление флага `userAborted`.
- [chat.js:186](../com.aeagent.panel/client/js/chat.js#L186), [chat.js:1843](../com.aeagent.panel/client/js/chat.js#L1843) — установка `userAborted = true` при остановке.
- [chat.js:611](../com.aeagent.panel/client/js/chat.js#L611) — `if (userAborted) return;` гасит ложный error.

**Mid-tool отмена:** ExtendScript-сторона **не прерывается** (CSInterface не имеет cancellation API) — `evalScript`-промис всё равно завершится. `userAborted = true` просто игнорирует результат когда он придёт.

---

## MCP server (`mcp_server.js`)

Локальный HTTP MCP-server (по протоколу Anthropic Model Context Protocol). Поднимается при старте панели на динамическом порту (`listen(0)`). **Server name в конфиге — `aebridge`** (НЕ `ae`), endpoint — `/mcp`.

CLI обращается к серверу не напрямую по HTTP, а через **stdio-прокси** [mcp_bridge.js](../com.aeagent.panel/mcp_bridge.js) (~85 строк, без зависимостей). Bridge читает JSON-RPC сообщения со stdin, форвардит их POST-ом на `/mcp`, ответ пишет в stdout. **Зачем:** Claude CLI имеет hardcoded ~60-секундный timeout на любой MCP tool call через HTTP transport (issue #20335) — а `ae_ask_user` ждёт ответа юзера минутами. Stdio transport timeout-а не имеет, поэтому ask-tool работает корректно. См. [tools.md](./tools.md).

Конфиг для CLI (`{command: 'node', args: [bridgePath, '--panel-url', 'http://127.0.0.1:<port>/mcp']}` под именем `aebridge`) пишется во временный JSON в `os.tmpdir()`:
- [mcp_server.js:242-254](../com.aeagent.panel/client/js/mcp_server.js#L242) — сборка `cfg.mcpServers.aebridge` + запись temp-config файла.

### Stateless архитектура

Свежие `McpServer` + `transport` создаются на **каждый HTTP-запрос** — это требование MCP SDK для stateless-режима («Stateless transport cannot be reused across requests»). Иначе `initialize` проходит, а `tools/list` падает. Никаких persistent-сессий между запросами.
- [mcp_server.js:181-201](../com.aeagent.panel/client/js/mcp_server.js#L181) — `handleOneRequest()`: новый `McpServer` + `StreamableHTTPServerTransport` на каждый запрос, закрытие на `res.close`.

### Loopback-only guard

Сервер отвергает запросы не с loopback с HTTP 403. Допустимые: `127.0.0.1`, `::1`, и `::ffff:127.0.0.1` (IPv4-mapped IPv6 — Windows иногда так представляет 127.0.0.1 в Node http server). Защита от случайного попадания на чужие машины при misconfiguration.
- [mcp_server.js:209-216](../com.aeagent.panel/client/js/mcp_server.js#L209) — guard: проверка `req.socket.remoteAddress`, иначе `res.writeHead(403)`.

### Версия MCP-сервера

Захардкожена как `'0.1.0'` при создании `new sdk.McpServer({ name: 'aebridge', version: '0.1.0' })`. Не bump'ится синхронно с версией плагина — это намеренно, версия здесь имеет смысл «версия MCP-API нашего bridge'а», не продукт-версия.
- [mcp_server.js:182](../com.aeagent.panel/client/js/mcp_server.js#L182) — `new sdk.McpServer({ name: 'aebridge', version: '0.1.0' })`.

### Cleanup

При `beforeunload` (закрытие панели) удаляется временный mcp-config файл.
- [mcp_server.js:261-265](../com.aeagent.panel/client/js/mcp_server.js#L261) — `addEventListener('beforeunload', ...)` → `fs.unlinkSync(cfgPath)`.

### Регистрация tools

Сервер итерируется по `AEAgentTools` (массив из `tools_catalog.js`, см. [tools.md](./tools.md)) и для каждой записи:
1. **Валидирует** `typeof t.mutation === 'boolean'` — иначе бросает с явной ошибкой `'Tool <name> is missing mutation:bool field'`. Это central single-source-of-truth механизм для undo — fail loud, не дефолтить.
2. Vision-tools (`ae_render_comp_frames`) **скрываются** от Claude когда eye-toggle выключен (экономит schema-токены и не даёт звать их в disabled-состоянии).
3. Вызывает `t.inputSchema(z)` — `inputSchema` это **функция** `(z) => shape` (lazy-вызов с инжектом zod). Не Zod-схема как `z.object({...})`, а plain object с zod-полями (`{ layerName: z.string().optional(), ... }`).
4. Выбирает handler по категории: `asking` → `makeAskHandler`, vision-tool → `makeVisionHandler`, иначе → `makeHandler(jsxMethod, mutation)`.
5. Регистрирует через `server.registerTool(name, { title, description, inputSchema }, handler)`.

- [mcp_server.js:126-161](../com.aeagent.panel/client/js/mcp_server.js#L126) — `registerTools(server)`: цикл по каталогу, валидация mutation, vision-скрытие, выбор handler, `registerTool`.

`makeHandler(jsxMethod, isMutation)` — closure-safe factory. Важно из-за var-scope в for-loop при регистрации каталога (без factory все handler'ы получили бы последнее значение `jsxMethod`).
- [mcp_server.js:58-63](../com.aeagent.panel/client/js/mcp_server.js#L58) — `makeHandler`: захватывает `jsxMethod` + `isMutation`, зовёт `Cs.call` и оборачивает результат в `{content:[{type:'text', text: JSON.stringify(...)}]}`.

### Жизненный цикл tool-вызова

1. Claude решает вызвать инструмент → отправляет `tools/call` через MCP HTTP (по факту — через stdio-bridge).
2. Сервер вызывает зарегистрированный handler → `Cs.call(jsxMethod, args, isMutation)`.
3. **`cs.js`** через CSInterface `evalScript` выполняет: `aeagent_call('<jsxMethod>', '<argsJson>', <isMutation>)` — **3 аргумента**, третий — boolean флаг для beginUndoGroup. argsJson эскейпится для вставки в одинарные кавычки JSX-литерала.
   - [cs.js:26-48](../com.aeagent.panel/client/js/cs.js#L26) — `call()`: эскейп argsJson, сборка `aeagent_call(...)`, `evalScript`, `JSON.parse(raw)`, проверка `parsed.ok`.
4. ExtendScript bridge выполняет операцию (см. [bridge.md](./bridge.md)), возвращает строку.
5. **`cs.js` парсит JSON** через `JSON.parse(raw)`, валидирует поле `parsed.ok`. Если `ok === false` — бросает ошибку (MCP SDK сам форматирует error tool-result). Если `ok === true` — возвращает `parsed.data`.
6. Handler в `mcp_server.js` оборачивает: `{content: [{type: 'text', text: JSON.stringify(data, null, 2)}]}` и отдаёт Claude'у.

### Graceful Mcp failure

Если `Mcp.start()` падает на старте — `main.js` всё равно зовёт `doInitChat(null)`, чат запускается без AE-tools (юзер хотя бы может разговаривать с моделью).
- [main.js:90-93](../com.aeagent.panel/client/js/main.js#L90) — `.catch(...)` → `doInitChat(null)`.

Добавление нового tool'а не требует трогать `mcp_server.js` — только `tools_catalog.js` и `bridge.jsx`.

---

## Permission и undo

- `--permission-mode bypassPermissions` для Claude CLI: Claude действует немедленно, не запрашивает у юзера каждый tool-вызов.
  - [cli.js:137](../com.aeagent.panel/client/js/cli.js#L137) — флаг `--permission-mode bypassPermissions` в массиве args.
- Все mutation-tools обёрнуты в `app.beginUndoGroup('AE-AI-Agent: <method>')` / `app.endUndoGroup()` на уровне диспатчера `aeagent_call`. **Один Ctrl+Z откатывает всю tool-операцию** (включая внутренние много-шаговые действия и весь массив `operations` при батче).
- Если у tool'а внутри несколько действий — они всё равно лумпятся в одну undo-операцию.
- Особый случай: если `evalRaw` сам уже открывает undo-group (`ae_eval_jsx`), диспатчер пропускает свою обёртку — AE не умеет вложенные undo-группы и ругается «Undo group mismatch» при двойной обёртке.
  - [bridge.jsx:2358-2398](../com.aeagent.panel/host/bridge.jsx#L2358) — `aeagent_call`: вычисление `doWrap` (с self-wrap guard для `evalRaw`), `beginUndoGroup` / `endUndoGroup` в try/finally.

---

## Error handling

### Bridge-side

Любой error внутри tool'а:
1. ловится в `aeagent_call` outer try/catch;
2. форматируется как `_errStr('outer: ' + e.message)`;
3. возвращается строкой.

Сервер MCP интерпретирует это как `is_error: true` tool-result.

- [bridge.jsx:2386-2387](../com.aeagent.panel/host/bridge.jsx#L2386) — outer `catch` → `_errStr('outer: ' + ...)`.
- [bridge.jsx:58-60](../com.aeagent.panel/host/bridge.jsx#L58) — `_errStr(msg)`: возвращает `{"ok":false,"error":"..."}`.
- [bridge.jsx:65-67](../com.aeagent.panel/host/bridge.jsx#L65) — `_errStrRollback(msg)`: тот же error + `"rollback":true`, сигнал диспатчеру сделать Undo для атомарности батча.
- [bridge.jsx:69-71](../com.aeagent.panel/host/bridge.jsx#L69) — `_okStr(jsonBody)`: `{"ok":true,"data":...}`.

**Soft-fail паттерн** (для случаев когда «ошибка» — это нормальная развилка, а не сбой). Tool возвращает **успешный** результат через `_okStr` со структурой типа `{resolved: false, reason: '...', <данные для recovery>}`. UI рендерит зелёную точку (никакой красной плашки), Claude по convention читает `resolved: false` и сам решает что делать (повторный вызов с другими аргументами, обращение к юзеру и т.п.). Применяется в `ae_get_comp_info` при невалидном `compIndex` — возвращается `{resolved: false, reason, available_compositions: [...]}`. Юзер красное не видит, Claude автоматически восстанавливается.
- [bridge.jsx:2107-2124](../com.aeagent.panel/host/bridge.jsx#L2107) — `getCompInfo` soft-fail: `_okStr` с `resolved:false` + `available_compositions` при плохом `compIndex`.

### UI

Failed tool-вызовы в ленту **не попадают** (failed-tool policy, см. [chat.md](./chat.md)). Юзер видит только успешные действия. Если в одном turn'е ВСЕ попытки tools зафейлились — рисуется красный summary chip «Не удалось выполнить запрос» с заглушкой кнопки «Отправить репорт». Сами `errorText` сохраняются в store-events для диагностики.
- [chat.js:1111-1114](../com.aeagent.panel/client/js/chat.js#L1111) — `finalizeBlock`: для cancelled — «Запрос остановлен», для full-fail — `makeEndChip('error', 'Не удалось выполнить запрос', ...)`.
- [chat.js:1200-1224](../com.aeagent.panel/client/js/chat.js#L1200) — `makeEndChip`: standalone end-row для cancelled / fully-failed turn'ов, крестик-иконка + кнопка «Отправить репорт».

### CLI-level errors

Если `claude`-процесс падает с code !== 0 → `onError(err)`. Если turn открыт — формируется error-event и финализируется turn. Если turn'а нет — синтетический создаётся.
- [cli.js:218-226](../com.aeagent.panel/client/js/cli.js#L218) — `child.on('exit', ...)`: на `code !== 0` зовёт `onError` с Error (хвост stderr) + `onExit`.

### Cancellation

- Send-кнопка → красная stop.
- `Cli.abort()` → `process.kill()`.
- Флаг `userAborted` подавляет ложный «exited with code null».
- Если активный tool успел запуститься — событие переходит в `cancelled` state. Иначе синтетический cancelled-event добавляется в turn.
- [chat.js:196-203](../com.aeagent.panel/client/js/chat.js#L196) — пометка активного события как `cancelled` + `finalizeBlock({cancelled:true})`.

### Bootstrap errors

Восемь boot-state div'ов (см. [Bootstrap-флоу](#bootstrap-флоу)) переключаются в зависимости от стадии. При фатальной ошибке probe — `state-bootfailed` с диагностикой + retry-кнопкой. При фейле логина — `state-loginfailed` с retry. Auto-download CLI имеет свой `state-downloading` с live-логом PS-вывода.
- [main.js:166-184](../com.aeagent.panel/client/js/main.js#L166) — `bootstrapStart()`: маппинг событий bootstrap'а на состояния (`PROBING`/`DOWNLOADING`/`FAILED`) + `.catch` → `bootfailed`.
- [main.js:133-145](../com.aeagent.panel/client/js/main.js#L133) — `startLogin()`: `.catch` → пишет сообщение в `loginFailMsg` и показывает `loginfailed`.

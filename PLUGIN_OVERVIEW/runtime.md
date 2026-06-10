# Runtime

_Жизненный цикл панели: bootstrap бинаря → OAuth-логин → CLI-runner → MCP-сервер._

[← навигатор](./README.md)

## Куда смотреть
- Bootstrap (probe бинаря + auto-download) — `bootstrap.js` (`ensureClaudeBinary`, `probe`)
- Auth (status/login/logout) — `auth.js` (`detectAuth`, `triggerLogin`, `logout`)
- CLI-runner (спавн `claude -p` + парсинг stream-json) — `cli.js` (`runTurn`)
- System prompt (блоки + template-vars) — `cli.js` (`renderSystemPrompt`, `buildVisionRule`, `buildMentionsRule`)
- Отмена turn'а — `cli.js` (`abort`, флаг `userAborted` в `chat.js`)
- MCP-сервер (HTTP loopback, регистрация tools) — `mcp_server.js` (`start`, `registerTools`, `handleOneRequest`)
- Wiring (state-машина boot→auth→chat) — `main.js` (`bootstrapStart`, `startAuthCheck`, `enterChat`)
- Пути/версии/PROBE_PATHS — `config.js`

## Важно знать
- cwd CLI пинуется на `PLUGIN_DATA_DIR` — иначе сессии разлетаются по `~/.claude/projects/<cwd>` и теряются при перезапуске AE.
- `Sidebar.init` зовётся ДО bootstrap — UI готов к моменту прихода данных авторизации.
- Логин-спавн БЕЗ `detached` — child наследует input-boost панели и поднимает браузер поверх AE; `spawnLoginSilent`.
- Детекция конца логина двойная: `fs.watch` на ДИРЕКТОРИЮ `~/.claude` (watch файла на Windows нестабилен) + поллер `recheck` каждые 2с как страховка. `recheck` использует `recheckInFlight`-флаг: если предыдущий `detectAuth()` ещё не завершился — тик пропускается (без накопления параллельных вызовов).
- При early-exit silent-спавна (<3с, code≠0) или error — fallback на видимое консольное окно (`spawnLoginConsoleFallback`).
- `detectAuth` возвращает **Promise** со строковым дискриминатором `state` (`LOGGED_IN`/`LOGGED_OUT`), а не сырой `loggedIn:bool`. Внутри — `cp.execFile` (асинхронный), а не `execFileSync`; UI не замирает при проверке авторизации на старте и в login-поллере. Искусственная пауза 200мс при boot убрана.
- MCP stateless: свежие `McpServer`+`transport` на КАЖДЫЙ запрос (`handleOneRequest`) — требование SDK, иначе `tools/list` падает.
- Vision frame reads и удаление PNG-временников — `fs.readFile`/`fs.unlink` (async), без блокировки event loop.
- `cleanupStaleConfigs` (удаление старых `aeagent-mcp-*.json` из tmpdir) откладывается на 1с после старта и выполняется через `fs.readdir`/`fs.stat`/`fs.unlink` (async).
- MCP только loopback (`127.0.0.1`/`::1`/`::ffff:127.0.0.1`), порт динамический (`listen(0)`), иначе HTTP 403.
- CLI коннектится к MCP не по HTTP, а через stdio-прокси `mcp_bridge.js` — обход 60с-таймаута Claude CLI на HTTP tool-call (нужен для долгого `ae_ask_user`).
- Если `Mcp.start()` упал — `doInitChat(null)`: чат стартует без AE-tools (graceful fallback), не падает.
- System prompt = блоки `ru`/`en` с template-переменными (`{{vision_rule}}`, `{{mentions_rule}}`) — новые сквозные правила добавлять туда.
- `--disallowed-tools` глушит встроенные tools Claude (Bash/Read/Write/Web/AskUserQuestion/Task-семейство/TodoWrite/ToolSearch) — Claude работает с AE только через `ae_*` (вместо встроенного AskUserQuestion — свой `ae_ask_user`); полный список в `cli.js`.
- Подсказки про конкретные tools живут в их `description`, НЕ в system prompt.
- Soft-fail: tool может вернуть успех с `resolved:false` (развилка), а не ошибку — Claude сам восстанавливается.
- Упавшие tool-ы намеренно НЕ попадают в ленту; turn, где всё упало — красная end-плашка (`chat.js`).
- Mid-tool abort не прерывает ExtendScript (нет cancellation API) — `userAborted` просто игнорирует пришедший результат.

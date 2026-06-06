# AE-AI-Agent — навигатор по документации (v1.1.2)

Входная точка. Тонкий указатель: что это, где лежит код, как он работает и куда идти за деталями.

## Что это

**AE-AI-Agent** — CEP-плагин для Adobe After Effects 2026 (Windows). В AE появляется панель с чатом: юзер (моушн-дизайнер, не программист) пишет промпт на естественном языке («сделай этот слой как тот», «создай фон»). Плагин общается с моделью **Claude** через локально установленный CLI-клиент Anthropic'а (`claude` в PATH), модель дёргает MCP-инструменты, а те исполняют действия в AE через ExtendScript-bridge. Авторизация — через OAuth Pro/Max-подписку Anthropic'а, без API-ключа: используется уже залогиненная сессия Claude CLI.

Полный перечень того, что плагин умеет в AE (слои, transform, кейфреймы и easing, эффекты, выражения, маски, shape-пути, текст-аниматоры, Time Remap, маркеры, vision-рендер, read-only исследование проекта, escape-hatch `ae_eval_jsx`) — в [tools.md](./tools.md).

## Карта кода

Реальная структура `com.aeagent.panel/` (плюс корневые доки и скрипты).

| Папка / файл | Назначение |
| --- | --- |
| `PLUGIN_OVERVIEW/` | Документация (эта папка): навигатор `README.md` + профильные доки |
| `BACKLOG.md` | План будущих фич |
| `docs/`, `scripts/` | Доп. документация; install-dev / probe-claude / uninstall-dev (PS1) |
| `com.aeagent.panel/` | Собственно CEP-extension |
| `com.aeagent.panel/CSXS/manifest.xml` | CEP-манифест: ID, версии, panel-параметры |
| `com.aeagent.panel/package.json` | Зависимости (MCP SDK / zod), своя версия 0.1.0 |
| `com.aeagent.panel/icons/` | Иконки плагина для AE |
| `com.aeagent.panel/mcp_bridge.js` | stdio↔HTTP JSON-RPC прокси: CLI спавнит как stdio-клиент к локальному MCP-серверу |
| `com.aeagent.panel/scripts/smoke-mcp.js` | Smoke-тест MCP-сервера |
| `com.aeagent.panel/host/bridge.jsx` | ExtendScript bridge — ВСЕ AE-операции (~2400 строк) |
| `com.aeagent.panel/host/jsx_includes/` | Вспомогательные JSX-фрагменты |
| `com.aeagent.panel/client/index.html` | UI shell, подключает скрипты в нужном порядке |
| `com.aeagent.panel/client/lib/CSInterface.js` | Adobe CEP-библиотека (в репо) |
| `com.aeagent.panel/client/css/tokens.css` | Дизайн-токены (цвета, отступы, шрифты) |
| `com.aeagent.panel/client/css/panel.css` | Общие стили компонентов |
| `com.aeagent.panel/client/css/ask_block.css` | Стили ask-блока (single/multi/rank, табы, drag) |
| `com.aeagent.panel/client/js/config.js` | Пути к Claude binary, MIN_CLAUDE_VERSION, install-URL |
| `com.aeagent.panel/client/js/settings.js` | Store настроек над `localStorage['ae_settings_v1']` |
| `com.aeagent.panel/client/js/cs.js` | CSInterface helper (evalScript + JSON parse + ok-валидация) |
| `com.aeagent.panel/client/js/bootstrap.js` | Probe Claude binary + авто-загрузка если не найден |
| `com.aeagent.panel/client/js/auth.js` | OAuth-логин из панели, watcher credentials.json, статус |
| `com.aeagent.panel/client/js/cli.js` | Запуск `claude`, парсинг JSONL stream, system prompt |
| `com.aeagent.panel/client/js/tools_catalog.js` | Single source of truth для всех MCP-tools |
| `com.aeagent.panel/client/js/mcp_server.js` | Локальный HTTP MCP-сервер (stateless, loopback-only) |
| `com.aeagent.panel/client/js/tool_labels.js` | RU-фразы для tool-chip / status-tail из каталога |
| `com.aeagent.panel/client/js/chat_store.js` | Персистенс чатов (`ae_chats_v1`), Store.subscribe |
| `com.aeagent.panel/client/js/attachments_store.js` | Хранилище вложений сообщения (multimodal) |
| `com.aeagent.panel/client/js/ask_bus.js` | Async pending-bus для `ae_ask_user` (Promise + listeners) |
| `com.aeagent.panel/client/js/ask_block.js` | Рендерер ask-блока (single/multi/rank, табы, FLIP drag) |
| `com.aeagent.panel/client/js/sidebar.js` | Drawer: блок аккаунта + блок чатов |
| `com.aeagent.panel/client/js/composer.js` | Input + send, model picker, effort slider, thinking toggle |
| `com.aeagent.panel/client/js/mention_picker.js` | @-mention picker (слои/композиции в инпуте) |
| `com.aeagent.panel/client/js/waiting_player.js` | Lottie-плеер статус-индикатора (state machine) |
| `com.aeagent.panel/client/js/typewriter.js` | Char-by-char reveal текста с паузами |
| `com.aeagent.panel/client/js/markdown.js` | marked + DOMPurify обёртка для рендера ответов |
| `com.aeagent.panel/client/js/usage.js` | Учёт лимитов / usage подписки |
| `com.aeagent.panel/client/js/chat.js` | Основная логика чата, timeline-рендер, send pipeline, multi-chat инвариант |
| `com.aeagent.panel/client/js/main.js` | Wire-up: cep_node-чек, bootstrap, sidebar, composer, chat |

## Как это работает

1. **Bootstrap** — probe Claude binary, авто-загрузка если нет → [runtime.md](./runtime.md).
2. **Auth** — OAuth-логин, watcher credentials.json, детект статуса сессии → [runtime.md](./runtime.md).
3. **Chat** — юзер пишет промпт, формируется сообщение (текст + вложения), уходит в CLI → [chat.md](./chat.md).
4. **CLI** — спавн процесса `claude`, стриминг JSONL, сборка system prompt → [runtime.md](./runtime.md).
5. **MCP** — локальный HTTP MCP-сервер отдаёт каталог tools; модель выбирает и вызывает tool → [tools.md](./tools.md).
6. **Bridge** — tool через `mcp_bridge.js` доходит до `bridge.jsx`, который исполняет операцию в AE → [bridge.md](./bridge.md).

## Сквозные инварианты

- **Multi-chat / chat-scoped UI** — несколько чатов, UI и рендер привязаны к активному чату; не «протекать» между чатами → [rendering.md](./rendering.md).
- **Permission + undo** — действия проходят через подтверждение и группируются для отката → [runtime.md](./runtime.md).
- **Порядок подключения скриптов** (`index.html`): зависимость раньше потребителя — `marked`+`DOMPurify` до `markdown.js`, `config.js` до `cs.js`, `settings.js` до `composer.js`, `tools_catalog.js` до `mcp_server.js`, `ask_bus.js`+`ask_block.js` до `chat.js`; `main.js` — последним.

## Где лежит версия

Версия плагина дублируется в нескольких местах (manifest.xml, бейдж в `index.html`, заголовок этого README и др.) — это сознательное решение. Рецепт корректного бампа — [recipes.md](./recipes.md).

## Ограничения

- Один JSX-вызов = одна activeLabel в status-tail: ExtendScript однопоточный, прогресс долгих операций не приходит — покрывается status-tail (Lottie + activeLabel) и pending tool-chip.
- `activeItem` нестабилен при первом обращении после старта AE / re-open плагина (Vulcan async race) — закрыт цепочкой фолбэков в `_resolveCompAndLayer` → [ae-quirks.md](./ae-quirks.md) (quirk #9).
- Sidebar и popover'ы без анимированной иерархии — намеренно, чтобы не отвлекать.
- Продуктовый backlog (hotkeys, авто-suggestions, локализация UI, multi-provider, Mac, ZXP-релиз) — в `BACKLOG.md`.

## Документация

| Док | О чём |
| --- | --- |
| [runtime.md](./runtime.md) | Рантайм-пайплайн: bootstrap, авторизация, CLI runner, MCP server, permission/undo, error handling |
| [chat.md](./chat.md) | Чат-данные и поведение: хранение, типы сообщений, multimodal, multi-turn, @-mention picker |
| [rendering.md](./rendering.md) | Рендер ответа агента: timeline-блок, Lottie-индикатор, markdown, ask-block + multi-chat инвариант |
| [ui.md](./ui.md) | UI и дизайн: структура DOM, дизайн-токены, топ-бар, sidebar, composer, model picker, settings |
| [bridge.md](./bridge.md) | ExtendScript-мост bridge.jsx: принципы, точка входа, helpers, mutation/read-only методы |
| [ae-quirks.md](./ae-quirks.md) | Эмпирически проверенные особенности AE 2026 ExtendScript |
| [tools.md](./tools.md) | MCP-tools: устройство каталога, полный перечень, логика выбора нужного tool'а |
| [recipes.md](./recipes.md) | How-to рецепты (bump версии, добавить tool…) и контакты по багам |

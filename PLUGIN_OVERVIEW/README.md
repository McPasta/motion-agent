# Motion Agent — навигатор по коду (v1.0.0 Beta)

Точка входа для агента: что это, где лежит код, как он работает, куда идти за деталями.

> **Как пользоваться:** начни с этого файла (карта кода + пайплайн), дальше открывай ТОЛЬКО профильный файл под свою задачу. Не тяни всю папку в контекст.
>
> Эти доки — **навигатор, не копия кода**. Правило: гоча/инвариант = одна строка, указатель = «файл + имя функции» (не номер строки). Построчного пересказа кода тут нет — за деталями идём в сам файл.
>
> **Только текущее состояние.** Папка описывает, как плагин работает СЕЙЧАС, и помогает в нём ориентироваться — больше ничего. Никакой истории изменений и отклонённых решений: это идёт в commit message, не сюда.

## Что это

**Motion Agent** — CEP-плагин для Adobe After Effects 2026 (Windows). В AE появляется панель с чатом: моушн-дизайнер пишет промпт на естественном языке («сделай этот слой как тот»), плагин гоняет его через локальный Claude CLI (`claude` в PATH), модель вызывает MCP-инструменты, а те исполняют действия в AE через ExtendScript-мост `bridge.jsx`. Авторизация — OAuth Pro/Max-подписки Anthropic, без API-ключа: берётся уже залогиненная сессия Claude CLI. Архитектура провайдерная — сейчас один провайдер (Anthropic/Claude), слой спроектирован под расширение → [runtime.md](./runtime.md). Полный список того, что плагин умеет в AE — в [tools.md](./tools.md).

## Карта кода

Структура `com.aeagent.panel/` плюс корневые доки/скрипты.

| Папка / файл | Назначение |
| --- | --- |
| `PLUGIN_OVERVIEW/` | Эта документация: навигатор `README.md` + профильные доки |
| `scripts/` | install-dev / probe-claude / uninstall-dev (PS1) |
| `report-gateway/` | Standalone Cloudflare Worker (приём отчёта → Discord) — **НЕ код плагина** → [runtime.md](./runtime.md) |
| `telemetry-gateway/` | Standalone Cloudflare Worker (приём телем. батчей → D1 SQLite) — **НЕ код плагина** → [runtime.md](./runtime.md) |
| `client/js/telemetry.js` | Анонимная телеметрия ошибок tool-call'ов (`AEAgentTelemetry`) → [runtime.md](./runtime.md) |
| `com.aeagent.panel/CSXS/manifest.xml` | CEP-манифест: ID, версии, параметры панели |
| `com.aeagent.panel/package.json` | npm-зависимости (MCP SDK / zod) + собственная версия пакета (`1.0.0`, `private` — не публикуется) |
| `com.aeagent.panel/mcp_bridge.js` | stdio↔HTTP прокси: CLI как stdio-клиент к локальному MCP-серверу |
| `com.aeagent.panel/host/bridge.jsx` | ExtendScript-мост — ВСЕ AE-операции |
| `com.aeagent.panel/client/index.html` | UI shell, порядок подключения скриптов |
| `client/lib/CSInterface.js` | Adobe CEP-библиотека (вендор, в репо) |
| `client/css/tokens.css`, `panel.css`, `ask_block.css` | Дизайн-токены и стили компонентов |
| `client/js/config.js` | Пути к Claude binary, MIN_CLAUDE_VERSION, install-URL; флаги `DEBUG` (DevTools-логи), `DEV_MODE` (служебные кнопки в slash-меню), `TELEMETRY_ENABLED` / `TELEMETRY_GATEWAY_URL` |
| `client/js/settings.js` | Store настроек над `localStorage` |
| `client/js/cs.js` | CSInterface-хелпер (`evalScript` + JSON-parse + ok-валидация) |
| `client/js/providers/bootstrap_factory.js` | Фабрика bootstrap-экземпляров: probe→download (`AEAgentBootstrapFactory`) |
| `client/js/providers/auth_factory.js` | Фабрика auth-экземпляров: detect + login-watch (`AEAgentAuthFactory`) |
| `client/js/providers/prompt_blocks.js` | Блоки system prompt + рендер (`AEAgentPrompt`) |
| `client/js/providers/provider_registry.js` | Реестр провайдеров, активный провайдер (`AEAgentProviders`) |
| `client/js/providers/provider_anthropic.js` | Anthropic-провайдер: argv, парсер, каталог моделей |
| `client/js/providers/provider_runner.js` | Провайдер-агностичный runner turn'а (`AEAgentRunner`) |
| `client/js/bootstrap.js` | Тонкая Anthropic-обёртка над `makeBootstrap`; публичный API `AEAgentBootstrap` без изменений |
| `client/js/auth.js` | Тонкая Anthropic-обёртка над `makeAuth`; Claude-специфика detect/login-args; публичный API `AEAgentAuth` без изменений |
| `client/js/cli.js` | Временный алиас совместимости `AEAgentCli = AEAgentRunner` |
| `client/js/tools_catalog.js` | Single source of truth для всех MCP-tools |
| `client/js/mcp_server.js` | Локальный HTTP MCP-сервер (stateless, loopback-only) |
| `client/js/tool_labels.js` | RU-фразы для tool-chip / status-tail из каталога |
| `client/js/chat_store.js` | Персистенс чатов (диск: один файл на чат + `index.json`), Store.subscribe |
| `client/js/attachments_store.js` | Хранилище вложений сообщения (multimodal) |
| `client/js/ask_bus.js`, `ask_block.js` | `ae_ask_user`: async-шина + рендер ask-блока |
| `client/js/sidebar.js` | Drawer: блок аккаунта + блок чатов |
| `client/js/composer.js` | Инпут+send, пикер модели, effort, thinking-тоггл |
| `client/js/mention_picker.js` | @-mention пикер (слои/композиции в инпуте) |
| `client/js/waiting_player.js` | Lottie-плеер статус-индикатора |
| `client/js/typewriter.js` | Поштучный reveal текста с паузами |
| `client/js/markdown.js` | marked + DOMPurify обёртка |
| `client/js/usage.js` | Учёт лимитов / usage подписки |
| `client/js/prompt_guard.js` | Output guard: детерминированный фильтр дословных утечек промпта/каталога (`AEAgentPromptGuard`) |
| `client/js/chat.js` | Логика чата, timeline-рендер, send-пайплайн |
| `client/js/report_log.js` | Ring-буфер последних console/error-строк (`AEAgentReportLog`); грузится ПЕРВЫМ → [runtime.md](./runtime.md) |
| `client/js/report_data.js` | Сборщик отчёта + privacy-скраббер (`AEAgentReportData`) → [runtime.md](./runtime.md) |
| `client/js/report_send.js` | Транспорт отчёта: POST на gateway или фолбэк в .txt (`AEAgentReportSend`) → [runtime.md](./runtime.md) |
| `client/js/report_ui.js` | Диалог «Сообщить о проблеме» (`AEAgentReport.open`) → [ui.md](./ui.md) |
| `client/js/contact_ui.js` | Диалог «Связаться» (`AEAgentContact.open`) → [ui.md](./ui.md) |
| `client/js/main.js` | Wire-up: cep_node-чек, bootstrap, sidebar, composer, chat |

## Важные моменты при работе с проектом:
- У After Effects есть своя специфика, которая описана в файле [ae-quirks.md](./ae-quirks.md), знание этих особенностей поможет избежать типичных ошибок и сэкономить время на их поиск
- **Локализация:** любой видимый пользователю текст обязан иметь и русскую, и английскую версию. Переводы — в [`localization.js`](../com.aeagent.panel/client/js/localization.js): каждая фраза это `{ ru, en }` под ключом `group.key`, в UI берётся через `AEAgentL10n.t('group.key', { параметры })` (RU — источник правды). Текст, который видит МОДЕЛЬ (system prompt, tool-`description`), сюда НЕ относится — он в `prompt_blocks.js` / `tools_catalog.js` и только на английском.

## Как это работает

Пайплайн от загрузки до действия в AE:

1. **Bootstrap** — проба Claude binary, авто-загрузка если нет → [runtime.md](./runtime.md)
2. **Auth** — OAuth-логин, watcher credentials, статус сессии → [runtime.md](./runtime.md)
3. **Chat** — юзер пишет промпт (текст + вложения), уходит в CLI → [chat.md](./chat.md)
4. **Turn** — `AEAgentRunner.runTurn` (провайдер-агностичный) рендерит system prompt, берёт у активного провайдера дескриптор спавна и парсер, спавнит и диспатчит события → [runtime.md](./runtime.md)
5. **MCP** — локальный сервер отдаёт каталог tools; модель выбирает и вызывает → [tools.md](./tools.md)
6. **Bridge** — вызов доходит до `bridge.jsx`, тот исполняет операцию в AE → [bridge.md](./bridge.md)

**Жизнь одного tool-call:** запись в `tools_catalog.js` → `mcp_server.js` отдаёт её Claude → модель вызывает → `cs.js` (`evalScript`) → метод в `bridge.jsx` → результат событием в `chat.js` → рендер в ленте ([rendering.md](./rendering.md)).

**Отчёт о проблеме / связь:** на красной плашке упавшего turn'а — кнопка «Сообщить о проблеме» ([chat.md](./chat.md)); открывает диалог ([ui.md](./ui.md)), который собирает обезличенный отчёт и шлёт через цепочку **Плагин → Cloudflare Worker → Discord** (URL вебхука держится секретом на сервере, не в плагине; при недоступности — фолбэк в локальный .txt). Отдельно ссылка «Связаться» в подвале сайдбара открывает диалог контакта без бэкенда. Бэкенд — два отдельных Cloudflare Worker'а: `report-gateway/` (кнопка «Сообщить») и `telemetry-gateway/` (анонимная телеметрия ошибок) — разделены намеренно, чтобы правки телеметрии никогда не задевали живые репорты. Детали — [runtime.md](./runtime.md).

## Сквозные инварианты

- **Multi-chat** — несколько чатов; UI и рендер привязаны к активному чату, не «протекают» между ними → [rendering.md](./rendering.md).
- **Permission + undo** — mutation-действия проходят подтверждение и группируются в один Ctrl+Z → [tools.md](./tools.md), [runtime.md](./runtime.md).
- **Порядок скриптов** (`index.html`): зависимость раньше потребителя — `marked`+`DOMPurify` до `markdown.js`, `config.js` до `cs.js`, `tools_catalog.js` до `mcp_server.js`, `main.js` последним. Провайдерный слой: `bootstrap_factory` + `auth_factory` ДО `bootstrap.js`/`auth.js`; затем `prompt_blocks` + `provider_registry` + `provider_anthropic` + `provider_runner` ДО `cli.js` (алиас). `prompt_guard.js` загружается после `provider_runner.js`/`cli.js` и `tools_catalog.js` (источники корпуса) и до `chat.js` (потребитель). `report_log.js` грузится ПЕРВЫМ из всех app-модулей (ловит логи с самого старта, не зависит от `Config`); `report_data/send/telemetry/ui` + `contact_ui` — после `chat_store.js`.

## Версия

Версия дублируется в нескольких местах (manifest, бейдж в `index.html`, заголовок этого README) — сознательно, единого источника нет. Как бампать — [recipes.md](./recipes.md).

## Ограничения

- ExtendScript однопоточный: прогресс долгих операций не приходит — закрыт status-tail (Lottie + active-label).
- `activeItem` нестабилен при первом обращении после старта AE — закрыт фолбэками в `bridge.jsx` → [ae-quirks.md](./ae-quirks.md) (quirk #9).

## Документация

| Док | О чём |
| --- | --- |
| [runtime.md](./runtime.md) | Рантайм: bootstrap, авторизация, CLI runner, MCP server, permission/undo |
| [chat.md](./chat.md) | Чат-данные: хранение, типы сообщений, multimodal, multi-turn, @-mention |
| [rendering.md](./rendering.md) | Рендер ответа: timeline-блок, Lottie-индикатор, markdown, multi-chat |
| [ui.md](./ui.md) | UI/дизайн: DOM, токены, топ-бар, sidebar, composer, model picker |
| [bridge.md](./bridge.md) | ExtendScript-мост: принципы, диспетчер, helpers, mutation/read-only |
| [ae-quirks.md](./ae-quirks.md) | Эмпирические особенности AE 2026 ExtendScript |
| [tools.md](./tools.md) | MCP-tools: устройство каталога, логика выбора инструмента |
| [recipes.md](./recipes.md) | How-to (bump версии, добавить tool…) и диагностика багов |

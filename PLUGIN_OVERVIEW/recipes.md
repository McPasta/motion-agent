# Recipes и контакты по багам

_Что покрывает: пошаговые рецепты типовых правок (bump версии, новый MCP-tool, UI assistant-block, чат-стор, expression-серилизация) и порядок диагностики при нестандартном поведении._

[← навигатор](./README.md)

## Recipes

### Bump product version (1.1.2 → 1.1.3 и т.д.)

**Текущая версия:** `v1.1.2`. При выпуске новой версии менять во ВСЕХ перечисленных местах — это сознательное решение, единого источника версии нет.

Чеклист:

1. **`com.aeagent.panel/CSXS/manifest.xml`** — два атрибута:
   - `ExtensionBundleVersion="X.Y.Z"` — [manifest.xml:4](../com.aeagent.panel/CSXS/manifest.xml#L4)
   - `<Extension Id="..." Version="X.Y.Z"/>` — [manifest.xml:8](../com.aeagent.panel/CSXS/manifest.xml#L8)
2. **`com.aeagent.panel/client/index.html`** — `<span class="ver tabular">vX.Y.Z</span>` в топ-баре — [index.html:32](../com.aeagent.panel/client/index.html#L32)
3. **`PLUGIN_OVERVIEW/README.md`** — заголовок (`# AE-AI-Agent — навигатор по документации (vX.Y.Z)`) + любые упоминания «vX.Y.Z» в доках папки `PLUGIN_OVERVIEW/` (grep по папке).

**Что НЕ менять:**

- `com.aeagent.panel/package.json` — это `version` MCP-зависимостей, имеет независимую версию `0.1.0`. Не относится к продукт-версии.
- `BACKLOG.md` — там есть только историческая ссылка `baseline v1.0.1` в одном месте, она маркер git-baseline и не должна обновляться.

После Git-релиза (когда репозиторий заведён) это можно автоматизировать одним sed-скриптом или коммитом «bump version».

### Добавить новый bounded MCP-tool

1. В `bridge.jsx` — функция `AEAgent.<methodName> = function(args) {...}`. Возвращает `_okStr(_stringify(...))` или бросает `Error`. Хелперы сериализации/ответа: [bridge.jsx:25](../com.aeagent.panel/host/bridge.jsx#L25) (`_stringify`), [bridge.jsx:69](../com.aeagent.panel/host/bridge.jsx#L69) (`_okStr`).
2. Бамп `aeagent_loaded()` — `aeagent_bridge_v<N+1>` происходит **автоматически** через pre-commit hook (`.git/hooks/pre-commit`) при коммите изменений в `bridge.jsx`. Вручную бампать не нужно. Текущая версия моста — [bridge.jsx:2400](../com.aeagent.panel/host/bridge.jsx#L2400).
3. В `tools_catalog.js` — новая запись `{name: 'ae_xxx', mutation: true|false, jsxMethod: 'methodName', title, description, inputSchema, labels: {active, done}}`. Пример записи: [tools_catalog.js:34](../com.aeagent.panel/client/js/tools_catalog.js#L34). **`mutation:` обязательно** — без него `mcp_server` упадёт при регистрации с явной ошибкой. Семантика поля: `mutation: true` оборачивает вызов в `app.beginUndoGroup` (один Ctrl+Z) — [tools_catalog.js:5](../com.aeagent.panel/client/js/tools_catalog.js#L5).
4. Готово. Перезагрузить панель.

### Изменить UI assistant-block / timeline

- **Текст подписей tool-chip'ов и status-tail:** `tool_labels.js` — резолвер, читающий `labels` из `tools_catalog.js`; новые лейблы добавляются в каталог-запись, НЕ сюда — [tool_labels.js:12](../com.aeagent.panel/client/js/tool_labels.js#L12) (`resolve`), [tool_labels.js:18](../com.aeagent.panel/client/js/tool_labels.js#L18) (`activeLabel`), [tool_labels.js:24](../com.aeagent.panel/client/js/tool_labels.js#L24) (`doneLabel`). Просто отредактируй `labels.active`/`labels.done` в нужной записи каталога.
- **Поведение:** `chat.js` — функции:
  - [chat.js:868](../com.aeagent.panel/client/js/chat.js#L868) — `addAssistantBlock`
  - [chat.js:1005](../com.aeagent.panel/client/js/chat.js#L1005) — `appendTextStepDelta`
  - [chat.js:1037](../com.aeagent.panel/client/js/chat.js#L1037) — `addPendingToolStep`
  - [chat.js:1046](../com.aeagent.panel/client/js/chat.js#L1046) — `revealPendingToolStep`
  - [chat.js:1057](../com.aeagent.panel/client/js/chat.js#L1057) — `removePendingToolStep`
  - [chat.js:1096](../com.aeagent.panel/client/js/chat.js#L1096) — `finalizeBlock`
  - [chat.js:1488](../com.aeagent.panel/client/js/chat.js#L1488) — `rebuildLiveBlock`
  - [chat.js:1437](../com.aeagent.panel/client/js/chat.js#L1437) — `renderFinalizedBlock`
- **Typewriter (скорость, паузы, курсор):** `typewriter.js` — параметры `cps` (по умолчанию 75), `pauseSentenceMs` (125), `pauseParaMs` (150) — [typewriter.js:34](../com.aeagent.panel/client/js/typewriter.js#L34).
- **Стили:** `panel.css` — селекторы `.asst-block`, `.asst-steps`, `.asst-step`, `.asst-tool-chip`, `.asst-status-tail`, `.tw-cursor`.

См. также детали рендера ответов в [rendering.md](./rendering.md) и устройство чата в [chat.md](./chat.md).

### Поправить something в чате-сторе

`chat_store.js` — все CRUD-функции экспонируются через `AEAgentChatStore` — [chat_store.js:386](../com.aeagent.panel/client/js/chat_store.js#L386).

**Внимание к `lastTurn(c)`** — [chat_store.js:256](../com.aeagent.panel/client/js/chat_store.js#L256) — это hot-path; любое изменение влияет на персистенс всех событий (как text-, так и tool-event'ов одного turn'а).

Миграция со старого формата (separate `'asst'` messages) выполняется в `migrateMessages()` — [chat_store.js:35](../com.aeagent.panel/client/js/chat_store.js#L35) — при `load()` — [chat_store.js:15](../com.aeagent.panel/client/js/chat_store.js#L15). Если будешь менять схему ещё раз, добавь новую ступень миграции, не ломая существующую.

### Развернуть pre-expression снова в `prop.value` (если нужно)

В `_serializeNode` — [bridge.jsx:1908](../com.aeagent.panel/host/bridge.jsx#L1908) — внутри isLeaf-ветки около `if (hasExpr)` — [bridge.jsx:1921](../com.aeagent.panel/host/bridge.jsx#L1921) — заменить `prop.valueAtTime(0, true)` ([bridge.jsx:1922](../com.aeagent.panel/host/bridge.jsx#L1922)) обратно на `prop.value`. Причина текущего поведения: для свойств с выражением нужно получить именно базовое значение до выражения (`valueAtTime(0, true)`). Откат сломает чтение expression-driven свойств в `ae_get_layer_info` — НЕ делать без надобности. Подробнее об особенностях ExtendScript — [ae-quirks.md](./ae-quirks.md).

## Контакты по багам / ошибкам

При нестандартном поведении:

1. **Открой Диагностику** (через `+` в `.composer-bar`) — модалка `openDiagModal` ([composer.js:1243](../com.aeagent.panel/client/js/composer.js#L1243), биндинг кнопки — [composer.js:1167](../com.aeagent.panel/client/js/composer.js#L1167)). Покажет host info, путь к Claude binary, версию, mcp port, bootstrap-лог (берётся из скрытого элемента `#diag`, который наполняет [main.js:11](../com.aeagent.panel/client/js/main.js#L11)).
2. **Посмотри CEP DevTools.** Чтобы включить — нужен registry-флаг `PlayerDebugMode = 1` (на Windows: `HKEY_CURRENT_USER\Software\Adobe\CSXS.<version>`). Это делает `scripts/install-dev.ps1` автоматически при установке dev-версии для CSXS.10..12 (AE 2022..2026) — [install-dev.ps1:49](../scripts/install-dev.ps1#L49). Console в DevTools покажет все JS-ошибки и MCP-обмен.
3. **Bridge errors всегда в формате `outer: <message>`** — формируются в catch-обёртке диспетчера моста: [bridge.jsx:2387](../com.aeagent.panel/host/bridge.jsx#L2387). Их можно достать через DevTools console; failed tool-event'ы остаются в store с полем `errorText` — [chat_store.js:352](../com.aeagent.panel/client/js/chat_store.js#L352).

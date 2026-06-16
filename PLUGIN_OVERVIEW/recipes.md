# Recipes — типовые правки

_Как сделать частые вещи: куда идти и что не сломать. Указатели по именам функций, не по номерам строк._

[← навигатор](./README.md)

## Бамп версии (vX.Y.Z)

Единого источника версии нет — менять во всех местах:

- `CSXS/manifest.xml` — `ExtensionBundleVersion` и `Version` у `<Extension>` (только числовой `X.Y.Z`; суффикс `Beta` манифест не примет)
- `client/index.html` — `<span class="ver">` в топ-баре (человекочитаемый ярлык, напр. `v1.0.0 Beta` — суффикс живёт только тут)
- `PLUGIN_OVERVIEW/README.md` — заголовок + grep по папке на `vX.Y.Z`

НЕ обязательно: `package.json` `version` — собственная версия npm-пакета (`private`, не публикуется, на плагин не влияет); для релиза выровнена с продуктом (`1.0.0`).

## Новый MCP-tool

1. Метод в `bridge.jsx`: `AEAgent.<name> = function (args) {…}` — возвращает `_okStr(_stringify(...))` или бросает `Error`.
2. Запись в `tools_catalog.js`: `mutation` (**обязательно** — иначе `mcp_server` упадёт при регистрации; решает undo-обёртку), `jsxMethod`, `inputSchema`, `labels`.
3. Версия моста (`aeagent_bridge_vN`) бампается сама — pre-commit hook при коммите `bridge.jsx`.
4. Перезагрузить панель. `mcp_server.js` / `tool_labels.js` трогать не нужно.

## Поменять assistant-блок (лента ответа)

- Текст чипов/статуса — `labels` в записи `tools_catalog.js`, НЕ в `tool_labels.js` (он только резолвит).
- Поведение — `chat.js`: `addAssistantBlock`, `appendTextStepDelta`, `finalizeBlock`, `rebuildLiveBlock`, `renderFinalizedBlock`.
- Скорость/паузы печати — параметры в `typewriter.js`.
- Стили — `panel.css` (селекторы `.asst-*`).

## Чат-стор

API — `AEAgentChatStore` в `chat_store.js`. `lastTurn()` — hot-path, влияет на персистенс всех событий turn-а. Миграция формата — `migrateMessages` при `load()`: меняешь схему — добавь ступень, не ломая старые.

## Диагностика бага

1. **Диагностика** — `openDiagModal` (host, путь/версия Claude, MCP-порт, bootstrap-лог). Вход: slash-меню (`/`), кнопка видна только при `Config.DEV_MODE: true` в `config.js`.
2. **CEP DevTools** — нужен `PlayerDebugMode=1` (ставит `scripts/install-dev.ps1`). В консоли — JS-ошибки и MCP-обмен.
3. **Ошибки моста** — формат `outer: <message>`; упавшие tool-ы лежат в store с `errorText`.

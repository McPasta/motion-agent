# Tools

_MCP-инструменты `ae_*`: устройство каталога и логика выбора tool'а Claude'ом._

[← навигатор](./README.md)

## Куда смотреть
- Каталог (single source of truth для всех tools) — `tools_catalog.js` (массив `TOOLS`)
- Header-комментарий с расшифровкой полей записи — `tools_catalog.js` (вверху файла)
- Экспорт — `tools_catalog.js`: `global.AEAgentTools` (массив), `global.AEAgentToolsByName` (мапа `name → запись`)
- Регистрация в MCP — `mcp_server.js` (`registerTools`)
- RU-лейблы статус-строки — `tool_labels.js` (`AEAgentToolLabels.active/done/stripPrefix`)
- System prompt + биас выбора tool'а — `cli.js` (`SYSTEM_PROMPT_BLOCKS`, `renderSystemPrompt`); vision-правило — `buildVisionRule`
- JSX-реализация каждого метода — `host/bridge.jsx` → [bridge.md](./bridge.md)

Категории tools (имена и схемы — в каталоге, не дублирую): read-only исследование, создание слоёв (text/shape/camera/light), `ae_set_property`, keyframes (`ae_set_keyframe`), expressions, эффекты, маски, shape-path, текст-аниматоры, time remap, vision (`ae_render_comp_frames`), `ae_ask_user`, escape hatch (`ae_eval_jsx`).

## Важно знать
- `mutation: true|false` ОБЯЗАТЕЛЕН в каждой записи — иначе `mcp_server` падает при регистрации; единственный источник правды для undo-обёртки в bridge.
- Добавить tool = одна запись в `tools_catalog.js` + один метод в `bridge.jsx`; `mcp_server`/`tool_labels` трогать не нужно (только бамп версии).
- Все mutation-tool-ы принимают `operations[]` — 1 round-trip на N операций, батч атомарен; исключение — `ae_eval_jsx` (без массива).
- Read-only tool-ы lean-by-default: минимум полей, расширяются opt-in ключами `include`.
- `description` записи — главный канал общения с Claude (по нему модель выбирает tool); принцип pull-not-push: суть и механика, не списки триггеров.
- `name`/`title`/`description` каждого tool + все строки `ASK_TEXTS` автоматически попадают в корпус output guard'а через `AEAgentToolsCorpusTexts()` — новый tool накрывается защитой без дополнительных шагов. **Исключение:** короткие `.describe()` строки inputSchema-параметров (каждая <100 символов, не могут заполнить скользящее окно) в корпус НЕ входят; их покрывает Layer-1 prompt-правило.
- `inputSchema` — это функция `fn(z) => shape` (lazy, строится когда `mcp_server` загрузил zod), не готовая zod-схема.
- Vision-tool скрыт от Claude при выключенном глазе в композере (фильтр в `registerTools` по `VISION_TOOLS`).
- CLI глушит встроенные tools Claude'а через `--disallowed-tools` — модель видит только `ae_*` → [runtime.md](./runtime.md).

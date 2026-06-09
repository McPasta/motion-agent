# Чат-система

_Хранение чатов, multi-turn-память, @-mention picker, вложения._

[← навигатор](./README.md)

## Куда смотреть
- Персистенс чатов (localStorage) — `chat_store.js` (`AEAgentChatStore`)
- Отправка / стрим / разбор событий — `chat.js` + `cli.js`
- @-mention picker (дерево comps→layers) — `mention_picker.js`
- @-trigger, вставка chip, display/structured — `composer.js` (`walkText`)
- Вложения (диск + content-блоки) — `attachments_store.js`

## Важно знать
- Ключ `ae_chats_v1`; чат = `{id, title, sessionId, mentionsLatched, messages, usage}`; `id` — `'t'`+таймстамп+рандом base36 (`genId`).
- Multi-turn — CLI с `--resume <sessionId>`; требует стабильного cwd, поэтому спавн с `cwd: Config.PLUGIN_DATA_DIR` (иначе сессии расползаются и `--resume` ловит «No conversation found»).
- `sessionId` извлекается из `system`- и `result`-event'ов стрима, кладётся через `setSessionId`.
- Title авто из первого user-сообщения (обрезка до 40 символов), пока `titleFromUser` не выставлен (`addMessage`).
- `lastTurn()` — hot-path; стоп на role `user` (граница хода), НЕ на тексте: проза между tool-ами принадлежит тому же turn-у. Роль `asst` мертва — legacy мигрирует в `turn` при `load()`.
- `mentionsLatched` — sticky-флаг на чат: раз @-mention был — `buildMentionsRule` держит правило в промпте до конца чата, иначе system prompt скачет и сбрасывает кэш-префикс.
- @-mention chip несёт `data-mref` refData: `t:'comp'|'layer'` + `compId`/`compIndex`/`layerId`/`layerIndex` (стабильные item-ID для скриптов, 1-based индексы для `ae_*`) — контракт chip↔Claude.
- При закрытии плагина незавершённые turn-ы при `load()` мигрируют в `cancelled` + synthetic `_user_cancel`, pending `ask` получают answer-заглушку (`cleanupActiveOnBoot`).
- Есть вложения → CLI спавнится с `--input-format stream-json`, сообщение идёт в stdin; иначе быстрый `-p <text>`.

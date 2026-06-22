# Чат-система

_Хранение чатов, multi-turn-память, @-mention picker, вложения._

[← навигатор](./README.md)

## Куда смотреть
- Персистенс чатов (диск) — `chat_store.js` (`AEAgentChatStore`)
- Отправка / стрим / разбор событий — `chat.js` + `cli.js`
- @-mention picker (дерево comps→layers) — `mention_picker.js`
- @-trigger, вставка chip, display/structured — `composer.js` (`walkText`)
- Вложения (диск + content-блоки) — `attachments_store.js`
- Кнопка «Сообщить о проблеме» на красной плашке — `chat.js` (`makeEndChip`); закрепление turn'а — `chat_store.js` (`markTurnReported`, `lastTurnOf`). Сам диалог/пайплайн — [ui.md](./ui.md) / [runtime.md](./runtime.md)
- Телеметрия tool-call ошибок — `telemetry.js` (`AEAgentTelemetry`) → [runtime.md](./runtime.md)

## Важно знать
- **Хранилище чатов на диске:** один JSON-файл на чат + `index.json` в `Config.CHATS_DIR` (`%LOCALAPPDATA%\AE-AI-Agent\chats`). Запись атомарная (tmp+rename), дебаунс 250мс, синхронный сброс при `beforeunload`. Старый `localStorage`-блоб `ae_chats_v1` остаётся как бэкап (одноразовая миграция при первом старте; блоб не удаляется и не модифицируется).
- **Ленивая загрузка:** при boot читаются только `index.json` + активный чат; остальные грузятся по первому обращению. Загруженные объекты никогда не перезагружаются — ссылки на события стабильны на всю сессию (требуется для WeakMap-кэша markdown в `chat.js`).
- **Пустые чаты** — только в памяти (никакого файла/записи в index); материализуются на диске при первом добавлении сообщения.
- Чат = `{id, title, sessionId, mentionsLatched, messages, usage, promptLang?}`; `id` — `'t'`+таймстамп+рандом base36 (`genId`).
- **`promptLang`:** язык системного промпта фиксируется при первой отправке сообщения в чате. Смена языка интерфейса не меняет `promptLang` существующего чата — кэш prompt-prefix не сбрасывается. Новые чаты берут текущий язык UI.
- Multi-turn — CLI с `--resume <sessionId>`; требует стабильного cwd, поэтому спавн с `cwd: Config.PLUGIN_DATA_DIR` (иначе сессии расползаются и `--resume` ловит «No conversation found»).
- `sessionId` извлекается из `system`- и `result`-event'ов стрима, кладётся через `setSessionId`.
- Title авто из первого user-сообщения (обрезка до 40 символов), пока `titleFromUser` не выставлен (`addMessage`).
- `lastTurn()` — hot-path; стоп на role `user` (граница хода), НЕ на тексте: проза между tool-ами принадлежит тому же turn-у. Роль `asst` мертва — legacy мигрирует в `turn` при `load()`.
- `mentionsLatched` — sticky-флаг на чат: раз @-mention был — `buildMentionsRule` держит правило в промпте до конца чата, иначе system prompt скачет и сбрасывает кэш-префикс.
- @-mention chip несёт `data-mref` refData: `t:'comp'|'layer'` + `compId`/`compIndex`/`layerId`/`layerIndex` — контракт chip↔Claude. Адресация по **стабильным id** (индекс — только запасной): и `ae_*`, и скрипты предпочитают `compId`/`layerId` (`buildMentionsRule`). `expandChipRef` для слоя отдаёт и `compId` — без него слой по id не найти (ищется перебором внутри своей композиции).
- Сохранённое сообщение несёт опц. `mentions` (ярлыки чипов) — пузырь перерисовывает их `.mention-chip`'ом (`appendTextWithMentions` в `chat.js`); у сообщений до этой фичи поля нет → обычный текст.
- При закрытии плагина незавершённые turn-ы при `load()` мигрируют в `cancelled` + synthetic `_user_cancel`, pending `ask` получают answer-заглушку (`cleanupChat` вызывается при boot для активного чата и лениво для остальных).
- Семья синтетических cancel-маркеров: `_user_cancel`, `_subscription_cancel`, `_guard_cancel` (guard-trip). Все три — не ошибка, перекрашивают turn в «отменён».
- `interrupt`-сообщение может нести опциональный `labelKey` — `rerenderFromStore` по нему локализует плашку при смене языка (раньше текст был статичным).
- `Store.removeTrailingTextEvent` — удаляет последний text-event из store (используется guard'ом, чтобы не сохранять частично утёкший текст).
- Есть вложения → CLI спавнится с `--input-format stream-json`, сообщение идёт в stdin; иначе быстрый `-p <text>`. Сохранение файлов вложений на диск — `fs.writeFile` (async), не блокирует UI.
- **`ae_ask_user`:** `description` и input schema двуязычные — в `tools_catalog.js` два параллельных блока `ASK_TEXTS` (ru/en); язык выбирается по `promptLang` активного чата в `mcp_server.registerTools`. Единственный локализованный tool в каталоге.
- Сломанные/пустые файлы чатов при boot помечаются `meta.broken` и скрываются из UI; индекс при corrupt-index проводит recovery scan директории.
- **Кнопка отчёта на красной плашке:** `makeEndChip(kind, text, errorDetails, turnMeta)` — для error-плашек добавляет кнопку «Сообщить о проблеме», зовёт `AEAgentReport.open(errorDetails || text, { onSent })`. `turnMeta = {chatId, turn}` несёт ссылку на упавший turn (`finalizeBlock` достаёт его через `lastTurnOf`). На успешной отправке `onSent` зовёт `Store.markTurnReported(chatId, turn)` и перекрашивает кнопку в inert (класс `is-sent`, подпись `report.btn_sent`). Тот же inert-вид рисуется сразу, если `turn.reported` уже выставлен (после перезагрузки).
- **Закрепление отчёта (`chat_store.js`):** `markTurnReported(id, turn)` ставит `turn.reported=true` + `markDirty` (персист на диск); `lastTurnOf(id)` отдаёт стабильную ссылку на последний turn. **Критично:** `migrateMessages` (гоняется при КАЖДОЙ загрузке чата с диска) теперь ПРОНОСИТ флаг `reported` через пересборку turn-объекта (`if (m.reported) nt.reported = true;`) — раньше он пересобирал turn без него, и метка «отчёт отправлен» терялась при рестарте. Именно поэтому пин переживает перезагрузку.
- **Телеметрия хода:** `AEAgentTelemetry.beginTurn()` в `_continueSend` (вместе с `Guard.beginTurn()`); `recordToolUse(name)` в `onToolUse`; `recordToolResult(name, args, errText)` в `onToolResult` (args берётся из `pendingTools[id]`); `endTurn(outcome, {model, lang})` в `onExit`. Переменная `turnFailed` переносит информацию о падении из `onResult`/`onError` до `onExit` (CLI может слать несколько result-событий, OR-логика: однажды установленный `true` не сбрасывается). Outcome: `userAborted→'aborted'`, `turnFailed→'failed'`, иначе `'ok'`.
- **`finalizeBlock` и потерянный chatId:** функция теперь принимает `opts.chatId` и использует `cid = opts.chatId || processingChatId`. Все вызывающие (`onResult`, `onError`, `spawn-catch`, `finalizeFailure`, `finalizeMaybeSubscription`) передают `chatId`. Причина: к моменту запуска deferred-колбэка (после окончания typewriter) `processingChatId` уже обнулён в `onExit`, из-за чего раньше терялись и `Store.endTurn` (duration не сохранялась), и `Store.lastTurnOf` (кнопка «Сообщить» снова становилась активной после рестарта).

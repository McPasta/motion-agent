# Чат-система

_Что покрывает: хранение чатов в localStorage, типы сообщений, multi-turn-память, multimodal-вложения и @-mention picker._

[← навигатор](./README.md)

## Хранение

`chat_store.js` — модуль вокруг `localStorage`. Ключ хранения: `ae_chats_v1` ([chat_store.js:6](../com.aeagent.panel/client/js/chat_store.js#L6) — константа `STORAGE_KEY`).

Сериализованная структура (объект с `chats: [...]` и `activeId`):
- каждый чат: `{ id, title, titleFromUser, createdAt, sessionId, messages }`.
- `id` генерится как `'t' + Date.now().toString(36) + Math.random().toString(36)` ([chat_store.js:11](../com.aeagent.panel/client/js/chat_store.js#L11) — `genId`).
- `title` — авто из первого user-message (обрезается до 40 символов), пока `titleFromUser` не выставлен ([chat_store.js:156](../com.aeagent.panel/client/js/chat_store.js#L156) — `addMessage`).
- `sessionId` — Claude CLI session ID (`<uuid>` или `null`).
- `activeId` — id активного чата (или `null`).

Загрузка/сохранение: [chat_store.js:15](../com.aeagent.panel/client/js/chat_store.js#L15) (`load`) и [chat_store.js:66](../com.aeagent.panel/client/js/chat_store.js#L66) (`save`). При `load()` каждый чат прогоняется через миграцию сообщений (см. ниже).

## Типы сообщений (поле `role`)

- **`user`** — текст юзера. `{role:'user', id, text, attachments?}`. `id` — уникальный per-message (используется как имя папки под `attachments/<chatId>/<msgId>/` на диске). `attachments?` — массив `{name, type, size, kind:'image'|'text'|'pdf', path, thumb?}`, если юзер приложил файлы.
- **`turn`** — ответ Claude целиком (текст + tool calls в хронологическом порядке). `{role:'turn', events:[...]}`. Каждый event имеет `kind: 'text' | 'tool'` (детали рендера см. [rendering.md](./rendering.md)). Persist'ится сразу при старте turn-а в `_continueSend` ([chat.js:471](../com.aeagent.panel/client/js/chat.js#L471) — `Store.startTurn(chat.id, null)`), даже до первого event'а — это позволяет восстанавливать live-состояние при переключении в processing-чат и обратно. Пустой turn удаляется в `onResult` через `Store.removeLastTurn` ([chat.js:589](../com.aeagent.panel/client/js/chat.js#L589)). **`'asst'`-роль больше не используется** — legacy-чаты мигрируются на лету при `load()` (см. «Миграция со старого формата» в [rendering.md](./rendering.md)).
- **`ask`** — pending-вопрос от Claude (`ae_ask_user`). `{role:'ask', askId, questions:[{type, question, options}], answer}`. `answer` остаётся `null`, пока юзер не ответил/не закрыл. Сохраняется в чате, который реально обрабатывается CLI (детали см. [tools.md](./tools.md)). В history не реплеется — `rerenderFromStore` пропускает ([chat.js:1603](../com.aeagent.panel/client/js/chat.js#L1603) — ветка `m.role === 'ask'` оставлена пустой как transient UI).
- **`interrupt`** — короткая курсивная плашка «Процесс прерван» под turn'ом, появляется когда юзер нажал stop. `{role:'interrupt'}`.
- **`status`** — legacy single-event row из ранних версий, поддерживается на read-only в `rerenderFromStore` ([chat.js:1625](../com.aeagent.panel/client/js/chat.js#L1625)). Содержит поля `{label, state, errorDetails}`.

**Подписка на изменения** — `chat_store.js` экспортирует `Store.subscribe(callback)` ([chat_store.js:78](../com.aeagent.panel/client/js/chat_store.js#L78)). Sidebar использует это, чтобы перерисовываться, когда чаты создаются/удаляются/обновляются ([sidebar.js:441](../com.aeagent.panel/client/js/sidebar.js#L441)).

## Multimodal attachments (картинки / текст / PDF в чате)

Юзер кладёт файлы в композер (кнопка `+` либо drag-and-drop на область композера). Поддерживаемые форматы — `image/*`, `text/*`, `application/json`, `application/pdf`. Drag неподдерживаемых форматов показывает курсор «стоп» (`dropEffect=none`), file picker фильтрует через `accept`.

**Поток данных при отправке:**
1. `composer.js` собирает `state.attachments` (HTML5 `File`-объекты + сгенерированные thumbnails для картинок).
2. На send `chat.js` сначала вызывает `AEAgentAttachments.persist(chatId, msgId, attachments)` ([chat.js:436](../com.aeagent.panel/client/js/chat.js#L436)) — копирует файлы на диск в `<PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/<filename>`, получает обратно метаданные `{name, type, size, kind, path, thumb}` и кладёт их в `userMsg.attachments` в `chat_store` (localStorage). Сам `persist` — [attachments_store.js:91](../com.aeagent.panel/client/js/attachments_store.js#L91); имена файлов санитизируются перед записью на диск.
3. Параллельно `cli.js` строит Anthropic content-блоки через `AEAgentAttachments.buildContentBlocks(text, attachments)` ([attachments_store.js:51](../com.aeagent.panel/client/js/attachments_store.js#L51)):
   - `image/*` → `{type:'image', source:{type:'base64', media_type, data}}`
   - `application/pdf` → `{type:'document', source:{type:'base64', media_type:'application/pdf', data}}`
   - `text/*` + `application/json` → `{type:'text', text:'--- File: <name> ---\n<content>\n--- end of file ---'}`

   Порядок блоков: вложения сначала, текст в конце — Claude читает сверху вниз, и ссылки до вопроса интерпретируются точнее.
4. **Гибридный send-режим**: если есть attachments — CLI спавнится с `--input-format stream-json`, и user-сообщение пишется в stdin одной строкой NDJSON `{type:'user', message:{role:'user', content:[...blocks, {type:'text', text:<userText>}]}}` ([cli.js:139](../com.aeagent.panel/client/js/cli.js#L139) — флаги, [cli.js:169](../com.aeagent.panel/client/js/cli.js#L169) — запись в stdin). Если attachments пустой — старый быстрый путь с `-p <text>` ([cli.js:142](../com.aeagent.panel/client/js/cli.js#L142)). Деталь: при гибридном режиме `-p` подаётся с пустым аргументом (это переводит CLI в print-режим), а реальное сообщение идёт через stdin.

Порядок строго: сначала файлы на диск, затем сообщение с disk-path'ами в store, затем спавн CLI — один путь рендера, который всегда читает с диска ([chat.js:434](../com.aeagent.panel/client/js/chat.js#L434) комментарий и поток).

**Рендеринг в истории чата** ([chat.js:676](../com.aeagent.panel/client/js/chat.js#L676) — `addUserBubble`):
- Картинки → inline `<img>`-тайл с превью (`att-tile`, [chat.js:823](../com.aeagent.panel/client/js/chat.js#L823)).
- Текст / PDF → chip с иконкой + именем файла.
- Двойной клик ([chat.js:851](../com.aeagent.panel/client/js/chat.js#L851) → `AEAgentAttachments.openPreview`, [attachments_store.js:145](../com.aeagent.panel/client/js/attachments_store.js#L145)): картинка → in-panel lightbox с full-resolution `file:///<path>`; текст → in-panel modal с моноширинным контентом из `readTextFile` ([attachments_store.js:137](../com.aeagent.panel/client/js/attachments_store.js#L137)); PDF → `start "" <path>`, открывается в дефолтном системном вьюере ([attachments_store.js:129](../com.aeagent.panel/client/js/attachments_store.js#L129) — `openInSystem`). PDF из композера (ещё без disk-path) сначала спиллится во временный файл.

**Cleanup:** удаление чата (`chat.deleteChat`, [chat.js:1885](../com.aeagent.panel/client/js/chat.js#L1885)) или очистка чата (`clearCurrentChat`, [chat.js:1903](../com.aeagent.panel/client/js/chat.js#L1903)) → `AEAgentAttachments.cleanupChat(chatId)` ([attachments_store.js:115](../com.aeagent.panel/client/js/attachments_store.js#L115)) сносит соответствующую папку рекурсивно. Per-message cleanup доступен (`cleanupMessage`, [attachments_store.js:121](../com.aeagent.panel/client/js/attachments_store.js#L121)), но пока не вызывается — индивидуальные user-сообщения через UI не удаляются.

Модуль целиком: [attachments_store.js](../com.aeagent.panel/client/js/attachments_store.js).

## Multi-turn (память Claude между сообщениями в одном чате)

Каждый чат хранит `sessionId`. Когда юзер пишет следующее сообщение в существующем чате, `cli.js` запускает `claude` с флагом `--resume <sessionId>` ([cli.js:151](../com.aeagent.panel/client/js/cli.js#L151)). Claude подгружает свой полный контекст разговора (буквально весь backlog turn'ов) и продолжает с того места.

`sessionId` извлекается из stream'а Claude'а:
- Из первого `system`-event: `system.session_id` ([cli.js:234](../com.aeagent.panel/client/js/cli.js#L234)).
- Из финального `result`-event: `result.session_id` ([cli.js:301](../com.aeagent.panel/client/js/cli.js#L301)).

Сохраняется через `Store.setSessionId(chatId, sid)` сразу после получения ([chat.js:486](../com.aeagent.panel/client/js/chat.js#L486) — callback `onSessionId`; [chat_store.js:308](../com.aeagent.panel/client/js/chat_store.js#L308) — сам сеттер).

## Поведение при открытии панели и удалении чата

- **При открытии панели** — `chat_store.js` сначала вызывает `cleanupActiveOnBoot()` ([chat_store.js:320](../com.aeagent.panel/client/js/chat_store.js#L320), точка вызова — [chat.js:152](../com.aeagent.panel/client/js/chat.js#L152)): пробегается по всем сохранённым чатам, помечает любые `state: 'active'` события как `cancelled` + добавляет synthetic `_user_cancel` event с лейблом «Процесс прерван». Любой `ask`-message без `answer` → `answer: '[прервано закрытием плагина]'`. Это покрывает кейс, когда плагин/AE закрыли пока CLI работал — orphan'ы не висят как «живые».
- После cleanup — всегда создаётся новый чат через `Store.createChat()` ([chat.js:155](../com.aeagent.panel/client/js/chat.js#L155)). Старые чаты остаются в sidebar и доступны кликом.
- **При удалении активного чата** — также создаётся новый через `Store.createChat()` ([chat.js:1887](../com.aeagent.panel/client/js/chat.js#L1887)). Не падаем на соседний.

Это исключает «по привычке начал писать в старый чат». Логика в `chat.js` (init и `deleteChat`).

## Empty-chat hiding

Чат без сообщений в sidebar **не показывается**: список фильтруется по `c.messages.length > 0` при рендере ([sidebar.js:175](../com.aeagent.panel/client/js/sidebar.js#L175)). В storage он остаётся (это нормально).

## Очистка чата (веник)

Через `.composer-bar` `+` popover → «Очистить чат». Вызывает `Store.clearMessages(id)` ([chat_store.js:145](../com.aeagent.panel/client/js/chat_store.js#L145)):
- `messages = []`
- `sessionId = null` (теряем контекст у Claude)
- `title = 'Новый чат'`
- `titleFromUser = false`

## Стабильное расположение Claude-сессий

`cli.js` спавнит `claude` с явным `cwd: Config.PLUGIN_DATA_DIR` (`%LOCALAPPDATA%\AE-AI-Agent\`) ([cli.js:164](../com.aeagent.panel/client/js/cli.js#L164)) — Claude CLI скоупит свои `.jsonl`-файлы сессий по cwd, и без пиннинга AE-процесс мог наследовать разные cwd (Support Files при запуске через ярлык, проект-папка при двойном клике по `.aep`), из-за чего сессии расползались по нескольким `~/.claude/projects/<encoded-cwd>/` папкам и `--resume` ловил «No conversation found». Перед спавном — `fs.mkdirSync(PLUGIN_DATA_DIR, {recursive: true})` для свежей установки ([cli.js:158](../com.aeagent.panel/client/js/cli.js#L158)).

---

## @-mention picker

Когда юзер пишет `@` в композере — открывается выпадашка с иерархией проекта. После выбора в композер вставляется **chip** (фиолетовый pill-тэг) с readable-label-ом + скрытым structured reference, который на отправке разворачивается в полный адрес для Claude.

### Архитектура файлов
- `mention_picker.js` — UI picker'а + дерево comps/layers с lazy-логикой.
- `composer.js` — `@`-trigger detection, вставка chip'а, `walkText` для display/structured режимов.
- `bridge.jsx` — `AEAgent.getMentionTree` ([bridge.jsx:351](../com.aeagent.panel/host/bridge.jsx#L351)) один-разовый bulk-fetch при открытии picker'а.

### Структура picker'а
- **Глубина:** только **composition → layers**. Никаких Transform/Effects/Masks/properties — picker умышленно остановлен на уровне слоя, чтобы UX был простым (обоснование см. [recipes.md](./recipes.md)).
- **Прекомп-слои** раскрываются стрелочкой и показывают свои inner-слои (рекурсивно, в той же иерархии). Никакого дополнительного фетча — все `CompItem`'ы лежат в результате `getMentionTree`.

### Lazy-loading
- На `@` — один вызов `getMentionTree` (имена + id всех comps и top-level слоёв, никаких properties). Несколько килобайт независимо от размера проекта. Кэш на стороне picker'а: повторно не фетчим, пока `state.tree` жив ([mention_picker.js:41](../com.aeagent.panel/client/js/mention_picker.js#L41) — `fetchTree`).
- При раскрытии прекомп-слоя — данные уже в `state.tree`, никакого дополнительного roundtrip'а.

`getMentionTree` на стороне ExtendScript строит map `compId → itemIndex`, чтобы entry прекомп-слоя нёс `sourceCompIndex` вместе с `sourceCompId` ([bridge.jsx:351](../com.aeagent.panel/host/bridge.jsx#L351)).

### Фильтрация
- **Без `\` (single-segment)** — deep search по всему дереву: рекурсивно проходит ВСЕ комп-слои и precomp-источники, показывает совпадающие слои с авто-раскрытой цепочкой родителей. Через legacy `buildRows` с forceShow-propagation ([mention_picker.js:73](../com.aeagent.panel/client/js/mention_picker.js#L73)).
- **С `\` (path-aware)** — depth-by-depth: `segments[N-1]` фильтрует уровень N. Например `@MainComp\Layer1` ищет comp по первому сегменту, потом слой внутри. Через `buildRowsPathAware` ([mention_picker.js:250](../com.aeagent.panel/client/js/mention_picker.js#L250)).

### Атомарные chip'ы
Каждый chip-span помечен `contentEditable="false"` ([composer.js:970](../com.aeagent.panel/client/js/composer.js#L970) — в `insertMentionChip`). Это значит:
- Каретку **физически нельзя поставить внутрь** chip'а.
- Mouse-select chip — селекция охватывает chip целиком как атом.
- Backspace справа от chip'а / Delete слева — сносит chip за один шаг.
- Никаких пустых `<span>` в DOM, никаких «фиолетовых хвостов» при редактировании рядом.

Trade-off: chip нередактируемый изнутри. Чтобы заменить — удалить целиком, вызвать `@` заново.

После chip'а вставляется текстовый node `' '` ([composer.js:977](../com.aeagent.panel/client/js/composer.js#L977)) — это якорь для каретки и место под `\<word>`-drill-down фильтра (`detectAfterChipMention`, [composer.js:793](../com.aeagent.panel/client/js/composer.js#L793)).

### Структура refData в chip'е
В `data-mref` лежит JSON одного из двух типов:
- `t: 'comp'` — `{compId, compIndex, compName}`
- `t: 'layer'` — `{compId, compIndex, compName, layerId, layerIndex, layerName, layerKind, isPrecomp, sourceCompId, sourceCompIndex, sourceCompName}`

Поля `compId` и `layerId` — стабильные item-IDs AE (для скриптов через `app.project.itemByID(<id>)`). Поля `compIndex` и `layerIndex` — 1-based itemIndex / layerIndex (для `ae_*` tool calls). `sourceCompIndex` + `sourceCompId` позволяют адресовать **исходную композицию precomp-слоя** без `ae_list_compositions`.

### Отправка Claude'у
- `Composer.getDisplayText()` ([composer.js:1044](../com.aeagent.panel/client/js/composer.js#L1044)) — chip как `@Comp\Layer` (для пузыря в чат-истории).
- `Composer.getStructuredText()` ([composer.js:1051](../com.aeagent.panel/client/js/composer.js#L1051)) — chip развёрнут в `expandChipRef`-строку с полным адресом (`композиция «MainComp» (compIndex: 3, compId: 17)` и т.д., [composer.js:1022](../com.aeagent.panel/client/js/composer.js#L1022)).

Обе функции идут через общий `walkText(node, mode, out)` ([composer.js:995](../com.aeagent.panel/client/js/composer.js#L995)): в режиме `structured` chip разворачивается через `expandChipRef`, в режиме `display` отдаётся текст chip'а как есть.

### Условный блок в системном промпте
В `cli.js` `buildMentionsRule(hasMentions)` ([cli.js:70](../com.aeagent.panel/client/js/cli.js#L70)) отдаёт пронумерованное правило в `tool_selection`-блоке системного промпта **только если в текущем сообщении есть chip'ы** (`Composer.hasMentions()` проверяет наличие `.mention-chip` в DOM, [composer.js:1400](../com.aeagent.panel/client/js/composer.js#L1400)). Когда нет chip'ов — Claude вообще не знает про их существование, промпт чище. Номер правила сдвигается в зависимости от того, включён ли vision-блок.

# Рендер ответа агента

_Что покрывает: как один turn агента превращается в timeline-блок в чате — text-шаги, tool-чипы, Lottie-индикатор ожидания, markdown-рендер, ask-block и инвариант видимости «только в обрабатываемом чате»._

[← навигатор](./README.md)

## Assistant block — timeline-рендер ответа агента

Архитектурный стержень UX. Один turn = один `.asst-block` в `#messages`. Внутри блока — `.asst-steps`: вертикальная хронология шагов агента (что он сказал, потом что сделал, потом что сказал ещё, …). Под лентой — `.asst-status-tail` со статусом текущего действия и Lottie-индикатором; снимается после завершения turn'а.

Структура блока строится в [chat.js:868](../com.aeagent.panel/client/js/chat.js#L868) (`addAssistantBlock(live)` — создаёт `.asst-block` + `.asst-steps`, при `live=true` ещё `.asst-status-tail` с иконкой/текстом и привязывает общий Lottie-плеер). Form-фактор блока зафиксирован в CSS [panel.css:527](../com.aeagent.panel/client/css/panel.css#L527).

### Структура DOM

```
.asst-block
├── .asst-steps                                 ← хронология шагов
│   ├── .asst-step.asst-step--text              ← блок текста агента
│   │   ├── .asst-step__marker                  ← точка-маркер слева
│   │   └── .asst-step__content                 ← markdown
│   ├── .asst-tool-cluster                      ← группа подряд идущих успешных tool'ов
│   │   ├── .asst-tool-cluster__marker
│   │   └── .asst-tool-cluster__col
│   │       └── .asst-tool-cluster__chips
│   │           └── .asst-tool-chip             ← ✓ + done-label
│   └── …другие шаги в хронологическом порядке…
└── .asst-status-tail                            ← только пока turn live
    ├── .asst-status-tail__icon                  ← хост Lottie waiting_player
    └── .asst-status-tail__text                  ← текущий active-label (retype)
```

Подряд идущие успешные tool'ы группируются в один `.asst-tool-cluster` ([chat.js:1062](../com.aeagent.panel/client/js/chat.js#L1062) — `createToolCluster()`). Текстовый шаг закрывает открытый кластер: следующий tool откроет новый кластер. Чип tool'а строит `makeToolChip` ([chat.js:1077](../com.aeagent.panel/client/js/chat.js#L1077)) — иконка-галочка + `doneLabel`.

### Хранение в store

`chat_store.js` хранит весь ответ агента в одном сообщении `role: 'turn'` со смешанным массивом `events`. Каждый event имеет `kind: 'text' | 'tool'`:
- `{ kind: 'text', text, error? }` — фрагмент прозы. Расширяется по мере прихода стрима.
- `{ kind: 'tool', toolName, args, state, activeLabel, doneLabel, errorText? }` — вызов инструмента.

Helper'ы стора:
- [chat_store.js:200](../com.aeagent.panel/client/js/chat_store.js#L200) — `startTurn(id, firstEvent)`: пушит новый `'turn'`. Зовётся сразу в `_continueSend` после создания live-блока.
- [chat_store.js:287](../com.aeagent.panel/client/js/chat_store.js#L287) — `appendTextToLastTurn(id, delta, opts?)`: для `onText`. Дополняет последний text-event либо создаёт новый, если предыдущий event — tool. `opts.forceNew/error` — для CLI-ошибок (отдельный красный text-event).
- [chat_store.js:208](../com.aeagent.panel/client/js/chat_store.js#L208) — `addEventToLastTurn(id, evt)`: для `onToolUse`. Автопроставляет `kind: 'tool'`.
- [chat_store.js:221](../com.aeagent.panel/client/js/chat_store.js#L221) — `updateLastEventInLastTurn(id, patch)`: при `onToolResult`. **Скипает trailing text-events** (Claude может писать прозу прямо во время работы tool'а — патч должен лечь на сам tool-event, а не на текст за ним).
- [chat_store.js:236](../com.aeagent.panel/client/js/chat_store.js#L236) — `removeLastTurn(id)`: в `onResult`, если turn пустой (ничего не пришло).
- [chat_store.js:256](../com.aeagent.panel/client/js/chat_store.js#L256) — `lastTurn(c)`: ищет последний открытый turn, **останавливается на `'user'`** (граница turn'а), но **НЕ останавливается на `'asst'`** — проза между tool-вызовами принадлежит тому же turn'у.

### Поток рендера (`chat.js`)

Главный поток собран в `_continueSend` и колбэках CLI ([chat.js:469](../com.aeagent.panel/client/js/chat.js#L469) и далее):
- старт turn'а → `addAssistantBlock()` создаёт DOM-блок, `setStatusTail(block, 'Думаю…', 'thinking')` ([chat.js:919](../com.aeagent.panel/client/js/chat.js#L919)) запускает Lottie.
- `onText(delta)` → store + `appendTextStepDelta(block, delta)` ([chat.js:1005](../com.aeagent.panel/client/js/chat.js#L1005)). Последний text-step получает дельту через свой typewriter (`activeTypewriter.push(delta)`). Если последний step — tool, открывается новый text-step с новым streamer'ом; открытый tool-кластер при этом закрывается. Пока летит видимый текст, status-tail показывает «Печатаю…»; thinking-токены сюда не приходят, поэтому на старте, в паузах и во время обдумывания остаётся «Думаю…».
- `onToolUse(tool)` → store + `addPendingToolStep(block, ev)` ([chat.js:1037](../com.aeagent.panel/client/js/chat.js#L1037)). Чип создаётся «в памяти» (orphan, ещё НЕ в DOM); параллельно `setStatusTailText` показывает active-label под лентой. Также закрывается `activeTypewriter` (`done()`).
- `onToolResult(res)`:
  - success → `revealPendingToolStep(block)` ([chat.js:1046](../com.aeagent.panel/client/js/chat.js#L1046)) — чип впервые попадает в DOM (создаётся кластер, если нужно).
  - error → `removePendingToolStep(block)` ([chat.js:1057](../com.aeagent.panel/client/js/chat.js#L1057)) — orphan-чип просто сбрасывается; **failed tools в ленту не попадают** — намеренно, чтобы юзер видел только успешные действия.
- `onResult` → `finalizeBlock(block)` ([chat.js:1096](../com.aeagent.panel/client/js/chat.js#L1096)). Закрывает typewriter, удаляет status-tail (отвязывает Lottie через graceful-exit), и **сворачивает каждый кластер с 2+ чипами** за summary-чип `Успешно выполнено N действий` (`collapseClusters` [chat.js:1153](../com.aeagent.panel/client/js/chat.js#L1153) + `makeClusterSummary` [chat.js:1169](../com.aeagent.panel/client/js/chat.js#L1169); русский плюрал в `formatDoneSummary` [chat.js:1241](../com.aeagent.panel/client/js/chat.js#L1241)). Одиночные чипы и text-шаги остаются как есть. Если все tool'ы зафейлились (был хоть один attempt, но ни одного успеха) → красный end-чип «Не удалось выполнить запрос» + кнопка-заглушка «Отправить репорт» (`makeEndChip` [chat.js:1202](../com.aeagent.panel/client/js/chat.js#L1202)).
- `stop()` (юзер) → `finalizeBlock(block, { cancelled: true })`: typewriter обрывается (`abort()`), end-чип меняется на «Запрос остановлен», под блоком появляется курсивная серая строка «Процесс прерван» (`addInterruptRow` [chat.js:236](../com.aeagent.panel/client/js/chat.js#L236), `role: 'interrupt'`, persisted).

> Нюанс finalize: слово в status-tail стирается не сразу, а с задержкой в последнюю фазу Lottie-exit (≤500 мс), чтобы текст исчезал «в такт» с анимацией индикатора — см. блок `eraseOver` в [chat.js:1130](../com.aeagent.panel/client/js/chat.js#L1130).

### Typewriter (`typewriter.js`)

Каждый text-step имеет свой `TextStreamer` ([typewriter.js:26](../com.aeagent.panel/client/js/typewriter.js#L26)) — буферизированный per-char reveal. Создаётся в `appendTextStepDelta` с параметрами `cps: 120, pauseSentenceMs: 50, pauseParaMs: 75` ([chat.js:1023](../com.aeagent.panel/client/js/chat.js#L1023)).

Логика тика — [typewriter.js:120](../com.aeagent.panel/client/js/typewriter.js#L120):
- базовая скорость ~120 cps (интервал = `max(5, round(1000/cps))` ≈ 8 мс на символ).
- после `.` `!` `?` (если за ними whitespace/конец) — пауза `pauseSentenceMs` (50 мс).
- после `\n\n` (абзац) — пауза `pauseParaMs` (75 мс).
- после `,` `;` `:` (если за ними whitespace/конец) — короткая пауза `max(intervalMs, 40)` ≈ 40 мс.
- стрим опережает печать → **догонять нельзя** (это убило бы эффект): печать «дотикивает» уже после конца стрима. Закомментировано прямо в шапке файла [typewriter.js:8](../com.aeagent.panel/client/js/typewriter.js#L8).

API streamer'а:
- `push(delta)` ([typewriter.js:43](../com.aeagent.panel/client/js/typewriter.js#L43)) — добавить чанк в очередь.
- `done()` ([typewriter.js:50](../com.aeagent.panel/client/js/typewriter.js#L50)) — стрим закончен; остаток очереди дотикивает на обычной скорости.
- `abort()` ([typewriter.js:57](../com.aeagent.panel/client/js/typewriter.js#L57)) — жёсткий стоп (user-cancel): сбросить очередь, заморозить на текущем показе.
- `flush()` ([typewriter.js:66](../com.aeagent.panel/client/js/typewriter.js#L66)) — мгновенный показ всего + finished (для replay завершённых turn'ов).
- `seed(text)` ([typewriter.js:78](../com.aeagent.panel/client/js/typewriter.js#L78)) — мгновенный показ БЕЗ finished (для replay живого turn'а при возврате в обрабатывающий чат — стрим продолжает принимать дельты).

> У text-step'а нет отдельного мигающего курсора-глифа: содержимое просто ре-рендерится из markdown на каждом символе. Единственный мигающий каретка — в status-tail (`.asst-status-cursor`, VS-Code-стиль retype, [panel.css:818](../com.aeagent.panel/client/css/panel.css#L818)), его рисует `createStatusTyper` ([chat.js:931](../com.aeagent.panel/client/js/chat.js#L931)).

### Markdown во время typewriter

Markdown ре-рендерится каждый раз, когда добавляется символ (`_render` дёргает `Markdown.render` — [typewriter.js:148](../com.aeagent.panel/client/js/typewriter.js#L148)). DOM может временно «прыгать»: незакрытый `**` мерцает не-жирным, таблица пересобирается при появлении новой строки. Это приемлемая цена за живой эффект — финальный вид всегда корректный. См. также раздел про незакрытые fence-блоки ниже.

### Failed-tool policy

Tools, упавшие с ошибкой, **не отображаются в ленте**. В store они остаются с `state: 'error'` — для диагностики и истории, но в DOM их шага нет. Если Claude ошибся, обдумал и сделал правильно — юзер увидит только финальный успех. Если все попытки tool'ов в turn'е упали и нет ни одной успешной — рисуем красный end-чип с заглушкой кнопки репорта (`makeEndChip(kind='error', …)` [chat.js:1202](../com.aeagent.panel/client/js/chat.js#L1202)).

### Re-entry в обрабатывающий чат (`rebuildLiveBlock`)

Когда юзер уходил из чата с активным turn'ом и вернулся, `rerenderFromStore` ([chat.js:1577](../com.aeagent.panel/client/js/chat.js#L1577)) находит открытый `'turn'` в истории и вызывает `rebuildLiveBlock(events)` ([chat.js:1488](../com.aeagent.panel/client/js/chat.js#L1488)). Функция:
- создаёт новый live `.asst-block` (со status-tail и Lottie);
- воспроизводит все past-шаги мгновенно: done-tool'ы как раскрытые чипы в кластерах, прошлые text-event'ы — через `streamer.flush()` (без курсора);
- для **последнего** text-event (если стрим всё ещё открыт) — `streamer.seed(text)` (готов принимать новые дельты);
- running-tool (`state: 'active'`) держится как orphan-чип в памяти — live `onToolResult` либо раскроет его, либо сбросит;
- восстанавливает status-tail на actual active-label или «Думаю…»/«Задаю вопрос…».

Завершённые (не live) turn'ы рендерятся отдельной функцией `renderFinalizedBlock(events)` ([chat.js:1437](../com.aeagent.panel/client/js/chat.js#L1437)) — статичный блок без tail и без касания Lottie-плеера (касание singleton-плеера из статичного блока оставило бы его на чужом кадре — «замёрзший кружок» в следующем live-блоке).

### Миграция со старого формата

Чаты, созданные до v1.1.2, лежали в `localStorage['ae_chats_v1']` с отдельными `'asst'`-сообщениями (сплошной текст) и `'turn'`-сообщениями (только tool events). Миграция выполняется один раз при `load()` → `migrateMessages()` ([chat_store.js:35](../com.aeagent.panel/client/js/chat_store.js#L35)):
- к каждому legacy `'turn'`-event'у приписывается `kind: 'tool'`;
- каждое `'asst'`-сообщение разворачивается в `kind: 'text'`-event и приклеивается к ближайшему предшествующему открытому turn'у (создаётся новый, если такого нет);
- `'asst'`-сообщения удаляются из чата. Хронология сохраняется на уровне последовательности turn'ов, но внутри одного turn'а текст ложится в конец events-массива (а не вперемешку с tools — для legacy это неустранимо без потерянной семантики).

---

## Lottie-индикатор ожидания (state machine)

Маркер в активном turn'е не статичен — это Lottie-плеер ([waiting_player.js](../com.aeagent.panel/client/js/waiting_player.js) + `lib/lottie.min.js`), который проигрывает разные анимации в зависимости от того, что агент сейчас делает.

### Источник анимаций

Один файл `client/assets/plugin_loops.json`. Внутри — несколько именованных сегментов на одном таймлайне (через стандартные Lottie-маркеры в массиве `markers`; их читает [waiting_player.js:57](../com.aeagent.panel/client/js/waiting_player.js#L57)). Каждое «состояние» представлено тремя сегментами:
- `<state>_enter` — вход из нейтральной позы (статичный кружок) в форму состояния.
- `<state>_loop` — лупающаяся часть. Бесшовный цикл.
- `<state>_exit` — возврат в нейтральную позу.

Все `_exit` всех состояний заканчиваются в одной и той же нейтральной позе, все `_enter` начинаются с неё. Это и обеспечивает плавный переход между любой парой состояний.

### Текущие состояния

- `thinking` — агент думает над запросом или пишет текстовый ответ.
- `working` — выполняется обычный инструмент.
- `recovering` — последний инструмент вернул ошибку, агент анализирует.
- `asking` — Claude вызвал `ae_ask_user` и ждёт ответа от юзера (см. раздел ask-block ниже).
- `vision` — `ae_render_comp_frames` рендерит кадр(ы) комп'ы.

### Кто и когда переключает (`chat.js`)

Триггеры — конкретные события стрима Claude:
- старт turn'а → `setState('thinking')`.
- `onToolUse` → читает поле `waitingState` записи tool'а в `tools_catalog.js` (если поля нет — `'working'` по дефолту), вызывает `setState(<это значение>)`.
- `onToolResult` с ошибкой → `setState('recovering')`.
- `onToolResult` без ошибки → ничего (loop текущего состояния продолжается).
- `onText` → `setState('thinking')`.
- `finalizeBlock` → `Waiting.detach()` (Lottie host-элемент один; при следующем turn'е `addAssistantBlock` сделает `Waiting.attachTo(newTail.icon)` и стартует свежий `_enter` — [chat.js:888](../com.aeagent.panel/client/js/chat.js#L888)).

`waitingState` берётся из каталога: например `ae_render_comp_frames` → `'vision'` ([tools_catalog.js:867](../com.aeagent.panel/client/js/tools_catalog.js#L867)), `ae_ask_user` → `'asking'` ([tools_catalog.js:900](../com.aeagent.panel/client/js/tools_catalog.js#L900)).

### Логика плеера (`waiting_player.js`)

- `currentVisit` ([waiting_player.js:22](../com.aeagent.panel/client/js/waiting_player.js#L22)) — состояние, которое играет прямо сейчас.
- `pendingState` ([waiting_player.js:23](../com.aeagent.panel/client/js/waiting_player.js#L23)) — куда перейти на следующей границе сегмента (если запросили смену). Значение `null` = «после exit остановиться на нейтральной позе»; `undefined` = «перехода нет».
- `setState(X)` ([waiting_player.js:160](../com.aeagent.panel/client/js/waiting_player.js#L160)) сравнивается **только с `currentVisit`**. Если равно — `pendingState` сбрасывается, loop продолжается. Если не равно — записывается в `pendingState`.
- на границе сегмента ([waiting_player.js:94](../com.aeagent.panel/client/js/waiting_player.js#L94)): если `pendingState` отличается от текущего — играет `_exit`, иначе зацикливает `_loop` ещё раз.
- после `_exit`: если был запрошен новый state — играет его `_enter`, иначе плеер замирает на нейтральном кадре (статичная точка).

Принцип: реакция только на **смену** состояния. 20 working-инструментов подряд — loop крутится без перерыва, никаких exit/enter между ними.

### Как добавить новое состояние

1. Сделать в редакторе анимации три новых сегмента и добавить их к существующим в `plugin_loops.json` (имена `<state>_enter` / `<state>_loop` / `<state>_exit` — обязательно). Все стыки нейтральной позы попиксельно идентичные первому/последнему кадру существующих.
2. В записи нужного tool'а в `tools_catalog.js` указать `waitingState: '<state>'`.

Никаких правок в `chat.js` или `waiting_player.js` не требуется.

### Как заменить существующую анимацию

Прислать новый `plugin_loops.json` с теми же именами маркеров — заменяется один файл, всё продолжает работать.

---

## Markdown-рендеринг ответов агента

Текст агента в `.asst-step__content` рендерится как markdown через `Markdown.render(text)` ([markdown.js:43](../com.aeagent.panel/client/js/markdown.js#L43)). Юзерские сообщения, статус-tail, interrupt-строки — plain text без markdown.

### Стек

- **`marked`** (`lib/marked.min.js`, ~40 КБ) — GFM-парсер: bold/italic/code/lists/links/headings/tables/strikethrough.
- **`DOMPurify`** (`lib/purify.min.js`, ~25 КБ) — sanitize распарсенного HTML по белому списку тегов и атрибутов.
- **`client/js/markdown.js`** — обёртка, экспортирует `Markdown.render(text) → safeHTML` ([markdown.js:54](../com.aeagent.panel/client/js/markdown.js#L54)).

### Re-parse на каждом символе typewriter'а

Каждый шаг typewriter'а дёргает `Markdown.render(shown)` и заменяет `innerHTML` своего text-step'а ([typewriter.js:148](../com.aeagent.panel/client/js/typewriter.js#L148)). Re-parse дешёвый, объём сообщений небольшой. DOM может временно «прыгать» (незакрытый `**` мерцает не-жирным, таблица пересобирается по мере появления строк) — это принятая цена за живой эффект; финальный вид всегда корректный.

### Незакрытые ```-блоки во время стрима

Если модель только начала писать ` ```js ` и пока не закрыла — без preprocessing'а весь дальнейший текст рендерился бы как code. `_closeUnclosed()` ([markdown.js:29](../com.aeagent.panel/client/js/markdown.js#L29)) подсчитывает чётность fence-маркеров (`^```` по строкам) и при нечётном числе приклеивает синтетический `\n``` ` перед парсом. Когда настоящий closer прилетает — чётность восстанавливается, preprocessing ничего не добавляет.

### Sanitize whitelist

DOMPurify пропускает только теги из `ALLOWED_TAGS` ([markdown.js:22](../com.aeagent.panel/client/js/markdown.js#L22)): `p, br, strong, em, code, pre, a, ul, ol, li, blockquote, h1-h6, table, thead, tbody, tr, td, th, hr, del, span, div`. Атрибуты (`ALLOWED_ATTR` [markdown.js:27](../com.aeagent.panel/client/js/markdown.js#L27)) — `href, class, title`. `<script>`, `<iframe>`, `on*=`, `javascript:`-URI, `style` — режутся (XSS).

### Ссылки через CEP

DOMPurify-hook ([markdown.js:15](../com.aeagent.panel/client/js/markdown.js#L15)) принудительно ставит на каждую `<a>` атрибуты `target="_blank" rel="noopener noreferrer"`. Click-delegate в `chat.js` ([chat.js:78](../com.aeagent.panel/client/js/chat.js#L78), на `els.messages`) перехватывает клики на `a[href]`, `preventDefault()` и зовёт `csInterface.openURLInDefaultBrowser(href)`. Без этого CEP-webview либо проигнорирует клик, либо попытается навигироваться внутри панели (`target="_blank"` в CEF — no-op).

### Таблицы на узкой панели

После DOMPurify post-process `_wrapTables()` ([markdown.js:37](../com.aeagent.panel/client/js/markdown.js#L37)) оборачивает каждую `<table>` в `<div class="md-table-wrap">` с `overflow-x: auto` ([panel.css:515](../com.aeagent.panel/client/css/panel.css#L515)). Широкая таблица не разъезжает блок — внутри обёртки горизонтальный скролл.

### Persistence через перезагрузку

В store сохраняется raw markdown в text-event'ах turn'а. При `rerenderFromStore` для финализированных turn'ов `renderFinalizedBlock(events)` рисует каждый text-event сразу через `Markdown.render(text)` (без typewriter) — [chat.js:1455](../com.aeagent.panel/client/js/chat.js#L1455). Для активных — `rebuildLiveBlock` использует `streamer.flush()` для прошлых text'ов и `streamer.seed()` для последнего (продолжается стрим).

---

## Ask-block + multi-chat инвариант

Один CLI работает за раз (singleton `currentChild` в `cli.js`). Юзер при этом может переключаться между чатами. Все «живые» UI-элементы (asst-block со status-tail, composer streaming-state, ask-blocks) обязаны быть видны ТОЛЬКО в чате, который CLI реально обрабатывает (`processingChatId`).

### Lock overlay

`#chatLockOverlay` ([index.html:170](../com.aeagent.panel/client/index.html#L170)) лежит абсолютно внутри `#state-chat`, `z-index: 50`, полупрозрачный (`rgba(0,0,0,0.55)` + `backdrop-filter: blur(2px)` — [panel.css:173](../com.aeagent.panel/client/css/panel.css#L173)). Внутри — текст «В другом чате идёт запрос. Дождитесь завершения или прервите его.» + accent-кнопка «Перейти к активному чату». Контролируется `updateLockOverlay()` ([chat.js:295](../com.aeagent.panel/client/js/chat.js#L295)): показывается если `sending && processingChatId && active.id !== processingChatId`. Покрывает messages, askArea и composer — кликнуть ничего нельзя кроме CTA. Кнопка зовёт `switchChat(processingChatId)`.

Параллельно `syncComposerForActiveChat()` ([chat.js:258](../com.aeagent.panel/client/js/chat.js#L258)) делает composer-bar `inert` в нелокальном чате, чтобы клавиатура (Tab+Enter) не доставала до залоченных контролов — overlay блокирует только мышь.

### `markChatScoped(el, chatId)` — общий контракт chat-scoped UI

Любой DOM-элемент, который относится к ОДНОМУ чату и живёт ВНЕ `els.messages` (т.е. не очищается на rerender), должен быть помечен через хелпер `markChatScoped` ([chat.js:273](../com.aeagent.panel/client/js/chat.js#L273)). Хелпер ставит `class="chat-scoped"` + `data-chat-id="<id>"` и сразу прячет элемент (`display: none`), если юзер не в этом чате.

`Store.subscribe`-handler в `chat.js` при смене активного чата делает один общий проход по всем `.chat-scoped[data-chat-id]` и показывает только элементы текущего чата ([chat.js:124](../com.aeagent.panel/client/js/chat.js#L124)). Любой будущий pinned UI (file-attachment превью, multi-step wizard и т.п.) — один вызов `markChatScoped`, и видимость работает автоматически.

`killCli()` (вызывается при удалении / clear processing-чата) удаляет все `.chat-scoped[data-chat-id="<killedId>"]` через тот же селектор — [chat.js:1854](../com.aeagent.panel/client/js/chat.js#L1854).

### `ae_ask_user` и ask-block UI

Tool из категории `asking` ([tools_catalog.js:897](../com.aeagent.panel/client/js/tools_catalog.js#L897)). Один tool с `z.discriminatedUnion('type', […])` принимает массив 1-3 вопросов, каждый — `single` / `multi` / `rank`. Рендерер — `ask_block.js` (config-форма описана в шапке [ask_block.js:4](../com.aeagent.panel/client/js/ask_block.js#L4)):
- **single** — выбор одного варианта из 2-4 опций. Опции с цифровыми бейджами, digit-shortcut на клавиатуре. Поддерживает `recommended: true` (★-маркер) и `description`.
- **multi** — выбор нескольких из 2-6. Чекбоксы (вместо бейджей), accent fill при выборе. Other-text сосуществует с галочками.
- **rank** — drag-to-reorder список 2-6. Цифры слева (динамические — обновляются при перестановке), grip-handle справа (декоративный, не кликабельный — drag по всей строке). FLIP-анимация остальных строк при перестановке. Other-text взаимоисключающий с порядком.

Несколько вопросов в одном вызове рендерятся в табах с pill-индикатором + slide-анимацией контента (`buildTabs` [ask_block.js:106](../com.aeagent.panel/client/js/ask_block.js#L106)).

### Pending-bus (`ask_bus.js`)

MCP-handler `ae_ask_user` вызывает `Bus.emit({questions})` ([ask_bus.js:12](../com.aeagent.panel/client/js/ask_bus.js#L12)) и `await`-ит Promise. UI подписан на Bus (`on()` [ask_bus.js:37](../com.aeagent.panel/client/js/ask_bus.js#L37)), рендерит ask-block через `renderAskBlock(msg, processingChatId)` и резолвит Promise через `Bus.answer(askId, value)` ([ask_bus.js:29](../com.aeagent.panel/client/js/ask_bus.js#L29)), когда юзер ответил/закрыл.

`renderAskBlock` ([chat.js:1255](../com.aeagent.panel/client/js/chat.js#L1255)) берёт `chatId` явным параметром (не `Store.getActive()`) и помечает row через `markChatScoped` ([chat.js:1265](../com.aeagent.panel/client/js/chat.js#L1265)). Это гарантирует, что ask «приземлится» именно в processing-чат, даже если в момент `Bus.emit` юзер смотрит другой чат. Если юзер ушёл из чата с pending-ask — запускается 5-минутный таймер force-close ([chat.js:120](../com.aeagent.panel/client/js/chat.js#L120)).

### CLI callbacks: гейт DOM, store всегда

Все callbacks в `Cli.runTurn` (`onText`, `onToolUse`, `onToolResult`, `onResult`, `onError`) делают **store-операции по closured `chat.id` всегда** (источник правды — store), но **DOM-операции гейтнуты** через `isViewingProcessingChat()` ([chat.js:251](../com.aeagent.panel/client/js/chat.js#L251); проверки стоят прямо в колбэках — [chat.js:491](../com.aeagent.panel/client/js/chat.js#L491), [516](../com.aeagent.panel/client/js/chat.js#L516), [538](../com.aeagent.panel/client/js/chat.js#L538)). Если юзер в другом чате — store обновляется молча; при возврате в processing-чат `rerenderFromStore` отстраивает всё с нуля + `rebuildLiveBlock(events)` восстанавливает живой asst-block: timeline шагов воспроизводится мгновенно, последний text-event через `streamer.seed()` принимает новые дельты, status-tail + Lottie возвращаются.

### `Store.cleanupActiveOnBoot`

При загрузке плагина все orphan'ные `state: 'active'` events во всех чатах помечаются `cancelled`, в конец turn'а добавляется `_user_cancel`-event («Процесс прерван»), а pending asks без `answer` получают `'[прервано закрытием плагина]'` — `cleanupActiveOnBoot()` [chat_store.js:320](../com.aeagent.panel/client/js/chat_store.js#L320). Это предотвращает зомби-«живые» turn'ы после закрытия плагина/AE. (Связь с lifecycle — см. [runtime.md](./runtime.md).)

### Stdio bridge для MCP (`mcp_bridge.js`)

Claude CLI имеет hardcoded ~60-секундный timeout на любой MCP-tool через HTTP transport — то есть `ae_ask_user`, который ждёт ответа юзера минутами, по HTTP не работает. Решение: CLI запускает `node mcp_bridge.js --panel-url http://127.0.0.1:<port>/mcp` как stdio-процесс. Bridge — крошечный JSON-RPC ↔ HTTP прокси (89 строк, без зависимостей, лежит в корне extension'а: [mcp_bridge.js](../com.aeagent.panel/mcp_bridge.js)). Stdio transport не имеет timeout-а вовсе.

В `mcp_server.js` MCP-config теперь спавнит bridge через `command: 'node', args: [bridgePath, '--panel-url', panelUrl]` вместо прямого `transport: 'http'`-конфига — [mcp_server.js:246](../com.aeagent.panel/client/js/mcp_server.js#L246). Подробнее про MCP-сервер и tools — [tools.md](./tools.md).

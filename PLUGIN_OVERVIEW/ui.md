# UI и дизайн

_Что покрывает: структура DOM панели, дизайн-токены, топ-бар, sidebar (drawer), композер и его стриминг-визуалы, model-picker, persistence настроек, тултипы, диагностика и empty-state._

[← навигатор](./README.md)

## Структура DOM

Каркас панели — `index.html`. Корневой `.app` содержит топ-бар, `.body` (boot/auth/chat-состояния) и скрытый блок диагностики; drawer-сайдбар, его затемнение и модалка лежат **вне** `.app` для fixed-позиционирования.

- [index.html:11-185](../com.aeagent.panel/client/index.html#L11) — `.app`: `.topbar` (☰ menu, `.logo-lock` логотип + название «AE-AI-Agent», `.ver` бейдж версии, `newChatBtn` справа) и `<main class="body">` со всеми state-блоками.
- Boot/auth-состояния внутри `.body` ([index.html:48-97](../com.aeagent.panel/client/index.html#L48)): `state-probing` (поиск Claude-бинаря), `state-downloading` (авто-загрузка CLI с live-логом в `#downloadLog`), `state-bootfailed` (fail + retry + хинт ручной установки), `state-authchecking`, `state-loggedout`, `state-loggingin`, `state-loginfailed`.
- `#state-chat` ([index.html:100-176](../com.aeagent.panel/client/index.html#L100)):
  - `.messages` (`#messages`) — список сообщений (очищается на rerender).
  - `#askArea` — pinned-зона над композером для chat-scoped UI (ask-blocks; см. [chat.md](./chat.md)).
  - `.composer` — внутри `.composer-input-row` (`#chatInput` contenteditable + `#sendBtn` + `#composerPlaceholder`) и `.composer-bar` (контролы слева + model-pill справа).
  - `#chatLockOverlay` — блокировка чата когда CLI работает в другом (см. [chat.md](./chat.md)).
- Скрытый `<details id="diagWrap" hidden>` с `<pre id="diag">` — диагностический лог ([index.html:181-184](../com.aeagent.panel/client/index.html#L181)).
- Вне `.app` ([index.html:188-193](../com.aeagent.panel/client/index.html#L188)): `#drawerBackdrop` (затемняющий фон) + `#drawerSidebar` (overlay drawer, всегда поверх, не inline); `#modalBackdrop` + `#modal` (центрированные модалки — диагностика, контекст и потенциально другие).

Порядок подключения скриптов — конец `index.html` ([index.html:195-220](../com.aeagent.panel/client/index.html#L195)).

## Дизайн-токены

`client/css/tokens.css`. Тема dark-only, системные шрифты. Тема `theme-purple` установлена на `<body>` через CSS-класс ([index.html:10](../com.aeagent.panel/client/index.html#L10)); будущая поддержка светлой темы — через смену класса.

- [tokens.css:8-19](../com.aeagent.panel/client/css/tokens.css#L8) — **фон/поверхности** `--bg`, `--surface-1..4` (иерархия от самого низкого слоя к верхнему) и **текст** `--text-primary/secondary/muted/disabled`.
- [tokens.css:25-46](../com.aeagent.panel/client/css/tokens.css#L25) — **акценты**: `--accent` по умолчанию = `var(--accent-orange)`. Также напрямую доступны `--accent-teal` и `--accent-orange`. Переключение палитры — override `--accent*` на родителе.
- [tokens.css:125-135](../com.aeagent.panel/client/css/tokens.css#L125) — класс `.theme-purple` на `<body>` переопределяет `--accent` (в текущей теме маппится на teal-набор переменных).
- [tokens.css:51](../com.aeagent.panel/client/css/tokens.css#L51) — `--error: #D9544E`, мягкий красный для ошибок.

## Топ-бар

- ☰ (`#sidebarToggle`) — открывает sidebar drawer.
- `+` справа (`#newChatBtn`) — создаёт новый чат (тот же `Store.createChat()`). Завёрнут в `#newChatTip`, который показывается только в chat-состоянии.

Разметка — [index.html:13-43](../com.aeagent.panel/client/index.html#L13).

## Sidebar (drawer)

Открывается оверлеем (рендерится в `#drawerSidebar` вне `.app`). Архитектура — drawer как контейнер, внутри независимые блоки. Полный render — [sidebar.js:199-244](../com.aeagent.panel/client/js/sidebar.js#L199).

Структура:

- **Drawer-head** — лейбл «Меню» + кнопка-крестик закрытия ([sidebar.js:202-209](../com.aeagent.panel/client/js/sidebar.js#L202)).
- **Блок «Аккаунт»** (`.sb-section` с `account-card`) — отдельный блок сверху ([sidebar.js:48-81](../com.aeagent.panel/client/js/sidebar.js#L48)):
  - Залогинен: аватарка с инициалом + «Вошли как» + email + мини-бары лимитов (Сессия / Неделя) + кнопка «Выйти».
  - Вылогинен: одна CTA-кнопка «Войти через Claude» (`account-card--out`). Клик закрывает drawer и запускает `state.onLogin` → `startLogin` из `main.js` ([sidebar.js:252](../com.aeagent.panel/client/js/sidebar.js#L252)).
- **Блок «Чаты»** (`.chats-block`) ([sidebar.js:214-231](../com.aeagent.panel/client/js/sidebar.js#L214)):
  - **Заголовок** — `Чаты` + `+` для нового чата (фиксирован сверху блока).
  - **Скроллируемый список** (`.chat-scroll`) — `overflow-y: auto`, скроллится только этот элемент (не весь drawer); рендер рядов — `renderChats()` ([sidebar.js:171-197](../com.aeagent.panel/client/js/sidebar.js#L171)).
    - Только чаты с `messages.length > 0` показываются ([sidebar.js:175-176](../com.aeagent.panel/client/js/sidebar.js#L175)).
    - Каждый ряд: title, кнопка-меню (3 точки) — видна только при ховере на ряд или когда у ряда открыт popover.
    - Клик по ряду → активирует чат (`onSelectChat`). Клик по меню → popover с **Переименовать** (inline-input на месте title'а) / **Удалить** (red danger, confirm) ([sidebar.js:272-340](../com.aeagent.panel/client/js/sidebar.js#L272)).
    - Popover **flip'ается вверх**, если в drawer'е снизу не хватает места под popup'ом ([sidebar.js:293-308](../com.aeagent.panel/client/js/sidebar.js#L293)); **репозиционируется** при скролле через capture-phase scroll listener на `window` (scroll не всплывает, поэтому ловим на любом предке) ([sidebar.js:316-318](../com.aeagent.panel/client/js/sidebar.js#L316)).
- **Drawer-footer** — ссылки «Отправить фидбэк о плагине» и «Помочь развитию проекта» (навигация ещё не подключена) ([sidebar.js:233-240](../com.aeagent.panel/client/js/sidebar.js#L233)).

### Layout drawer-body

CSS grid `grid-template-rows: auto minmax(0, 1fr) auto` — account-блок `auto`, chats-блок `1fr`, footer `auto` ([panel.css:1442-1450](../com.aeagent.panel/client/css/panel.css#L1442)). `minmax(0, 1fr)` критичен: иначе grid auto-min = min-content списка чатов, строка раздувается под высоту всего списка и `overflow:auto` не срабатывает. То же `minmax(0, 1fr)` внутри `.chats-block` ([panel.css:1454-1460](../com.aeagent.panel/client/css/panel.css#L1454)).

### Визуальное завершение списка

- **Mask-image fade** на `.chat-scroll` — последние 28px чатов плавно становятся прозрачными. Маска на scroll-контейнере (не на content), поэтому fade всегда в одном месте независимо от scroll-позиции ([panel.css:1508-1516](../com.aeagent.panel/client/css/panel.css#L1508)).
- **Click-blocker** (`.chats-block::after`) — невидимый прямоугольник 28px на нижней границе chats-блока, перехватывает pointer-events, чтобы полупрозрачные чаты в fade-зоне не были кликабельными/hoverable ([panel.css:1499-1506](../com.aeagent.panel/client/css/panel.css#L1499)).
- **Полно-ширинный разделитель футера** (`.drawer-footer::before`) — линия 1px, выходит за 12px side-padding drawer-body (`left:-12px; right:-12px`), поэтому растягивается на всю ширину сайдбара ([panel.css:1470-1476](../com.aeagent.panel/client/css/panel.css#L1470)).

Прежние **провайдер-табы** (Anthropic/Gemini/OpenAI/Ollama) и секция **Сохранённые скрипты** удалены: multi-provider в этой ветке плагина не реализуется, saved scripts отложены до отдельного этапа.

### Подписка на стор

Sidebar подписывается на изменения chat-стора через `Store.subscribe(callback)` ([sidebar.js:441](../com.aeagent.panel/client/js/sidebar.js#L441)); сам API — [chat_store.js:78](../com.aeagent.panel/client/js/chat_store.js#L78).

**Тонкость:** `appendTextToLastTurn` (для дельт текста ассистента) намеренно **не** вызывает `notify()` — только `save()` ([chat_store.js:287-306](../com.aeagent.panel/client/js/chat_store.js#L287)). Иначе sidebar перерисовывался бы на каждой токен-дельте, что дорого. Подписчики получают апдейт только когда turn завершён (или заголовок чата меняется), не на streaming.

## Composer

Разметка — [index.html:104-168](../com.aeagent.panel/client/index.html#L104).

- **`#chatInput`** — `<div contenteditable="true">` в `.composer-input-row` ([index.html:112](../com.aeagent.panel/client/index.html#L112)). Multi-line, авто-рост от `min-height: 38px` до `max-height: 120px` (≈5-6 строк, дальше внутренний скролл) ([panel.css:927-928](../com.aeagent.panel/client/css/panel.css#L927)). Не `<textarea>`, потому что в поле живут inline chip-теги от `@`-mention picker'а (см. [chat.md](./chat.md)) — HTML-элементы посреди строки в textarea невозможны.
  - Чтение значения — через `.innerText` ([composer.js:712-715](../com.aeagent.panel/client/js/composer.js#L712)): Chromium вставляет `<br>` на Shift+Enter, `textContent` их теряет, `innerText` нормально конвертирует обратно в `\n`.
  - Paste-handler через `execCommand('insertText')` — режет rich-HTML из буфера до plain text, чтобы вставка из браузера не тащила шрифты/цвета/span'ы ([composer.js:491-494](../com.aeagent.panel/client/js/composer.js#L491)).
  - Disable во время стриминга — через `el.contentEditable = 'false'` (атрибут `disabled` для div'ов не работает). Выставляется в `syncComposerForActiveChat` ([chat.js:260](../com.aeagent.panel/client/js/chat.js#L260)) и только в том чате, который реально обрабатывается CLI.
- **`#composerPlaceholder`** — кастомный div поверх `#chatInput`, показывается/прячется в зависимости от `inputText().length`.
- **Send-кнопка** (`#sendBtn`) справа в `.composer-input-row`: квадрат с rounded corners. Серая когда поле пусто, акцентная когда есть текст/вложения (`updateSendBtn`, [composer.js:1058-1069](../com.aeagent.panel/client/js/composer.js#L1058)). **Превращается в красную stop-кнопку** во время отправки (`setSending`, [composer.js:1071-1088](../com.aeagent.panel/client/js/composer.js#L1071)).

### Streaming-визуалы

Применяются только в том чате, что обрабатывается CLI (`syncComposerForActiveChat`, [chat.js:256-269](../com.aeagent.panel/client/js/chat.js#L256)); в остальных композер ведёт себя как idle.

- Класс `.composer.is-streaming` ставится на время хода ([chat.js:263](../com.aeagent.panel/client/js/chat.js#L263)).
- **Halo** — вращающийся conic-gradient на 1px-рамке композера через background-clip padding-box/border-box trick + box-shadow-пульсация. Угол вращения — кастомное свойство `@property --aeagent-glow-angle` ([panel.css:862-898](../com.aeagent.panel/client/css/panel.css#L862)).
- **Dim + блокировка** — полупрозрачный overlay через `.composer.is-streaming::before` (`position: absolute; inset: 0`, `z-index: 2`) поверх всего содержимого: тускнит И **ловит клики** (`pointer-events: auto`, `cursor: not-allowed`), так что во время запроса контролы реально неактивны. Stop-кнопка остаётся живой (`z-index: 3` над overlay'ем, и она вне `.composer-bar`) ([panel.css:906-918](../com.aeagent.panel/client/css/panel.css#L906)). Дополнительно `.composer-bar` на время хода получает атрибут `inert` ([chat.js:267-268](../com.aeagent.panel/client/js/chat.js#L267)) — глушит и клавиатуру (Tab+Enter); no-op на Chromium <102, где клики всё равно перекрыты overlay'ем. Будущие кнопки внутри композера получают это бесплатно.

### `.composer-bar`

Класс именно `.composer-bar` (не «bottom-bar»). Разметка — [index.html:127-167](../com.aeagent.panel/client/index.html#L127).

- Слева (`.composer-left`): `[+]` (прикрепить файл, `#composerAttachBtn`), `[/]` (popover-меню «Дополнительно», `#composerSlashBtn`) и иконка «AI Зрение» (`#composerVisionBtn`; ПКМ — настройки качества).
- **Popover `/`-меню** (`plus-popover`) — пункты сверху вниз ([composer.js:1097-1175](../com.aeagent.panel/client/js/composer.js#L1097)): «Очистить чат» (веник, **красная** — деструктив), разделитель, «Диагностика» (EKG-иконка), «Лимиты», «Контекст» (показывает накопленные токены текущего чата), разделитель, «Упомянуть слой» (глиф `@`).
  - «Контекст» открывает модалку с разбивкой `cache_read` / `cache_create` / `input` / `output` / turns / cache hit ratio — данные из `usage`-блока `result`-event'а stream-json, хранятся на `chat.usage` ([composer.js:1191-1233](../com.aeagent.panel/client/js/composer.js#L1191)). Компактный лейбл в самом пункте меню формирует `formatContextLabel` ([composer.js:1179-1189](../com.aeagent.panel/client/js/composer.js#L1179)).
  - «Упомянуть слой» — печатает `@` в поле и открывает пикер тегов (`insertMentionTrigger` → `execCommand('insertText')`, ведёт себя ровно как ручной ввод) ([composer.js:753-786](../com.aeagent.panel/client/js/composer.js#L753)).
- Справа (`.composer-right`): model-pill (`#modelPill`) — текстовый лейбл («Sonnet 4.6») + цветная точка с пульсацией idle/streaming. Цвет точки соответствует **уровню Усилия** через `data-level` атрибут (НЕ модели). Клик → popover с выбором модели + toggle «Мышление» + слайдер Усилия.

## Model picker (composer popover)

Каталог моделей — [composer.js:24-37](../com.aeagent.panel/client/js/composer.js#L24). Рендер popover — [composer.js:244-274](../com.aeagent.panel/client/js/composer.js#L244). Popover содержит **три секции**:

1. **Выбор модели** (три кнопки, иконка — 12px sparkle Q-curve, общая семантика моделей Anthropic):
   - **Opus 4.8** (id `claude-opus-4-8`) — gold + glow (брендовый «топ»).
   - **Sonnet 4.6** (id `claude-sonnet-4-6`) — steel-blue.
   - **Haiku 4.5** (id `claude-haiku-4-5-20251001`) — dusty rose / soft coral.

2. **Toggle «Мышление»** — вкл/выкл extended thinking ([composer.js:289-296, 351-357](../com.aeagent.panel/client/js/composer.js#L289)). При выкл слайдер Усилия становится `disabled` (opacity 0.4, pointer-events none).

3. **Слайдер «Усилие»** ([composer.js:298-349](../com.aeagent.panel/client/js/composer.js#L298)) — уровни зависят от модели (`efforts`-массив в каталоге):
   - **Opus**: `low / medium / high / xhigh / max` — 5 уровней; `max` с glow-эффектом.
   - **Sonnet**: `low / medium / high / max` — 4 уровня (без `xhigh`).
   - **Haiku**: те же 4 уровня **но disabled** (`levelsActive: false` — слайдер серый, без подсветки активного; список для визуального паритета). Цветная точка в pill зафиксирована на `medium` (реальный уровень модели, а не последний выбранный на Opus/Sonnet) — `refreshDotLevel` ([composer.js:170-181](../com.aeagent.panel/client/js/composer.js#L170)).

При hover на каждом уровне в слайдере — tooltip с цветной точкой и названием уровня.

Уровни передаются в CLI как `--effort <level>`, имеют смысл только когда `thinkingEnabled = true`; при выключенном toggle — adaptive (без флага) ([composer.js:10-18](../com.aeagent.panel/client/js/composer.js#L10)).

## Settings persistence

Все настройки живут в `localStorage['ae_settings_v1']` и читаются/пишутся через **`AEAgentSettings`** ([settings.js](../com.aeagent.panel/client/js/settings.js)) — централизованный модуль:

- `Settings.get(key, fallback)` — read одного поля ([settings.js:23-26](../com.aeagent.panel/client/js/settings.js#L23)).
- `Settings.set(key, value)` — read-modify-write одного поля ([settings.js:27-31](../com.aeagent.panel/client/js/settings.js#L27)).
- `Settings.setMany({...})` — read-modify-write нескольких полей одной операцией ([settings.js:32-40](../com.aeagent.panel/client/js/settings.js#L32)).
- `Settings.migrate(mapper)` — для shape-миграций когда схема меняется ([settings.js:42-44](../com.aeagent.panel/client/js/settings.js#L42)).

Read-modify-write — критично: модуль никогда не перезаписывает целый объект, только меняет указанные поля. Поэтому добавления будущих этапов (`vision: {...}`, `mode`, `quickActions` и т.п.) не затрутся при сохранении настроек композера.

Поля композера в `ae_settings_v1` (форма):

```js
{
  modelId:         'claude-sonnet-4-6',
  thinkingEnabled: false,
  modelStates:     { 'claude-opus-4-8': 'high', 'claude-sonnet-4-6': 'medium' }
}
```

- **Toggle «Мышление» (on/off) — глобальный**, одно поле `thinkingEnabled` для всех моделей ([composer.js:58](../com.aeagent.panel/client/js/composer.js#L58)).
- **Уровень мышления (effort) — per-модель.** Карта `modelStates: { modelId: levelString }` хранит последний выбранный уровень для каждой модели. При переключении модели её уровень читается из карты (fallback `medium` если впервые); при смене уровня в слайдере — пишется в карту под текущей моделью. Запись — `persistState` ([composer.js:84-91](../com.aeagent.panel/client/js/composer.js#L84)).

Дефолты при первом запуске: Sonnet, thinking off, карта пустая (все модели начинают с `medium`) ([composer.js:55-63](../com.aeagent.panel/client/js/composer.js#L55)).

Загрузка — `loadPersistedState` ([composer.js:105-138](../com.aeagent.panel/client/js/composer.js#L105)):
- `modelId`, `thinkingEnabled` — читаются напрямую с fallback'ами.
- `modelStates` — читается как карта. Если её нет (миграция со старой single-state схемы) — старое поле `effortLevel` переносится в слот текущей модели; остальные модели стартуют с дефолта при первом касании.
- `applyModelStateToActive` синхронизирует активные `state.effortLevel/Label` со слотом текущей модели; невалидный уровень → fallback на первый допустимый для этой модели ([composer.js:96-103](../com.aeagent.panel/client/js/composer.js#L96)).

## Тултипы

Единый стиль через `.tt-wrap` + `.tt` ([panel.css:2061-2104](../com.aeagent.panel/client/css/panel.css#L2061)). Варианты позиционирования: `tt-left`, `tt-right`, `tt-bottom`, `tt-bottom-right`, `tt-top-right`.
- Фон `rgba(45, 45, 45, 0.9)` ([panel.css:2066](../com.aeagent.panel/client/css/panel.css#L2066)).
- Скругление 8px.
- Без обводки (`border: 0`).

## Диагностика

По умолчанию скрыта (`<details id="diagWrap" hidden>` с `<pre id="diag">`). Открывается через `/`-меню → «Диагностика» → центральная модалка (`#modalBackdrop` + `#modal`, вне `.app`); внутрь копируется `textContent` из скрытого `<pre id="diag">` ([composer.js:1243-1267](../com.aeagent.panel/client/js/composer.js#L1243)).

`<pre id="diag">` заполняется через `diag()` в `main.js` ([main.js:55-59](../com.aeagent.panel/client/js/main.js#L55)). Содержит: смену состояний, `node:` + платформа, `plugin-data:`, `creds-file:` ([main.js:206-208](../com.aeagent.panel/client/js/main.js#L206)), `bootstrap ready` (версия CLI + путь, [main.js:177](../com.aeagent.panel/client/js/main.js#L177)), `mcp ready: port=` ([main.js:88](../com.aeagent.panel/client/js/main.js#L88)), boot-логи. **Выбранной модели нет** в diag-выводе — она живёт в settings отдельно.

## Empty state

Когда чат пустой — `renderEmptyState` ([chat.js:1771-1825](../com.aeagent.panel/client/js/chat.js#L1771)) показывает заголовок «Жду ваших указаний» + chip-кнопки с примерами промптов. Дефолтные quick-actions ([chat.js:1648-1652](../com.aeagent.panel/client/js/chat.js#L1648)): «Создать солид», «Обзор проекта», «Wiggle на позицию» — **редактируемые пользователем**, persisted в Settings под ключом `quickActions` (дефолты сеют первый запуск).

- Клик по chip → промпт подставляется в `#chatInput` (`insertPromptIntoComposer`), курсор ставится в конец.
- У каждого chip — кнопка-карандаш (edit) → редактор quick-action (`openQuickActionEditor`).
- Если есть последняя сессия — добавляется акцентный chip «Вернуться к последней сессии» ([chat.js:1814-1822](../com.aeagent.panel/client/js/chat.js#L1814)).

# UI

_Каркас панели: композер, drawer-сайдбар, хранилище настроек, токены/стили._

[← навигатор](./README.md)

## Куда смотреть
- Каркас DOM, порядок скриптов — `index.html`
- Композер, инпут, вложения, @-пикер, slash-меню — `composer.js`
- Пикер модели + toggle мышления + слайдер усилия — `composer.js` (`renderPopoverContent`); данные data-driven из `active().models()`/`effortLevels()` — каталог `MODELS`/`ALL_EFFORTS`/`defaultModelId` в `provider_anthropic.js`
- Чтение/запись настроек композера — `composer.js` (`loadPersistedState`, `persistState`)
- Drawer: аккаунт + список чатов + язык — `sidebar.js` (`render`)
- Меню чата (переименовать/удалить), его позиционирование — `sidebar.js` (`openChatMenu` → `reposition`)
- Хранилище настроек (localStorage) — `settings.js` (`AEAgentSettings`)
- Локализация RU/EN — `localization.js` (`AEAgentL10n`)
- Дизайн-токены (тема, акценты) — `tokens.css`; вся вёрстка/анимации — `panel.css`
- Диалог «Сообщить о проблеме» — `report_ui.js` (`AEAgentReport.open(errorText, opts)`); пайплайн данных — [runtime.md](./runtime.md)
- Диалог «Связаться» — `contact_ui.js` (`AEAgentContact.open()`); вход — `sidebar.js` (`data-action="feedback"`)

## Важно знать
- `#drawerSidebar`/`#modal` лежат ВНЕ `.app` — нужно fixed-позиционирование поверх всего.
- В grid drawer-body `minmax(0, 1fr)` обязателен — иначе строка раздувается под весь список и `overflow:auto` не работает.
- Инпут на `contenteditable`, не `textarea` — внутри живут inline chip-теги от @-пикера.
- Значение поля читается через `.innerText` (`inputText`) — `textContent` теряет `<br>` от Shift+Enter (Chromium). В `input`-обработчике значение читается один раз и передаётся дальше (в `updateSendBtn`), чтобы не вызывать повторный layout-forсирующий `innerText` в той же микрозадаче.
- `AEAgentSettings` — read-modify-write по ключу: подсистемы пишут свои поля и не затирают чужие; цельный объект не перезаписывается.
- Язык хранится отдельно от настроек (`localStorage['aeagent_lang']`) — `AEAgentL10n` грузится раньше `AEAgentSettings`. **Дефолт при первом запуске — английский** (`current='en'` в `localization.js`; статический `<html lang="en">` в `index.html` совпадает с ним, чтобы не мигало до загрузки JS). Переключатель в drawer'е: **EN слева, RU справа** (порядок кнопок в `sidebar.js` `langToggle`; слайдер уезжает вправо на `data-lang="ru"` в `panel.css`).
- **Шапка (topbar):** слева текстовый вордмарк «Motion Agent» (`.logo-wm`) + бейдж версии (`.ver`); картинки-логотипа нет намеренно. У панели нет и иконки в манифесте — блок `<Icons>` убран, AE рисует свою стандартную. Без явной просьбы не возвращать.
- Модель/мышление/усилие persisted ПЕР-ПРОВАЙДЕР под ключом `providerState[activeId]` — `composer.js` (`persistState`); одноразовая миграция из старых flat-ключей (`modelId`/`thinkingEnabled`/`modelStates`) — `composer.js` (`migrateLegacyState`); `vision` остаётся глобальным ключом. Внутри состояния провайдера: усилие — per-model, мышление — общий тоггл.
- **Дефолты при первом запуске** (`state` в `composer.js`, применяются когда localStorage пуст): модель — **Opus 4.8**, `thinkingEnabled` — **true**, vision — **{enabled:true, quality:60}**, effort — **medium**. После загрузки state'а: если ключа `vision` в localStorage нет — дефолт немедленно засевается вызовом `persistVision()`. Засев нужен потому, что `vision`-настройки читают три независимых модуля (`composer.js` UI, `prompt_blocks.js` `buildVisionRule`/`buildMentionsRule`, `mcp_server.js` `getVisionSettings`); без засева их собственные fallback'и (`enabled:false`, `quality:50`) расходятся с UI — глаз горит, а модель не видит. Fallback'и `off/50` остаются как безопасная деградация если localStorage недоступен.
- **Подвал drawer'а** (`.drawer-footer` в `sidebar.js` `render`): ссылка «Связаться» (`data-action="feedback"`) активна и центрирована по горизонтали. Ссылка «Помочь развитию проекта» (`data-action="support"`) **закомментирована** — скрыта до настройки способа доната; её код, строка `sidebar.support_link` и `ICON_HEART` оставлены для быстрого включения. Обработчика `support` в `bindEvents` нет (был бы мёртвой кнопкой).
- **Slash-меню** (`openSlashMenu` в `composer.js`): при `Config.DEV_MODE: true` в меню видны кнопки **«Диагностика»** (`openDiagModal`) и **«Контекст»** (`openContextModal`); при `false` (продакшн-дефолт) их нет. Меню для обычного юзера: Очистить чат · Лимиты · Упомянуть слой. Функции и модалки не удалены — скрыты только входы в меню.
- @-пикер: `dismissedMention` гасит переоткрытие пока курсор в зоне Esc-нутого `@`; уход с позиции снимает латч.
- `selectionchange` на документе дебаунсируется ~16мс (`_selChangeTid`): быстрый набор текста вызывает оба события `input` + `selectionchange`, дебаунс схлопывает дублирующий вызов `scanMentionTrigger`. Уход каретки из инпута закрывает пикер сразу (без дебаунса).
- `scrollCaretIntoView` кэширует `paddingTop`/`paddingBottom` инпута в `_inputPadTop`/`_inputPadBottom` — `getComputedStyle` вызывается один раз за lifetime.
- Vision-слайдер: `input`-событие (перетаскивание) дебаунсирует запись настроек на 300мс (`_persistVisionTid`); `change`-событие (отпускание) сбрасывает дебаунс и пишет сразу — финальное значение всегда сохраняется.
- Popover чата переворачивается вверх при нехватке места и репозиционируется на скролле через listener в capture-фазе (scroll не всплывает).
- Во время стрима: контент тускнеет/блокируется через `.composer.is-streaming::before` (overlay `inset:1px`, z-index:2) + `inert`; stop-кнопка живёт поверх (z-index:3).
- **Streaming glow (aurora):** DOM — `.composer-glow` div + два `<i>` (`.composer-glow__l2`, `.composer-glow__l3`) в `index.html`. Три конических слоя вращаются с взаимно простыми периодами (11/17/23с) только через `transform`/`opacity` — paint-работы нет. Кольцо — 9-slice SVG-маска: виден только 1px по краю, z-index:1 поверх контента. Два ореола дышат снаружи через `::after` и `.composer-input-row::before` (z-index:-1, изолированы `isolation:isolate`). Реализация в `panel.css`, секция `/* ── Streaming glow: aurora borealis */`.

## Диалоги отчёта и контакта
Оба переиспользуют шелл модалки (`.modal-backdrop`/`.modal`/`.modal-head`/`.modal-title`/`.modal-body`) и общие кнопки (`.btn`, `.btn--primary`, `.btn--ghost`), но добавляют СВОИ scoped-классы (`.report-*`/`.contact-*` в `panel.css`), чтобы не задеть служебные diag/context-модалки. Модалка — flex-ребёнок бэкдропа (центрируется флексом, не `translate` — текст остаётся чётким). Один живой диалог за раз (`teardown` перед `open`); Esc и клик по бэкдропу закрывают, клик внутри — нет.

- **«Сообщить о проблеме» (`report_ui.js`):** форма = интро + textarea описания + поле email + сворачиваемое **превью** (кнопка-строка с шевроном раскрывает read-only `<pre>`; текст пересобирается из живых полей через `AEAgentReportData.toText(buildReport(...))` при каждом раскрытии) + футер Отмена/Отправить. На Отправить кнопки блокируются, зовётся `AEAgentReportSend.send`. Исход: `'sent'` → диалог закрывается + кратковременный **тост** (`.report-toast`, авто-removal ~3с) и срабатывает `opts.onSent` (закрепление turn'а — [chat.md](./chat.md)); `'saved'`/`'failed'` → result-экран в той же модалке (для `saved` — кнопка «Открыть папку» через `AEAgentReportSend.openFolder`). Все тексты — группа `report.*` в `localization.js`. Fail-safe: пропавший data/transport-модуль показывает `'failed'`, не бросает.
- **«Связаться» (`contact_ui.js`):** маленький диалог БЕЗ футера — всё в body. Главная кнопка открывает Gmail-compose в дефолтном БРАУЗЕРЕ (`CSInterface.openURLInDefaultBrowser`, адрес `Config.CONTACT_EMAIL` читается лениво, без темы — надёжнее `mailto:`, который молчит без почтового клиента). Ниже — кликабельная ячейка-поле, копирующая адрес в буфер (скрытый textarea + `execCommand('copy')` — `navigator.clipboard` в CEP/CEF часто заблокирован), с тем же тостом «скопировано». Бэкенда нет. Тексты — группа `contact.*`.

## Центрирование / симметрия
Точный центр важен. `justify-content: center` ≠ «по центру»: смещение на 1–2px (border-разделитель, padding, `translateX`, оптический перекос глифа) — это брак, чинить корень, а не подпирать сдвигом. Учитывать чётность размеров области и объекта — подбирать так, чтобы центрировалось без полупикселя.

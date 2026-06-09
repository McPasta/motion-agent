# UI

_Каркас панели: композер, drawer-сайдбар, хранилище настроек, токены/стили._

[← навигатор](./README.md)

## Куда смотреть
- Каркас DOM, порядок скриптов — `index.html`
- Композер, инпут, вложения, @-пикер, slash-меню — `composer.js`
- Пикер модели + toggle мышления + слайдер усилия — `composer.js` (`renderPopoverContent`, каталог `MODELS`)
- Чтение/запись настроек композера — `composer.js` (`loadPersistedState`, `persistState`)
- Drawer: аккаунт + список чатов + язык — `sidebar.js` (`render`)
- Меню чата (переименовать/удалить), его позиционирование — `sidebar.js` (`openChatMenu` → `reposition`)
- Хранилище настроек (localStorage) — `settings.js` (`AEAgentSettings`)
- Локализация RU/EN — `localization.js` (`AEAgentL10n`)
- Дизайн-токены (тема, акценты) — `tokens.css`; вся вёрстка/анимации — `panel.css`

## Важно знать
- `#drawerSidebar`/`#modal` лежат ВНЕ `.app` — нужно fixed-позиционирование поверх всего.
- В grid drawer-body `minmax(0, 1fr)` обязателен — иначе строка раздувается под весь список и `overflow:auto` не работает.
- Инпут на `contenteditable`, не `textarea` — внутри живут inline chip-теги от @-пикера.
- Значение поля читается через `.innerText` (`inputText`) — `textContent` теряет `<br>` от Shift+Enter (Chromium).
- `AEAgentSettings` — read-modify-write по ключу: подсистемы пишут свои поля и не затирают чужие; цельный объект не перезаписывается.
- Язык хранится отдельно от настроек (`localStorage['aeagent_lang']`) — `AEAgentL10n` грузится раньше `AEAgentSettings`.
- Уровень усилия — per-model в карте `modelStates`; `thinkingEnabled` — глобальный.
- @-пикер: `dismissedMention` гасит переоткрытие пока курсор в зоне Esc-нутого `@`; уход с позиции снимает латч.
- Popover чата переворачивается вверх при нехватке места и репозиционируется на скролле через listener в capture-фазе (scroll не всплывает).
- Во время стрима: контент тускнеет/блокируется через `.composer.is-streaming::before` (overlay по z-index) + `inert`; stop-кнопка живёт поверх (`setSending`).

## Центрирование / симметрия
Точный центр важен. `justify-content: center` ≠ «по центру»: смещение на 1–2px (border-разделитель, padding, `translateX`, оптический перекос глифа) — это брак, чинить корень, а не подпирать сдвигом. Учитывать чётность размеров области и объекта — подбирать так, чтобы центрировалось без полупикселя.

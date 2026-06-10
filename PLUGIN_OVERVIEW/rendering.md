# Рендер ответа агента

_Как один turn агента превращается в timeline-блок в чате: текст, tool-чипы, Lottie-индикатор._

[← навигатор](./README.md)

## Куда смотреть
- Сборка/финал блока — `chat.js` (`addAssistantBlock`, `finalizeBlock`)
- Возврат в живой/закрытый turn — `chat.js` (`rebuildLiveBlock`, `renderFinalizedBlock`)
- Слияние подряд read-tool'ов в один чип — `chat.js` (`appendToolChipMerged`, сводка — `collapseClusters`)
- Печать текста посимвольно — `typewriter.js` (`TextStreamer`: `push`/`done`/`abort`/`flush`/`seed`)
- Lottie-индикатор ожидания — `waiting_player.js` (`play`, `closeGracefully`, `takeOver`)
- Хранилище turn'а как `events[]` + миграция старого формата — `chat_store.js` (`migrateMessages`)

## Важно знать
- Один turn = один `.asst-block`; внутри `.asst-steps` — хронология шагов; `status-tail` есть только пока turn live.
- Typewriter НЕ догоняет стрим (это убило бы эффект): печать дотикивает уже после конца стрима — см. шапку `typewriter.js`.
- Упавшие tool'ы намеренно не рисуются в ленте, но лежат в store с `state:'error'`/`errorText` (для истории/диагностики).
- Анимация и подпись — два раздельных канала: `play()` ставит состояние в очередь, подпись двигает только `onStatusTransition`; их синхрон держит плеер. Подпись пишется в `textNode.nodeValue` (не `innerHTML`) — без layout-форсирования на каждый тик.
- Инвариант плеера: запрошенное состояние из очереди никогда не отменяется — working-цикл инструмента доигрывает хотя бы один полный круг.
- Возврат в чат с открытым turn'ом → `rebuildLiveBlock`: завершённые text'ы через `flush()`, последний открытый стрим через `seed()` (продолжит принимать дельты).
- Завершённые turn'ы рисует `renderFinalizedBlock` — статично, без касания singleton-плеера (иначе оставит его на чужом кадре = «замёрзший кружок» в следующем live-блоке).
- Подряд идущие счётные read-tool'ы (`getLayerInfo`/`getCompInfo`/`dumpPropertyTree`/`listAvailableEffects`) сливаются в ОДИН чип со счётчиком («Изучено слоёв: N»); mutation-чип рвёт серию.
- Видимые подписи собираются в МОМЕНТ отрисовки, не хранятся готовым текстом: tool-чипы — через `Labels`/`tools_catalog`, плашки остановки — по `labelKey`. Поэтому смена языка (`Chat.refreshLang` → `rerenderFromStore`) перерисовывает открытый чат сразу на текущий язык, без перезагрузки и без «заморозки» истории в языке записи.
- Счётчик времени выполнения (`.asst-duration`) тикает под статус-строкой от старта turn'а и замирает в `finalizeBlock` — на ВИДИМОМ конце (исчезновение индикатора), не на выходе процесса, иначе застывал бы раньше последних тиков печати. Дальше оседает под сообщением как длительность. В store у turn'а лежат сырые `startedAt`/`endedAt` (`startTurn`/`endTurn`, first-write-wins); формат (`5с` / `1м 5с`) собирается при отрисовке → следует за языком, переживает перезагрузку и смену чата (тик возобновляется в открытом turn'е).
- Миграция legacy-чатов (раздельные `asst`+`turn`) в смешанный `events[]` идёт через `migrateMessages` один раз при первой загрузке чата с диска (`loadChat`).
- Текст пишется в одном чате (источник правды — store), но DOM-операции гейтнуты `isViewingProcessingChat()`; вне processing-чата store обновляется молча.
- **Guard-плашка:** при срабатывании output guard открытый text-step удаляется из DOM (`activeTextStepEl`, хранится в `chat.js`, выставляется в `appendTextStepDelta`/`rebuildLiveBlock`, сбрасывается в `addPendingToolStep`) и из store (`Store.removeTrailingTextEvent`); typewriter `destroy()`ится (НЕ `abort` — `abort` смывает буфер и нарисовал бы утечку). Плашка — `role:'interrupt'` с `labelKey:'guard.placard'`; `rerenderFromStore` для `interrupt`-ветки теперь уважает `labelKey` → плашка перелокализуется при смене языка UI наравне со stop-плашками.
- DOM-запись типрайтера коалесцируется до одного кадра через `requestAnimationFrame` (`_scheduleRaf`): сколько бы символов ни добавилось за тик таймера, в DOM идёт один `innerHTML`-write на кадр. Финальные пути (`flush`/`abort`/`done`/`seed`) пишут синхронно через `_renderFull` — байт-в-байт совпадают с наивным подходом.
- Frozen-prefix оптимизация: готовые блоки (абзац закрыт `\n\n`, нет открытого code fence, последний child — не `OL`/`UL`) замораживаются; только хвост перерисовывается. Сброс заморозки на любом полном `innerHTML`-write.
- Markdown-кэш при переключении чатов: `WeakMap`, ключ — объект события из store. Повторный рендер уже закрытых turn'ов — O(1) без вызова marked/DOMPurify.

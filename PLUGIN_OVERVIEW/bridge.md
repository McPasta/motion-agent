# Bridge (`bridge.jsx`)

_ExtendScript-сторона: диспетчер `aeagent_call`, контракт ok/error/rollback, helper'ы AE-операций._

[← навигатор](./README.md)

## Куда смотреть
- Диспетчер всех вызовов — `bridge.jsx` (`aeagent_call(method, argsJson, isMutation)`)
- Сериализация (свои JSON-аналоги) — `_stringify`, `_parseJsonArgs`
- Форматы возврата — `_okStr`, `_errStr`, `_errStrRollback`
- Обогащение ошибок AE-контекстом — `_lastErrCtx` (module-global), `_ctxSuffix()`, `_ctxNum()`
- Резолв comp/layer — `_resolveCompAndLayer`, `_requireLayer`
- Property-walker — `_walkPropertyPath`, `_findChild`; layer-direct атрибуты — `_DIRECT_LAYER_ATTRS`, `_setPropertyOne`
- Keyframes/ease — `_applyEaseToKey`, `_propDimCount`, `_collectKeyframes`
- Serialize для read-tools — `_serializeNode`, `_serializeEffectProperty`, `_dumpPropTree`
- Enum-нормализация — `_resolveBlendMode`, `_resolveTrackMatte`, `_resolveMaskMode`
- Vision-рендер — `renderCompFrames`, ожидание PNG — `_waitForPngReady`
- Версия (для проверки загрузки) — `aeagent_loaded()` → `aeagent_bridge_v43`
- Mutation/read-only методы перечислены в каталоге → [tools.md](./tools.md)

## Важно знать
- ExtendScript ES3 — нет нативного JSON → свои `_stringify`/`_parseJsonArgs` (`eval('('+s+')')`); НЕ вводить `JSON.stringify/parse` нигде в bridge → [ae-quirks.md](./ae-quirks.md). `_strEscape` собирает строку через `parts.push(...)` + `join('')` (не посимвольная конкатенация) — ES3 perf.
- `aeagent_call` возвращает 3 вида: `_okStr`/`_errStr`/`_errStrRollback`; батч откатывается ЦЕЛИКОМ — `_errStrRollback` ловится в `finally` → AE-Undo (упал 5-й из 10 → откат всех).
- **Суффикс `[ctx ...]` в ошибках:** `_lastErrCtx` — module-global, сбрасывается в начале `aeagent_call` (single-threaded → race-free), выставляется в `_resolveCompAndLayer` как только comp и layer разрешены. `_ctxSuffix()` формирует строку ` [ctx kind=<тип_слоя> idx=<N> comp=<W>x<H>@<fps>fps dur=<sec>s layers=<N>]` — части, значение которых неизвестно, опускаются. Суффикс вставляется в ОБА формата: `_errStr` и `_errStrRollback`. Имён слоёв/композиций нет — только цифры и тип. Двойное назначение: агент получает богатый контекст для самовосстановления; телеметрия (`telemetry.js`) парсит суффикс в структурированный `ctx`-объект через `parseCtx`. Инструменты без `_resolveCompAndLayer` (ae_eval_jsx, ae_get_project_summary, getMentionTree, listAvailableEffects) суффикса не получают.
- Undo-обёртка ставится по флагу `isMutation`, пришедшему из каталога через `cs.js`; никакого whitelist в bridge нет.
- Анти-double-wrap: для `evalRaw` с `beginUndoGroup(` в коде bridge не оборачивает повторно (AE не умеет вложенные undo-группы).
- Резолв comp — цепочка фолбэков из-за race с `activeItem` на старте AE / re-open панели → [ae-quirks.md](./ae-quirks.md).
- Property-walker: hardcoded-шорткаты только на уровне layer; нырок на 1 уровень в под-группы; числовые сегменты → `Number`, не `String`.
- Кейфреймы: spatial и non-spatial ease обрабатываются по-разному (1D ease у spatial при 2D/3D value) → [ae-quirks.md](./ae-quirks.md).
- lean-by-default: `_stringify` округляет числа до 3 знаков, read-методы расширяются по opt-in `include` — часть контракта с Claude (компактный JSON), не просто оптимизация.
- Vision: `comp.saveFrameToPng` асинхронен (CS6+) — без `_waitForPngReady` читается 0-байтовый PNG.

# AE 2026 quirks

_Эмпирически проверенные особенности After Effects 2026 / ExtendScript на Windows — ground truth для `bridge.jsx`, местами против документации Adobe и других AE-MCP проектов._

[← навигатор](./README.md)

## 1. Нет нативного `JSON` в ExtendScript
Свои `_stringify` / `_parseJsonArgs` в `bridge.jsx`. НЕ вводить `JSON.stringify`/`JSON.parse` в новых методах (`JSON` тут `undefined` → TypeError). `_parseJsonArgs` парсит через `eval('('+s+')')` — безопасно, args приходят только из нашего panel-JS. В `ae_eval_jsx` system prompt тоже запрещает JSON.

**Диагностика:** `evalScript` молча возвращает `""` при любом throw в JSX (регрессия CEP 11+), а не ошибку — пустой результат на ровном месте почти всегда значит вызов `JSON.` где-то в мосте.

## 2. Range Selector Percent хранит значение НАПРЯМУЮ как процент
`ADBE Text Percent Start/End/Offset`: `setValueAtTime(t, 100)` → «100%», `setValueAtTime(t, 1)` → «1%». Старая дока и часть агентов говорят про доли 0..1 — в AE 2026 это НЕ так. **Не делить на 100.**

## 3. AE авто-создаёт Range Selector при `addProperty('ADBE Text Animator')`
Авто-name `"Range Selector 1"`, matchName `"ADBE Text Selector"`. Доступ через `animator.property('ADBE Text Selectors').property(1)`, НЕ напрямую `animator.property('Range Selector 1')` (селектор не direct child).

## 4. Layer-level атрибуты живут на JS-объекте, НЕ в property tree
`layer.outPoint/inPoint/startTime/stretch/name/enabled/solo/shy/locked/motionBlur/threeDLayer/adjustmentLayer/timeRemapEnabled/…` — `layer.property("outPoint")` НЕ работает. В `ae_set_property` одно-сегментные пути из whitelist `_DIRECT_LAYER_ATTRS` (включая `blendingMode`, `trackMatteType`) присваиваются напрямую: `layer[name] = value`.

## 5. Spatial properties имеют ОДНОМЕРНЫЙ ease (даже при 2D/3D value)
`Position`, `Anchor Point` — ease это «скорость вдоль траектории», `setTemporalEaseAtKey` ждёт массивы длины 1. Non-spatial 2D/3D (Scale) — ease матчит размерность value. Надёжнее всего читать ожидаемую длину через `prop.keyInTemporalEase(1).length` — это и делает `_propDimCount`.

## 6. `.property()` по-разному трактует Number и String
`.property(1)` (Number) — 1-based индекс; `.property("1")` (String) — поиск по имени «1» (обычно null). Walker парсит числовые сегменты пути в Number перед вызовом.

## 7. Time Remap требует включения ДО доступа
`layer.timeRemapEnabled = true` перед `layer.property("ADBE Time Remapping")` — иначе «property is hidden». `ae_animate_time_remap` авто-включает.

## 8. Ограничения по типам слоёв
3D-toggle — только AVLayer/TextLayer/ShapeLayer (для Camera/Light бросает, они уже 3D). Time Remap — только AVLayer (footage/pre-comp). Text Animator — только TextLayer.

## 9. `app.project.activeItem` quirk
При первом обращении из CEP-панели после старта AE / re-open плагина возвращает null или не-CompItem — Vulcan-мост CEP↔ExtendScript асинхронный, state ещё не синхронизирован. После любого user-action (или `Viewer.setActive()`) начинает работать.

`_resolveCompAndLayer` сперва пробует **стабильные id**: comp через `app.project.itemByID(compId)`, слой — перебором `comp.layer(i).id === layerId` (слой через `itemByID` НЕ достать — он не элемент проекта). Нет id / не нашёлся → по `compIndex`/`compName` (слой по `layerIndex`/`layerName`); индекс волатилен (сдвигается при добавлении/удалении/перестановке). Цепочка фолбэков для comp, когда нет ни id, ни явных compIndex/compName:
1. `activeItem` — если уже синхронизирован.
2. `app.activeViewer` (если Composition Viewer) → `viewer.setActive()` форсирует синхрон → перечитать `activeItem`. Закрывает основной race на старте. Side-effect: фокус уходит на Composition-панель — приемлемо.
3. CompItem с флагом `selected` в Project-панели.
4. Единственная main-композиция (нигде не используется как precomp; определяет `_isCompUsedAsPrecomp`).
5. Иначе — нейтральная ошибка со списком доступных comp'ов (или «нет композиций»), чтобы Claude сам выбрал: взять одну или спросить через `ae_ask_user`.

## 10. `prop.value` для leaf с expression возвращает evaluated, не базовое
Если на свойстве expression, `prop.value` отдаёт результат вычисления для текущего времени, не базовое значение. Нужно базовое → `prop.valueAtTime(0, true)` (последний аргумент `preExpression: true`). Используется в `_serializeNode` для leaf-свойств с expression.

## 11. `addProperty(matchName)` vs `addProperty(name)` для эффектов
matchName стабилен между языками AE (`'ADBE Drop Shadow'` всегда), name локализован (`'Drop Shadow'`/`'Тень'`/…). `_addEffectByAnyIdentifier` пробует matchName → identifier → name для совместимости с любой локалью.

## 12. `_findChild` ныряет на 1 уровень в под-группы
Range Selector лежит в группе `ADBE Text Selectors` под Animator-группой, не как direct child. Поэтому `_findChild` после провала прямого lookup делает 1-level dive в под-группы (пропуская leaf-свойства). Walker вызывает с `maxDepth = 1`.

## 13. `bridge.jsx` — только ASCII
ExtendScript на Windows читает `.jsx` без BOM как ANSI и ломается/искажает non-ASCII. Весь `bridge.jsx` — ASCII: комментарии и строки латиницей/по-английски. Русские UI-тексты живут в client-JS/HTML, не в мосте.

---

Связанные доки: [bridge.md](./bridge.md), [tools.md](./tools.md), [recipes.md](./recipes.md).

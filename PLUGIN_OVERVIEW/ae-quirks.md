# AE 2026 quirks

_Что покрывает: эмпирически проверенные особенности After Effects 2026 / ExtendScript на Windows, которые противоречат части документации Adobe и другим AE-MCP проектам — ground truth для bridge.jsx._

[← навигатор](./README.md)

Эти факты противоречат части документации Adobe и/или другим AE-MCP проектам. Использовать как ground truth для AE 2026 на Windows.

## 1. Нет нативного `JSON` объекта в ExtendScript

В bridge'е используются собственные `_stringify` / `_parseJsonArgs(s)`. НЕ вводить `JSON.stringify` / `JSON.parse` ни в одном новом методе. Если AI пишет код в `ae_eval_jsx` — system prompt предупреждает не использовать JSON (см. [tools.md](./tools.md)).

- [bridge.jsx:25](../com.aeagent.panel/host/bridge.jsx#L25) — `_stringify(v)`: собственный сериализатор объектов/массивов/примитивов.
- [bridge.jsx:51](../com.aeagent.panel/host/bridge.jsx#L51) — `_parseJsonArgs(s)`: парсинг через `eval('(' + s + ')')`; безопасно, т.к. args приходят только из нашего же panel JS, а leading-char проверка отсекает не-JSON.

## 2. Range Selector Percent properties хранят значение НАПРЯМУЮ как процент-число

Свойства типа `ADBE Text Percent Start/End/Offset`:

- `setValueAtTime(t, 100)` → отображается «100%».
- `setValueAtTime(t, 1)` → отображается «1%».

Старая AE-документация и некоторые агенты утверждают что это доли 0..1 — это **не** наш AE 2026. **Не делить на 100**.

## 3. AE auto-создаёт Range Selector при `addProperty('ADBE Text Animator')`

- Auto-name: `"Range Selector 1"`, matchName: `"ADBE Text Selector"`.
- Доступ: `animator.property('ADBE Text Selectors').property(1)` (или по имени).
- Прямой `animator.property('Range Selector 1')` НЕ работает — селектор не direct child animator'а.

- [bridge.jsx:1708](../com.aeagent.panel/host/bridge.jsx#L1708) — `addProperty('ADBE Text Animator')` создаёт animator (и вместе с ним AE авто-вставляет селектор).
- [bridge.jsx:1719](../com.aeagent.panel/host/bridge.jsx#L1719) — доступ к селекторам через `animator.property('ADBE Text Selectors')`; если их нет — добавляем `ADBE Text Selector`.

## 4. Layer-level атрибуты живут на JS-объекте, НЕ в property tree

`layer.outPoint`, `layer.inPoint`, `layer.startTime`, `layer.stretch`, `layer.name`, `layer.enabled`, `layer.solo`, `layer.shy`, `layer.locked`, `layer.motionBlur`, `layer.threeDLayer`, `layer.adjustmentLayer`, `layer.timeRemapEnabled`, `layer.audioEnabled`, `layer.environmentLayer`, `layer.guideLayer`, `layer.collapseTransformation`, `layer.label` — **НЕ через property tree**.

`layer.property("outPoint")` НЕ работает.

В `ae_set_property` для одно-сегментных путей в whitelist `_DIRECT_LAYER_ATTRS` делается `layer[name] = value` напрямую.

- [bridge.jsx:434](../com.aeagent.panel/host/bridge.jsx#L434) — `_DIRECT_LAYER_ATTRS`: whitelist layer-direct атрибутов (включая `blendingMode`, `trackMatteType`).
- [bridge.jsx:460](../com.aeagent.panel/host/bridge.jsx#L460) — роутинг: если путь без точки и есть в whitelist → присваивание напрямую на `ctx.layer`.

## 5. Spatial properties имеют ОДНОМЕРНЫЙ ease (даже если value 2D/3D)

`Position`, `Anchor Point` — ease это «скорость вдоль траектории», а не «по осям». `setTemporalEaseAtKey(idx, [easeIn], [easeOut])` ждёт массивы длины 1.

Non-spatial 2D/3D (Scale) — ease матчит размерность value (2/3).

Самое надёжное: читать существующий ease через `prop.keyInTemporalEase(1).length` чтобы узнать ожидаемую длину. Это и делает `_propDimCount`.

- [bridge.jsx:921](../com.aeagent.panel/host/bridge.jsx#L921) — `_propDimCount(prop)`: ground truth берётся из `keyInTemporalEase(1).length`, фолбэки на `isSpatial`/`propertyValueType` если ключей ещё нет.
- [bridge.jsx:992](../com.aeagent.panel/host/bridge.jsx#L992) — `setTemporalEaseAtKey(keyIndex, ins, outs)` с массивами длины `dim`.

## 6. `.property()` принимает Number ИЛИ String, но интерпретирует по-разному

- `.property(1)` — Number → 1-based index lookup.
- `.property("1")` — String → ищет property с именем "1" (вероятно null).

В walker numeric-сегменты пути парсятся в Number перед вызовом.

- [bridge.jsx:264](../com.aeagent.panel/host/bridge.jsx#L264) — в `_walkPropertyPath` сегмент `/^\d+$/` → `parseInt(part, 10)` → `prop.property(idx)` (Number, не String).

## 7. Time Remap требует включения ДО доступа

`layer.timeRemapEnabled = true` ДО `layer.property("ADBE Time Remapping")`. Иначе error «property is hidden». `ae_animate_time_remap` auto-enable'ит.

- [bridge.jsx:1803](../com.aeagent.panel/host/bridge.jsx#L1803) — в `_animateTimeRemapOne`: если `!layer.timeRemapEnabled` → выставляем `true` перед чтением `ADBE Time Remapping` (строка 1804).

## 8. Layer types restrictions

- 3D toggle (`layer.threeDLayer = true`) — только AVLayer / TextLayer / ShapeLayer. Для CameraLayer/LightLayer бросает (они уже 3D by nature).
- Time Remap — только AVLayer (footage / pre-comp).
- Text Animator — только TextLayer.

## 9. `app.project.activeItem` quirk

По документации должен возвращать «item active в Project panel ИЛИ comp displayed в foremost Composition panel». На практике в AE 2026 при первом обращении из CEP-панели после старта AE / re-open плагина возвращает null или не-CompItem — Vulcan-мост между CEP и ExtendScript асинхронный, на момент первого вызова state ещё не синхронизирован. После любого user-action в AE (или после `Viewer.setActive()`) — синхронизация происходит и activeItem начинает работать.

Цепочка фолбэков в `_resolveCompAndLayer` при отсутствии явных compIndex/compName:

1. `app.project.activeItem` — если уже синхронизирован.
2. **`app.activeViewer`** — если есть активный Composition Viewer (`type === ViewerType.VIEWER_COMPOSITION`), вызываем `viewer.setActive()` (это форсирует AE считать viewer-comp активной), затем повторно читаем `activeItem`. Закрывает основной race-кейс при старте.
3. CompItem с флагом `selected` в Project panel — если юзер выделил комп в списке.
4. Единственная **main composition** — CompItem не используется как source ни в одном AVLayer другой комп (то есть не precomp). Если main одна — берём её. Helper `_isCompUsedAsPrecomp(comp)` определяет этот статус.
5. Иначе бросаем ошибку: `"Couldn't determine the working composition. Available: ..."` (если comp'ы есть) либо `"The project has no compositions. Ask the user to clarify."` (если нет). Тексты нейтральные — не диктуют конкретный recovery-путь, чтобы Claude сам выбрал между «попробовать одну из списка» и «спросить юзера» (через `ae_ask_user` после этапа 4).

Side-effect шага 2: `setActive()` переключает фокус Adobe-приложения на Composition panel. Acceptable trade-off — юзер уже отправил промпт и ждёт ответа, фокус в чате не критичен.

- [bridge.jsx:109](../com.aeagent.panel/host/bridge.jsx#L109) — `_resolveCompAndLayer(args)`: вся цепочка фолбэков.
- [bridge.jsx:130](../com.aeagent.panel/host/bridge.jsx#L130) — шаг 2: `app.activeViewer` → `setActive()` → повторное чтение `activeItem`.
- [bridge.jsx:146](../com.aeagent.panel/host/bridge.jsx#L146) — шаг 4: сбор main-comp'ов (не precomp), дефолт если ровно одна.
- [bridge.jsx:88](../com.aeagent.panel/host/bridge.jsx#L88) — `_isCompUsedAsPrecomp(comp)`: true если comp используется как source AVLayer в любой другой comp.
- [bridge.jsx:417](../com.aeagent.panel/host/bridge.jsx#L417) — тот же setActive-трюк применяется отдельно при сборке `activeCompId` для comp-picker'а (иначе возвращается null).

## 10. `prop.value` для leaf-property с expression возвращает evaluated current-time, не базовое значение

Если на свойство навешан expression, обращение к `prop.value` возвращает **результат вычисления выражения для текущего времени**, не статичное «базовое» значение. Для AC и подобных систем это ломается — нужно базовое (то, что выражения видят через `thisProperty.value`).

Решение: `prop.valueAtTime(0, true)` где **последний аргумент `preExpression: true`** — возвращает значение **до** применения expression. Это и есть «базовое». Используется в `_serializeNode` для всех leaf-properties с expression при сборке snapshot'а.

- [bridge.jsx:1922](../com.aeagent.panel/host/bridge.jsx#L1922) — в `_serializeNode`: при наличии expression читаем `prop.valueAtTime(0, true)` (фолбэк на `prop.value`).

## 13. `addProperty(matchName)` vs `addProperty(name)` для эффектов

Когда добавляешь эффект на слой через скрипт, `addProperty()` принимает либо matchName, либо локализованное name. **matchName стабилен между языками AE** (`'ADBE Drop Shadow'` всегда), **name локализован** (`'Drop Shadow'` в EN, `'Тень'` в RU, иной текст в JP/etc).

`_addEffectByAnyIdentifier` пробует сначала matchName, потом identifier, потом name — для совместимости с любой локалью AE.

- [bridge.jsx:1104](../com.aeagent.panel/host/bridge.jsx#L1104) — `_addEffectByAnyIdentifier(layer, ids)`: перебор `matchName` → `identifier` → `name`, возвращает первый сработавший с `resolvedBy`.

## 14. `_findChild` 1-level dive в sub-groups

Чтобы добраться до Selectors внутри Text Animator'а, walker иногда ныряет на один уровень глубже. Это связано со структурой Text Animators где `Range Selector` лежит в группе `Selectors` под Animator-группой:

```
ADBE Text Animator
└── ADBE Text Selectors  ← group, walker должен нырнуть сюда
    └── Selector 1       ← actual selector
```

Поэтому `_findChild` после провала прямого lookup'а в children делает 1-level dive в sub-groups (пропуская leaf-properties) перед тем как сдаться.

- [bridge.jsx:201](../com.aeagent.panel/host/bridge.jsx#L201) — `_findChild(parent, name, maxDepth)`: сначала `parent.property(name)`, затем линейный скан по name/matchName, затем при `maxDepth > 0` — dive в под-группы.
- [bridge.jsx:270](../com.aeagent.panel/host/bridge.jsx#L270) — вызов из walker'а с `maxDepth = 1`.

---

Связанные доки: [bridge.md](./bridge.md) (как устроен мост и tool-методы), [tools.md](./tools.md) (catalog и system-prompt guidance), [recipes.md](./recipes.md).

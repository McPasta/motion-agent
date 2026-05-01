# BACKLOG — план будущих обновлений

Список фич/улучшений, отложенных после v1.0.1. Порядок отражает приоритет.

**Правило:** ZXP-релиз (Phase 9) **всегда последний** — это финальный шаг перед публикацией, делается когда плагин полностью доведён до ума.

---

## 1. Shape Layer internals

**Зачем:** Walker (`_walkPropertyPath` в `bridge.jsx`) сейчас не умеет ходить в shape-content иерархию: `Contents.Ellipse 1.Size`, `Contents.Group 1.Path 1.Path`, `Contents.Repeater.Copies` и т.д. При запросах юзера Claude уходит в `ae_eval_jsx` фолбэк — рабочий, но без bounded-tool. Shape-слои используются часто (логотипы, иконки, морфы, Repeater-эффекты).

**Scope:**
- Расширить `_walkPropertyPath` чтобы понимал иерархию `layer.property("ADBE Root Vectors Group")` → `Group 1` → `Path 1` / `Stroke 1` / `Fill 1` / `Repeater 1` / `Trim Paths 1` / etc.
- Добавить hardcoded shortcuts для типовых имён.
- Новые tools (по аналогии с Mask семейством):
  - `ae_set_shape_path` — задать vertices/tangents shape-пути.
  - `ae_animate_shape_path` — keyframes на shape Path.
  - `ae_set_shape_content_property` — сеттер для любого shape-content property (Size, Position, Stroke Width, Repeater Copies/Offset).
- Автоматически закроет дыру Shape-внутренностей в Animation Transfer (7.13).

**Эстимейт:** ~6-8 часов.

---

## 2. Layer styles → effects fallback

**Зачем:** Layer Styles (Drop Shadow, Outer Glow, Stroke и т.д. как стили из Photoshop) AE сохраняет в отдельной подсистеме которая частично не поддаётся scripting'у. Если у source есть style и target — не из того же PSD (например, solid или shape), стиль не приедет → визуал «голее» оригинала.

**Scope:**
- При detection layer styles в snapshot'е попытаться сконвертировать в эквивалентные effects:
  - Drop Shadow style → `ADBE Drop Shadow` effect с теми же параметрами.
  - Outer Glow style → `ADBE Glo2` (Glow) effect.
  - Inner Shadow / Inner Glow style → reverse Drop Shadow / inverted Glow.
  - Stroke style → `ADBE Stroke` effect.
  - Color Overlay → `ADBE Tint` effect.
  - Gradient Overlay → `ADBE Ramp` через alpha.
  - Bevel/Emboss / Satin / Pattern Overlay — сложнее, отметить warning'ом «не конвертируется».
- Best-effort точность ~80%. Render отличается от настоящего layer style, но 80% случаев визуально идентично.
- В snapshot'е помечать что было сконвертировано (`stylesConverted: ['Drop Shadow', ...]`).

**Эстимейт:** ~5-7 часов.

---

## 3. Real progress bar для долгих операций

**Зачем:** Сейчас статус-строка во время `ae_transfer_layer_animation` показывает одну фразу «Переношу анимацию…» 30+ секунд. Юзер не понимает идёт ли процесс, сколько осталось.

**Scope:**
- Рефакторинг `transferLayerAnimation`: вместо одного монолитного JSX-call'а — оркестрация со стороны JS через несколько вызовов bridge'а (snapshot → effects loop → keyframes batch → markers atomic → cleanup).
- AE-undoGroup сохраняется через JS-уровневый begin/end (отдельные вызовы `app.beginUndoGroup` и `app.endUndoGroup`, AE лумпит между ними в одну операцию).
- UI: новый компонент `progress-bar` в status-row для tools у которых явно объявлен «multi-step режим». Прогресс по % (X из Y items).
- Маркеры AC требуют копирования по ссылке внутри одного JSX-call'а — этот шаг идёт в финальном блоке после прогресс-апдейтов 0-90%, последние 10% — атомарный marker-блок.

**Тонкости:**
- Расхождение между фактическим временем и счётчиком items (некоторые items обрабатываются быстрее других).
- Race conditions если юзер нажмёт stop в середине — нужен корректный teardown undoGroup'а.

**Эстимейт:** ~5 часов + хорошее тестирование.

---

## 4. Result-aware status labels

**Зачем:** Сейчас done-метка статичная («Перенесена анимация»). Если бы она показывала счётчики из результата tool'а («Перенесено: 3 эффекта, 12 keyframes, 2 маркера») — юзер видел бы конкретику без необходимости разворачивать body.

**Scope:**
- Расширить `tool_labels.js` resolver чтобы `done`-callback мог принимать не только `args`, но и `result` (объект из tool-output).
- В `chat.js` после `onToolResult` парсить result.text как JSON и передавать в label-резолвер.
- В `tools_catalog.js` обновить done-callback'и для tools у которых есть полезные счётчики (transfer/clone/bulk markers/list effects/etc).

**Эстимейт:** ~2-3 часа. Косметика.

---

## 5. Cross-comp animation transfer с coord-remap

**Зачем:** Реальный кейс: один и тот же проект в 1080×1080 (Insta-Pos) и 1080×1920 (Vertical Story). Слои те же, дизайн тот же, но Position/Anchor другие. При переносе анимации без пересчёта Position — объект окажется не там где должен.

**Scope:**
- В snapshot'е дополнить `source.compWidth`/`source.compHeight`/`source.sourceWidth`/`source.sourceHeight` — частично уже есть (`anchorRelative` уже считается).
- В apply при опции `coordRemap: 'auto'` — если размеры comp отличаются, пересчёт:
  - Position keyframes/static: `[x * tgtCompW/srcCompW, y * tgtCompH/srcCompH]`.
  - Anchor: пересчёт через `anchorRelative` × target source dimensions.
- Опции: `'auto'` (default), `'preserve'` (без remap), `'never'` (явное отключение).
- Warning в результате когда remap применился — «coord-remap heuristic, проверь визуально».

**Тонкости:**
- Heuristic ломается на не-равномерных дизайнах (объект внутри PSD расположен по-разному в двух исходниках).
- Не пересчитывать Position если у property есть expression (там уже своя логика).

**Эстимейт:** ~3-4 часа.

---

## 6. Camera / 3D scene transfer

**Зачем:** Animation Transfer пока не учитывает специфику camera/light слоёв и 3D-scene rig'ов с зависимостями (Point of Interest связан с другим слоем, depth-of-field expressions, etc).

**Scope:**
- Расширить snapshot для camera-specific properties (zoom, PoI, depth of field, focus distance, aperture).
- Light-specific (intensity, falloff, cast shadows).
- При apply target-comp проверка: есть ли камера, есть ли свет нужного типа.
- Warning'и для 3D-only анимаций применённых на 2D-цель.

**Эстимейт:** ~4 часа.

---

## 7. Saved scripts library

**Зачем:** В sidebar уже есть placeholder «Сохранённые скрипты». Юзер мог бы сохранять часто используемые `eval_jsx`-куски (или даже целые цепочки tool-вызовов) как именованные пресеты.

**Scope:**
- Новая секция в `localStorage` (`ae_scripts_v1`).
- UI: в sidebar — список с возможностью create/edit/delete/run.
- Run = вставить в textarea промпт типа «Применить скрипт <name>», или напрямую запустить в bridge через `ae_eval_jsx`.

**Эстимейт:** ~4-5 часов (UI + логика).

---

## 8. Phase 8 — audio / vision / batch (опционально v1.1)

**Audio analysis:**
- `ae_analyze_audio` — извлечь beats, energy peaks из аудио-слоя.
- `ae_create_markers_from_beats` — авто-маркеры на бит.

**Vision (read frame thumbnails):**
- `ae_get_frame_thumbnail` — рендер мелкого фрейма composition в base64 для visual context.
- Claude может «увидеть» что в comp'е и предложить улучшения.

**Batch:**
- `ae_batch_apply` — применить набор tool-операций к массиву слоёв.
- Сейчас Claude сам справляется через цепочку вызовов, но один tool с прогрессом был бы эффективнее.

**Эстимейт:** ~10-15 часов суммарно. Опционально для v1.1.

---

## 9. Multi-provider

**Зачем:** В sidebar tabs Gemini / OpenAI / Ollama сейчас disabled. Для пользователей без Claude Pro/Max-подписки или предпочитающих другую модель.

**Scope:**
- Абстрактный `LLMProvider` интерфейс.
- Реализации: Anthropic (текущая через `claude` CLI), OpenAI (через `openai` CLI или раздачу tools через MCP-server совместимый), Gemini, Ollama (локальная модель).
- Tools остаются те же (через MCP), меняется только LLM-сторона.
- В sidebar tabs становятся active.

**Тонкости:**
- Не все модели одинаково хорошо понимают tool-calling.
- API-ключи (для OpenAI/Gemini) хранить в защищённом месте.
- Ollama имеет совсем другой UI/UX (локально, бесплатно, медленнее).

**Эстимейт:** ~10-12 часов.

---

## 10. **(ПОСЛЕДНИЙ ШАГ)** Phase 9 — ZXP-релиз v1.0.1

**Зачем:** Упаковать плагин в подписанный `.ZXP` файл, готовый к distribution. Делается **в самый последний момент**, когда все остальные фичи доведены до ума.

**Scope:**
- Подпись с помощью `ZXPSignCmd`.
- Inкрементная версионность в `manifest.xml`.
- README с инструкциями по установке.
- Возможно — Adobe Add-ons / ZXP Installer integration.
- Тестирование инсталляции на чистой машине.

**Эстимейт:** ~3-4 часа.

---

## Прочее (мелкое, без приоритета)

- Поддержка тёмная/светлая тема (сейчас фиксировано тёмная).
- Локализация UI (сейчас только RU).
- Hotkeys (Ctrl+Enter — отправить, Esc — стоп, и т.д.).
- Авто-suggestions для частых tool-сценариев в empty state.

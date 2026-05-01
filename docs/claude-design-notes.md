# Claude Design — краткое резюме

## Что это за продукт
Claude Design — веб-инструмент от Anthropic Labs для создания дизайнов, прототипов и презентаций через разговор с Claude. Интерфейс с чатом слева и холстом справа. Поддерживает версионирование, экспорт в разные форматы и handoff в Code. Доступно для Pro/Max/Team/Enterprise.

## Ключевые UX-паттерны
- **Chat + Canvas layout** — двухпанельный интерфейс: описание слева, результат справа.
- **Inline comments** — клик прямо на элемент в дизайне для точечных правок (быстро для component-level изменений).
- **Design System inheritance** — проект автоматически наследует brand colors, fonts, components организации (не нужна загрузка активов).
- **Project context** — загрузка скриншотов, кода, слайдов для лучшего результата (codebase понимает дизайн-систему, делает прототип production-ready).
- **Spawn variations** — просить Claude показать 2–3 варианта layout вместо угадывания.
- **Ask Claude for feedback** — Claude рецензирует доступность, контраст, иерархию информации как collaborator.
- **Export + Handoff** — PDF, PPTX, Canva, standalone HTML, прямо в Code для разработки.

## Применимо ли к AE-AI-Agent
Большинство фич специфичны для UI-генерации (dashboard, landing page, form). Твой плагин работает с After Effects через ExtendScript — другой домен.

Но полезны паттерны:
- **Chat + canvas** — похоже на твой ui.html с чатом и preview панелью.
- **Inline feedback** — мог бы адаптировать для аннотаций или feedback на эффектах/слоях в AE.
- **Spawn variations** — «генерируй несколько вариантов ключевых кадров» может переиспользоваться в motion design.
- **Ask Claude for review** — запрос оценки анимации или композиции от Claude.

Экспорт и design system наследование менее релевантны без design system для motion graphics.

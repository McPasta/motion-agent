# AE-AI-Agent

Чат с Claude прямо внутри Adobe After Effects 2026 (CEP-плагин). Работает через ваш OAuth-логин Pro/Max-подписки Claude — без Anthropic API key.

> **Статус**: dev-mode v1.0.1. Для распространения через `.zxp` см. план реализации (Stage 2 / Фаза 7).

## Требования

- Windows 10/11 x64
- Adobe After Effects 2024+ (рекомендуется 2026)
- Подписка на Claude Pro / Max
- Node.js + npm (для dev-установки — нужен `npm install` зависимостей MCP-сервера)

## Dev-установка

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-dev.ps1
```

Скрипт делает:
1. `mklink /J %APPDATA%\Adobe\CEP\extensions\com.aeagent.panel → <repo>\com.aeagent.panel`
2. `PlayerDebugMode = 1` в реестре `HKCU:\Software\Adobe\CSXS.{10,11,12}`
3. `npm install --omit=dev` если есть `package.json` (на Фазе 0 пока пропускается)

После этого:
1. Перезапусти After Effects.
2. Открой `Window > Extensions > AE-AI-Agent`.
3. Если меню пустое (известная проблема AE 2025+ на Win11) — см. секцию Troubleshooting.

## Troubleshooting

### Меню Extensions пустое

- Проверь что `PlayerDebugMode` действительно записан:
  ```powershell
  Get-ItemProperty HKCU:\Software\Adobe\CSXS.12 PlayerDebugMode
  ```
- Перезапусти PowerShell с правами администратора и прогоните install-dev.ps1 ещё раз.
- Убедись что путь к расширению — lowercase, без пробелов.

### DevTools

CEP включает Chromium DevTools на порту 8092. Открой в браузере: `http://localhost:8092`.

### Диагностика Claude-бинаря

```powershell
powershell -ExecutionPolicy Bypass -File scripts\probe-claude.ps1
```

## Удаление dev-установки

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-dev.ps1
# Дополнительно сбросить PlayerDebugMode:
powershell -ExecutionPolicy Bypass -File scripts\uninstall-dev.ps1 -Reset
```

## Архитектура

См. план реализации в `C:\Users\<user>\.claude\plans\toasty-exploring-boole.md`.

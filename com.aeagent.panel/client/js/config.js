// Глобальные константы плагина. Загружается через <script> до остальных модулей.
// Использует cep_node — должен загружаться только в panel-контексте.
(function (global) {
  'use strict';

  var path = cep_node.require('path');
  var os = cep_node.require('os');

  var LOCALAPPDATA = process.env.LOCALAPPDATA ||
    path.join(os.homedir(), 'AppData', 'Local');

  var APPDATA = process.env.APPDATA ||
    path.join(os.homedir(), 'AppData', 'Roaming');

  var PLUGIN_DATA_DIR = path.join(LOCALAPPDATA, 'AE-AI-Agent');
  var BIN_DIR = path.join(PLUGIN_DATA_DIR, 'bin');
  var CHATS_DIR = path.join(PLUGIN_DATA_DIR, 'chats');
  var BUNDLED_CLAUDE = path.join(BIN_DIR, 'claude.exe');

  var Config = {
    PLUGIN_DATA_DIR: PLUGIN_DATA_DIR,
    BIN_DIR: BIN_DIR,
    CHATS_DIR: CHATS_DIR,
    BUNDLED_CLAUDE: BUNDLED_CLAUDE,
    CONFIG_FILE: path.join(PLUGIN_DATA_DIR, 'config.json'),
    CREDS_FILE: path.join(os.homedir(), '.claude', '.credentials.json'),

    // Версии. MIN — что мы готовы запустить. TESTED — что точно работает.
    MIN_CLAUDE_VERSION: '2.0.0',
    TESTED_CLAUDE_VERSION: '2.1.85',

    // Источник для bootstrap-скачивания
    CLAUDE_INSTALL_PS1_URL: 'https://claude.ai/install.ps1',

    // Куда ведёт кнопка «Улучшить план» (оверлей при недоступной подписке).
    CLAUDE_UPGRADE_URL: 'https://claude.ai/settings/billing',

    // Probe-порядок: индекс null означает «зарезолвить через `where claude` в рантайме».
    PROBE_PATHS: [
      BUNDLED_CLAUDE,
      null,
      path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
      path.join(APPDATA, 'npm', 'claude.cmd')
    ],

    // DevTools-логирование
    DEBUG: true,

    // Режим разработчика. Когда true — в меню «/» видны служебные кнопки
    // «Диагностика» и «Контекст». Для обычных пользователей всегда false;
    // переключается ТОЛЬКО здесь, в коде, нигде в интерфейсе.
    DEV_MODE: false,

    // Шлюз отчётов (Cloudflare Worker). Пусто = отчёты только сохраняются в файл,
    // на сервер ничего не уходит. Заполняется ПОСЛЕ настройки Worker'а.
    REPORT_GATEWAY_URL: '',
    // Общий токен, который шлюз сверяет (env APP_TOKEN на Worker'е). Заполнить вместе с URL.
    REPORT_TOKEN: '',

    // Анонимная телеметрия ошибок инструментов. Когда true и заданы шлюз+токен —
    // в конце каждого хода с вызовами инструментов уходит один батч
    // (счётчики вызовов/ошибок + детали ошибок). Имён композиций/слоёв не шлём.
    TELEMETRY_ENABLED: true,
    // Шлюз телеметрии — ОТДЕЛЬНЫЙ Worker (telemetry-gateway), чтобы правки
    // телеметрии никогда не задевали живые репорты. Токен общий: REPORT_TOKEN.
    TELEMETRY_GATEWAY_URL: '',

    // Адрес поддержки для диалога «Связаться с нами». Заглушка — заменить на реальный.
    CONTACT_EMAIL: ''
  };

  global.AEAgentConfig = Config;
})(window);

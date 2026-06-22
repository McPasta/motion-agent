// UI localization catalog. RU is the source of truth; EN added for the English UI.
// Each leaf is { ru, en }. Look up by "group.key" via t(). Loaded early in
// index.html (before any consumer). Model-facing text (system prompt, tool
// descriptions) is NOT here — it lives in cli.js / tools_catalog.js.
(function (global) {
  'use strict';

  // Current UI language: 'ru' | 'en'. Persisted in localStorage so the choice
  // survives restarts and applies before first paint (no flash). Read directly,
  // not via AEAgentSettings, which loads after this file.
  var LANG_KEY = 'aeagent_lang';
  var current = 'en';
  try {
    var saved = (typeof localStorage !== 'undefined') ? localStorage.getItem(LANG_KEY) : null;
    if (saved === 'ru' || saved === 'en') current = saved;
  } catch (e) {}

  // Keep <html lang> in sync with the active UI language (screen readers,
  // spellcheck). index.html ships with a static lang="en".
  function applyDocLang() {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.lang = current;
      }
    } catch (e) {}
  }
  applyDocLang();

  // Callbacks fired after the language changes (live re-render).
  var listeners = [];

  var PHRASES = {
    status: {
      process_interrupted: { ru: 'Процесс прерван', en: 'Process interrupted' },
      upgrade_button: { ru: 'Улучшить план', en: 'Upgrade plan' },
      thinking_label: { ru: 'Думаю…', en: 'Thinking...' },
      planning_label: { ru: 'Планирую…', en: 'Planning...' },
      typing_label: { ru: 'Печатаю…', en: 'Typing...' },
      limits_title: { ru: 'Лимиты Claude', en: 'Claude Limits' },
      close_button: { ru: 'Закрыть', en: 'Close' },
      loading_limits: { ru: 'Загружаю лимиты…', en: 'Loading limits...' },
      no_usage_data: { ru: 'Данных по лимитам нет.', en: 'No usage data available.' },
      current_session: { ru: 'Текущая сессия', en: 'Current session' },
      all_models: { ru: 'Все модели', en: 'All models' },
      sonnet_only: { ru: 'Только Sonnet', en: 'Sonnet only' },
      weekly_limits: { ru: 'Недельные лимиты', en: 'Weekly limits' },
      // Limit-exhausted gray notice (neither sent to the agent nor shown as a red error).
      limit_5h_title:     { ru: '5-часовой лимит исчерпан', en: '5-hour limit reached' },
      limit_weekly_title: { ru: 'Недельный лимит исчерпан', en: 'Weekly limit reached' },
      limit_reset_in:     { ru: 'сброс через {t}', en: 'resets in {t}' },
      limit_reset_at:     { ru: 'сброс в {when}', en: 'resets {when}' },
      show_all: { ru: 'Показать все', en: 'Show all' },
      hide_all: { ru: 'Скрыть все', en: 'Hide all' },
      request_cancelled: { ru: 'Запрос остановлен', en: 'Request cancelled' },
      send_report: { ru: 'Репорт', en: 'Report' },
      action_one: { ru: 'действие', en: 'action' },
      action_few: { ru: 'действия', en: 'actions' },
      action_many: { ru: 'действий', en: 'actions' },
      actions_completed: { ru: 'Успешно выполнено {count} {word}', en: 'Successfully completed {count} {word}' },
      request_cancelled_alt: { ru: 'Запрос был отменён', en: 'Request was cancelled' },
      asking_label: { ru: 'Задаю вопрос…', en: 'Asking...' },
      working_label: { ru: 'Работаю…', en: 'Working...' },
      working_project: { ru: 'Работаю над проектом', en: 'Working on the project' },
      analyzing: { ru: 'Анализирую', en: 'Analyzing' },
      stopping: { ru: 'Останавливаю', en: 'Stopping' },
      done_label: { ru: 'Готово', en: 'Done' },
      // Run-timer units (attached directly to the number: "5с", "1м 5с").
      unit_sec:  { ru: 'с', en: 's' },
      unit_min:  { ru: 'м', en: 'm' },
      unit_hour: { ru: 'ч', en: 'h' },
      quick_action_title: { ru: 'Быстрое действие', en: 'Quick action' },
      title_label: { ru: 'Название', en: 'Title' },
      prompt_label: { ru: 'Запрос', en: 'Prompt' },
      cancel_button: { ru: 'Отмена', en: 'Cancel' },
      save_button: { ru: 'Сохранить', en: 'Save' },
      edit_label: { ru: 'Редактировать', en: 'Edit' },
      ask_cancelled_by_plugin_close: { ru: '[прервано закрытием плагина]', en: '[cancelled by plugin close]' },
      loading_structure: { ru: 'Загрузка структуры…', en: 'Loading structure…' },
      probing_message: { ru: 'Поиск Claude Code…', en: 'Searching for Claude Code…' },
      downloading_message: { ru: 'Подготовка движка Claude…', en: 'Preparing Claude engine…' },
      downloading_note: { ru: 'Это занимает 1–2 минуты при первом запуске.', en: 'This takes 1–2 minutes on first launch.' },
      chat_lock_message: { ru: 'В другом чате идёт запрос. Дождитесь завершения или прервите его.', en: 'A request is processing in another chat. Wait for it to finish or interrupt it.' },
      go_to_active_chat_button: { ru: 'Перейти к активному чату', en: 'Go to active chat' },

      // tools_catalog.js — tool status lines
      active_get_project_summary: { ru: 'Изучаю проект…', en: 'Studying project…' },
      done_get_project_summary: { ru: 'Изучен проект', en: 'Project studied' },
      active_dump_property_tree: { ru: 'Изучаю подробности…', en: 'Studying details…' },
      done_dump_property_tree: { ru: 'Подробности изучены', en: 'Details studied' },
      active_get_selection: { ru: 'Смотрю что выделено…', en: "Checking what's selected…" },
      done_get_selection: { ru: 'Получено выделение', en: 'Selection obtained' },
      active_get_comp_info: { ru: 'Изучаю композицию…', en: 'Studying composition…' },
      done_get_comp_info: { ru: 'Композиция изучена', en: 'Composition studied' },
      active_get_layer_info: { ru: 'Изучаю слой…', en: 'Studying layer…' },
      done_get_layer_info: { ru: 'Изучен слой', en: 'Layer studied' },

      // Count labels: shown when 2+ identical read-calls collapse into one chip.
      count_get_layer_info:         { ru: 'Изучено слоёв: {n}',      en: 'Layers studied: {n}' },
      count_get_comp_info:          { ru: 'Изучено композиций: {n}', en: 'Comps studied: {n}' },
      count_list_available_effects: { ru: 'Поиск эффектов: {n}',     en: 'Effect searches: {n}' },
      count_dump_property_tree:     { ru: 'Разобрано деревьев: {n}', en: 'Property trees: {n}' },

      active_set_property_multi: { ru: 'Меняю свойства ({count})…', en: 'Changing {count} properties…' },
      active_set_property_one: { ru: 'Меняю свойство…', en: 'Changing property…' },
      done_set_property_multi: { ru: 'Изменено свойств: {count}', en: 'Changed {count} properties' },
      done_set_property_one: { ru: 'Изменено свойство', en: 'Changed property' },

      active_set_expression_multi: { ru: 'Применяю выражения ({count})…', en: 'Applying {count} expressions…' },
      active_set_expression_one: { ru: 'Применяю выражение…', en: 'Applying expression…' },
      done_set_expression_multi: { ru: 'Применено выражений: {count}', en: 'Applied {count} expressions' },
      done_set_expression_one: { ru: 'Применено выражение', en: 'Applied expression' },

      active_eval_jsx: { ru: 'Выполняю скрипт…', en: 'Executing script…' },
      done_eval_jsx: { ru: 'Выполнен скрипт', en: 'Script executed' },

      active_create_text_multi: { ru: 'Создаю тексты ({count})…', en: 'Creating {count} text layers…' },
      active_create_text_one: { ru: 'Создаю текст…', en: 'Creating text layer…' },
      done_create_text_multi: { ru: 'Создано текстов: {count}', en: 'Created {count} text layers' },
      done_create_text_one: { ru: 'Создан текст', en: 'Created text layer' },

      active_create_shape_multi: { ru: "Создаю shape'ы ({count})…", en: 'Creating {count} shapes…' },
      active_create_shape_one: { ru: 'Создаю shape…', en: 'Creating shape…' },
      done_create_shape_multi: { ru: "Создано shape'ов: {count}", en: 'Created {count} shapes' },
      done_create_shape_one: { ru: 'Создан shape', en: 'Created shape' },

      active_create_camera_multi: { ru: 'Создаю камеры ({count})…', en: 'Creating {count} cameras…' },
      active_create_camera_one: { ru: 'Создаю камеру…', en: 'Creating camera…' },
      done_create_camera_multi: { ru: 'Создано камер: {count}', en: 'Created {count} cameras' },
      done_create_camera_one: { ru: 'Создана камера', en: 'Created camera' },

      active_create_light_multi: { ru: 'Создаю свет ({count})…', en: 'Creating {count} lights…' },
      active_create_light_one: { ru: 'Создаю свет…', en: 'Creating light…' },
      done_create_light_multi: { ru: 'Создано источников света: {count}', en: 'Created {count} light sources' },
      done_create_light_one: { ru: 'Создан свет', en: 'Created light' },

      active_set_keyframe_value_multi: { ru: 'Ставлю keyframes ({count})…', en: 'Setting {count} keyframes…' },
      active_set_keyframe_value_one: { ru: 'Ставлю keyframe…', en: 'Setting keyframe…' },
      done_set_keyframe_value_multi: { ru: 'Поставлено keyframes: {count}', en: 'Set {count} keyframes' },
      done_set_keyframe_value_one: { ru: 'Поставлен keyframe', en: 'Set keyframe' },

      active_set_keyframe_ease_multi: { ru: 'Настраиваю keyframes ({count})…', en: 'Configuring {count} keyframes…' },
      active_set_keyframe_ease_one: { ru: 'Настраиваю keyframe…', en: 'Configuring keyframe…' },
      done_set_keyframe_ease_multi: { ru: 'Настроено keyframes: {count}', en: 'Configured {count} keyframes' },
      done_set_keyframe_ease_one: { ru: 'Настроен keyframe', en: 'Configured keyframe' },

      active_apply_effect_multi: { ru: 'Применяю эффекты ({count})…', en: 'Applying {count} effects…' },
      active_apply_effect_one: { ru: 'Применяю эффект «{name}»…', en: 'Applying effect "{name}"…' },
      active_apply_effect_noname: { ru: 'Применяю эффект…', en: 'Applying effect…' },
      done_apply_effect_multi: { ru: 'Применено эффектов: {count}', en: 'Applied {count} effects' },
      done_apply_effect_one: { ru: 'Применён эффект «{name}»', en: 'Applied effect "{name}"' },
      done_apply_effect_noname: { ru: 'Применён эффект', en: 'Applied effect' },

      active_set_effect_property_multi: { ru: 'Меняю свойства эффектов ({count})…', en: 'Changing {count} effect properties…' },
      active_set_effect_property_one: { ru: 'Меняю свойство эффекта…', en: 'Changing effect property…' },
      done_set_effect_property_multi: { ru: 'Изменено свойств эффектов: {count}', en: 'Changed {count} effect properties' },
      done_set_effect_property_one: { ru: 'Изменено свойство эффекта', en: 'Changed effect property' },

      active_list_available_effects: { ru: 'Изучаю каталог эффектов…', en: 'Studying effects catalog…' },
      done_list_available_effects: { ru: 'Изучен каталог эффектов', en: 'Effects catalog studied' },

      active_create_mask_multi: { ru: 'Создаю маски ({count})…', en: 'Creating {count} masks…' },
      active_create_mask_one: { ru: 'Создаю маску…', en: 'Creating mask…' },
      done_create_mask_multi: { ru: 'Создано масок: {count}', en: 'Created {count} masks' },
      done_create_mask_one: { ru: 'Создана маска', en: 'Created mask' },

      active_modify_mask_path_multi: { ru: 'Меняю path масок ({count})…', en: 'Changing {count} mask paths…' },
      active_modify_mask_path_one: { ru: 'Меняю path маски…', en: 'Changing mask path…' },
      done_modify_mask_path_multi: { ru: 'Изменено path масок: {count}', en: 'Changed {count} mask paths' },
      done_modify_mask_path_one: { ru: 'Изменён path маски', en: 'Changed mask path' },

      active_set_shape_path_multi: { ru: "Меняю path shape'ов ({count})…", en: 'Changing {count} shape paths…' },
      active_set_shape_path_one: { ru: "Меняю path shape'а…", en: 'Changing shape path…' },
      done_set_shape_path_multi: { ru: "Изменено path shape'ов: {count}", en: 'Changed {count} shape paths' },
      done_set_shape_path_one: { ru: "Изменён path shape'а", en: 'Changed shape path' },

      active_set_mask_properties_multi: { ru: 'Настраиваю маски ({count})…', en: 'Configuring {count} masks…' },
      active_set_mask_properties_one: { ru: 'Настраиваю маску…', en: 'Configuring mask…' },
      done_set_mask_properties_multi: { ru: 'Настроено масок: {count}', en: 'Configured {count} masks' },
      done_set_mask_properties_one: { ru: 'Настроена маска', en: 'Configured mask' },

      active_get_mask_info: { ru: 'Читаю маску…', en: 'Reading mask…' },
      done_get_mask_info: { ru: 'Прочитана маска', en: 'Mask read' },

      active_add_text_animator_multi: { ru: 'Добавляю text animators ({count})…', en: 'Adding {count} text animators…' },
      active_add_text_animator_one: { ru: 'Добавляю text animator…', en: 'Adding text animator…' },
      done_add_text_animator_multi: { ru: 'Добавлено text animators: {count}', en: 'Added {count} text animators' },
      done_add_text_animator_one: { ru: 'Добавлен text animator', en: 'Added text animator' },

      active_animate_time_remap_multi: { ru: 'Анимирую time remap ({count})…', en: 'Animating {count} time remaps…' },
      active_animate_time_remap_one: { ru: 'Анимирую time remap…', en: 'Animating time remap…' },
      done_animate_time_remap_multi: { ru: 'Анимировано time remap: {count}', en: 'Animated {count} time remaps' },
      done_animate_time_remap_one: { ru: 'Анимирован time remap', en: 'Animated time remap' },

      active_render_comp_frames_multi: { ru: 'Смотрю кадры ({count})…', en: 'Watching {count} frames…' },
      active_render_comp_frames_one: { ru: 'Смотрю кадр…', en: 'Watching frame…' },
      done_render_comp_frames_multi: { ru: 'Посмотрел кадров: {count}', en: 'Watched {count} frames' },
      done_render_comp_frames_single: { ru: 'Посмотрел кадр', en: 'Watched frame' },

      active_ask_user: { ru: 'Задаю вопрос…', en: 'Asking question…' },
      done_ask_user: { ru: 'Получил ответ', en: 'Got answer' }
    },

    composer: {
      thinking_label: { ru: 'Мышление', en: 'Thinking' },
      model_section_label: { ru: 'Модель', en: 'Model' },
      thinking_toggle_label: { ru: 'Мышление', en: 'Thinking' },
      thinking_toggle_aria: { ru: 'Включить/выключить мышление', en: 'Toggle thinking on/off' },
      effort_level_label: { ru: 'Усилие', en: 'Effort' },
      stop_button_label: { ru: 'Остановить', en: 'Stop' },
      send_aria: { ru: 'Отправить', en: 'Send' },
      send_tooltip: { ru: 'Отправить (Enter)', en: 'Send (Enter)' },
      clear_chat_action: { ru: 'Очистить чат', en: 'Clear chat' },
      diagnostics_action: { ru: 'Диагностика', en: 'Diagnostics' },
      context_action: { ru: 'Контекст', en: 'Context' },
      context_modal_title: { ru: 'Контекст текущего чата', en: 'Current chat context' },
      context_modal_close_aria: { ru: 'Закрыть', en: 'Close' },
      diagnostics_modal_title: { ru: 'Диагностика', en: 'Diagnostics' },
      diagnostics_modal_close_aria: { ru: 'Закрыть', en: 'Close' },
      vision_quality_label: { ru: 'Качество зрения', en: 'Vision quality' },
      new_chat_button: { ru: 'Новый чат', en: 'New chat' },
      new_chat_tooltip: { ru: 'Новый чат', en: 'New chat' },
      input_placeholder: { ru: 'Опишите задачу или задайте вопрос', en: 'Describe your task or ask a question' },
      message_input_label: { ru: 'Сообщение', en: 'Message' },
      more_options_label: { ru: 'Дополнительно', en: 'More options' },
      more_options_tooltip: { ru: 'Дополнительно', en: 'More options' },
      vision_button_label: { ru: 'Зрение AI', en: 'AI Vision' },
      vision_tooltip: { ru: 'AI Зрение\nПКМ — настройки', en: 'AI Vision\nRight-click for settings' }
    },

    attachments: {
      open_preview_tooltip: { ru: 'Открыть превью', en: 'Open preview' },
      remove_attachment_aria: { ru: 'Убрать', en: 'Remove' },
      drag_drop_supported: { ru: 'Отпустите чтобы прикрепить', en: 'Release to attach' },
      drag_drop_unsupported: { ru: 'Формат не поддерживается', en: 'Format not supported' },
      drop_message: { ru: 'Отпустите чтобы прикрепить', en: 'Drop to attach' },
      attach_button_label: { ru: 'Прикрепить файл', en: 'Attach file' },
      attach_tooltip: { ru: 'Прикрепить файл', en: 'Attach file' }
    },

    usage: {
      limits_action: { ru: 'Лимиты', en: 'Limits' },
      context_turns_label: { ru: 'Запросов', en: 'Requests' },
      context_cache_read_label: { ru: 'Cache read (из кэша)', en: 'Cache read (from cache)' },
      context_cache_create_label: { ru: 'Cache create (в кэш)', en: 'Cache create (to cache)' },
      context_input_label: { ru: 'Input (вне кэша)', en: 'Input (outside cache)' },
      context_total_label: { ru: 'Всего', en: 'Total' },
      context_session_id_label: { ru: 'ID сессии', en: 'Session ID' },
      context_copy_session_title: { ru: 'Нажми, чтобы скопировать ID сессии', en: 'Click to copy session ID' },
      context_session_copied: { ru: 'Скопировано ✓', en: 'Copied ✓' },
      ctx_help_turns: { ru: 'Сколько раз модель запускалась в этом чате (обычно ≈ числу твоих сообщений).', en: 'How many times the model ran in this chat (usually ≈ your number of messages).' },
      ctx_help_cache_read: { ru: 'Токены, прочитанные ИЗ кэша — это переигранный прошлый контекст. Дёшево (~10% цены). Чем больше доля чтения, тем эффективнее.', en: 'Tokens read FROM cache — replayed prior context. Cheap (~10% of price). The bigger its share, the more efficient.' },
      ctx_help_cache_create: { ru: 'Токены, ЗАПИСАННЫЕ в кэш — новый контент (системный промпт, схемы инструментов, новые сообщения). Дорого (~125% цены).', en: 'Tokens WRITTEN to cache — new content (system prompt, tool schemas, new messages). Expensive (~125% of price).' },
      ctx_help_input: { ru: 'Токены, посланные вне кэша. Обычно крошечные.', en: 'Tokens sent outside the cache. Usually tiny.' },
      ctx_help_output: { ru: 'Токены, сгенерированные моделью: ответы, вызовы инструментов, рассуждения.', en: 'Tokens the model generated: replies, tool calls, reasoning.' },
      ctx_help_total: { ru: 'Сумма всех токенов за чат: cache read + cache create + input + output.', en: 'Sum of all tokens this chat: cache read + cache create + input + output.' },
      ctx_help_ratio: { ru: 'Доля чтения из кэша от всего «входа». Выше = кэш работает лучше (меньше дорогой записи). Падает, если префикс ломается.', en: 'Share of input served from cache. Higher = caching works better (less expensive writing). Drops when the prefix is busted.' },
      session: { ru: 'Сессия', en: 'Session' },
      week: { ru: 'Неделя', en: 'Week' },
      error_no_token: { ru: 'Не нашёл токен авторизации — залогинься в Claude.', en: 'No auth token found — log in to Claude.' },
      error_parse_response: { ru: 'Не разобрал ответ сервера.', en: 'Failed to parse server response.' },
      error_token_expired: { ru: 'Токен истёк. Отправь любое сообщение Claude (CLI обновит токен) и попробуй снова.', en: 'Auth token expired. Send any message to Claude (CLI will refresh the token) and try again.' },
      error_rate_limit: { ru: 'Слишком частые запросы (429). Подожди пару минут.', en: 'Too many requests (429). Wait a couple of minutes.' },
      error_server_code: { ru: 'Сервер вернул {code}.', en: 'Server returned {code}.' },
      error_network: { ru: 'Сеть: {error}', en: 'Network: {error}' },
      error_timeout: { ru: 'Таймаут запроса.', en: 'Request timeout.' }
    },

    empty: {
      context_empty_state: { ru: 'В этом чате ещё не было запросов.', en: 'No requests in this chat yet.' },
      diagnostics_empty: { ru: '(пусто)', en: '(empty)' },
      unknown_type_placeholder: { ru: 'Дизайн этого типа вопросов ещё не готов. Используйте поле ниже.', en: 'The design for this question type is not yet ready. Use the field below.' },
      quick_action_comp: { ru: 'Создать композицию', en: 'Create composition' },
      quick_action_comp_prompt: { ru: 'Создай композицию, но перед этим предложи мне варианты настроек композиции', en: 'Create a composition, but first suggest composition settings options to me' },
      quick_action_overview: { ru: 'Обзор проекта', en: 'Project overview' },
      quick_action_overview_prompt: { ru: 'Расскажи, что находится в моём проекте', en: "Tell me what's in my project" },
      quick_action_help: { ru: 'Чем ты можешь быть полезен?', en: 'What can you help with?' },
      quick_action_help_prompt: { ru: 'Расскажи, чем ты можешь быть полезен', en: 'Tell me what you can help with' },
      empty_state_title: { ru: 'Жду ваших указаний', en: 'Awaiting your instructions' },
      return_to_last_session: { ru: 'Вернуться к последней сессии', en: 'Return to last session' },
      default_chat_title: { ru: 'Новый чат', en: 'New chat' },
      no_results: { ru: 'Ничего не найдено', en: 'Nothing found' },
      no_chats: { ru: 'У вас пока нету чатов', en: "You don't have any chats yet" }
    },

    errors: {
      fallback_spawn_failed: { ru: 'Фолбэк-спавн упал: ', en: 'Fallback spawn failed: ' },
      failed_to_launch_claude: { ru: 'Не удалось запустить claude: ', en: 'Failed to launch claude: ' },
      subscription_required: { ru: 'Для использования этого агента с подпиской Anthropic нужен план не ниже чем Pro', en: 'To use this agent with Anthropic subscription, you need a Pro plan or higher' },
      error_generic: { ru: 'Ошибка', en: 'Error' },
      error_prefix: { ru: 'Ошибка: ', en: 'Error: ' },
      request_failed: { ru: 'Не удалось выполнить запрос', en: 'Failed to complete request' },
      error_bracket_prefix: { ru: '[ошибка: ', en: '[error: ' },
      spawn_error: { ru: 'Ошибка спавна: ', en: 'Spawn error: ' },
      usage_module_not_loaded: { ru: 'Модуль usage не подключён.', en: 'Usage module not loaded.' },
      usage_fetch_error: { ru: 'Лимиты не получить: ', en: 'Could not fetch limits: ' },
      read_file_failed: { ru: '[не удалось прочитать файл: {error}]', en: '[Failed to read file: {error}]' },
      read_file_failed_short: { ru: '[не удалось прочитать файл]', en: '[Failed to read file]' },
      file_unavailable: { ru: '[файл недоступен]', en: '[File unavailable]' },
      cep_node_unavailable: { ru: 'cep_node не доступен. Проверь манифест.', en: 'cep_node is not available. Check the manifest.' },
      error_badge: { ru: 'Ошибка', en: 'Error' },
      boot_failed_message: { ru: 'Не удалось подготовить Claude Code.', en: 'Failed to prepare Claude Code.' },
      manual_install_note: { ru: 'Можно установить вручную:', en: 'You can install manually:' },
      login_failed_badge: { ru: 'Не удалось войти', en: 'Failed to sign in' }
    },

    guard: {
      // Shown in place of a response the output guard blocked (sounds like the agent itself).
      placard:   { ru: 'У меня нет права это рассказывать.', en: "I'm not allowed to share that." },
      // Label of the synthetic cancel marker in the store; not rendered as a row,
      // only keeps a guard-stopped turn from replaying as a failed (red) one.
      cancelled: { ru: 'Ответ остановлен', en: 'Response stopped' }
    },

    confirm: {
      close_button: { ru: 'Закрыть', en: 'Close' },
      delete_chat_confirm: { ru: 'Удалить ', en: 'Delete ' },
      this_chat: { ru: 'этот чат', en: 'this chat' },
      clear_chat_confirm: { ru: 'Очистить текущий чат? Все сообщения будут удалены.', en: 'Clear current chat? All messages will be deleted.' },
      logout_confirm: { ru: 'Выйти из аккаунта Claude? Понадобится войти заново.', en: "Exit Claude account? You'll need to log back in." },
      retry_button: { ru: 'Попробовать ещё раз', en: 'Try again' },
      cancel_button: { ru: 'Отмена', en: 'Cancel' },
      retry_login_button: { ru: 'Попробовать ещё раз', en: 'Try again' }
    },

    ask: {
      send_button: { ru: 'Отправить', en: 'Send' },
      recommended_aria: { ru: 'Рекомендовано', en: 'Recommended' },
      recommended_tooltip: { ru: 'Рекомендовано', en: 'Recommended' },
      question_label: { ru: 'Вопрос ', en: 'Question ' },
      ask_timeout: { ru: 'Все вопросы были завершены по истечению времени', en: 'All questions completed due to timeout' },
      no_answer: { ru: '[нет ответа]', en: '[no answer]' },
      empty: { ru: '[пусто]', en: '[empty]' },
      other_option: { ru: 'Другое: ', en: 'Other: ' },
      custom_option: { ru: 'Свой вариант', en: 'Custom option' }
    },

    auth: {
      login_timeout_error: { ru: 'Таймаут логина ({timeout_seconds}с). Если консольное окно не появилось или браузер не открылся — попробуйте ещё раз.', en: 'Login timeout ({timeout_seconds}s). If the console window did not appear or the browser did not open, please try again.' },
      login_button: { ru: 'Войти через Anthropic', en: 'Sign in with Anthropic' },
      logged_in_as: { ru: 'Вошли как', en: 'Signed in as' },
      logout_button: { ru: 'Выйти', en: 'Sign out' },
      logout_tooltip: { ru: 'Выйти из аккаунта', en: 'Sign out of account' },
      checking_auth: { ru: 'Проверка авторизации…', en: 'Checking authorization…' },
      login_prompt: { ru: 'Войдите в свой аккаунт Claude, чтобы начать.', en: 'Sign in to your Claude account to get started.' },
      browser_login_instruction: { ru: 'Откроется браузер со страницей Anthropic — авторизуйтесь и вернитесь сюда.', en: 'A browser window will open to the Anthropic sign-in page — authorize and return here.' },
      subscription_note: { ru: 'Используется ваша подписка Claude Pro/Max — отдельный API-ключ не нужен.', en: 'Uses your Claude Pro/Max subscription — no separate API key needed.' },
      browser_open_message: { ru: 'Браузер открыт. Авторизуйтесь в нём.', en: 'Browser window is open. Sign in there.' },
      timeout_note: { ru: 'Окно вернётся сюда автоматически после входа. Таймаут — 3 минуты.', en: 'The window will return here automatically after sign-in. Timeout: 3 minutes.' }
    },

    mention: {
      mention_layer_action: { ru: 'Упомянуть слой', en: 'Mention layer' },
      other_comps_label: { ru: 'Весь проект', en: 'Entire project' },
      active_comp_tag: { ru: 'Активная композиция', en: 'Active composition' }
    },

    sidebar: {
      chat_settings: { ru: 'Настройки', en: 'Settings' },
      chat_settings_tooltip: { ru: 'Настройки', en: 'Settings' },
      menu_header: { ru: 'Меню', en: 'Menu' },
      close_button: { ru: 'Закрыть', en: 'Close' },
      close_menu_tooltip: { ru: 'Закрыть меню', en: 'Close menu' },
      chats_header: { ru: 'Чаты', en: 'Chats' },
      new_chat_button: { ru: 'Новый чат', en: 'New chat' },
      new_chat_tooltip: { ru: 'Новый чат', en: 'New chat' },
      feedback_link: { ru: 'Связаться с нами', en: 'Contact us' },
      support_link: { ru: 'Помочь развитию проекта', en: 'Support project development' },
      rename_chat: { ru: 'Переименовать', en: 'Rename' },
      delete_chat: { ru: 'Удалить', en: 'Delete' },
      toggle_button: { ru: 'Меню', en: 'Menu' },
      toggle_tooltip: { ru: 'Меню', en: 'Menu' },
      diagnostics_label: { ru: 'Диагностика', en: 'Diagnostics' }
    },

    ui: {
      close_button: { ru: 'Закрыть', en: 'Close' }
    },

    tools: {
      active_label_default: { ru: 'Выполняю «{name}»…', en: 'Running {name}…' },
      done_label_default: { ru: 'Готово: {name}', en: 'Done: {name}' }
    },

    report: {
      title:            { ru: 'Сообщить о проблеме', en: 'Report a problem' },
      intro:            { ru: 'Благодарим за содействие. К отчёту прикладывается переписка и техническая информация — всё видно в предпросмотре.', en: 'Thanks for helping out. The report includes your chat and technical info — all visible in the preview.' },
      desc_label:       { ru: 'Что вы делали, когда возникла ошибка?', en: 'What were you doing when the error happened?' },
      desc_placeholder: { ru: 'Необязательно', en: 'Optional' },
      email_label:      { ru: 'Email для связи', en: 'Contact email' },
      email_placeholder:{ ru: 'Необязательно — чтобы мы могли ответить', en: 'Optional — so we can get back to you' },
      preview_toggle:   { ru: 'Посмотреть информацию, которая будет отправлена', en: 'View the information that will be sent' },
      send:             { ru: 'Отправить', en: 'Send' },
      cancel:           { ru: 'Отмена', en: 'Cancel' },
      sending:          { ru: 'Отправка…', en: 'Sending…' },
      sent_title:       { ru: 'Спасибо!', en: 'Thank you!' },
      sent_body:        { ru: 'Отчёт отправлен.', en: 'Report sent.' },
      saved_title:      { ru: 'Сохранено в файл', en: 'Saved to file' },
      saved_body:       { ru: 'Отправить не удалось, но отчёт сохранён на диск.', en: 'Could not send, but the report was saved to disk.' },
      open_folder:      { ru: 'Открыть папку', en: 'Open folder' },
      failed_title:     { ru: 'Не получилось', en: 'Something went wrong' },
      failed_body:      { ru: 'Не удалось ни отправить, ни сохранить отчёт.', en: 'Could not send or save the report.' },
      close:            { ru: 'Закрыть', en: 'Close' },
      btn_sent:         { ru: 'Отчёт отправлен', en: 'Report sent' },
      sent_toast:       { ru: 'Отчёт отправлен', en: 'Report sent' }
    },
    contact: {
      title:        { ru: 'Связаться с нами', en: 'Contact us' },
      write_button: { ru: 'Написать нам', en: 'Email us' },
      email_label:  { ru: 'Почта для связи:', en: 'Contact email:' },
      copied:       { ru: 'Скопировано', en: 'Copied' },
      close:        { ru: 'Закрыть', en: 'Close' }
    }
  };

  function get(path) {
    var parts = path.split('.'), node = PHRASES;
    for (var i = 0; i < parts.length; i++) {
      if (node == null) return null;
      node = node[parts[i]];
    }
    return node;
  }

  // t('group.key', { name: 'X', count: 3 }) — substitutes {placeholder} tokens.
  // Missing key returns the path itself (visible, easy to spot in QA).
  function t(path, params) {
    var entry = get(path);
    if (!entry || typeof entry.ru === 'undefined') return path;
    var s = entry[current];
    if (s == null) s = entry.ru;
    if (params) {
      s = String(s).replace(/\{(\w+)\}/g, function (m, k) {
        return (params[k] != null) ? params[k] : m;
      });
    }
    return s;
  }

  function setLang(lang) {
    if (lang !== 'ru' && lang !== 'en') return;
    if (lang === current) return;
    current = lang;
    applyDocLang();
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(LANG_KEY, lang); } catch (e) {}
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](lang); } catch (e2) {}
    }
  }
  function getLang() { return current; }

  // Register a callback fired after setLang() changes the language.
  function onChange(cb) { if (typeof cb === 'function') listeners.push(cb); }

  // RU has 3 plural forms, EN has 2. forms = { one, few, many }.
  function plural(n, forms) {
    var a = Math.abs(n);
    if (current === 'ru') {
      var n100 = a % 100, n10 = a % 10;
      if (n10 === 1 && n100 !== 11) return forms.one;
      if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms.few;
      return forms.many;
    }
    return a === 1 ? forms.one : forms.many;
  }

  // Escape HTML specials so catalog values reach innerHTML as plain text;
  // the only markup allowed in -html targets is the \n→<br> conversion.
  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Static markup (index.html) can't call t() inline, so elements carry
  // data-i18n* attributes and we fill them here. Runs on load and after any
  // setLang(). data-i18n → textContent, -aria → aria-label, -ph → placeholder,
  // -html → innerHTML (escaped) with \n turned into <br>.
  function applyStatic(root) {
    if (typeof document === 'undefined') return;
    root = root || document;
    var i, n;
    var txt = root.querySelectorAll('[data-i18n]');
    for (i = 0; i < txt.length; i++) txt[i].textContent = t(txt[i].getAttribute('data-i18n'));
    var aria = root.querySelectorAll('[data-i18n-aria]');
    for (i = 0; i < aria.length; i++) aria[i].setAttribute('aria-label', t(aria[i].getAttribute('data-i18n-aria')));
    var ph = root.querySelectorAll('[data-i18n-ph]');
    for (i = 0; i < ph.length; i++) ph[i].setAttribute('placeholder', t(ph[i].getAttribute('data-i18n-ph')));
    var html = root.querySelectorAll('[data-i18n-html]');
    for (i = 0; i < html.length; i++) {
      html[i].innerHTML = escapeHtml(t(html[i].getAttribute('data-i18n-html'))).replace(/\n/g, '<br>');
    }
  }

  global.AEAgentL10n = {
    t: t, setLang: setLang, getLang: getLang, onChange: onChange,
    plural: plural, applyStatic: applyStatic
  };

  // Fill static markup as early as possible (covers boot/auth screens that
  // render before main.js init).
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { applyStatic(); });
    } else {
      applyStatic();
    }
  }
})(typeof window !== 'undefined' ? window : this);

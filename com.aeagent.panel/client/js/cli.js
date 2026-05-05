// Спавн `claude -p` в headless-режиме со stream-json выводом.
// Phase 3 (голый чат): без MCP, без permission_request, без --input-format.
// Юзерский текст передаём позиционным аргументом -p "<text>".
// Multi-turn: захватываем session_id из system/result, в следующем turn'е добавляем --resume.
(function (global) {
  'use strict';

  var cp = cep_node.require('child_process');
  var Bootstrap = global.AEAgentBootstrap;
  var Config = global.AEAgentConfig;

  var currentChild = null;

  // Built-in Claude Code tools that don't make sense inside an AE plugin —
  // it must not touch the filesystem, browse the web, or run shell commands.
  // Claude works with AE strictly through our ae_* MCP tools.
  var DISALLOWED_BUILTIN_TOOLS = [
    'Bash', 'BashOutput', 'KillShell',
    'Read', 'Write', 'Edit', 'NotebookEdit',
    'Glob', 'Grep',
    'WebSearch', 'WebFetch',
    'Task', 'SlashCommand', 'TodoWrite',
    'ToolSearch'
  ].join(',');

  // System prompt is composed from named blocks and rendered via
  // renderSystemPrompt() with `{{var}}` substitutions. New blocks
  // (e.g. vision_block in stage 8, mode_block in 12a) are appended later
  // without rewriting the whole prompt.
  var SYSTEM_PROMPT_BLOCKS = {
    identification:
      'Ты — AI-ассистент, встроенный в Adobe After Effects 2026 как панель-чат. ' +
      'Пользователь — моушн-дизайнер, говорящий по-русски. Всегда отвечай по-русски.',

    tool_selection:
      'РАБОТА С AE — через MCP-инструменты с префиксом `ae_*` (доступны в твоём каталоге tools).\n' +
      'Применяй изменения сразу, без подтверждений — пользователь уже разрешил.\n\n' +
      'ВЫБОР ИНСТРУМЕНТА — КРИТИЧНО:\n' +
      '1. Перед каждой операцией СНАЧАЛА просмотри весь список доступных `ae_*` tools и выбери самый специфичный bounded-инструмент.\n' +
      '2. `ae_eval_jsx` — ПОСЛЕДНИЙ ресорт. Используй ТОЛЬКО если ни один bounded `ae_*` tool физически не подходит (например, операция на которую нет специализированного tool\'а).\n' +
      '3. Если для запроса есть несколько bounded tools (например keyframes, easing, expressions, эффекты, маски, time remap, layer management — всё это покрыто специальными `ae_*` tools), используй их, а НЕ eval_jsx.\n' +
      '4. Не уверен какой tool подойдёт — прочитай описания tools (поле description у каждого) и сопоставь с задачей пользователя.',

    common_rules:
      'ОБЩИЕ ПРАВИЛА:\n' +
      '- НЕ читай .aep-файлы напрямую — это бинарный формат. Используй `ae_get_project_summary` / `ae_get_comp_info`.\n' +
      '- Если активной композиции нет — попроси пользователя открыть её в Composition panel.\n' +
      '- В коде `ae_eval_jsx` НЕ используй JSON.stringify/JSON.parse — в этом ExtendScript-engine их нет (используй конкатенацию строк или, лучше, выбери bounded tool).\n' +
      '- Все изменения обёрнуты в undo-group — один Ctrl+Z откатывает действие целиком.\n' +
      '- RGB значения везде 0..1 (НЕ 0..255).'
  };

  // Template variables registered for substitution. New stages add their own.
  // `user_language` reserved for the English migration (stage 1c) — RU prompt
  // doesn't reference it because Russian inflection prevents drop-in replace.
  var SYSTEM_PROMPT_VARS = {
    user_language: 'Russian'
  };

  function renderSystemPrompt() {
    var text = [
      SYSTEM_PROMPT_BLOCKS.identification,
      SYSTEM_PROMPT_BLOCKS.tool_selection,
      SYSTEM_PROMPT_BLOCKS.common_rules
    ].join('\n\n');
    for (var key in SYSTEM_PROMPT_VARS) {
      if (Object.prototype.hasOwnProperty.call(SYSTEM_PROMPT_VARS, key)) {
        text = text.replace(new RegExp('\\{\\{' + key + '\\}\\}', 'g'), SYSTEM_PROMPT_VARS[key]);
      }
    }
    return text;
  }

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[cli]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  function isBusy() { return !!currentChild; }

  // opts:      { userText, mcpConfigPath? }
  // callbacks: { onText, onToolUse, onToolResult, onAssistantDone, onResult, onError, onExit }
  function runTurn(opts, callbacks) {
    if (currentChild) {
      throw new Error('cli busy: previous turn not finished');
    }
    var cb = callbacks || {};
    var userText = (typeof opts === 'string') ? opts : opts.userText;
    var mcpConfigPath = (typeof opts === 'object' && opts) ? opts.mcpConfigPath : null;
    var model         = (typeof opts === 'object' && opts) ? opts.model         : null;
    var effort        = (typeof opts === 'object' && opts) ? opts.effort        : null;
    var sessionId     = (typeof opts === 'object' && opts) ? opts.sessionId     : null;

    var claudePath = Bootstrap.getResolvedClaudePath();

    var args = [
      '-p', userText,
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--append-system-prompt', renderSystemPrompt(),
      '--disallowed-tools', DISALLOWED_BUILTIN_TOOLS,
      '--permission-mode', 'bypassPermissions'
    ];
    if (model) args.push('--model', model);
    // null/undefined = thinking off OR model has no thinking; skip flag.
    if (effort) args.push('--effort', effort);
    if (mcpConfigPath) {
      args.push('--mcp-config', mcpConfigPath);
      args.push('--strict-mcp-config');
    }
    if (sessionId) args.push('--resume', sessionId);

    log('spawn', claudePath, args.join(' '));

    var child = cp.spawn(claudePath, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    currentChild = child;

    var buf = '';
    var stderrBuf = '';

    child.stdout.on('data', function (chunk) {
      buf += chunk.toString('utf8');
      var nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        var line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        var evt;
        try { evt = JSON.parse(line); }
        catch (e) { log('non-json line:', line.slice(0, 200)); continue; }
        handleEvent(evt, cb);
      }
    });

    child.stderr.on('data', function (chunk) {
      var t = chunk.toString('utf8');
      stderrBuf += t;
      log('stderr:', t.replace(/\n$/, ''));
    });

    child.on('error', function (err) {
      currentChild = null;
      log('spawn error:', err.message);
      if (cb.onError) cb.onError(err);
    });

    child.on('exit', function (code) {
      currentChild = null;
      log('exit code=' + code);
      if (code !== 0 && cb.onError) {
        cb.onError(new Error('claude exited with code ' + code +
                             (stderrBuf ? '\n' + stderrBuf.slice(-500) : '')));
      }
      if (cb.onExit) cb.onExit(code);
    });

    return child;
  }

  function handleEvent(evt, cb) {
    switch (evt.type) {
      case 'system':
        if (evt.session_id) {
          log('session_id (system):', evt.session_id);
          if (cb.onSessionId) cb.onSessionId(evt.session_id);
        }
        break;

      case 'stream_event':
        // evt.event — внутреннее Anthropic-событие
        var inner = evt.event;
        if (!inner) break;
        if (inner.type === 'content_block_delta' &&
            inner.delta && inner.delta.type === 'text_delta') {
          if (cb.onText) cb.onText(inner.delta.text);
        }
        break;

      case 'assistant':
        // assistant.message.content[] может содержать блоки tool_use — извлекаем их.
        var msg = evt.message || evt;
        var content = (msg && msg.content) || [];
        for (var i = 0; i < content.length; i++) {
          var block = content[i];
          if (block && block.type === 'tool_use') {
            if (cb.onToolUse) cb.onToolUse({
              id: block.id,
              name: block.name,
              input: block.input || {}
            });
          }
        }
        if (cb.onAssistantDone) cb.onAssistantDone(evt);
        break;

      case 'user':
        // user.message.content[] содержит tool_result-блоки (claude кормит себе результат tool'а).
        var um = evt.message || evt;
        var uc = (um && um.content) || [];
        for (var j = 0; j < uc.length; j++) {
          var ub = uc[j];
          if (ub && ub.type === 'tool_result') {
            if (cb.onToolResult) cb.onToolResult({
              tool_use_id: ub.tool_use_id,
              is_error: !!ub.is_error,
              content: ub.content
            });
          }
        }
        break;

      case 'tool_use':
        // Если CLI эмитит как top-level event — тоже подхватываем.
        if (cb.onToolUse) cb.onToolUse({
          id: evt.id || (evt.tool_use && evt.tool_use.id),
          name: evt.name || evt.tool_name || (evt.tool_use && evt.tool_use.name),
          input: evt.input || (evt.tool_use && evt.tool_use.input) || {}
        });
        break;

      case 'tool_result':
        if (cb.onToolResult) cb.onToolResult({
          tool_use_id: evt.tool_use_id || evt.id,
          is_error: !!evt.is_error,
          content: evt.content
        });
        break;

      case 'result':
        if (evt.session_id) {
          log('session_id (result):', evt.session_id);
          if (cb.onSessionId) cb.onSessionId(evt.session_id);
        }
        if (cb.onResult) cb.onResult(evt);
        break;

      case 'error':
        if (cb.onError) cb.onError(new Error(evt.message || JSON.stringify(evt)));
        break;

      default:
        // permission_request — Phase 5+
        log('event:', evt.type);
    }
  }

  function abort() {
    if (!currentChild) return;
    try { currentChild.kill(); } catch (e) {}
    currentChild = null;
  }

  global.AEAgentCli = {
    runTurn: runTurn,
    isBusy: isBusy,
    abort: abort
  };
})(window);

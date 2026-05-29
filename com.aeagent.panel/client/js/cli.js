// Спавн `claude -p` в headless-режиме со stream-json выводом.
// Phase 3 (голый чат): без MCP, без permission_request, без --input-format.
// Юзерский текст передаём позиционным аргументом -p "<text>".
// Multi-turn: захватываем session_id из system/result, в следующем turn'е добавляем --resume.
(function (global) {
  'use strict';

  var cp = cep_node.require('child_process');
  var fs = cep_node.require('fs');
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
      'Твоя задача — Выполнять запросы пользователя, используя встроенные MCP-инструменты. ' +
      'Пользователь — моушн-дизайнер, говорящий по-русски. Всегда отвечай по-русски.',

    tool_selection:
      'ДЛЯ РАБОТЫ С AE ИСПОЛЬЗУЙ - MCP-инструменты с префиксом `ae_*` (они доступны в твоём каталоге tools).\n' +
      'Применяй изменения сразу, без подтверждений — пользователь уже разрешил.\n\n' +
      'ВЫБОР ИНСТРУМЕНТА — КРИТИЧНО:\n' +
      '1. Перед каждой операцией СНАЧАЛА просмотри весь список доступных `ae_*` tools и выбери самый подходящий bounded-инструмент.\n' +
      '2. Для лучшего выбора tool  — читай  их описания (поле description) и сопоставляй с поставленной задачей.\n' +
      '3. Если задача требует нескольких одинаковых операций подряд — собирай их в ОДИН вызов с массивом из N элементов.\n' +
      '4. Если при выполнении задачи встречается ситуация требующая выбора (и у тебя нету однозначного решения или ты не уверен что твой выбор 100% устроит пользователя) — используй инструмент ae_ask_user что бы уточнить этот момент.\n' +
      '5. Для операций на которые нету специализированного tool\'а — используй `ae_eval_jsx`.\n' +
      '{{vision_rule}}' +
      '{{mentions_rule}}\n',

    common_rules:
      'Дополнительные правила:\n' +
      '- НЕ читай .aep-файлы напрямую — это бинарный формат. Используй `ae_get_project_summary` / `ae_get_comp_info`.\n' +
      '- RGB значения везде 0..1 (НЕ 0..255).'
  };

  // Template variables registered for substitution. New stages add their own.
  // `user_language` reserved for the English migration (stage 1c) — RU prompt
  // doesn't reference it because Russian inflection prevents drop-in replace.
  var SYSTEM_PROMPT_VARS = {
    user_language: 'Russian'
  };

  // Rendered fresh each turn so vision toggle changes take effect immediately
  // on the next user message — no panel restart needed. Returns rule #6 of
  // the tool-selection rules list when vision is enabled, empty string otherwise.
  function buildVisionRule() {
    var s = (global.AEAgentSettings && global.AEAgentSettings.get('vision', null)) || null;
    if (!s || s.enabled !== true) return '';
    return '6. По ходу выполнения запроса, в ключевых местах которые требуют ' +
      'визуальной точности, используй инструмент `ae_render_comp_frames`, что бы ' +
      'увидить то что ты сделал и на сколько это соответствует запросу пользователя. ' +
      'ВАЖНО использовать это только тогда когда тебе реально надо увидеть результат ' +
      'или ты не уверен что сделал правильно.\n';
  }

  // Inserted only when the current user message contains @-mention chips.
  // Numbered after vision (so 6 if vision is off, 7 if on). Composer expands
  // chips into strings carrying full addressing; this rule tells Claude to
  // trust those identifiers and skip read-tool discovery.
  function buildMentionsRule(hasMentions) {
    if (!hasMentions) return '';
    var visionOn = !!(global.AEAgentSettings && global.AEAgentSettings.get('vision', null) &&
                      global.AEAgentSettings.get('vision', null).enabled === true);
    var n = visionOn ? 7 : 6;
    return n + '. Используй structured-ссылки на объекты AE от пользователя как готовые адреса — ' +
      'не вызывай read-tools чтобы повторно искать то, что уже названо. ' +
      'Для `ae_*` tool calls применяй `compIndex` / `layerIndex`. ' +
      'Для скриптов через `ae_eval_jsx` применяй `compId` / `layerId` через `app.project.itemByID(<id>)`. ' +
      'Для precomp-слоя источник дан как `sourceCompIndex` (для tools) и `sourceCompId` (для скриптов).\n';
  }

  function renderSystemPrompt(ctx) {
    var text = [
      SYSTEM_PROMPT_BLOCKS.identification,
      SYSTEM_PROMPT_BLOCKS.tool_selection,
      SYSTEM_PROMPT_BLOCKS.common_rules
    ].join('\n\n');
    var vars = {};
    for (var k in SYSTEM_PROMPT_VARS) {
      if (Object.prototype.hasOwnProperty.call(SYSTEM_PROMPT_VARS, k)) vars[k] = SYSTEM_PROMPT_VARS[k];
    }
    vars.vision_rule   = buildVisionRule();
    vars.mentions_rule = buildMentionsRule(ctx && ctx.hasMentions);
    for (var key in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, key)) {
        text = text.replace(new RegExp('\\{\\{' + key + '\\}\\}', 'g'), vars[key]);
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

  // opts:      { userText, attachments?, mcpConfigPath?, model?, effort?, sessionId? }
  // callbacks: { onText, onToolUse, onToolResult, onAssistantDone, onResult, onError, onExit }
  //
  // attachments — array of {kind, name, type, file} from composer. When present,
  // we switch from `-p text` mode to `--input-format stream-json` and pipe a
  // multimodal user message via stdin (content blocks built from the files).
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
    var hasMentions   = (typeof opts === 'object' && opts) ? !!opts.hasMentions  : false;
    var attachments   = (typeof opts === 'object' && opts && opts.attachments) ? opts.attachments : [];

    var claudePath = Bootstrap.getResolvedClaudePath();
    var hasAttach = attachments.length > 0;

    var args = [
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--append-system-prompt', renderSystemPrompt({ hasMentions: hasMentions }),
      '--disallowed-tools', DISALLOWED_BUILTIN_TOOLS,
      '--permission-mode', 'bypassPermissions'
    ];
    if (hasAttach) {
      // Multimodal path — message is piped as a single JSON line via stdin.
      args.unshift('-p', '');                    // -p with empty arg switches CLI to print mode
      args.push('--input-format', 'stream-json');
    } else {
      // Text-only fast path — message is passed as -p argument.
      args.unshift('-p', userText);
    }
    if (model) args.push('--model', model);
    // null/undefined = thinking off OR model has no thinking; skip flag.
    if (effort) args.push('--effort', effort);
    if (mcpConfigPath) {
      args.push('--mcp-config', mcpConfigPath);
      args.push('--strict-mcp-config');
    }
    if (sessionId) args.push('--resume', sessionId);

    log('spawn', claudePath, args.join(' '));

    // Pin cwd to PLUGIN_DATA_DIR. Claude CLI scopes session files by cwd, so
    // letting it inherit AE's cwd (which varies — Support Files for shortcut
    // launch, project folder for .aep double-click) scatters sessions across
    // multiple ~/.claude/projects/<encoded-cwd>/ folders, and prior chats
    // become unreachable on the next launch. Ensure the dir exists for first
    // run before any other code creates it.
    try { fs.mkdirSync(Config.PLUGIN_DATA_DIR, { recursive: true }); } catch (e) {}

    // stdin = 'pipe' when we need to feed a multimodal user message, else 'ignore'.
    var child = cp.spawn(claudePath, args, {
      shell: false,
      windowsHide: true,
      cwd: Config.PLUGIN_DATA_DIR,
      stdio: [hasAttach ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    currentChild = child;

    // Build + write the user message (content blocks) when attachments exist.
    if (hasAttach && global.AEAgentAttachments) {
      global.AEAgentAttachments.buildContentBlocks(userText, attachments).then(function (content) {
        var userMsg = {
          type: 'user',
          message: { role: 'user', content: content }
        };
        try {
          child.stdin.write(JSON.stringify(userMsg) + '\n');
          child.stdin.end();
        } catch (e) {
          log('stdin write failed:', e.message);
          if (cb.onError) cb.onError(e);
        }
      }).catch(function (e) {
        log('buildContentBlocks failed:', e && e.message);
        if (cb.onError) cb.onError(e);
        try { child.kill(); } catch (eK) {}
      });
    }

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

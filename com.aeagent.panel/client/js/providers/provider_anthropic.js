// Anthropic (Claude Code CLI) provider. Owns the `claude -p` argv, the multimodal
// stdin hook, and the stream-json parser. Self-registers into AEAgentProviders.
(function (global) {
  'use strict';

  var Config = global.AEAgentConfig;
  var Bootstrap = global.AEAgentBootstrap;

  // Effort levels passed to CLI as `--effort <level>`. Only meaningful when
  // thinkingEnabled = true. Adaptive (no flag) used when toggle is off.
  var ALL_EFFORTS = [
    { label: 'Low',    level: 'low' },
    { label: 'Medium', level: 'medium' },
    { label: 'High',   level: 'high' },
    { label: 'X-High', level: 'xhigh' },
    { label: 'Max',    level: 'max' }
  ];

  // Levels per model, per Claude API docs (researched 2026-04-30):
  //   Opus 4.8 — full range incl. xhigh/max. Sonnet 4.6 — same minus xhigh.
  //   Haiku 4.5 — thinking on/off but no level config; levelsActive:false makes
  //   its level rows non-clickable (list shown for visual parity only).
  var MODELS = [
    { label: 'Opus 4.8',   id: 'claude-opus-4-8',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      levelsActive: true,
      iconSize: 12, iconColor: '#E8A332', iconGlow: true },
    { label: 'Sonnet 4.6', id: 'claude-sonnet-4-6',
      efforts: ['low', 'medium', 'high', 'max'],
      levelsActive: true,
      iconSize: 12, iconColor: '#3DA8DC' },
    { label: 'Haiku 4.5',  id: 'claude-haiku-4-5-20251001',
      efforts: ['low', 'medium', 'high', 'max'],
      levelsActive: false,
      iconSize: 12, iconColor: '#B07F95' }
  ];

  // Built-in Claude Code tools that don't make sense inside an AE plugin —
  // it must not touch the filesystem, browse the web, or run shell commands.
  // Claude works with AE strictly through our ae_* MCP tools.
  var DISALLOWED_BUILTIN_TOOLS = [
    'Bash', 'BashOutput', 'KillShell',
    'Read', 'Write', 'Edit', 'NotebookEdit',
    'Glob', 'Grep',
    'WebSearch', 'WebFetch',
    'AskUserQuestion',   // use the panel's own ae_ask_user instead
    // Built-in planner/todo family — the CLI renamed 'Task'/'TodoWrite' into a
    // TaskCreate/TaskUpdate/... set, so the old names alone no longer block it.
    'Task', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop',
    'SlashCommand', 'TodoWrite',
    'ToolSearch'
  ].join(',');

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[anthropic]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  // mcpConfigPath -> mcp argv (or [] when no config). Strict mode disables any
  // ambient MCP config so only our ae_* server is exposed.
  function mcpFlags(mcpConfigPath) {
    return mcpConfigPath ? ['--mcp-config', mcpConfigPath, '--strict-mcp-config'] : [];
  }

  // turnCtx = { systemPrompt, userText, attachments, mcpConfigPath, model, effort, sessionId }
  // Returns a spawn descriptor consumed by AEAgentRunner.
  function buildTurn(turnCtx) {
    var systemPrompt  = turnCtx.systemPrompt;
    var userText      = turnCtx.userText;
    var attachments   = turnCtx.attachments || [];
    var mcpConfigPath = turnCtx.mcpConfigPath;
    var model         = turnCtx.model;
    var effort        = turnCtx.effort;
    var sessionId     = turnCtx.sessionId;

    var hasAttach = attachments.length > 0;

    var args = [
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--append-system-prompt', systemPrompt,
      '--disallowed-tools', DISALLOWED_BUILTIN_TOOLS,
      '--permission-mode', 'bypassPermissions'
    ];
    if (hasAttach) {
      args.unshift('-p', '');                    // -p with empty arg switches CLI to print mode; message piped via stdin
      args.push('--input-format', 'stream-json');
    } else {
      args.unshift('-p', userText);
    }
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);   // omit when thinking off or model has none
    var mcp = this.mcpFlags(mcpConfigPath);
    for (var mi = 0; mi < mcp.length; mi++) args.push(mcp[mi]);
    if (sessionId) args.push('--resume', sessionId);

    // Mask the system prompt and the user's text before logging: the report log
    // buffer captures console output, and a report must never leak the system
    // prompt (that would defeat prompt protection) or the user's message. Keep
    // the flags themselves — only their values are replaced with a size marker.
    var logArgs = args.slice();
    for (var ai = 0; ai < logArgs.length - 1; ai++) {
      if (logArgs[ai] === '--append-system-prompt') {
        logArgs[ai + 1] = '<system-prompt ' + String(logArgs[ai + 1]).length + ' chars>';
      } else if (logArgs[ai] === '-p' && logArgs[ai + 1]) {
        logArgs[ai + 1] = '<user-text ' + String(logArgs[ai + 1]).length + ' chars>';
      }
    }

    var stdin = null;
    if (hasAttach) {
      stdin = {
        buildMessage: function () {
          return global.AEAgentAttachments.buildContentBlocks(userText, attachments).then(function (content) {
            return JSON.stringify({ type: 'user', message: { role: 'user', content: content } }) + '\n';
          });
        }
      };
    }

    return {
      bin: Bootstrap.getResolvedClaudePath(),
      args: args,
      logArgs: logArgs,
      // Pin cwd to PLUGIN_DATA_DIR. Claude CLI scopes session files by cwd; AE's
      // cwd varies (shortcut vs .aep double-click), which would scatter sessions
      // across ~/.claude/projects/<cwd>/ folders and lose prior chats on relaunch.
      cwd: Config.PLUGIN_DATA_DIR,
      env: null,               // inherit process.env
      procName: 'claude',
      stdin: stdin
    };
  }

  // Fresh parser per turn. push(line) parses one stream-json line and returns an
  // array of normalized events (empty for ignored/unparseable lines). Mirrors the
  // old cli.js handleEvent switch, but emits events instead of firing callbacks.
  function makeParser() {
    return {
      push: function (line) {
        var evt;
        try { evt = JSON.parse(line); }
        catch (e) { log('non-json line:', line.slice(0, 200)); return []; }

        switch (evt.type) {
          case 'system':
            if (evt.session_id) {
              log('session_id (system):', evt.session_id);
              return [{ type: 'session', sessionId: evt.session_id }];
            }
            return [];

          case 'stream_event':
            var inner = evt.event;
            if (!inner) return [];
            if (inner.type === 'content_block_delta' &&
                inner.delta && inner.delta.type === 'text_delta') {
              return [{ type: 'text', text: inner.delta.text }];
            }
            return [];

          case 'assistant':
            var out = [];
            var msg = evt.message || evt;
            var content = (msg && msg.content) || [];
            for (var i = 0; i < content.length; i++) {
              var block = content[i];
              if (block && block.type === 'tool_use') {
                out.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input || {} });
              }
            }
            out.push({ type: 'assistant_done', raw: evt });
            return out;

          case 'user':
            var uout = [];
            var um = evt.message || evt;
            var uc = (um && um.content) || [];
            for (var j = 0; j < uc.length; j++) {
              var ub = uc[j];
              if (ub && ub.type === 'tool_result') {
                uout.push({ type: 'tool_result', tool_use_id: ub.tool_use_id, is_error: !!ub.is_error, content: ub.content });
              }
            }
            return uout;

          case 'tool_use':
            return [{
              type: 'tool_use',
              id: evt.id || (evt.tool_use && evt.tool_use.id),
              name: evt.name || evt.tool_name || (evt.tool_use && evt.tool_use.name),
              input: evt.input || (evt.tool_use && evt.tool_use.input) || {}
            }];

          case 'tool_result':
            return [{
              type: 'tool_result',
              tool_use_id: evt.tool_use_id || evt.id,
              is_error: !!evt.is_error,
              content: evt.content
            }];

          case 'result':
            var rout = [];
            if (evt.session_id) rout.push({ type: 'session', sessionId: evt.session_id });
            rout.push({ type: 'result', raw: evt });
            return rout;

          case 'error':
            return [{ type: 'error', message: evt.message || JSON.stringify(evt) }];

          default:
            // unhandled event types (e.g. permission_request)
            log('event:', evt.type);
            return [];
        }
      }
    };
  }

  global.AEAgentProviders.register({
    id: 'anthropic',
    procName: 'claude',
    brandKey: 'provider.anthropic',
    buildTurn: buildTurn,
    mcpFlags: mcpFlags,
    makeParser: makeParser,

    // Catalog — the composer renders its model picker / effort rows from these.
    models:        function () { return MODELS; },
    effortLevels:  function () { return ALL_EFFORTS; },
    defaultModelId: function () { return MODELS[0].id; },

    // Lifecycle wrappers — thin delegates to the existing globals. Globals are
    // referenced at CALL time so module load order is irrelevant.
    ensure:        function (progressCb) { return global.AEAgentBootstrap.ensureClaudeBinary(progressCb); },
    resolvePath:   function () { return global.AEAgentBootstrap.getResolvedClaudePath(); },
    resolveVersion: function () { return global.AEAgentBootstrap.getResolvedClaudeVersion(); },
    detect:        function () { return global.AEAgentAuth.detectAuth(); },
    login:         function (onProgress) { return global.AEAgentAuth.triggerLogin(onProgress); },
    logout:        function () { return global.AEAgentAuth.logout(); },
    credsFile:     function () { return global.AEAgentConfig.CREDS_FILE; },
    usage:         function () { return global.AEAgentUsage || null; },
    hasUsageMeter: true
  });
})(window);

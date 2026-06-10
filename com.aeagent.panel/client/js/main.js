(function () {
  'use strict';

  var Config    = window.AEAgentConfig;
  var Bootstrap = window.AEAgentBootstrap;
  var Auth      = window.AEAgentAuth;
  var Chat      = window.AEAgentChat;
  var Mcp       = window.AEAgentMcp;
  var Sidebar   = window.AEAgentSidebar;
  var L10n      = window.AEAgentL10n;

  var diagEl = document.getElementById('diag');
  var diagLines = [];

  var states = {
    probing:       document.getElementById('state-probing'),
    downloading:   document.getElementById('state-downloading'),
    bootfailed:    document.getElementById('state-bootfailed'),
    authchecking:  document.getElementById('state-authchecking'),
    loggedout:     document.getElementById('state-loggedout'),
    loggingin:     document.getElementById('state-loggingin'),
    loginfailed:   document.getElementById('state-loginfailed'),
    chat:          document.getElementById('state-chat')
  };

  var els = {
    downloadLog:    document.getElementById('downloadLog'),
    bootFailMsg:    document.getElementById('bootFailMsg'),
    bootRetryBtn:   document.getElementById('bootRetryBtn'),
    loginBtn:       document.getElementById('loginBtn'),
    loginCancelBtn: document.getElementById('loginCancelBtn'),
    loginRetryBtn:  document.getElementById('loginRetryBtn'),
    loginFailMsg:   document.getElementById('loginFailMsg'),
    messages:       document.getElementById('messages'),
    chatInput:      document.getElementById('chatInput'),
    sendBtn:        document.getElementById('sendBtn'),
    placeholder:    document.getElementById('composerPlaceholder'),
    modelPill:      document.getElementById('modelPill'),
    modelPillLabel: document.getElementById('modelPillLabel'),
    composerStatusDot: document.getElementById('composerStatusDot'),
    composerRight:  document.querySelector('#state-chat .composer-right'),
    composerLeft:   document.querySelector('#state-chat .composer-left'),
    composerAttachBtn:   document.getElementById('composerAttachBtn'),
    composerSlashBtn:    document.getElementById('composerSlashBtn'),
    composerVisionBtn:   document.getElementById('composerVisionBtn'),
    composerVisionTip:   document.getElementById('visionBtnTip'),
    composerFileInput:   document.getElementById('composerFileInput'),
    composerAttachments: document.getElementById('composerAttachments'),
    composerDropOverlay: document.getElementById('composerDropOverlay'),
    newChatBtn:     document.getElementById('newChatBtn'),
    newChatTip:     document.getElementById('newChatTip')
  };

  var chatInited = false;

  function diag(msg) {
    diagLines.push(msg);
    if (diagEl) diagEl.textContent = diagLines.join('\n');
    console.log('[main]', msg);
  }

  function showState(name) {
    Object.keys(states).forEach(function (k) {
      if (states[k]) states[k].hidden = (k !== name);
    });
    if (els.newChatTip) els.newChatTip.hidden = (name !== 'chat');
    diag('state -> ' + name);
  }

  function appendDownloadLog(text) {
    if (!els.downloadLog) return;
    els.downloadLog.textContent = (els.downloadLog.textContent + text).slice(-2000);
    els.downloadLog.scrollTop = els.downloadLog.scrollHeight;
  }

  function enterChat(authInfo) {
    Sidebar.setEmail(authInfo.email || '');
    showState('chat');

    // Re-evaluate on every entry to handle re-login with a different account; safe before Chat.init.
    if (Chat && Chat.refreshSubscriptionGate) Chat.refreshSubscriptionGate();

    if (chatInited) {
      Chat.focusInput();
      return;
    }

    Mcp.start().then(function (info) {
      diag('mcp ready: port=' + info.port);
      doInitChat(info.mcpConfigPath);
    }).catch(function (err) {
      diag('mcp failed (chat без AE-tools): ' + (err && err.message || err));
      doInitChat(null);
    });
  }

  function doInitChat(mcpConfigPath) {
    Chat.init({
      messages:    els.messages,
      input:       els.chatInput,
      sendBtn:     els.sendBtn,
      placeholder: els.placeholder,
      pill:        els.modelPill,
      pillLabel:   els.modelPillLabel,
      dot:         els.composerStatusDot,
      right:       els.composerRight,
      left:        els.composerLeft,
      attachBtn:   els.composerAttachBtn,
      slashBtn:    els.composerSlashBtn,
      visionBtn:   els.composerVisionBtn,
      visionTip:   els.composerVisionTip,
      fileInput:   els.composerFileInput,
      attachments: els.composerAttachments,
      dropOverlay: els.composerDropOverlay,
      mcpConfigPath: mcpConfigPath
    });
    chatInited = true;
    Chat.focusInput();
  }

  // ── Auth flow ──
  function startAuthCheck() {
    showState('authchecking');
    Auth.detectAuth().then(function (info) {
      diag('auth detect: ' + info.state +
           (info.email ? ' as ' + info.email : '') +
           (info.subscriptionType ? ' (' + info.subscriptionType + ')' : ''));
      if (info.state === 'LOGGED_IN') enterChat(info);
      else                            showState('loggedout');
    }).catch(function (err) {
      diag('auth detect failed: ' + (err && err.message ? err.message : err));
      showState('loggedout');
    });
  }

  function startLogin() {
    showState('loggingin');
    Auth.triggerLogin(function (event) {
      diag('login progress: ' + JSON.stringify(event));
    }).then(function (info) {
      diag('login OK');
      enterChat(info);
    }).catch(function (err) {
      diag('login failed: ' + (err && err.message ? err.message : err));
      if (els.loginFailMsg) els.loginFailMsg.textContent = (err && err.message ? err.message : String(err));
      showState('loginfailed');
    });
  }

  function doLogout() {
    if (window.AEAgentCli && window.AEAgentCli.isBusy()) window.AEAgentCli.abort();
    if (Chat) Chat.startNewChat();
    var r = Auth.logout();
    diag('logout: ' + JSON.stringify(r));
    Sidebar.setEmail('');
    startAuthCheck();
  }

  function confirmAndLogout() {
    if (confirm(L10n.t('confirm.logout_confirm'))) doLogout();
  }

  function newChat()       { if (Chat) Chat.startNewChat(); }
  function selectChat(id)  { if (Chat) Chat.switchChat(id); }
  function deleteChat(id)  { if (Chat) Chat.deleteChat(id); }
  function renameChat(id, t) { if (Chat) Chat.renameChat(id, t); }

  // ── Bootstrap flow ──
  function bootstrapStart() {
    showState('probing');
    Bootstrap.ensureClaudeBinary(function (event) {
      if (event.kind === 'state') {
        if (event.state === 'PROBING')     showState('probing');
        if (event.state === 'DOWNLOADING') showState('downloading');
        if (event.state === 'FAILED')      showState('bootfailed');
      } else if (event.kind === 'log') {
        appendDownloadLog(event.text);
      }
    }).then(function (info) {
      diag('bootstrap ready: ' + info.version + ' @ ' + info.path);
      startAuthCheck();
    }).catch(function (err) {
      diag('bootstrap error: ' + (err && err.message ? err.message : err));
      if (els.bootFailMsg) els.bootFailMsg.textContent = (err && err.message ? err.message : String(err));
      showState('bootfailed');
    });
  }

  // ── Boot ──
  diag('panel boot ' + new Date().toISOString());

  // A sibling module that failed to load would otherwise crash boot with a
  // cryptic TypeError on its first use; bail out with a readable error instead.
  var missingModules = [];
  if (!Config)    missingModules.push('AEAgentConfig');
  if (!Bootstrap) missingModules.push('AEAgentBootstrap');
  if (!Auth)      missingModules.push('AEAgentAuth');
  if (!Chat)      missingModules.push('AEAgentChat');
  if (!Mcp)       missingModules.push('AEAgentMcp');
  if (!Sidebar)   missingModules.push('AEAgentSidebar');
  if (!L10n)      missingModules.push('AEAgentL10n');
  if (missingModules.length) {
    diag('FATAL: missing module globals: ' + missingModules.join(', '));
    // Plain text on purpose: L10n itself may be among the missing modules.
    if (els.bootFailMsg) els.bootFailMsg.textContent = 'Failed to load panel modules: ' + missingModules.join(', ');
    // Retry can't fix a failed script load; a full reload re-runs all scripts.
    if (els.bootRetryBtn) els.bootRetryBtn.addEventListener('click', function () { location.reload(); });
    showState('bootfailed');
    return;
  }

  try {
    var cs = new CSInterface();
    var info = cs.getHostEnvironment();
    diag('host: ' + info.appName + ' ' + info.appVersion + ' (' + info.appLocale + ')');
  } catch (e) {
    diag('CSInterface error: ' + (e && e.message ? e.message : e));
  }

  if (typeof cep_node === 'undefined') {
    diag('FATAL: cep_node not available — check --enable-nodejs in manifest');
    if (els.bootFailMsg) els.bootFailMsg.textContent = L10n.t('errors.cep_node_unavailable');
    showState('bootfailed');
    return;
  }

  try {
    var os = cep_node.require('os');
    diag('node: ' + process.versions.node + ', ' + os.platform() + ' ' + os.release());
    diag('plugin-data: ' + Config.PLUGIN_DATA_DIR);
    // Existence only: the full credentials path must not end up in logs.
    diag('creds-file exists: ' + cep_node.require('fs').existsSync(Config.CREDS_FILE));
  } catch (e) {
    diag('cep_node probe error: ' + (e && e.message ? e.message : e));
  }

  Sidebar.init({
    onNewChat:     newChat,
    onLogout:      confirmAndLogout,
    onLogin:       startLogin,
    onSelectChat:  selectChat,
    onDeleteChat:  deleteChat,
    onRenameChat:  renameChat
  });

  // Live language switch: re-fill static markup + re-render the empty state.
  // The sidebar re-renders itself from its own toggle handler; chat history
  // stays in whatever language it was written.
  if (L10n && L10n.onChange) {
    L10n.onChange(function () {
      L10n.applyStatic(document);
      if (Chat && Chat.refreshLang) Chat.refreshLang();
    });
  }

  if (els.bootRetryBtn)   els.bootRetryBtn.addEventListener('click', bootstrapStart);
  if (els.loginBtn)       els.loginBtn.addEventListener('click', startLogin);
  if (els.loginRetryBtn)  els.loginRetryBtn.addEventListener('click', startLogin);
  if (els.loginCancelBtn) els.loginCancelBtn.addEventListener('click', startAuthCheck);
  if (els.newChatBtn)     els.newChatBtn.addEventListener('click', newChat);

  bootstrapStart();
})();

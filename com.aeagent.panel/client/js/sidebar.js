// Overlay-drawer sidebar. Always overlay (no inline mode).
// Render content into #drawerSidebar, toggle via hamburger button + backdrop.
(function (global) {
  'use strict';

  var els = {
    backdrop: null,
    drawer: null,
    toggle: null
  };
  var isOpen = false;
  var state = {
    provider: 'anthropic',
    email: '',
    onNewChat: null,
    onLogout: null,
    onSelectChat: null,
    onDeleteChat: null
  };

  function svg(path, w) {
    w = w || 16;
    return '<svg width="' + w + '" height="' + w + '" viewBox="0 0 24 24" ' +
           'fill="none" stroke="currentColor" stroke-width="2" ' +
           'stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
  }
  var ICON_PLUS    = svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');

  // Wrap an inner HTML chunk with our custom-tooltip wrapper.
  // pos: '' (default = above) | 'left' | 'right' | 'bottom'
  function tt(innerHtml, label, pos) {
    var cls = 'tt-wrap' + (pos ? ' tt-' + pos : '');
    return '<span class="' + cls + '">' + innerHtml +
           '<span class="tt">' + label + '</span></span>';
  }
  var ICON_TRASH   = svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-2 14H7L5 6"/><path d="M10 11v6M14 11v6"/>');
  var ICON_LOGOUT  = svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', 14);
  var ICON_X       = svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');

  var PROVIDERS = [
    { id: 'anthropic', label: 'Anthropic', enabled: true },
    { id: 'gemini',    label: 'Gemini',    enabled: false },
    { id: 'openai',    label: 'OpenAI',    enabled: false },
    { id: 'ollama',    label: 'Ollama',    enabled: false }
  ];

  function renderProviderTabs() {
    return '<div class="tabs" role="tablist">' +
      PROVIDERS.map(function (p) {
        var cls = 'tab';
        if (p.id === state.provider) cls += ' active';
        if (!p.enabled)              cls += ' disabled';
        var btn = '<button class="' + cls + '" data-provider="' + p.id + '">' +
                  p.label +
                  '</button>';
        return p.enabled ? btn : tt(btn, 'Появится в v1.x', 'bottom');
      }).join('') +
      '</div>';
  }

  function renderAccountCard() {
    var email = state.email || 'не подключено';
    var initial = (email[0] || 'A').toUpperCase();
    return '<div class="account-card">' +
      '<div class="account-row">' +
        '<div class="avatar">' + initial + '</div>' +
        '<div class="account-text">' +
          '<div class="account-line">Вошли как</div>' +
          '<div class="account-email" title="' + email + '">' + email + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="account-logout-row">' +
        tt(
          '<button class="account-logout" data-action="logout">' +
            ICON_LOGOUT + '<span>Выйти</span>' +
          '</button>',
          'Выйти из аккаунта',
          'bottom'
        ) +
      '</div>' +
    '</div>';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }

  function renderChats() {
    var Store = window.AEAgentChatStore;
    if (!Store) return '<div class="empty-pill">—</div>';
    // Show only chats that have at least one message — empty newly-created
    // chats stay hidden until the user sends their first message.
    var chats = Store.listAll().filter(function (c) {
      return c.messages && c.messages.length > 0;
    });
    var active = Store.getActive();
    if (chats.length === 0) {
      return '<div class="empty-pill">Пока пусто. Напишите первое сообщение.</div>';
    }
    return '<div class="sb-section-body">' + chats.map(function (c) {
      var isActive = active && c.id === active.id;
      return '<div class="chat-row ' + (isActive ? 'active' : '') + '" data-chat-id="' + c.id + '">' +
        '<button class="chat-row-main" data-action="select" title="' + escapeHtml(c.title) + '">' +
          '<span class="chat-row-title">' + escapeHtml(c.title) + '</span>' +
        '</button>' +
        tt(
          '<button class="chat-row-del" data-action="delete" aria-label="Удалить чат">' +
            ICON_TRASH +
          '</button>',
          'Удалить чат',
          'left'
        ) +
      '</div>';
    }).join('') + '</div>';
  }

  function render() {
    if (!els.drawer) return;
    els.drawer.innerHTML =
      '<div class="drawer-head">' +
        '<span class="sb-label">Меню</span>' +
        tt(
          '<button class="icon-btn" data-action="close" aria-label="Закрыть">' + ICON_X + '</button>',
          'Закрыть меню',
          'left'
        ) +
      '</div>' +
      '<div class="drawer-body">' +
        '<section class="sb-section">' +
          '<div class="sb-label">API провайдер</div>' +
          renderProviderTabs() +
          renderAccountCard() +
        '</section>' +
        '<section class="sb-section">' +
          '<div class="sb-section-head">' +
            '<div class="sb-label">Чаты</div>' +
            tt(
              '<button class="sb-add" data-action="new-chat" aria-label="Новый чат">' +
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  '<line x1="12" y1="5" x2="12" y2="19"/>' +
                  '<line x1="5" y1="12" x2="19" y2="12"/>' +
                '</svg>' +
              '</button>',
              'Новый чат',
              'left'
            ) +
          '</div>' +
          renderChats() +
        '</section>' +
        '<section class="sb-section">' +
          '<div class="sb-label">Сохранённые скрипты</div>' +
          '<div class="empty-pill">Появится в v1.x</div>' +
        '</section>' +
      '</div>';
    bindEvents();
  }

  function bindEvents() {
    els.drawer.querySelectorAll('[data-provider]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.classList.contains('disabled')) return;
        state.provider = btn.dataset.provider;
        render();
      });
    });
    els.drawer.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        var act = btn.dataset.action;
        if (act === 'close')      close();
        if (act === 'logout')     { close(); if (state.onLogout)  state.onLogout(); }
        if (act === 'new-chat')   { close(); if (state.onNewChat) state.onNewChat(); }
        if (act === 'select') {
          var row = btn.closest('.chat-row');
          if (row && row.dataset.chatId) {
            close();
            if (state.onSelectChat) state.onSelectChat(row.dataset.chatId);
          }
        }
        if (act === 'delete') {
          ev.stopPropagation();
          var row2 = btn.closest('.chat-row');
          if (row2 && row2.dataset.chatId) {
            if (state.onDeleteChat) state.onDeleteChat(row2.dataset.chatId);
          }
        }
      });
    });
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    render();
    els.backdrop.hidden = false;
    els.drawer.hidden = false;
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    els.backdrop.hidden = true;
    els.drawer.hidden = true;
  }

  function toggle() { isOpen ? close() : open(); }

  function init(opts) {
    els.backdrop = document.getElementById('drawerBackdrop');
    els.drawer   = document.getElementById('drawerSidebar');
    els.toggle   = document.getElementById('sidebarToggle');

    if (opts) {
      if (opts.email)         state.email        = opts.email;
      if (opts.onNewChat)     state.onNewChat    = opts.onNewChat;
      if (opts.onLogout)      state.onLogout     = opts.onLogout;
      if (opts.onSelectChat)  state.onSelectChat = opts.onSelectChat;
      if (opts.onDeleteChat)  state.onDeleteChat = opts.onDeleteChat;
    }

    if (els.toggle)   els.toggle.addEventListener('click', toggle);
    if (els.backdrop) els.backdrop.addEventListener('click', close);

    // Re-render the chat list when the store updates and the drawer is open.
    if (window.AEAgentChatStore) {
      window.AEAgentChatStore.subscribe(function () {
        if (isOpen) render();
      });
    }
  }

  function setEmail(email) { state.email = email; if (isOpen) render(); }

  global.AEAgentSidebar = {
    init: init,
    open: open,
    close: close,
    toggle: toggle,
    setEmail: setEmail,
    isOpen: function () { return isOpen; }
  };
})(window);

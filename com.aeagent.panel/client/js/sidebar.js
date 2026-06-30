// Overlay-drawer sidebar: renders into #drawerSidebar, toggled via hamburger + backdrop.
(function (global) {
  'use strict';

  var els = {
    backdrop: null,
    drawer: null,
    toggle: null
  };
  var isOpen = false;
  var chatMenuEl = null;
  var state = {
    email: '',
    onNewChat: null,
    onLogout: null,
    onLogin: null,
    onSelectChat: null,
    onDeleteChat: null,
    onRenameChat: null
  };

  function svg(path, w) {
    w = w || 16;
    return '<svg width="' + w + '" height="' + w + '" viewBox="0 0 24 24" ' +
           'fill="none" stroke="currentColor" stroke-width="2" ' +
           'stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
  }

  // Wrap inner HTML with the custom-tooltip wrapper.
  // pos: '' (default = above) | 'left' | 'right' | 'bottom'
  function tt(innerHtml, label, pos) {
    var cls = 'tt-wrap' + (pos ? ' tt-' + pos : '');
    return '<span class="' + cls + '">' + innerHtml +
           '<span class="tt">' + label + '</span></span>';
  }
  var ICON_TRASH   = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M22,4H17V2a2,2,0,0,0-2-2H9A2,2,0,0,0,7,2V4H2V6H4V21a3,3,0,0,0,3,3H17a3,3,0,0,0,3-3V6h2ZM9,2h6V4H9Zm9,19a1,1,0,0,1-1,1H7a1,1,0,0,1-1-1V6H18Z"/><rect x="9" y="10" width="2" height="8"/><rect x="13" y="10" width="2" height="8"/></svg>';
  var ICON_MENU    = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="2.5" r="2.5"/><circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="21.5" r="2.5"/></svg>';
  var ICON_PENCIL  = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M22.987,5.451c-.028-.177-.312-1.767-1.464-2.928-1.157-1.132-2.753-1.412-2.931-1.44-.237-.039-.479,.011-.682,.137-.118,.073-2.954,1.849-8.712,7.566C3.135,14.807,1.545,17.213,1.48,17.312c-.091,.14-.146,.301-.159,.467l-.319,4.071c-.022,.292,.083,.578,.29,.785,.188,.188,.443,.293,.708,.293,.025,0,.051,0,.077-.003l4.101-.316c.165-.013,.324-.066,.463-.155,.1-.064,2.523-1.643,8.585-7.662,5.759-5.718,7.548-8.535,7.622-8.652,.128-.205,.178-.45,.14-.689Zm-9.17,7.922c-4.93,4.895-7.394,6.78-8.064,7.263l-2.665,.206,.206-2.632c.492-.672,2.393-3.119,7.312-8.004,1.523-1.512,2.836-2.741,3.942-3.729,.01,.002,.02,.004,.031,.006,.012,.002,1.237,.214,2.021,.98,.772,.755,.989,1.93,.995,1.959,0,.004,.002,.007,.002,.011-.999,1.103-2.245,2.416-3.78,3.94Zm5.309-5.684c-.239-.534-.597-1.138-1.127-1.656-.524-.513-1.134-.861-1.674-1.093,1.139-.95,1.908-1.516,2.309-1.797,.419,.124,1.049,.377,1.481,.8,.453,.456,.695,1.081,.81,1.469-.285,.4-.851,1.159-1.798,2.278Z"/></svg>';
  var ICON_LOGOUT  = svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', 14);
  // Same glyph as ICON_LOGOUT mirrored: arrow points INTO the box (login).
  var ICON_LOGIN   = svg('<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>', 14);
  var ICON_X       = svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');
  // Footer link glyphs: speech-bubble (feedback) + heart (support the project).
  var ICON_FEEDBACK = svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 15);
  var ICON_HEART    = svg('<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>', 15);

  function renderAccountCard() {
    if (!state.email) {
      return '<div class="account-card account-card--out">' +
        '<button class="account-login" data-action="login">' +
          ICON_LOGIN + '<span>' + AEAgentL10n.t('auth.login_button') + '</span>' +
        '</button>' +
      '</div>';
    }
    var email = state.email;
    var initial = (email[0] || 'A').toUpperCase();
    return '<div class="account-card">' +
      '<div class="account-row">' +
        '<div class="avatar">' + initial + '</div>' +
        '<div class="account-text">' +
          '<div class="account-line">' + AEAgentL10n.t('auth.logged_in_as') + '</div>' +
          '<div class="account-email" title="' + escapeHtml(email) + '">' + escapeHtml(email) + '</div>' +
        '</div>' +
        '<span class="account-plan" hidden></span>' +
      '</div>' +
      '<div class="account-usage">' +
        usageMiniRow(AEAgentL10n.t('usage.session'), 'session') +
        usageMiniRow(AEAgentL10n.t('usage.week'), 'week') +
      '</div>' +
      '<div class="account-logout-row">' +
        tt(
          '<button class="account-logout" data-action="logout">' +
            ICON_LOGOUT + '<span>' + AEAgentL10n.t('auth.logout_button') + '</span>' +
          '</button>',
          AEAgentL10n.t('auth.logout_tooltip'),
          'bottom'
        ) +
      '</div>' +
    '</div>';
  }

  // One mini usage bar; values filled async by hydrateAccount/setBar once the
  // network responds. no-tip suppresses an empty tooltip bubble until then.
  function usageMiniRow(label, key) {
    return '<div class="account-usage-row tt-wrap tt-bottom no-tip" data-usage="' + key + '">' +
      '<div class="account-usage-head">' +
        '<span class="account-usage-label">' + label + '</span>' +
        '<span class="account-usage-pct">…</span>' +
      '</div>' +
      '<div class="account-usage-bar"><div class="account-usage-fill"></div></div>' +
      '<span class="tt account-usage-tip"></span>' +
    '</div>';
  }

  // Map the profile payload to a short tier badge.
  function planLabel(p) {
    var a = p && p.account, o = p && p.organization;
    if (!a) return '';
    if (a.has_claude_max) {
      var t = (o && o.rate_limit_tier) || '';
      if (t.indexOf('20x') !== -1) return 'Max x20';
      if (t.indexOf('5x')  !== -1) return 'Max x5';
      return 'Max';
    }
    if (a.has_claude_pro) return 'Pro';
    return 'Free';
  }

  function accountCardEl() {
    return els.drawer && els.drawer.querySelector('.account-card');
  }

  function applyPlan(p) {
    var card = accountCardEl();
    if (!card) return;
    var el = card.querySelector('.account-plan');
    if (!el) return;
    var label = planLabel(p);
    if (!label) { el.hidden = true; return; }
    el.textContent = label;
    el.classList.toggle('account-plan--free', label === 'Free');
    el.hidden = false;
  }

  // fmtReset: AEAgentUsage.fmtResetIn (session) or fmtResetWeekly (weekly).
  function setBar(card, key, seg, fmtReset) {
    var row = card.querySelector('[data-usage="' + key + '"]');
    if (!row) return;
    var pctEl = row.querySelector('.account-usage-pct');
    var fill  = row.querySelector('.account-usage-fill');
    var tip   = row.querySelector('.account-usage-tip');
    if (!seg || typeof seg.utilization !== 'number') {
      pctEl.textContent = '—'; fill.style.width = '0%';
      if (tip) tip.textContent = '';
      row.classList.add('no-tip');
      return;
    }
    var pct = Math.max(0, Math.min(100, Math.round(seg.utilization)));
    pctEl.textContent = pct + '%';
    fill.style.width  = pct + '%';
    var resetTxt = seg.resets_at ? fmtReset(seg.resets_at) : '';
    if (tip) tip.textContent = resetTxt;
    row.classList.toggle('no-tip', !resetTxt);
  }

  function applyUsage(u) {
    var card = accountCardEl();
    if (!card || !u) return;
    var U = global.AEAgentProviders.active().usage();   // Этап-2: null for providers without a usage meter
    if (!U) return;
    setBar(card, 'session', u.five_hour, U.fmtResetIn);
    setBar(card, 'week',    u.seven_day, U.fmtResetWeekly);   // all models, NOT the sonnet-only bucket
  }

  // Fill plan badge + usage bars. `force` bypasses the usage cache (sidebar open
  // + 1-min poll); plan is never forced, it doesn't change.
  function hydrateAccount(force) {
    if (!state.email) return;
    var U = global.AEAgentProviders.active().usage();   // Этап-2: null → skip plan + usage fetch
    if (!U) return;
    if (U.peek) { var snap = U.peek(); if (snap) applyUsage(snap); }   // instant last-known (persisted)
    U.profile().then(applyPlan).catch(function () {});
    U.fetch(force).then(applyUsage).catch(function () {});
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }

  function renderChats() {
    var Store = window.AEAgentChatStore;
    if (!Store) return '<div class="empty-pill">—</div>';
    // Only chats with at least one message — newly-created empty ones stay hidden.
    var chats = Store.listMeta().filter(function (m) {
      return m.msgCount > 0;
    });
    var active = Store.getActive();
    if (chats.length === 0) {
      return '<div class="empty-pill">' + AEAgentL10n.t('empty.no_chats') + '</div>';
    }
    return '<div class="sb-section-body">' + chats.map(function (c) {
      var isActive = active && c.id === active.id;
      return '<div class="chat-row ' + (isActive ? 'active' : '') + '" data-chat-id="' + c.id + '">' +
        '<button class="chat-row-main" data-action="select" title="' + escapeHtml(c.title) + '">' +
          '<span class="chat-row-title">' + escapeHtml(c.title) + '</span>' +
        '</button>' +
        tt(
          '<button class="chat-row-menu" data-action="menu" aria-label="' + AEAgentL10n.t('sidebar.chat_settings') + '">' +
            ICON_MENU +
          '</button>',
          AEAgentL10n.t('sidebar.chat_settings_tooltip'),
          'bottom'
        ) +
      '</div>';
    }).join('') + '</div>';
  }

  // Segmented EN|RU switch, sits on its own right-aligned row atop the drawer
  // body. The sliding highlight is a separate element animated via CSS;
  // data-lang on the container drives it.
  function langToggle() {
    var lang = AEAgentL10n.getLang();
    return '<div class="lang-toggle" data-lang="' + lang + '">' +
      '<button type="button" class="lang-opt" data-action="lang" data-lang-set="en"' +
        (lang === 'en' ? ' aria-pressed="true"' : '') + '>EN</button>' +
      '<button type="button" class="lang-opt" data-action="lang" data-lang-set="ru"' +
        (lang === 'ru' ? ' aria-pressed="true"' : '') + '>RU</button>' +
      '<span class="lang-toggle__slider" aria-hidden="true"></span>' +
    '</div>';
  }

  function render() {
    if (!els.drawer) return;
    // innerHTML below destroys the row that owns an open menu; close it first so
    // the body-level popover and its capture-phase handlers don't leak.
    closeChatMenu();
    els.drawer.innerHTML =
      '<div class="drawer-head">' +
        '<span class="sb-label">' + AEAgentL10n.t('sidebar.menu_header') + '</span>' +
        tt(
          '<button class="icon-btn" data-action="close" aria-label="' + AEAgentL10n.t('sidebar.close_button') + '">' + ICON_X + '</button>',
          AEAgentL10n.t('sidebar.close_menu_tooltip'),
          'left'
        ) +
      '</div>' +
      '<div class="drawer-body">' +
        '<div class="drawer-lang">' + langToggle() + '</div>' +
        '<section class="sb-section">' +
          renderAccountCard() +
        '</section>' +
        '<div class="chats-block">' +
          '<div class="sb-section-head">' +
            '<div class="sb-label">' + AEAgentL10n.t('sidebar.chats_header') + '</div>' +
            tt(
              '<button class="sb-add" data-action="new-chat" aria-label="' + AEAgentL10n.t('sidebar.new_chat_button') + '">' +
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  '<line x1="12" y1="5" x2="12" y2="19"/>' +
                  '<line x1="5" y1="12" x2="19" y2="12"/>' +
                '</svg>' +
              '</button>',
              AEAgentL10n.t('sidebar.new_chat_tooltip'),
              'left'
            ) +
          '</div>' +
          '<div class="chat-scroll">' +
            renderChats() +
          '</div>' +
        '</div>' +
        // Footer links. Support link is hidden until a donation method is set up
        // (kept here, plus its l10n string and ICON_HEART, to re-enable later).
        '<div class="drawer-footer">' +
          '<a class="drawer-link" data-action="feedback">' +
            ICON_FEEDBACK + '<span>' + AEAgentL10n.t('sidebar.feedback_link') + '</span>' +
          '</a>' +
          // '<a class="drawer-link" data-action="support">' +
          //   ICON_HEART + '<span>' + AEAgentL10n.t('sidebar.support_link') + '</span>' +
          // '</a>' +
        '</div>' +
      '</div>';
    bindEvents();
    hydrateAccount(false);
  }

  function bindEvents() {
    els.drawer.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        var act = btn.dataset.action;
        if (act === 'lang') {
          ev.stopPropagation();
          var set = btn.getAttribute('data-lang-set');
          if (!set || set === AEAgentL10n.getLang()) return;
          // Slide the knob on the EXISTING element first — a fresh render would
          // start already in the end position (no animation). Then switch the
          // language and rebuild the drawer once the slide (~--dur-base) is done.
          var box = btn.parentNode;
          box.setAttribute('data-lang', set);
          var opts = box.querySelectorAll('.lang-opt');
          for (var oi = 0; oi < opts.length; oi++) {
            if (opts[oi].getAttribute('data-lang-set') === set) opts[oi].setAttribute('aria-pressed', 'true');
            else opts[oi].removeAttribute('aria-pressed');
          }
          setTimeout(function () {
            AEAgentL10n.setLang(set);   // fires onChange → static UI + empty state
            render();                    // refresh drawer text in the new language
          }, 170);
          return;
        }
        if (act === 'close')      close();
        if (act === 'feedback')   { close(); if (global.AEAgentContact && global.AEAgentContact.open) global.AEAgentContact.open(); }
        if (act === 'logout')     { close(); if (state.onLogout)  state.onLogout(); }
        if (act === 'login')      { close(); if (state.onLogin)   state.onLogin();  }
        if (act === 'new-chat')   { close(); if (state.onNewChat) state.onNewChat(); }
        if (act === 'select') {
          var row = btn.closest('.chat-row');
          if (row && row.dataset.chatId) {
            close();
            if (state.onSelectChat) state.onSelectChat(row.dataset.chatId);
          }
        }
        if (act === 'menu') {
          ev.stopPropagation();
          var row2 = btn.closest('.chat-row');
          if (row2 && row2.dataset.chatId) {
            openChatMenu(row2.dataset.chatId, btn);
          }
        }
      });
    });
  }

  function openChatMenu(chatId, btnEl) {
    if (chatMenuEl) closeChatMenu();
    var rowEl = btnEl.closest('.chat-row');
    if (rowEl) rowEl.classList.add('menu-open');

    var pop = document.createElement('div');
    pop.className = 'chat-menu-popover';
    pop.innerHTML =
      '<button class="pop-row" data-action="rename">' +
        '<span class="pop-row-ic">' + ICON_PENCIL + '</span>' +
        '<span>' + AEAgentL10n.t('sidebar.rename_chat') + '</span>' +
      '</button>' +
      '<div class="pop-divider"></div>' +
      '<button class="pop-row danger" data-action="delete">' +
        '<span class="pop-row-ic">' + ICON_TRASH + '</span>' +
        '<span>' + AEAgentL10n.t('sidebar.delete_chat') + '</span>' +
      '</button>';
    document.body.appendChild(pop);

    // Anchor follows the trigger as the drawer scrolls; flips above when there's
    // no room below (last rows in a long list).
    function reposition() {
      var rect = btnEl.getBoundingClientRect();
      var popH = pop.offsetHeight;            // already in the DOM, so height is real
      var drawerRect = els.drawer.getBoundingClientRect();
      var spaceBelow = drawerRect.bottom - rect.bottom;
      var spaceAbove = rect.top - drawerRect.top;
      var flipUp = (spaceBelow < popH + 8) && (spaceAbove > spaceBelow);
      if (flipUp) {
        pop.style.top = (rect.top - popH - 4) + 'px';
        pop.classList.add('flipped');
      } else {
        pop.style.top = (rect.bottom + 4) + 'px';
        pop.classList.remove('flipped');
      }
      pop.style.right = (window.innerWidth - rect.right) + 'px';
    }
    reposition();

    // mousedown (not click) so dismissal beats focus changes — matches OS popups.
    function onDocMouseDown(ev) {
      if (pop.contains(ev.target)) return;
      closeChatMenu();
    }
    // Capture phase: scroll doesn't bubble, so catch it on ANY ancestor.
    function onAnyScroll() { reposition(); }
    window.addEventListener('scroll', onAnyScroll, { passive: true, capture: true });
    var armTimer = setTimeout(function () {
      armTimer = null;
      document.addEventListener('mousedown', onDocMouseDown, true);
    }, 0);

    chatMenuEl = {
      pop: pop,
      rowEl: rowEl,
      cleanup: function () {
        // Menu closed before the listener was armed → cancel the pending add so it never leaks.
        if (armTimer) { clearTimeout(armTimer); armTimer = null; }
        try { window.removeEventListener('scroll', onAnyScroll, { capture: true }); } catch (e) {}
        try { document.removeEventListener('mousedown', onDocMouseDown, true); } catch (e) {}
      }
    };

    pop.querySelector('[data-action="rename"]').addEventListener('click', function () {
      closeChatMenu();
      startRename(chatId);
    });
    pop.querySelector('[data-action="delete"]').addEventListener('click', function () {
      closeChatMenu();
      if (state.onDeleteChat) state.onDeleteChat(chatId);
    });
  }

  function closeChatMenu() {
    if (!chatMenuEl) return;
    if (chatMenuEl.rowEl) {
      try { chatMenuEl.rowEl.classList.remove('menu-open'); } catch (e) {}
    }
    try { chatMenuEl.cleanup(); } catch (e) {}
    try { chatMenuEl.pop.remove(); } catch (e) {}
    chatMenuEl = null;
  }

  function startRename(chatId) {
    if (!els.drawer) return;
    var rowEl = els.drawer.querySelector('.chat-row[data-chat-id="' + chatId + '"]');
    if (!rowEl) return;
    var mainBtn = rowEl.querySelector('.chat-row-main');
    if (!mainBtn) return;

    var meta = window.AEAgentChatStore && window.AEAgentChatStore.getMeta(chatId);
    var currentTitle = meta ? meta.title : '';

    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'chat-row-rename';
    input.value = currentTitle;
    input.maxLength = 200;
    mainBtn.replaceWith(input);
    setTimeout(function () { input.focus(); input.select(); }, 0);

    var done = false;
    function finish(commit) {
      if (done) return;
      done = true;
      var newTitle = input.value.trim();
      if (commit && newTitle && newTitle !== currentTitle) {
        if (state.onRenameChat) state.onRenameChat(chatId, newTitle);
      } else {
        render();
      }
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter')      { e.preventDefault(); finish(true);  }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
  }

  // Poll usage bars once a minute while the drawer is open; closed = no network.
  var usageTimer = null;
  function startUsagePoll() {
    stopUsagePoll();
    usageTimer = setInterval(function () {
      if (!isOpen) { stopUsagePoll(); return; }
      var U = global.AEAgentProviders.active().usage();   // Этап-2: null → no network poll
      if (U) U.fetch(true).then(applyUsage).catch(function () {});
    }, 60000);
  }
  function stopUsagePoll() {
    if (usageTimer) { clearInterval(usageTimer); usageTimer = null; }
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    render();                // instant first frame from cache
    hydrateAccount(true);    // then force a fresh pull
    startUsagePoll();
    els.backdrop.hidden = false;
    els.drawer.hidden = false;
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    stopUsagePoll();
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
      if (opts.onLogin)       state.onLogin      = opts.onLogin;
      if (opts.onSelectChat)  state.onSelectChat = opts.onSelectChat;
      if (opts.onDeleteChat)  state.onDeleteChat = opts.onDeleteChat;
      if (opts.onRenameChat)  state.onRenameChat = opts.onRenameChat;
    }

    if (els.toggle)   els.toggle.addEventListener('click', toggle);
    if (els.backdrop) els.backdrop.addEventListener('click', close);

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

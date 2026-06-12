// "Contact us" dialog. ONE public method: AEAgentContact.open().
// Reuses the report dialog's shell + visual classes (.modal-backdrop /
// .modal / .modal-head / .modal-title / .report-body / .report-intro /
// .report-footer) so it looks identical, plus the shared button classes.
// Contact-specific bits use the .contact-* classes from panel.css.
//
// Fail-safe: a missing config/CS module shows a graceful state, never throws.
(function (global) {
  'use strict';

  function t(key) {
    try {
      if (global.AEAgentL10n && global.AEAgentL10n.t) return global.AEAgentL10n.t(key);
    } catch (e) {}
    return key;
  }

  // Support address read lazily at open() time — swapping the config needs no code change.
  function contactEmail() {
    try {
      var c = global.AEAgentConfig;
      if (c && typeof c.CONTACT_EMAIL === 'string') return c.CONTACT_EMAIL;
    } catch (e) {}
    return '';
  }

  // The single live dialog (only one at a time).
  var active = null;

  function teardown() {
    if (!active) return;
    var a = active;
    active = null;   // null first so a stray event during removal is a no-op
    try { document.removeEventListener('keydown', a.onKey, true); } catch (e) {}
    try { a.backdrop.remove(); } catch (e) {}
    try { a.modal.remove(); } catch (e) {}
  }

  function el(tag, cls) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }

  // Brief confirmation shown on <body>; CSS handles the fade, JS just removes it.
  function showToast(text) {
    try {
      var toast = el('div', 'report-toast');
      toast.textContent = text;
      document.body.appendChild(toast);
      setTimeout(function () {
        try { if (toast.parentNode) toast.parentNode.removeChild(toast); } catch (e) {}
      }, 3000);
    } catch (e) {}
  }

  // Clipboard copy that works inside CEP/CEF (navigator.clipboard is often
  // blocked there) — hidden textarea + execCommand. Returns true on success.
  function copyToClipboard(s) {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(s == null ? '' : s);
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  // Open Gmail's compose window in the default BROWSER (everyone has one) addressed
  // to the support inbox. No subject — the reason varies (collaboration, feature
  // request, feedback…), so the user writes their own. Far more reliable than
  // mailto:, which silently does nothing when no desktop mail client is registered.
  function openMail(address) {
    try {
      if (!address) return;
      var url = 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(address);
      var cs = global.AEAgentCs && global.AEAgentCs.csInterface;
      if (cs && typeof cs.openURLInDefaultBrowser === 'function') cs.openURLInDefaultBrowser(url);
    } catch (e) {}
  }

  // ── Head: title + close (X) — same structure as report_ui buildHead ──
  function buildHead(modal) {
    var head = el('div', 'modal-head');
    var title = el('span', 'modal-title');
    title.textContent = t('contact.title');
    var closeX = el('button', 'icon-btn sm');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', t('contact.close'));
    closeX.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
      '</svg>';
    closeX.addEventListener('click', teardown);
    head.appendChild(title);
    head.appendChild(closeX);
    modal.appendChild(head);
    return title;
  }

  function render(modal) {
    modal.innerHTML = '';
    buildHead(modal);

    var email = contactEmail();

    // No footer: everything lives in the body (dark), only the head stays grey.
    var body = el('div', 'modal-body report-body');

    // Primary action — big "write to us" button, inside the body.
    var writeBtn = el('button', 'btn btn--primary contact-write');
    writeBtn.type = 'button';
    writeBtn.textContent = t('contact.write_button');
    writeBtn.addEventListener('click', function () { openMail(email); });
    body.appendChild(writeBtn);

    // Manual fallback — labelled, field-like clickable cell that copies the address.
    if (email) {
      var row = el('div', 'contact-row');
      var lbl = el('span', 'contact-row__label');
      lbl.textContent = t('contact.email_label');

      var cell = el('button', 'contact-email');
      cell.type = 'button';
      cell.setAttribute('aria-label', email);
      var addr = el('span', 'contact-email__addr');
      addr.textContent = email;
      var ic = el('span', 'contact-email__icon');
      ic.innerHTML =
        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<rect x="9" y="9" width="13" height="13" rx="2"/>' +
          '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
        '</svg>';
      cell.appendChild(addr);
      cell.appendChild(ic);
      cell.addEventListener('click', function () {
        if (copyToClipboard(email)) showToast(t('contact.copied'));
      });

      row.appendChild(lbl);
      row.appendChild(cell);
      body.appendChild(row);
    }

    modal.appendChild(body);
    try { writeBtn.focus(); } catch (e) {}
  }

  function open() {
    // Only one dialog at a time — replace any previous.
    teardown();

    // ── Shell: backdrop + modal. report-* classes reuse the report dialog look. ──
    var backdrop = el('div', 'modal-backdrop report-backdrop');
    var modal = el('div', 'modal report-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    // Esc anywhere closes; click on backdrop closes; clicks inside the modal don't.
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); teardown(); }
    }
    backdrop.addEventListener('click', teardown);
    modal.addEventListener('click', function (e) { e.stopPropagation(); });

    active = { backdrop: backdrop, modal: modal, onKey: onKey };

    render(modal);

    backdrop.appendChild(modal);            // child of the flex backdrop -> centered
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey, true);
  }

  global.AEAgentContact = { open: open };
})(window);

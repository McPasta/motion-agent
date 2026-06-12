// Error-report dialog UI. ONE public method: AEAgentReport.open(errorText, opts).
// opts.onSent (optional) runs once when a report is successfully SENT — the caller
// uses it to mark + persist the failed turn and disable its Report button.
// Reuses the existing modal shell classes (.modal-backdrop / .modal / .modal-head
// / .modal-title / .modal-body) plus the shared button classes (.btn, .btn--primary,
// .btn--ghost). Report-specific bits use the .report-* classes from panel.css.
//
// Data + transport live elsewhere (do NOT touch them here):
//   AEAgentReportData.buildReport / .toText   — collect + scrub
//   AEAgentReportSend.send / .openFolder      — transmit / fall back to disk
//
// Fail-safe: a missing data/transport module shows the 'failed' view, never throws.
(function (global) {
  'use strict';

  function t(key) {
    try {
      if (global.AEAgentL10n && global.AEAgentL10n.t) return global.AEAgentL10n.t(key);
    } catch (e) {}
    return key;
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

  // Brief confirmation shown on <body> after the dialog closes (the modal is
  // already gone). Self-contained; CSS handles the fade, JS just removes it.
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

  function open(errorText, opts) {
    // Only one dialog at a time — replace any previous.
    teardown();

    var error = (typeof errorText === 'string') ? errorText : '';
    var options = opts || {};

    // ── Shell: backdrop + modal. report-* classes let CSS scope this dialog ──
    // only, leaving the shared diag/context modals untouched.
    var backdrop = el('div', 'modal-backdrop report-backdrop');
    var modal = el('div', 'modal report-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    // Esc anywhere closes; click on backdrop closes; clicks inside the modal don't.
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); teardown(); }
    }
    backdrop.addEventListener('click', teardown);
    // Modal is a flex child of the backdrop (so it stays centered) — stop clicks
    // inside it from bubbling to the backdrop's close handler.
    modal.addEventListener('click', function (e) { e.stopPropagation(); });

    active = { backdrop: backdrop, modal: modal, onKey: onKey, onSent: options.onSent };

    renderForm(modal, error);

    backdrop.appendChild(modal);            // child of the flex backdrop -> centered
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey, true);
  }

  // ── Head: title + close (X), shared with the form + result views ─────────
  function buildHead(modal) {
    var head = el('div', 'modal-head');
    var title = el('span', 'modal-title');
    title.textContent = t('report.title');
    var closeX = el('button', 'icon-btn sm');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', t('report.close'));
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

  function renderForm(modal, error) {
    modal.innerHTML = '';
    buildHead(modal);

    var body = el('div', 'modal-body report-body');

    // Intro (muted).
    var intro = el('p', 'report-intro');
    intro.textContent = t('report.intro');
    body.appendChild(intro);

    // Description textarea.
    var descLabel = el('label', 'report-field-label');
    descLabel.textContent = t('report.desc_label');
    var desc = el('textarea', 'report-textarea');
    desc.placeholder = t('report.desc_placeholder');
    descLabel.appendChild(desc);
    body.appendChild(descLabel);

    // Email input.
    var emailLabel = el('label', 'report-field-label');
    emailLabel.textContent = t('report.email_label');
    var email = el('input', 'report-input');
    email.type = 'email';
    email.placeholder = t('report.email_placeholder');
    emailLabel.appendChild(email);
    body.appendChild(emailLabel);

    // Live opts from the fields (read at click/preview time).
    function currentOpts() {
      return {
        error: error,
        description: desc.value,
        email: email.value,
        includeChat: true   // chat is always attached now (no opt-out checkbox)
      };
    }

    // Collapsible preview: clickable row toggles a read-only <pre>.
    var preToggle = el('button', 'report-preview-toggle');
    preToggle.type = 'button';
    preToggle.setAttribute('aria-expanded', 'false');
    var preChev = el('span', 'report-preview-chev');
    preChev.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
        '<polyline points="9 6 15 12 9 18"/>' +
      '</svg>';
    var preLabel = el('span', 'report-preview-label');
    preLabel.textContent = t('report.preview_toggle');
    preToggle.appendChild(preChev);
    preToggle.appendChild(preLabel);
    body.appendChild(preToggle);

    var pre = el('pre', 'report-preview-pre');
    pre.hidden = true;
    body.appendChild(pre);

    // Rebuild from the live field values via the data layer.
    function rebuildPreview() {
      var text;
      try {
        var D = global.AEAgentReportData;
        text = (D && D.buildReport && D.toText)
          ? D.toText(D.buildReport(currentOpts()))
          : '';
      } catch (e) { text = ''; }
      pre.textContent = text;
    }

    var expanded = false;
    function setExpanded(next) {
      expanded = next;
      pre.hidden = !expanded;
      preToggle.classList.toggle('expanded', expanded);
      preToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      if (expanded) rebuildPreview();
    }
    preToggle.addEventListener('click', function () { setExpanded(!expanded); });

    modal.appendChild(body);

    // ── Footer: Cancel (ghost) + Send (primary) ──
    var footer = el('div', 'report-footer');
    var cancelBtn = el('button', 'btn btn--ghost');
    cancelBtn.type = 'button';
    cancelBtn.textContent = t('report.cancel');
    cancelBtn.addEventListener('click', teardown);
    var sendBtn = el('button', 'btn btn--primary');
    sendBtn.type = 'button';
    sendBtn.textContent = t('report.send');
    footer.appendChild(cancelBtn);
    footer.appendChild(sendBtn);
    modal.appendChild(footer);

    sendBtn.addEventListener('click', function () {
      cancelBtn.disabled = true;
      sendBtn.disabled = true;
      sendBtn.textContent = t('report.sending');
      var S = global.AEAgentReportSend;
      if (!global.AEAgentReportData || !S || !S.send) {
        renderResult(modal, { status: 'failed', file: null });
        return;
      }
      try {
        S.send(currentOpts(), function (result) {
          renderResult(modal, result || { status: 'failed', file: null });
        });
      } catch (e) {
        renderResult(modal, { status: 'failed', file: null });
      }
    });

    // Focus the textarea on open.
    try { desc.focus(); } catch (e) {}
  }

  // Replace the dialog body with a compact status view (modal stays open).
  // Exception — 'sent': no result screen. Notify the caller (mark + persist the
  // turn + disable its Report button), close, then show a brief confirmation toast.
  function renderResult(modal, result) {
    var status = (result && result.status) || 'failed';

    if (status === 'sent') {
      var onSent = active && active.onSent;   // read before teardown nulls `active`
      teardown();
      if (typeof onSent === 'function') { try { onSent(); } catch (e) {} }
      showToast(t('report.sent_toast'));
      return;
    }

    modal.innerHTML = '';
    buildHead(modal);

    var titleKey, bodyKey;
    if (status === 'saved') { titleKey = 'report.saved_title';  bodyKey = 'report.saved_body'; }
    else                    { titleKey = 'report.failed_title'; bodyKey = 'report.failed_body'; }

    var body = el('div', 'modal-body report-body report-result');
    var rTitle = el('p', 'report-result-title');
    rTitle.textContent = t(titleKey);
    var rBody = el('p', 'report-result-body');
    rBody.textContent = t(bodyKey);
    body.appendChild(rTitle);
    body.appendChild(rBody);
    modal.appendChild(body);

    var footer = el('div', 'report-footer');
    // 'saved' also offers "Open folder".
    if (status === 'saved' && result && result.file) {
      var openBtn = el('button', 'btn btn--ghost');
      openBtn.type = 'button';
      openBtn.textContent = t('report.open_folder');
      openBtn.addEventListener('click', function () {
        try {
          var S = global.AEAgentReportSend;
          if (S && S.openFolder) S.openFolder(result.file);
        } catch (e) {}
      });
      footer.appendChild(openBtn);
    }
    var closeBtn = el('button', 'btn btn--primary');
    closeBtn.type = 'button';
    closeBtn.textContent = t('report.close');
    closeBtn.addEventListener('click', teardown);
    footer.appendChild(closeBtn);
    modal.appendChild(footer);

    try { closeBtn.focus(); } catch (e) {}
  }

  global.AEAgentReport = { open: open };
})(window);

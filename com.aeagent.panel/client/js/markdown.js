// Markdown renderer for assistant messages. Uses marked + DOMPurify.
// Streaming-safe: re-parses on every delta; an unclosed ``` mid-stream gets
// a synthetic closer so the rest of the message doesn't render as code.
(function (global) {
  'use strict';

  if (!global.marked || !global.DOMPurify) {
    console.error('[markdown] marked or DOMPurify not loaded — script order in index.html?');
    return;
  }

  global.marked.setOptions({ gfm: true });

  // Force every <a> to open externally. Click delegate in chat.js routes
  // these through cep.util.openURLInDefaultBrowser instead of letting the
  // panel webview try to navigate.
  global.DOMPurify.addHook('afterSanitizeAttributes', function (node) {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });

  var ALLOWED_TAGS = [
    'p','br','strong','em','code','pre','a','ul','ol','li','blockquote',
    'h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','td','th',
    'hr','del','span','div'
  ];
  var ALLOWED_ATTR = ['href','class','title'];

  function _closeUnclosed(text) {
    if (!text) return text;
    var fences = (text.match(/^```/gm) || []).length;
    return (fences % 2 === 1) ? (text + '\n```') : text;
  }

  // Wrap each <table> in a horizontally-scrollable div so wide tables
  // can't bust the chat bubble width on a narrow panel.
  function _wrapTables(html) {
    return html
      .replace(/<table([^>]*)>/g, '<div class="md-table-wrap"><table$1>')
      .replace(/<\/table>/g, '</table></div>');
  }

  function render(text) {
    if (!text) return '';
    var prepared = _closeUnclosed(text);
    var raw = global.marked.parse(prepared);
    var safe = global.DOMPurify.sanitize(raw, {
      ALLOWED_TAGS: ALLOWED_TAGS,
      ALLOWED_ATTR: ALLOWED_ATTR
    });
    return _wrapTables(safe);
  }

  global.AEAgentMarkdown = { render: render };
})(window);

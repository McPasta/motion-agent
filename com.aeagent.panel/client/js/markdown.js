// Markdown renderer (marked + DOMPurify). Streaming-safe: an unclosed ```
// mid-stream gets a synthetic closer so the rest doesn't render as code.
(function (global) {
  'use strict';

  if (!global.marked || !global.DOMPurify) {
    console.error('[markdown] marked or DOMPurify not loaded — script order in index.html?');
    return;
  }

  global.marked.setOptions({ gfm: true });

  // Force <a> external; click delegate in chat.js routes via
  // cep.util.openURLInDefaultBrowser instead of navigating the webview.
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
  var ALLOWED_ATTR = ['href','title'];

  // Close any unclosed fence so partial stream output renders correctly.
  // Allows GFM's permitted 0-3 spaces of indentation before the fence marker.
  function _closeUnclosed(text) {
    if (!text) return text;
    var fences = (text.match(/^ {0,3}```/gm) || []).length;
    if (fences % 2 === 1) return text + '\n```';
    var tildes = (text.match(/^ {0,3}~~~/gm) || []).length;
    if (tildes % 2 === 1) return text + '\n~~~';
    return text;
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

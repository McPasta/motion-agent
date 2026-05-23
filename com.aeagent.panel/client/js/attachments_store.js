// Attachments storage + content-block builder. Two responsibilities:
//   1. Read HTML5 File objects → produce Anthropic content blocks for the CLI.
//   2. Copy files to disk under <PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/
//      so previews survive panel reload, and the user can re-open them via
//      double-click in chat history.
//
// The attachments live OUTSIDE chat_store (which is localStorage-backed). The
// store only holds lightweight metadata + a relative path to disk.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var path = cep_node.require('path');
  var Config = global.AEAgentConfig;

  var BASE_DIR = path.join(Config.PLUGIN_DATA_DIR, 'attachments');

  function ensureDir(dir) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  }

  function readArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload  = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsArrayBuffer(file);
    });
  }

  // ArrayBuffer → base64 via byte-string + btoa. CEF has both.
  function ab2base64(ab) {
    var bytes = new Uint8Array(ab);
    // Chunk to avoid String.fromCharCode call-stack overflow on big files.
    var chunkSize = 0x8000;
    var bin = '';
    for (var i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  // Decode bytes as UTF-8 text. Used for text-like attachments (txt/md/json/csv/yaml).
  function ab2text(ab) {
    return new TextDecoder('utf-8').decode(new Uint8Array(ab));
  }

  // Sanitise filename for disk persistence — strip path separators, weird chars.
  function safeName(name) {
    return String(name || 'file').replace(/[^a-zA-Z0-9._\-]/g, '_').slice(0, 120);
  }

  // Build Anthropic content blocks from the user text + attachments. Returns a
  // Promise resolving to an array suitable as the `content` field of a user
  // message in `--input-format stream-json`. Order: attachments first, then text
  // (Claude reads top-down, so text-with-context tends to interpret better
  // when the references precede the question).
  function buildContentBlocks(text, attachments) {
    var blockPromises = attachments.map(function (att) {
      return readArrayBuffer(att.file).then(function (ab) {
        if (att.kind === 'image') {
          return {
            type: 'image',
            source: {
              type: 'base64',
              media_type: att.type || 'image/png',
              data: ab2base64(ab)
            }
          };
        }
        if (att.kind === 'pdf') {
          return {
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: ab2base64(ab)
            }
          };
        }
        // Text-like — embed as a text block with file-name header so Claude
        // knows where the content came from.
        var decoded = ab2text(ab);
        return {
          type: 'text',
          text: '--- File: ' + att.name + ' ---\n' + decoded + '\n--- end of file ---'
        };
      });
    });
    return Promise.all(blockPromises).then(function (blocks) {
      // Append the user's actual text last (after file context).
      if (text && text.length > 0) blocks.push({ type: 'text', text: text });
      else if (blocks.length > 0) blocks.push({ type: 'text', text: '' });
      return blocks;
    });
  }

  // Persist attachments under attachments/<chatId>/<msgId>/<filename>.
  // Returns Promise<array> of metadata objects ready to embed in the chat
  // message (no File references, just plain JSON).
  //   {name, type, size, kind, path, thumb?}
  function persist(chatId, msgId, attachments) {
    if (!chatId || !msgId) return Promise.resolve([]);
    var targetDir = path.join(BASE_DIR, chatId, msgId);
    ensureDir(targetDir);
    var promises = attachments.map(function (att) {
      return readArrayBuffer(att.file).then(function (ab) {
        var fname = safeName(att.name);
        var diskPath = path.join(targetDir, fname);
        fs.writeFileSync(diskPath, Buffer.from(ab));
        return {
          name:  att.name,
          type:  att.type,
          size:  att.size,
          kind:  att.kind,
          path:  diskPath,
          thumb: att.thumb || null,
          imgW:  att.imgW || null,   // null for non-images
          imgH:  att.imgH || null
        };
      });
    });
    return Promise.all(promises);
  }

  function cleanupChat(chatId) {
    if (!chatId) return;
    var dir = path.join(BASE_DIR, chatId);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }

  function cleanupMessage(chatId, msgId) {
    if (!chatId || !msgId) return;
    var dir = path.join(BASE_DIR, chatId, msgId);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }

  // Open a file using the system's default associated app. Windows: `start`.
  // Used for PDFs (we don't want to bundle a PDF viewer).
  function openInSystem(filePath) {
    if (!filePath) return;
    var cp = cep_node.require('child_process');
    // Quoted path; empty-string title arg keeps `start` happy on Windows.
    cp.exec('start "" "' + filePath.replace(/"/g, '') + '"', { windowsHide: true }, function () {});
  }

  // Read a persisted text file from disk (synchronous — caller uses for modal).
  function readTextFile(filePath) {
    try { return fs.readFileSync(filePath, 'utf8'); }
    catch (e) { return '[не удалось прочитать файл: ' + (e && e.message || e) + ']'; }
  }

  // In-panel preview modal. Accepts EITHER a composer-side attachment with
  // a transient HTML5 File ref (`att.file`) OR a persisted one from chat
  // history with a disk path (`att.path`). Image → lightbox, text → modal,
  // PDF → openInSystem (only when persisted; pre-send PDF preview skipped).
  function openPreview(att) {
    if (!att) return;
    // Empty files (0 bytes) — silently do nothing. Mostly affects text files
    // (you CAN attach an empty .txt) but applies to any kind: there's nothing
    // to preview.
    if (typeof att.size === 'number' && att.size === 0) return;
    if (att.kind === 'pdf') {
      // Persisted attachment → open straight from the chat's folder on disk.
      if (att.path) { openInSystem(att.path); return; }
      // Pre-send (composer) PDF → no disk path yet. Spill the File into a tmp
      // file so the system viewer has something to open. Tmp persists for the
      // session; OS cleans it up eventually.
      if (att.file) {
        var tmpDir = path.join(Config.PLUGIN_DATA_DIR, 'tmp');
        ensureDir(tmpDir);
        readArrayBuffer(att.file).then(function (ab) {
          var tmpPath = path.join(tmpDir, Date.now() + '_' + safeName(att.name));
          fs.writeFileSync(tmpPath, Buffer.from(ab));
          openInSystem(tmpPath);
        }).catch(function (e) {
          console.warn('[attachments] tmp PDF write failed:', e && e.message);
        });
      }
      return;
    }

    var backdrop = document.createElement('div');
    backdrop.className = 'att-preview-backdrop';
    function close() { try { backdrop.remove(); } catch (e) {} }
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) close();
    });

    var card = document.createElement('div');
    card.className = 'att-preview att-preview--' + att.kind;

    var closeBtn = document.createElement('button');
    closeBtn.className = 'att-preview__close';
    closeBtn.setAttribute('aria-label', 'Закрыть');
    closeBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
        '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
      '</svg>';
    closeBtn.addEventListener('click', close);

    if (att.kind === 'image') {
      card.appendChild(closeBtn);
      var img = document.createElement('img');
      if (att.file) {
        // Composer-side: pre-persist. Use blob URL — full resolution, instant.
        img.src = URL.createObjectURL(att.file);
      } else if (att.path) {
        img.src = 'file:///' + String(att.path).replace(/\\/g, '/');
      }
      card.appendChild(img);
    } else {
      // text — modal with monospace body.
      var head = document.createElement('div');
      head.className = 'att-preview__head';
      var title = document.createElement('span');
      title.className = 'att-preview__title';
      title.textContent = att.name;
      head.appendChild(title);
      card.appendChild(head);
      card.appendChild(closeBtn);
      var body = document.createElement('pre');
      body.className = 'att-preview__body';
      card.appendChild(body);

      if (att.file) {
        var fr = new FileReader();
        fr.onload  = function () { body.textContent = fr.result; };
        fr.onerror = function () { body.textContent = '[не удалось прочитать файл]'; };
        fr.readAsText(att.file);
      } else if (att.path) {
        body.textContent = readTextFile(att.path);
      } else {
        body.textContent = '[файл недоступен]';
      }
    }

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
  }

  global.AEAgentAttachments = {
    buildContentBlocks: buildContentBlocks,
    persist:            persist,
    cleanupChat:        cleanupChat,
    cleanupMessage:     cleanupMessage,
    openInSystem:       openInSystem,
    readTextFile:       readTextFile,
    openPreview:        openPreview
  };
})(window);

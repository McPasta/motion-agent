// Attachments storage + content-block builder:
//   1. Read HTML5 File objects → Anthropic content blocks for the CLI.
//   2. Copy files to <PLUGIN_DATA_DIR>/attachments/<chatId>/<msgId>/ so previews
//      survive panel reload and can be re-opened from chat history.
// Files live OUTSIDE chat_store (localStorage); chat_store keeps only metadata + a path.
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

  function ab2text(ab) {
    return new TextDecoder('utf-8').decode(new Uint8Array(ab));
  }

  // Strip path separators / unsafe chars before writing to disk.
  function safeName(name) {
    return String(name || 'file').replace(/[^a-zA-Z0-9._\-]/g, '_').slice(0, 120);
  }

  // Build Anthropic content blocks (the `content` field of a user message in
  // `--input-format stream-json`). Order: attachments first, then text — Claude
  // reads top-down, so references before the question interpret better.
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
        // Text-like — embed with a file-name header so Claude knows the source.
        var decoded = ab2text(ab);
        return {
          type: 'text',
          text: '--- File: ' + att.name + ' ---\n' + decoded + '\n--- end of file ---'
        };
      });
    });
    return Promise.all(blockPromises).then(function (blocks) {
      if (text && text.length > 0) blocks.push({ type: 'text', text: text });
      else if (blocks.length > 0) blocks.push({ type: 'text', text: '' });
      return blocks;
    });
  }

  // Persist under attachments/<chatId>/<msgId>/<filename>. Returns Promise<array>
  // of plain-JSON metadata (no File refs): {name, type, size, kind, path, thumb?}.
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
          imgW:  att.imgW || null,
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

  // Open via the system's default app (Windows `start`). Used for PDFs to avoid
  // bundling a viewer.
  function openInSystem(filePath) {
    if (!filePath) return;
    var cp = cep_node.require('child_process');
    // Empty-string title arg keeps `start` happy on Windows when the path is quoted.
    cp.exec('start "" "' + filePath.replace(/"/g, '') + '"', { windowsHide: true }, function () {});
  }

  // Synchronous read of a persisted text file (used by the preview modal).
  function readTextFile(filePath) {
    try { return fs.readFileSync(filePath, 'utf8'); }
    catch (e) { return AEAgentL10n.t('errors.read_file_failed', { error: (e && e.message || e) }); }
  }

  // In-panel preview modal. Accepts either a composer-side attachment with a
  // transient HTML5 File ref (`att.file`) or a persisted one with a disk path
  // (`att.path`). Image → lightbox, text → modal, PDF → openInSystem.
  function openPreview(att) {
    if (!att) return;
    // Empty files (0 bytes): nothing to preview.
    if (typeof att.size === 'number' && att.size === 0) return;
    if (att.kind === 'pdf') {
      if (att.path) { openInSystem(att.path); return; }
      // Composer PDF has no disk path yet — spill the File to a tmp file so the
      // system viewer has something to open.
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
    closeBtn.setAttribute('aria-label', AEAgentL10n.t('ui.close_button'));
    closeBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
        '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
      '</svg>';
    closeBtn.addEventListener('click', close);

    if (att.kind === 'image') {
      card.appendChild(closeBtn);
      var img = document.createElement('img');
      if (att.file) {
        // Composer-side: blob URL gives full resolution instantly.
        img.src = URL.createObjectURL(att.file);
      } else if (att.path) {
        img.src = 'file:///' + String(att.path).replace(/\\/g, '/');
      }
      card.appendChild(img);
    } else {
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
        fr.onerror = function () { body.textContent = AEAgentL10n.t('errors.read_file_failed_short'); };
        fr.readAsText(att.file);
      } else if (att.path) {
        body.textContent = readTextFile(att.path);
      } else {
        body.textContent = AEAgentL10n.t('errors.file_unavailable');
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

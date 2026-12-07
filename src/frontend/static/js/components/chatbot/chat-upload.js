/**
 * chat-upload.js — File attachment for AI chatbot
 * ================================================
 * Injects upload button into footer.
 * Stores file, asks user for instruction, then submits.
 *
 * Place at: src/frontend/static/js/components/chatbot/chat-upload.js
 */

window.ChatUpload = (function () {

  var ACCEPTED = '.xlsx,.xls,.pdf,.pptx,.csv';
  var MAX_MB   = 20;
  var _pending = null;   // { file, overrideActive }

  // ── Inject footer button ─────────────────────────────────────────

  function _inject() {
    var footer  = document.querySelector('.chat-footer');
    var stopBtn = document.getElementById('chatStopBtn');
    if (!footer || document.getElementById('chatFileInput')) return;

    // Hidden file input
    var fi = document.createElement('input');
    fi.type    = 'file';
    fi.id      = 'chatFileInput';
    fi.accept  = ACCEPTED;
    fi.style.display = 'none';
    fi.addEventListener('change', function () { _onFileChosen(this); });
    footer.appendChild(fi);

    // Visible button
    var btn = document.createElement('button');
    btn.id    = 'chatUploadBtn';
    btn.title = 'Attach file (Excel, PDF, PowerPoint, CSV)';
    btn.type  = 'button';
    btn.style.cssText =
      'align-self:flex-end;margin-bottom:6px;flex-shrink:0;' +
      'width:34px;height:34px;border-radius:8px;border:1.5px solid #e2e8f0;' +
      'background:#f8fafc;cursor:pointer;display:flex;align-items:center;' +
      'justify-content:center;color:#64748b;padding:0;transition:all 0.15s';
    btn.innerHTML =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="2.2">' +
      '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49' +
      'l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19' +
      'a2 2 0 0 1-2.83-2.83l8.49-8.48"/>' +
      '</svg>';
    btn.addEventListener('mouseenter', function () {
      this.style.background    = '#eff6ff';
      this.style.borderColor   = '#2563eb';
      this.style.color         = '#2563eb';
    });
    btn.addEventListener('mouseleave', function () {
      this.style.background    = '#f8fafc';
      this.style.borderColor   = '#e2e8f0';
      this.style.color         = '#64748b';
    });
    btn.addEventListener('click', function () { fi.click(); });

    // Insert before stop button (stop is hidden by default so acts like append)
    footer.insertBefore(btn, stopBtn);
  }

  // ── File chosen ──────────────────────────────────────────────────

  function _onFileChosen(input) {
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;

    if (file.size > MAX_MB * 1024 * 1024) {
      alert('File too large. Maximum ' + MAX_MB + ' MB allowed.');
      return;
    }

    // Open chatbot if closed
    if (window.chatbot) {
      var open = typeof window.chatbot._isOpen === 'function'
        ? window.chatbot._isOpen()
        : true;
      if (!open && window.chatbot.toggle) window.chatbot.toggle();
    }

    // Store pending file
    _pending = { file: file, overrideActive: false };

    // Show attachment notice in chat
    _botMsg(
      '\uD83D\uDCCE **' + file.name + '** attached. ' +
      'Type your question below and press Send \u2014 ' +
      'e.g. *"Summarise this"*, *"What are the key trends?"*, *"Extract all revenue figures"*'
    );

    // Hint in input placeholder
    var inp = document.getElementById('chatInput');
    if (inp) {
      inp.placeholder = 'Ask about ' + file.name + '\u2026';
      inp.focus();
    }

    // Patch chatbot.send for one call
    _patchSend();
  }

  // ── Patch chatbot.send for one call ─────────────────────────────

  function _patchSend() {
    if (!window.chatbot || !window.chatbot.send) return;
    if (_pending && _pending.overrideActive) return;
    if (_pending) _pending.overrideActive = true;

    var orig = window.chatbot.send;
    window.chatbot.send = function () {
      // Restore immediately
      window.chatbot.send = orig;

      if (!_pending) { orig.call(window.chatbot); return; }

      var inp      = document.getElementById('chatInput');
      var question = (inp && inp.value.trim()) || 'Summarise this file.';
      if (inp) {
        inp.value       = '';
        inp.style.height = 'auto';
        inp.placeholder = 'Ask about any metric or department\u2026';
      }

      var file = _pending.file;
      _pending = null;

      // Show user question in chat
      _userMsg(question);

      // Submit to backend
      _submit(file, question);
    };
  }

  // ── Submit file + question ───────────────────────────────────────

  function _submit(file, question) {
    var typingEl = _typing();

    var fd = new FormData();
    fd.append('file',     file);
    fd.append('question', question);
    var convId = window._chatConvId || null;
    if (convId) fd.append('conversation_id', convId);

    fetch('/api/chat-upload', { method: 'POST', body: fd })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        _rm(typingEl);
        if (d.conversation_id) window._chatConvId = d.conversation_id;
        if (window.chatbot && window.chatbot._renderResponse) {
          window.chatbot._renderResponse(d, question);
        } else {
          _botMsg(d.answer || d.error || 'Could not process file.');
        }
      })
      .catch(function (err) {
        _rm(typingEl);
        _botMsg('Error processing file: ' + err.message);
      });
  }

  // ── DOM helpers ──────────────────────────────────────────────────

  function _msgs() { return document.getElementById('chatMsgs'); }

  function _userMsg(text) {
    var msgs = _msgs(); if (!msgs) return;
    var d = document.createElement('div');
    d.className = 'chat-row-usr';
    d.innerHTML = '<div class="chat-bubble-usr">' + _esc(text) + '</div>';
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
  }

  function _botMsg(text) {
    var msgs = _msgs(); if (!msgs) return;
    var d = document.createElement('div');
    d.className = 'chat-row-bot';
    d.innerHTML =
      '<div class="chat-bot-av">' + _icon() + '</div>' +
      '<div class="chat-bubble-bot">' + _fmt(text) + '</div>';
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
  }

  function _typing() {
    var msgs = _msgs(); if (!msgs) return null;
    var d = document.createElement('div');
    d.className = 'chat-row-bot';
    d.id        = 'chatUploadTyping';
    d.innerHTML =
      '<div class="chat-bot-av">' + _icon() + '</div>' +
      '<div class="chat-dots"><span></span><span></span><span></span></div>';
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
    return d;
  }

  function _rm(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }

  function _icon() {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="2.2">' +
      '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
      '</svg>';
  }

  function _esc(s) {
    return String(s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function _fmt(t) {
    return _esc(t)
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/\n/g, '<br>');
  }

  // ── Init ─────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(_inject, 300);
  });

  return { inject: _inject };

})();
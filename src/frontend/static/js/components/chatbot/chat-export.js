/**
 * chat-export.js — Export chatbot conversation as PDF report
 * ===========================================================
 * Adds an export button to the chatbot header.
 * Uses browser's native print-to-PDF — no external libraries needed.
 *
 * Place at:
 *   src/frontend/static/js/components/chatbot/chat-export.js
 *
 * Add to base.html AFTER chatbot.js:
 *   <script src="/static/js/components/chatbot/chat-export.js"></script>
 */

window.ChatExport = (function () {

  // ── Inject export button into chatbot header ─────────────────────

  function _inject() {
    var hdrBtns = document.querySelector('.chat-hdr-btns');
    if (!hdrBtns || document.getElementById('chatExportBtn')) return;

    var btn = document.createElement('button');
    btn.id        = 'chatExportBtn';
    btn.title     = 'Export conversation as PDF';
    btn.className = 'chat-hdr-btn';
    btn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">' +
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>' +
      '<polyline points="14 2 14 8 20 8"/>' +
      '<line x1="16" y1="13" x2="8" y2="13"/>' +
      '<line x1="16" y1="17" x2="8" y2="17"/>' +
      '<polyline points="10 9 9 9 8 9"/>' +
      '</svg>';
    btn.addEventListener('click', exportPDF);

    // Insert before the clear button (last button)
    var btns = hdrBtns.querySelectorAll('button');
    var clearBtn = btns[btns.length - 1];
    hdrBtns.insertBefore(btn, clearBtn);
  }

  // ── Build print HTML ─────────────────────────────────────────────

  function _buildHTML(msgs) {
    var rows  = Array.from(msgs.children);
    var date  = new Date().toLocaleString('en-US', {
      weekday:'long', year:'numeric', month:'long', day:'numeric',
      hour:'2-digit', minute:'2-digit'
    });

    var html =
      '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<title>AI Analytics Report — ' + date + '</title>' +
      '<style>' +
        'body{font-family:DM Sans,Arial,sans-serif;padding:40px;color:#0f172a;' +
        '     max-width:820px;margin:0 auto;font-size:13px}' +
        'h1{font-size:22px;font-weight:700;color:#1e40af;margin:0 0 4px}' +
        '.subtitle{font-size:11px;color:#64748b;margin-bottom:28px;' +
        '          padding-bottom:12px;border-bottom:2px solid #e2e8f0}' +
        '.msg-usr{background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;' +
        '         padding:10px 14px;margin:16px 0 4px;font-weight:600;color:#1e40af}' +
        '.msg-usr::before{content:"👤  "}' +
        '.msg-bot{background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;' +
        '         padding:10px 14px;margin:4px 0 4px;line-height:1.7}' +
        '.msg-bot::before{content:"🤖  ";font-weight:600;color:#475569}' +
        'table{width:100%;border-collapse:collapse;font-size:11px;margin:8px 0;' +
        '      page-break-inside:avoid}' +
        'th{background:#f1f5f9;padding:6px 8px;text-align:left;font-weight:700;' +
        '   border:1px solid #e2e8f0;color:#475569;font-size:10px;text-transform:uppercase}' +
        'td{padding:5px 8px;border:1px solid #f1f5f9;vertical-align:top}' +
        'tr:nth-child(even) td{background:#f8fafc}' +
        '.cell-up{color:#16a34a;font-weight:600}' +
        '.cell-dn{color:#dc2626;font-weight:600}' +
        '.cell-num{text-align:right}' +
        '.chart-card{margin:8px 0;page-break-inside:avoid;border:1px solid #e2e8f0;' +
        '            border-radius:8px;padding:10px}' +
        'svg{max-width:100%;height:auto}' +
        '.sql-block{background:#f1f5f9;border-radius:6px;padding:8px 10px;' +
        '           font-family:monospace;font-size:10px;color:#475569;' +
        '           margin:4px 0;white-space:pre-wrap;overflow-wrap:break-word}' +
        '.row-badge{font-size:10px;color:#64748b;margin:4px 0}' +
        '.page-break{page-break-before:always}' +
        '@media print{' +
        '  body{padding:20px}' +
        '  .no-print{display:none!important}' +
        '}' +
      '</style></head><body>';

    html += '<h1>Retail Analytics — AI Assistant Report</h1>';
    html += '<div class="subtitle">Generated: ' + date +
            ' &nbsp;|&nbsp; Retail Analytics Dashboard</div>';

    var msgCount = 0;

    rows.forEach(function(row, idx) {

      // User message
      if (row.classList.contains('chat-row-usr')) {
        var bubble = row.querySelector('.chat-bubble-usr');
        if (bubble) {
          html += '<div class="msg-usr">' + _esc(bubble.innerText.trim()) + '</div>';
          msgCount++;
        }
        return;
      }

      // Bot message
      if (row.classList.contains('chat-row-bot')) {
        var bubble = row.querySelector('.chat-bubble-bot');
        if (bubble) {
          var clone = bubble.cloneNode(true);
          // Remove action buttons and SQL details
          ['chat-msg-actions', 'chat-sql-details', 'chat-quick-actions',
           'chat-row-badge'].forEach(function(cls) {
            var el = clone.querySelector('.' + cls);
            if (el) el.remove();
          });
          html += '<div class="msg-bot">' + clone.innerHTML + '</div>';
          msgCount++;
        }
        return;
      }

      // Data table
      if (row.classList.contains('chat-data-table-wrap')) {
        var table = row.querySelector('table');
        if (table) html += '<div style="margin:6px 0">' + table.outerHTML + '</div>';
        return;
      }

      // Chart card
      if (row.classList.contains('chat-chart-card') ||
          (row.querySelector && row.querySelector('svg'))) {
        var svgEl = row.querySelector('svg');
        if (svgEl) {
          html += '<div class="chart-card">' + svgEl.outerHTML + '</div>';
        }
        return;
      }

      // Follow-ups section — skip
      if (row.classList.contains('chat-followups')) return;
    });

    if (msgCount === 0) return null;

    html += '</body></html>';
    return html;
  }

  // ── Public export function ───────────────────────────────────────

  function exportPDF() {
    var msgs = document.getElementById('chatMsgs');
    if (!msgs || msgs.children.length < 2) {
      alert('No conversation to export yet. Ask a question first.');
      return;
    }

    var html = _buildHTML(msgs);
    if (!html) {
      alert('Nothing to export.');
      return;
    }

    var win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      alert('Pop-up blocked. Please allow pop-ups for this site to export PDF.');
      return;
    }

    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();

    // Delay print so styles render first
    setTimeout(function() {
      win.print();
      // Close after print dialog closes (optional)
      // win.close();
    }, 600);
  }

  // ── Helpers ──────────────────────────────────────────────────────

  function _esc(s) {
    return String(s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ── Init ─────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function() {
    setTimeout(_inject, 200);
  });

  return { exportPDF: exportPDF, inject: _inject };

})();

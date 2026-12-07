/* chatbot.js — Genie-powered AI Assistant */
window.chatbot = (function () {

  var _open = false;
  var _context = '';
  var _sending = false;
  var _convId = null;
  var _stats = { count: 0, total: 0, min: Infinity, max: 0 };
  var _pinned = [];
  var _pinOpen = false;
  var _abort = null;
  var _lastBotAnswer = '';
  var _progressDotTimer = null;
  var _progressDotBase = '';
  var _progressDotStep = 0;

  var _chatSessions = [];
  var _historyOpen  = false;
  var _currentSessionId = null;

  try { _pinned = JSON.parse(localStorage.getItem('pinnedInsights') || '[]'); } catch (e) { }
  try { _chatSessions = JSON.parse(localStorage.getItem('chatSessions') || '[]'); } catch (e) { }

  function saveSession() {
  var msgs = document.getElementById('chatMsgs');
  if (!msgs || msgs.children.length < 2) return;
  var firstUsr = document.querySelector('.chat-bubble-usr');
  var title = firstUsr ? firstUsr.innerText.substring(0, 40) + '...' : 'Data Analysis Session';

  // Find existing entry for this live session
  var idx = _currentSessionId
    ? _chatSessions.findIndex(function (s) { return s.id === _currentSessionId; })
    : -1;

  if (idx >= 0) {
    // Same session — update snapshot and bubble to top
    _chatSessions.splice(idx, 1);
    _chatSessions.unshift({ id: _currentSessionId, title: title, html: msgs.innerHTML });
  } else {
    // New session — create one entry and remember its id
    _currentSessionId = Date.now();
    _chatSessions.unshift({ id: _currentSessionId, title: title, html: msgs.innerHTML });
  }

  if (_chatSessions.length > 15) _chatSessions.pop();
  try { localStorage.setItem('chatSessions', JSON.stringify(_chatSessions)); } catch (e) { }
}

  function loadSession(index) {
  var msgs = document.getElementById('chatMsgs');
  if (msgs && _chatSessions[index]) {
    msgs.innerHTML = _chatSessions[index].html;
    _currentSessionId = _chatSessions[index].id;   // ← ADD THIS
    msgs.scrollTop = msgs.scrollHeight;
    if (_historyOpen) toggleHistory();
  }
}

  function toggleHistory() {
    _historyOpen = !_historyOpen;
    var p = document.getElementById('historyPanel');
    if (!p) return;
    p.classList.toggle('open', _historyOpen);
    if (_historyOpen) _renderHistory();
  }

  function _renderHistory() {
    var list = document.getElementById('historyList');
    if (!list) return;
    if (!_chatSessions.length) {
      list.innerHTML = '<div class="pin-empty">No chat history found.</div>';
      return;
    }
    list.innerHTML = _chatSessions.map(function (s, i) {
      var date = new Date(s.id).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return '<div class="pin-item" style="cursor:pointer" onclick="chatbot.loadSession(' + i + ')">' +
        '<div class="pin-ts">' + date + '</div>' +
        '<div class="pin-text">💬 ' + _esc(s.title) + '</div>' +
        '</div>';
    }).join('');
  }

  function clearHistory() {
    _chatSessions = [];
    try { localStorage.setItem('chatSessions', '[]'); } catch (e) { }
    _renderHistory();
  }

  function setContext(ctx) { _context = ctx || ''; }

  function _activeUiContext() {
    var parts = [];
    if (window.Upc3Promo && typeof Upc3Promo.getAssistantContext === 'function') {
      var upc3Ctx = Upc3Promo.getAssistantContext();
      if (upc3Ctx) parts.push(upc3Ctx);
    }
    return parts.join('\n\n');
  }

  function _mergeContext(base, extra) {
    base = base || '';
    extra = extra || '';
    if (!extra) return base;
    if (base.indexOf('[UPC3_PROMO_UI]') >= 0 && extra.indexOf('[UPC3_PROMO_UI]') >= 0) return base;
    return base ? (base + '\n\n' + extra) : extra;
  }

  /* ── TOGGLE ── */
  function toggle() {
    _open = !_open;
    var p = document.getElementById('chatPanel');
    var tb = document.getElementById('chatTaskbar');
    var dot = document.getElementById('chatUnreadDot');
    if (p) p.classList.toggle('chat-hidden', !_open);
    if (tb) tb.classList.toggle('chat-taskbar-hidden', _open);
    if (_open && dot) dot.classList.remove('on');
    if (_open) { var inp = document.getElementById('chatInput'); if (inp) inp.focus(); }
  }

  /* ── ASK ── */
  function ask(question, pageContext) {
    if (!_open) { toggle(); setTimeout(function () { _doSend(question, pageContext || ''); }, 220); }
    else { _doSend(question, pageContext || ''); }
  }

  /* ── SEND from textarea ── */
  function send() {
    var input = document.getElementById('chatInput');
    if (!input || !input.value.trim()) return;
    var q = input.value.trim();
    input.value = '';
    input.style.height = 'auto';
    _doSend(q);
  }


  function _renderProgressDots() {
    var el = document.querySelector('#chatTyping .chat-progress-text');
    if (!el || !_progressDotBase) return;
    _progressDotStep = (_progressDotStep % 3) + 1;
    el.textContent = _progressDotBase + '.'.repeat(_progressDotStep);
  }

  function _stopProgressDots() {
    if (_progressDotTimer) clearInterval(_progressDotTimer);
    _progressDotTimer = null;
    _progressDotBase = '';
    _progressDotStep = 0;
  }

  function _setProgress(text) {
    var el = document.querySelector('#chatTyping .chat-progress-text');
    if (el && text) {
      _progressDotBase = text;
      _progressDotStep = 0;
      _renderProgressDots();
      if (!_progressDotTimer) _progressDotTimer = setInterval(_renderProgressDots, 450);
    }
    var msgs = document.getElementById('chatMsgs');
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }

  function _parseSseBlock(block) {
    var lines = block.split('\n');
    var eventName = 'message';
    var dataLines = [];
    lines.forEach(function(line) {
      if (line.indexOf('event:') === 0) eventName = line.slice(6).trim();
      else if (line.indexOf('data:') === 0) dataLines.push(line.slice(5).trim());
    });
    return { event: eventName, data: dataLines.join('\n') };
  }

  function _sendStreaming(payload, displayQuestion, t0) {
    _setProgress('Refining the Question');

    fetch('/api/genie/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: _abort.signal
    })
      .then(function(r) {
        if (!r.ok) throw new Error('AI stream failed: ' + r.status);
        if (!r.body || !window.ReadableStream) return r.json();

        var reader = r.body.getReader();
        var decoder = new TextDecoder('utf-8');
        var buffer = '';
        var finalPayload = null;

        function pump() {
          return reader.read().then(function(result) {
            if (result.done) return finalPayload;
            buffer += decoder.decode(result.value, { stream: true });
            var parts = buffer.split('\n\n');
            buffer = parts.pop();
            parts.forEach(function(part) {
              if (!part.trim()) return;
              var evt = _parseSseBlock(part);
              if (evt.event === 'status') {
                _setProgress(evt.data);
              } else if (evt.event === 'final') {
                try { finalPayload = JSON.parse(evt.data); }
                catch (e) { finalPayload = { error: evt.data, rows: [], followups: [] }; }
              }
            });
            return pump();
          });
        }
        return pump();
      })
      .then(function(d) {
        _updateStats((Date.now() - t0) / 1000);
        _stopProgressDots();
        var el = document.getElementById('chatTyping'); if (el) el.remove();
        if (!d) d = { error: 'No response received from AI service.', rows: [], followups: [] };
        if (d.conversation_id) _convId = d.conversation_id;
        _renderGenieResponse(d, displayQuestion);
      })
      .catch(function(err) {
        _stopProgressDots();
        var el = document.getElementById('chatTyping'); if (el) el.remove();
        if (err && err.name === 'AbortError') return;
        addMsg('Could not reach AI service.', 'bot', displayQuestion);
      })
      .finally(function() { _sending = false; _abort = null; _toggleStopBtn(false); });
  }

  /* ── CORE SEND ── */
 function _doSend(q, pageContext) {
    if (_sending || !q.trim()) return;

    /* Build fresh context from current filter state */
    var ctx = pageContext || _context || '';
    if (!pageContext) ctx = _mergeContext(ctx, _activeUiContext());
    if (!pageContext && window.PAGE_FILTER_CONFIG) {
      var cfg = window.PAGE_FILTER_CONFIG;
      var periodEl = document.getElementById('uf_period');
      var compEl   = document.getElementById('uf_comparison') || document.getElementById('uf_vendor_comparison');
      var periodVal   = (periodEl && periodEl.value) || cfg.time_period || 'year_to_date';
      var periodLabel = periodEl ? periodEl.options[periodEl.selectedIndex].text
                      : { 'year_to_date':'Year to Date','last_52_weeks':'Last 52 Weeks',
                          'last_26_weeks':'Last 26 Weeks','last_12_weeks':'Last 12 Weeks' }[periodVal] || periodVal;
      var compLabel = compEl ? compEl.options[compEl.selectedIndex].text : '';

      ctx += ' | Filter Period: ' + periodLabel + ' (' + periodVal + ')';
      if (compLabel) ctx += ' | Comparison: ' + compLabel + ' (' + ((compEl && compEl.value) || '') + ')';
    }

    _sending = true;
    addMsg(q, 'usr');
    var t0 = Date.now();
    var msgs = document.getElementById('chatMsgs');
    var typingEl = document.createElement('div');
    typingEl.className = 'chat-row-bot';
    typingEl.id = 'chatTyping';
    typingEl.innerHTML = '<div class="chat-bot-av">' + _botIcon() + '</div>' +
      '<div class="chat-bubble-bot chat-progress-bubble" style="font-size:12px;color:#475569">' +
      '<span class="chat-progress-text">Refining the Question...</span></div>';
    if (msgs) { msgs.appendChild(typingEl); msgs.scrollTop = msgs.scrollHeight; }

    _abort = new AbortController();
    _toggleStopBtn(true);

    _sendStreaming({
      question:        q,
      conversation_id: _convId || null,
      page_context:    ctx
    }, q, t0);
  }
  /* ── SEND WITH CUSTOM DISPLAY MESSAGE ── */
  /* Used by contextual_agent to show clean message while sending full internal prompt */
  function _sendWithDisplay(internalPrompt, displayMsg, pageContext) {
    if (_sending) return;
    _sending = true;

    /* Show the clean display message in chat */
    addMsg(displayMsg, 'usr');

    var t0 = Date.now();
    var msgs = document.getElementById('chatMsgs');
    var typingEl = document.createElement('div');
    typingEl.className = 'chat-row-bot';
    typingEl.id = 'chatTyping';
    typingEl.innerHTML = '<div class="chat-bot-av">' + _botIcon() + '</div>' +
      '<div class="chat-bubble-bot chat-progress-bubble" style="font-size:12px;color:#475569">' +
      '<span class="chat-progress-text">Refining the Question...</span></div>';
    if (msgs) { msgs.appendChild(typingEl); msgs.scrollTop = msgs.scrollHeight; }

    _abort = new AbortController();
    _toggleStopBtn(true);

    _sendStreaming({
      question:        internalPrompt,
      conversation_id: _convId || null,
      page_context:    _mergeContext(pageContext || _context || '', _activeUiContext())
    }, displayMsg, t0);
  }

  /* ── RENDER GENIE RESPONSE ── */
  function _renderGenieResponse(d, question) {
    var rawAnswer = (d.answer || d.error || 'No response received. Please try again.').trim();
    var rows = d.rows || [];

    /* Strip chart spec from answer BEFORE rendering bubble */
    var answer    = rawAnswer;
    var chartSpec = null;
    if (window.ChatCharts && window.ChatCharts.parseChartBlock) {
      var parsed = ChatCharts.parseChartBlock(rawAnswer);
      if (parsed) { answer = parsed.cleanAnswer; chartSpec = parsed.spec; }
    }
    _lastBotAnswer = answer;

    var msgs = document.getElementById('chatMsgs');
    if (!msgs) return;

    /* 1. Answer bubble */
    var div = document.createElement('div');
    div.className = 'chat-row-bot';
    div.innerHTML =
      '<div class="chat-bot-av">' + _botIcon() + '</div>' +
      '<div class="chat-bubble-bot" data-raw="' + _esc(answer) + '" data-q="' + _esc(question) + '">' +
      _parseAndFormat(answer) +
      '<div class="chat-msg-actions">' +
      '<button class="chat-action-btn" onclick="chatbot.copyMsg(this)">Copy</button>' +
      '<button class="chat-action-btn" onclick="chatbot.pinMessage(this)">Pin</button>' +
      '</div>' +
      '</div>';
    msgs.appendChild(div);

    /* 2. Data table */
    if (rows.length) {
      _renderGenieTable(rows, msgs);
    }

    /* 3. Chart — render spec already parsed above */
    if (chartSpec && window.ChatCharts) {
      ChatCharts.renderSpec(chartSpec, msgs);
    }

    /* 4. Follow-up questions — rendered from LLM-provided suggestions */
    _renderFollowUps(d.followups, msgs);

    /* Save session after every response so history is always current */
    saveSession();

    /* Scroll after chart DOM settles */
    setTimeout(function() { msgs.scrollTop = msgs.scrollHeight; }, 80);
  }

  /* ── FOLLOW-UP QUESTION CHIPS (LLM-generated) ── */
  function _renderFollowUps(followups, msgs) {
    if (!followups || !followups.length) return;
    /* Heading */
    var heading = document.createElement('div');
    heading.style.cssText = 'font-size:10.5px;font-weight:700;color:#94a3b8;' +
      'text-transform:uppercase;letter-spacing:0.06em;margin-top:12px;margin-bottom:4px;padding-left:2px';
    heading.textContent = 'Potential follow-up questions';
    msgs.appendChild(heading);
    var chips = document.createElement('div');
    chips.className = 'chat-followups';
    chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;padding:0 0 4px';
    followups.forEach(function(s) {
      var btn = document.createElement('button');
      btn.textContent = s;
      btn.style.cssText = 'padding:4px 10px;border-radius:20px;border:1px solid #e2e8f0;' +
        'background:#f8fafc;color:#475569;font-size:11px;cursor:pointer;' +
        'font-family:DM Sans,sans-serif;white-space:nowrap';
      btn.addEventListener('mouseover', function(){ this.style.background='#eff6ff'; this.style.borderColor='#2563eb'; this.style.color='#2563eb'; });
      btn.addEventListener('mouseout',  function(){ this.style.background='#f8fafc'; this.style.borderColor='#e2e8f0'; this.style.color='#475569'; });
      btn.addEventListener('click', function(){ chatbot.ask(s); });
      chips.appendChild(btn);
    });
    msgs.appendChild(chips);
  }

  /* ── FALLBACK BAR CHART (used if chat-charts.js not loaded) ── */
  function _renderGenieChart(rows, question, msgs) {
    var keys = Object.keys(rows[0]);
    var labelKey = null;
    var namePref = ['name','department','category','class','vendor','product','store','item','desc'];
    for (var ni = 0; ni < namePref.length; ni++) {
      var found = keys.find(function(k){ return k.toLowerCase().indexOf(namePref[ni]) !== -1 && k.toLowerCase().indexOf('_id') === -1; });
      if (found) { labelKey = found; break; }
    }
    if (!labelKey) {
      labelKey = keys.find(function(k) {
        var v = String(rows[0][k] || '');
        return isNaN(parseFloat(v)) || v.trim() === '';
      });
    }
    if (!labelKey) return;

    var valPref = [
    'net_amt','net_amt_cy','cy_revenue','revenue_cy','revenue_2026','cy_net_amt',
    'sales','revenue','amount','total_revenue','net_sales',
    'item_qty','item_qty_cy','cy_units','units_cy','units','qty','volume',
    'agp_amt','agp_dollar','agp_cy','cy_agp',
    'pct_change','yoy_growth_pct','dept_yoy_growth','class_yoy_growth',
    'yoy_pct','growth_pct','pct_chg','change_pct',
    'agp_pct','agp_rate','market_share','pct','rate'
];  // ← add growth, yoy, change
    var valueKey = null;
    var qLow = question.toLowerCase();
    if (/unit|qty|volume/i.test(qLow))        valPref = ['units','item_qty','qty'].concat(valPref);
    if (/agp|contribution|margin/i.test(qLow)) valPref = ['agp_amt','agp_dollar','agp_pct','agp_rate'].concat(valPref);
    if (/market.?share/i.test(qLow))           valPref = ['market_share'].concat(valPref);
    for (var vi = 0; vi < valPref.length; vi++) {
      var vf = keys.find(function(k){ return k.toLowerCase().indexOf(valPref[vi]) !== -1; });
      if (vf && vf !== labelKey && !isNaN(parseFloat(rows[0][vf]))) { valueKey = vf; break; }
    }
    if (!valueKey) {
      valueKey = keys.find(function(k){
        return k !== labelKey && !isNaN(parseFloat(rows[0][k])) && isFinite(parseFloat(rows[0][k]));
      });
    }
    if (!valueKey) return;

    var value2Key = null;
    if (valueKey.slice(-3) === '_P2' && keys.indexOf(valueKey.slice(0,-3)+'_P1') !== -1)
      value2Key = valueKey.slice(0,-3)+'_P1';
    else if (keys.indexOf(valueKey+'_LY') !== -1)
      value2Key = valueKey+'_LY';

    var data = rows.slice(0, 10).map(function(r) {
      var lbl = String(r[labelKey] || '').replace(/^\d+\s*[-–—]\s*/,'').replace(/^(DEPARTMENT|CATEGORY|CLASS|VENDOR)\s+/i,'').trim();
      return { name: lbl || String(r[labelKey] || ''), val: parseFloat(r[valueKey]) || 0, val2: value2Key ? (parseFloat(r[value2Key]) || 0) : null };
    }).filter(function(d){ return d.val !== 0 && d.name; });

    if (data.every(function(d){ return !isNaN(parseFloat(d.name)); }) || data.length < 2) return;

    var isPct = /pct|rate|share|%/i.test(valueKey);
    var isUnits = /unit|qty|quantity/i.test(valueKey) && !/amt|amount|cost|price|revenue|sales|agp|markdown|allowance/i.test(valueKey);
    function fmtV(v) {
      if (!isFinite(v)) return '—';
      if (isPct) return v.toFixed(1) + '%';
      var a = Math.abs(v), prefix = isUnits ? '' : '$';
      if (a >= 1e9) return prefix + (v/1e9).toFixed(2) + 'B';
      if (a >= 1e6) return prefix + (v/1e6).toFixed(2) + 'M';
      if (a >= 1e3) return prefix + (v/1e3).toFixed(1) + 'K';
      return prefix + v.toFixed(1);
    }

    var allVals = data.map(function(d){ return d.val; });
    if (value2Key) allVals = allVals.concat(data.map(function(d){ return d.val2||0; }));
    var maxV = Math.max.apply(null, allVals.filter(function(v){ return v>0; })) || 1;
    var chartTitle = _prettyKey(valueKey) + (value2Key ? ' vs ' + _prettyKey(value2Key) : '');
    var barH = 22, gap = value2Key ? 8 : 14, nameW = 110, valW = 70, trackW = 240;
    var svgH = data.length * (value2Key ? barH*2+gap+10 : barH+gap) + 36;
    var svgW = nameW + trackW + valW + 16;

    var s = '<svg width="100%" viewBox="0 0 ' + svgW + ' ' + svgH + '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:DM Sans,sans-serif">';
    s += '<text x="0" y="14" font-size="11" font-weight="700" fill="#0f172a">' + _esc(chartTitle) + '</text>';
    if (value2Key) {
      s += '<rect x="' + (svgW-120) + '" y="5" width="8" height="8" rx="2" fill="#2563eb"/><text x="' + (svgW-109) + '" y="13" font-size="9" fill="#475569">CY</text>';
      s += '<rect x="' + (svgW-90) + '" y="5" width="8" height="8" rx="2" fill="#cbd5e1"/><text x="' + (svgW-79) + '" y="13" font-size="9" fill="#475569">LY</text>';
    }
    data.forEach(function(d, i) {
      var rowH = value2Key ? barH*2+gap+10 : barH+gap, y = 26 + i * rowH;
      s += '<rect x="0" y="' + (y-2) + '" width="' + svgW + '" height="' + (rowH-4) + '" fill="' + (i%2===0?'#f8fafc':'#fff') + '" rx="4"/>';
      s += '<text x="0" y="' + (y+barH-6) + '" font-size="10" fill="#334155" font-weight="500">' + _esc(d.name.slice(0,16) + (d.name.length>16?'…':'')) + '</text>';
      var cyW = Math.max(3, Math.round(d.val/maxV*trackW));
      s += '<rect x="' + nameW + '" y="' + y + '" width="' + trackW + '" height="' + barH + '" fill="#f1f5f9" rx="4"/>';
      s += '<rect x="' + nameW + '" y="' + y + '" width="' + cyW + '" height="' + barH + '" fill="#2563eb" rx="4"/>';
      s += '<text x="' + (nameW+trackW+6) + '" y="' + (y+barH-5) + '" font-size="10" font-weight="600" fill="#0f172a">' + fmtV(d.val) + '</text>';
      if (value2Key && d.val2 !== null) {
        var lyW = Math.max(3, Math.round(d.val2/maxV*trackW)), lyY = y + barH + 3;
        s += '<rect x="' + nameW + '" y="' + lyY + '" width="' + trackW + '" height="' + (barH-6) + '" fill="#f1f5f9" rx="3"/>';
        s += '<rect x="' + nameW + '" y="' + lyY + '" width="' + lyW + '" height="' + (barH-6) + '" fill="#cbd5e1" rx="3"/>';
        s += '<text x="' + (nameW+trackW+6) + '" y="' + (lyY+barH-9) + '" font-size="9" fill="#64748b">' + fmtV(d.val2) + '</text>';
        if (d.val2 > 0) {
          var chg = (d.val-d.val2)/Math.abs(d.val2)*100, pos = chg>=0;
          s += '<text x="' + (nameW+cyW+4) + '" y="' + (y+barH-5) + '" font-size="9" font-weight="700" fill="' + (pos?'#16a34a':'#dc2626') + '">' + (pos?'+':'') + chg.toFixed(1) + '%</text>';
        }
      }
    });
    s += '</svg>';
    var cd = document.createElement('div');
    cd.style.cssText = 'background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin-top:8px;overflow-x:auto';
    cd.innerHTML = s;
    msgs.appendChild(cd);
  }

  /* ── GENIE DATA TABLE ── */
  function _renderGenieTable(rows, msgs) {
    if (!rows.length) return;
    var keys = Object.keys(rows[0]);
    var wrap = document.createElement('div');
    wrap.className = 'chat-data-table-wrap';
    var thead = '<thead><tr>' + keys.map(function(k){ return '<th>' + _esc(_prettyKey(k)) + '</th>'; }).join('') + '</tr></thead>';
    var tbody = '<tbody>' + rows.slice(0,20).map(function(r){
      return '<tr>' + keys.map(function(k){
        return '<td class="' + _cellClass(r[k],k) + '">' + _fmtCell(r[k],k) + '</td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody>';
    var note = rows.length > 20 ? '<div class="chat-table-note">Showing 20 of ' + rows.length + ' rows</div>' : '';
    wrap.innerHTML = '<div class="chat-table-scroll"><table class="chat-ai-table">' + thead + tbody + '</table></div>' + note;
    msgs.appendChild(wrap);
  }

  /* ── ADD MESSAGE ── */
  function addMsg(text, role, question) {
    if (role === 'bot') {
      var msgs = document.getElementById('chatMsgs');
      if (!msgs) return;
      var div = document.createElement('div');
      div.className = 'chat-row-bot';
      div.innerHTML = '<div class="chat-bot-av">' + _botIcon() + '</div>' +
        '<div class="chat-bubble-bot" data-raw="' + _esc(text) + '"' +
        (question ? ' data-q="' + _esc(question) + '"' : '') + '>' +
        _parseAndFormat(text) + '</div>';
      msgs.appendChild(div);
      msgs.scrollTop = msgs.scrollHeight;
      return;
    }
    var msgs = document.getElementById('chatMsgs');
    if (!msgs) return;
    var div = document.createElement('div');
    div.className = 'chat-row-usr';
    var cleanText = String(text).split('[HIDDEN_PAYLOAD]')[0].replace('[NEW_SESSION]', '').trim();
    div.innerHTML = '<div class="chat-bubble-usr">' + _esc(cleanText) + '</div>';
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    if (!_open) { var dot = document.getElementById('chatUnreadDot'); if (dot) dot.classList.add('on'); }
  }

  /* ── COPY ── */
  function copyMsg(btn) {
    var bubble = btn.closest('.chat-bubble-bot');
    var text = bubble.getAttribute('data-raw') || bubble.innerText.replace(/Copy|Pin/g, '').trim();
    navigator.clipboard.writeText(text).then(function () {
      btn.textContent = 'Copied ✓';
      setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
    });
  }

  /* ── PIN ── */
  function pinMessage(btn) {
    var bubble = btn.closest('.chat-bubble-bot');
    var text = bubble.getAttribute('data-raw') || '';
    var q = bubble.getAttribute('data-q') || '';
    _pinned.unshift({
      ts: new Date().toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
      text: text.slice(0, 300), question: q
    });
    if (_pinned.length > 20) _pinned.pop();
    try { localStorage.setItem('pinnedInsights', JSON.stringify(_pinned)); } catch (e) { }
    btn.textContent = 'Pinned ✓'; btn.classList.add('pinned'); btn.disabled = true;
    _pinBadge();
  }

  function togglePins() {
    _pinOpen = !_pinOpen;
    var p = document.getElementById('pinPanel');
    if (!p) return;
    p.classList.toggle('open', _pinOpen);
    if (_pinOpen) _renderPins();
  }
  function _renderPins() {
    var list = document.getElementById('pinList');
    if (!list) return;
    if (!_pinned.length) {
      list.innerHTML = '<div class="pin-empty">No pinned insights yet.<br>Use the Pin button on any AI response.</div>';
      return;
    }
    list.innerHTML = _pinned.map(function(p,i){
      return '<div class="pin-item"><div class="pin-ts">' + p.ts + '</div>' +
        '<div class="pin-text">' + _esc(p.text) + '</div>' +
        '<div class="pin-actions">' +
        '<button class="pin-ask-btn" onclick="chatbot.ask(' + JSON.stringify(p.question || p.text.slice(0,80)) + ')">Ask again</button>' +
        '<button class="pin-del-btn" onclick="chatbot.deletePin(' + i + ')">Remove</button>' +
        '</div></div>';
    }).join('');
  }
  function deletePin(i) { _pinned.splice(i,1); try { localStorage.setItem('pinnedInsights',JSON.stringify(_pinned)); } catch(e){} _renderPins(); _pinBadge(); }
  function clearPins() { _pinned=[]; try { localStorage.setItem('pinnedInsights','[]'); } catch(e){} _renderPins(); _pinBadge(); }
  function _pinBadge() {
    var b = document.getElementById('pinBadge');
    if (b) { b.textContent = _pinned.length || ''; b.classList.toggle('on', _pinned.length > 0); }
  }

  /* ── STATS ── */
  function _updateStats(rt) {
    _stats.count++; _stats.total += rt;
    if (rt < _stats.min) _stats.min = rt;
    if (rt > _stats.max) _stats.max = rt;
    var el = document.getElementById('chatStatsBar');
    if (el) el.innerHTML = 'Questions: <strong>' + _stats.count + '</strong> &nbsp;' +
      'Avg: <strong>' + (_stats.total/_stats.count).toFixed(1) + ' s</strong> &nbsp;' +
      'Min: <strong>' + _stats.min.toFixed(1) + ' s</strong> &nbsp;' +
      'Max: <strong>' + _stats.max.toFixed(1) + ' s</strong>';
  }

  /* ── CLEAR ── */
  function clear(saveCurrent) {
    if (saveCurrent === true) saveSession();
    var msgs = document.getElementById('chatMsgs');
    if (msgs) msgs.innerHTML = '';
    _stats = { count:0, total:0, min:Infinity, max:0 };
    var prevId = _convId; _convId = null;
    _currentSessionId = null;
    var el = document.getElementById('chatStatsBar');
    if (el) el.innerHTML = 'Questions: <strong>0</strong>';
    fetch('/api/clear', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({conversation_id:prevId}) }).catch(function(){});
  }

  /* ── FORMAT ── */
  function _parseAndFormat(text) {
    if (!text) return '';
    if (text.indexOf('|') > -1 && text.indexOf('---') > -1) {
      var lines = text.split('\n');
      var tableLines=[], before=[], after=[], inTable=false, doneTable=false;
      lines.forEach(function(l){
        if (!doneTable && (l.trim().startsWith('|') || l.trim().match(/^\|?[-: ]+\|/))) { inTable=true; tableLines.push(l); }
        else if (inTable) { doneTable=true; after.push(l); }
        else if (!inTable) before.push(l);
        else after.push(l);
      });
      if (tableLines.length > 2) {
        var rows = tableLines.filter(function(l){ return !l.trim().match(/^\|?[-: |]+$/); });
        var html = '';
        if (before.length) html += _formatBasic(before.join('\n')) + '<br>';
        html += '<div class="chat-table-wrap"><table class="chat-ai-table">';
        rows.forEach(function(row,ri){
          var cells = row.replace(/^\||\|$/g,'').split('|').map(function(c){ return c.trim(); });
          if (ri===0) { html += '<thead><tr>' + cells.map(function(c){ return '<th>'+_esc(c)+'</th>'; }).join('') + '</tr></thead><tbody>'; }
          else {
            html += '<tr>' + cells.map(function(c,ci){
              var cls='';
              if (ci>0 && c.includes('+') && c.includes('%')) cls=' class="cell-up"';
              else if (ci>0 && c.includes('-') && c.includes('%')) cls=' class="cell-dn"';
              return '<td'+cls+'>'+_esc(c)+'</td>';
            }).join('') + '</tr>';
          }
        });
        html += '</tbody></table></div>';
        if (after.length) html += '<br>' + _formatBasic(after.join('\n'));
        return html;
      }
    }
    return _formatBasic(text);
  }

  function _formatBasic(t) {
    return _esc(t)
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/^\s*[-•]\s+/gm, '<br>&bull; ')
      .replace(/^\s*(\d+)\.\s+/gm, '<br>$1. ')
      .replace(/\n{2,}/g, '<br><br>')
      .replace(/\n/g, '<br>');
  }

  /* ── HELPERS ── */
  function _prettyKey(k) {
    return String(k).replace(/_/g,' ')
      .replace(/\b(amt|p2|p1|pct|nbr)\b/gi, function(m){ return {amt:'Amount',p2:'CY',p1:'LY',pct:'%',nbr:'No.'}[m.toLowerCase()]||m; })
      .replace(/\b\w/g, function(c){ return c.toUpperCase(); });
  }

  /* ID-like columns (codes, keys, counters) — never scale, never currency-format */
  var _ID_COL_RE = /(^|_)(id|cd|nbr|rank|upc|week|year|qtr|quarter|period|code)(_|$)/i;
  /* Quantity columns — scale with K/M/B but no "$" prefix (units, not currency) */
  var _UNIT_COL_RE = /unit|qty|quantity/i;
  var _CURRENCY_OVERRIDE_RE = /amt|amount|cost|price|revenue|sales|agp|markdown|allowance/i;

  function _fmtCell(v, k) {
    if (v===null||v===undefined||v==='') return '—';
    var n=parseFloat(v), kl=String(k).toLowerCase();
    if (!isNaN(n)) {
      if (_ID_COL_RE.test(kl) && !/pct|rate|chg|growth|change/.test(kl)) return n.toLocaleString('en-US');
      if (kl.includes('pct')||kl.includes('rate')||kl.includes('share')) return n.toFixed(2)+'%';
      var isUnits = _UNIT_COL_RE.test(kl) && !_CURRENCY_OVERRIDE_RE.test(kl);
      var prefix = isUnits ? '' : '$';
      var a=Math.abs(n);
      if (a>=1e9) return prefix+(n/1e9).toFixed(2)+'B';
      if (a>=1e6) return prefix+(n/1e6).toFixed(2)+'M';
      if (a>=1e3) return prefix+(n/1e3).toFixed(1)+'K';
      if (a>0&&a<1) return n.toFixed(4);
      return n.toLocaleString('en-US');
    }
    return _esc(String(v));
  }

  function _cellClass(v, k) {
    var n=parseFloat(v); if (isNaN(n)) return '';
    var kl=String(k).toLowerCase();
    if (kl.includes('chg')||kl.includes('growth')||kl.includes('change')) return n>=0?'cell-up':'cell-dn';
    return 'cell-num';
  }

  function _botIcon() {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  }

  function _esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  /* ── STOP ── */
  function stop() {
    if (_abort) { _abort.abort(); _abort=null; }
    _sending=false;
    _stopProgressDots();
    var el=document.getElementById('chatTyping'); if (el) el.remove();
    _toggleStopBtn(false);
    addMsg('Response stopped.','bot');
  }

  function _toggleStopBtn(show) {
    var stopBtn=document.getElementById('chatStopBtn');
    var sendBtn=document.getElementById('chatSendBtn');
    if (stopBtn) stopBtn.style.display=show?'flex':'none';
    if (sendBtn) sendBtn.style.display=show?'none':'flex';
  }

  document.addEventListener('DOMContentLoaded', _pinBadge);

  return {
    toggle, ask, send, stop, setContext, clear, copyMsg, pinMessage,
    togglePins, deletePin, clearPins,
    loadSession, toggleHistory, clearHistory,
    /* Exposed for chat-upload.js and chat-export.js */
    _renderResponse:    _renderGenieResponse,
    _sendWithDisplay:   _sendWithDisplay,
    _isOpen: function() { return _open; }
  };
})();

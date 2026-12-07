/**
 * chat-charts.js — LLM-driven chart renderer for AI chatbot
 * ==========================================================
 * The LLM embeds a chart spec in its answer like:
 *
 *   ```chart
 *   {"type":"bar","title":"Revenue by Department",
 *    "labels":["Dept 1","Dept 2"],
 *    "values":[42000,31000],
 *    "values2":[38000,29000],"label2":"LY"}
 *   ```
 *
 * This file:
 *   1. Intercepts the answer text before it renders in the bubble
 *   2. Strips the ```chart block from the answer
 *   3. Renders the chart below the answer bubble
 *
 * Place at:
 *   src/frontend/static/js/components/chatbot/chat-charts.js
 */

window.ChatCharts = (function () {

  var COLORS = [
    '#2563eb','#7c3aed','#0891b2','#059669',
    '#d97706','#dc2626','#db2777','#65a30d',
    '#0284c7','#9333ea'
  ];

  // ── Parse chart spec from LLM answer ────────────────────────────

  /**
   * Extract ```chart ... ``` block from answer text.
   * Returns { spec, cleanAnswer } or null if no chart block found.
   */
function parseChartBlock(answer) {
  var match = answer.match(/```chart\s*([\s\S]*?)```/i);
  if (!match) return null;
  try {
    var raw = match[1].trim()
      .replace(/^\{\{/, '{').replace(/\}\}$/, '}');  // fix GPT-4o double-brace leak
    var spec = JSON.parse(raw);
    var cleanAnswer = answer.replace(match[0], '').trim();
    return { spec: spec, cleanAnswer: cleanAnswer };
  } catch (e) {
    return null;
  }
}

  // ── Format helpers ───────────────────────────────────────────────

  function _esc(s) {
    return String(s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function _fmt(v, isPct, isUnits) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var n = parseFloat(v);
    if (isPct) return n.toFixed(1) + '%';
    var a = Math.abs(n), sign = n < 0 ? '-' : '';
    var prefix = isUnits ? '' : '$';
    if (a >= 1e9) return sign + prefix + (a/1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + prefix + (a/1e6).toFixed(2) + 'M';
    if (a >= 1e3) return sign + prefix + (a/1e3).toFixed(1) + 'K';
    return sign + prefix + a.toFixed(1);
  }

  /* Detect whether a chart's values represent units/quantities rather than
     currency, from its title/labels — the LLM doesn't reliably set an
     explicit flag, but "units"/"qty" in the title is a strong signal, and
     "Units 2.3K" should never get a "$" prefix while "Revenue 2.3M" should. */
  function _isUnitsSpec(spec) {
    if (typeof spec.is_units === 'boolean') return spec.is_units;
    if (spec.metric_type) return String(spec.metric_type).toLowerCase() === 'units';

    /* Prefer explicit series/y-axis labels over the title. A title like
       "Sales vs Units" contains the word Sales, but a chart with
       label1="CY Units" and label2="LY Units" is still a units chart. */
    var labelText = [spec.label1, spec.label2, spec.y_label].filter(Boolean).join(' ');
    if (/\bunits?\b|\bqty\b|\bquantity\b|\bitem_qty\b/i.test(labelText) &&
        !/revenue|sales|\$|price|cost|amount|amt|margin|agp|markdown/i.test(labelText)) {
      return true;
    }

    var titleText = String(spec.title || '');
    if (!/\bunits?\b|\bqty\b|\bquantity\b|\bitem_qty\b/i.test(titleText)) return false;
    return !/revenue|sales|\$|price|cost|amount|amt|margin|agp|markdown/i.test(titleText);
  }

  // ── BAR CHART ────────────────────────────────────────────────────

  function _bar(spec) {
    var labels  = spec.labels  || [];
    var vals    = spec.values  || [];
    var vals2   = spec.values2 || null;
    var isPct   = spec.is_pct  || false;
    var isUnits = _isUnitsSpec(spec);
    var label1  = spec.label1  || 'CY';
    var label2  = spec.label2  || 'LY';

    var n = Math.min(labels.length, vals.length, 10);
    var allVals = vals.slice(0,n);
    if (vals2) allVals = allVals.concat(vals2.slice(0,n));
    var maxV = Math.max.apply(null, allVals.filter(function(v){ return v > 0; })) || 1;

    var barH = 26, gap = vals2 ? 8 : 14, nameW = 96, chgW = vals2 ? 48 : 0, valW = 72, trackW = vals2 ? 300 : 348;
    var rowH  = vals2 ? barH*2+gap+8 : barH+gap;
    var topPad = vals2 ? 44 : 28;  /* extra top space for title + legend */
    var svgH  = n * rowH + topPad + 8;
    var svgW  = nameW + trackW + chgW + valW + 16;

    var s = '<svg width="100%" viewBox="0 0 ' + svgW + ' ' + svgH +
            '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:DM Sans,sans-serif">';
    /* Title on its own line */
    s += '<text x="0" y="14" font-size="11" font-weight="700" fill="#0f172a">' + _esc(spec.title||'') + '</text>';
    /* Legend on separate line below title */
    if (vals2) {
      var leg1W = label1.length * 7 + 24; /* approximate text width + icon + gap */
      s += '<rect x="0" y="22" width="8" height="8" rx="2" fill="#2563eb"/>';
      s += '<text x="12" y="30" font-size="9" fill="#475569">' + _esc(label1) + '</text>';
      s += '<rect x="' + leg1W + '" y="22" width="8" height="8" rx="2" fill="#cbd5e1"/>';
      s += '<text x="' + (leg1W + 12) + '" y="30" font-size="9" fill="#475569">' + _esc(label2) + '</text>';
    }

    for (var i = 0; i < n; i++) {
      var y   = topPad + i * rowH;
      var val = parseFloat(vals[i]) || 0;
      var v2  = vals2 ? (parseFloat(vals2[i]) || 0) : null;
      var cleanStr = String(labels[i] || '').replace(/^\d+\s*[\u2013\u2014\-]\s*/, '').trim();
      var nm  = cleanStr.slice(0,18) + (cleanStr.length>18?'…':'');

      s += '<rect x="0" y="' + (y-2) + '" width="' + svgW + '" height="' + (rowH-4) +
           '" fill="' + (i%2===0?'#f8fafc':'#fff') + '" rx="4"/>';
      var tipAttr = cleanStr.length > 18 ? ' data-tooltip="' + _esc(cleanStr) + '"' : '';
      s += '<text x="0" y="' + (y+barH-6) + '" font-size="10" fill="#334155" font-weight="500"' + tipAttr + '>' +
           _esc(nm) + '</text>';

      var cyW = Math.max(3, Math.round(val/maxV*trackW));
      s += '<rect x="' + nameW + '" y="' + y + '" width="' + trackW + '" height="' + barH +
           '" fill="#f1f5f9" rx="4"/>';
      s += '<rect x="' + nameW + '" y="' + y + '" width="' + cyW + '" height="' + barH +
           '" fill="#2563eb" rx="4"/>';
      s += '<text x="' + (svgW-2) + '" y="' + (y+barH-5) +
           '" text-anchor="end" font-size="10" font-weight="600" fill="#0f172a">' + _fmt(val,isPct,isUnits) + '</text>';

      if (vals2 && v2 !== null) {
        var lyW = Math.max(3, Math.round(v2/maxV*trackW));
        var lyY = y + barH + 3;
        s += '<rect x="' + nameW + '" y="' + lyY + '" width="' + trackW + '" height="' + (barH-6) +
             '" fill="#f1f5f9" rx="3"/>';
        s += '<rect x="' + nameW + '" y="' + lyY + '" width="' + lyW + '" height="' + (barH-6) +
             '" fill="#cbd5e1" rx="3"/>';
        s += '<text x="' + (svgW-2) + '" y="' + (lyY+barH-9) +
             '" text-anchor="end" font-size="9" fill="#64748b">' + _fmt(v2,isPct,isUnits) + '</text>';
        if (v2 > 0) {
          var chg = (val-v2)/Math.abs(v2)*100, pos = chg >= 0;
          s += '<text x="' + (nameW+trackW+chgW-4) + '" y="' + (y+barH-5) +
               '" text-anchor="end" font-size="9" font-weight="700" fill="' + (pos?'#16a34a':'#dc2626') + '">' +
               (pos?'+':'') + chg.toFixed(1) + '%</text>';
        }
      }
    }
    s += '</svg>';
    return s;
  }

  // ── LINE CHART ───────────────────────────────────────────────────

  function _line(spec) {
    var labels = spec.labels || [];
    var vals   = spec.values || [];
    var vals2  = spec.values2 || null;
    var isPct  = spec.is_pct || false;
    var isUnits = _isUnitsSpec(spec);
    var label1 = spec.label1 || 'CY';
    var label2 = spec.label2 || 'LY';
    var n      = Math.min(labels.length, vals.length);

    var allVals = vals.slice(0,n);
    if (vals2) allVals = allVals.concat(vals2.slice(0,n));
    var posVals = allVals.filter(function(v){ return parseFloat(v) > 0; });
    var maxV = posVals.length ? Math.max.apply(null, posVals.map(Number)) : 1;
    var minV = posVals.length ? Math.min.apply(null, posVals.map(Number)) * 0.9 : 0;

    /* Layout: title(20) + plot area + xLabels(18) + gap(6) + legend(20) */
    var W=500, H=vals2 ? 260 : 240;
    var pL=58, pR=14, pT=28, pB=vals2 ? 52 : 36;
    var XLABEL_Y_OFFSET = 14;   /* x-axis labels sit 14px below plot bottom */
    var LEGEND_Y        = H - 8; /* legend always at very bottom */
    var cW=W-pL-pR, cH=H-pT-pB;

    function px(i) { return pL + (n>1 ? (i/(n-1))*cW : cW/2); }
    function py(v) { return pT + cH - ((parseFloat(v)-minV) / (maxV-minV||1)) * cH; }

    var s = '<svg width="100%" viewBox="0 0 ' + W + ' ' + H +
            '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:DM Sans,sans-serif">';

    /* Title — top left, always above plot */
    s += '<text x="' + pL + '" y="16" font-size="11" font-weight="700" fill="#0f172a">' +
         _esc(spec.title||'') + '</text>';

    /* Grid lines and Y-axis labels */
    [0,0.25,0.5,0.75,1].forEach(function(t){
      var v = minV + t*(maxV-minV);
      var y = pT + cH*(1-t);
      s += '<line x1="' + pL + '" y1="' + y.toFixed(1) + '" x2="' + (W-pR) + '" y2="' + y.toFixed(1) +
           '" stroke="#f1f5f9" stroke-width="1"/>';
      s += '<text x="' + (pL-4) + '" y="' + (y+3).toFixed(1) +
           '" text-anchor="end" font-size="8" fill="#94a3b8">' + _fmt(v,isPct,isUnits) + '</text>';
    });

    /* LY line (dashed, drawn first so CY line sits on top) */
    if (vals2) {
      var lyPath = vals2.slice(0,n).map(function(v,i){
        return (i===0?'M':'L') + px(i).toFixed(1) + ',' + py(v).toFixed(1);
      }).join(' ');
      s += '<path d="' + lyPath + '" fill="none" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="4,3"/>';
      /* LY dots */
      vals2.slice(0,n).forEach(function(v,i){
        s += '<circle cx="' + px(i).toFixed(1) + '" cy="' + py(v).toFixed(1) + '" r="2" fill="#cbd5e1"/>';
      });
    }

    /* CY line */
    var cyPath = vals.slice(0,n).map(function(v,i){
      return (i===0?'M':'L') + px(i).toFixed(1) + ',' + py(v).toFixed(1);
    }).join(' ');
    s += '<path d="' + cyPath + '" fill="none" stroke="#2563eb" stroke-width="2"/>';

    /* CY dots + X-axis labels */
    var step = Math.max(1, Math.floor(n/10));
    var xLabelY = pT + cH + XLABEL_Y_OFFSET;  /* always below plot area */
    for (var i=0; i<n; i++) {
      var cx=px(i), cy2=py(vals[i]);
      s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy2.toFixed(1) + '" r="2.5" fill="#2563eb"/>';
      if (i%step===0) {
        s += '<text x="' + cx.toFixed(1) + '" y="' + xLabelY.toFixed(1) +
             '" text-anchor="middle" font-size="8" fill="#94a3b8">' +
             _esc(String(labels[i]||'').replace(/^\d+\s*[\u2013\u2014\-]\s*/, '').trim().slice(0,8) + '…') + '</text>';
      }
    }

    /* Legend — always at very bottom, never inside plot area */
    if (vals2) {
      var lx = pL;
      var leg1W2 = label1.length * 6 + 20;  /* icon(10) + gap(4) + text + gap */
      s += '<rect x="' + lx + '" y="' + (LEGEND_Y-10) + '" width="10" height="10" rx="2" fill="#2563eb"/>';
      s += '<text x="' + (lx+14) + '" y="' + LEGEND_Y + '" font-size="9" fill="#475569" font-weight="600">' + _esc(label1) + '</text>';
      s += '<line x1="' + (lx+leg1W2) + '" y1="' + (LEGEND_Y-5) + '" x2="' + (lx+leg1W2+15) + '" y2="' + (LEGEND_Y-5) + '" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="4,3"/>';
      s += '<text x="' + (lx+leg1W2+19) + '" y="' + LEGEND_Y + '" font-size="9" fill="#475569" font-weight="600">' + _esc(label2) + '</text>';
    }
    s += '</svg>';
    return s;
  }

  // ── PIE CHART ────────────────────────────────────────────────────

  function _pie(spec) {
    var labels = spec.labels || [];
    var vals   = spec.values || [];
    var isPct  = spec.is_pct || false;
    var isUnits = _isUnitsSpec(spec);
    var n      = Math.min(labels.length, vals.length, 8);
    var total  = vals.slice(0,n).reduce(function(s,v){ return s+Math.abs(parseFloat(v)||0); },0) || 1;

    var cx=110, cy=125, r=95, W=460, H=250;
    var s = '<svg width="100%" viewBox="0 0 ' + W + ' ' + H +
            '" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:DM Sans,sans-serif">';
    s += '<text x="0" y="14" font-size="11" font-weight="700" fill="#0f172a">' + _esc(spec.title||'') + '</text>';

    var startAngle = -Math.PI/2;
    for (var i=0; i<n; i++) {
      var slice = (Math.abs(parseFloat(vals[i])||0) / total) * 2 * Math.PI;
      var end   = startAngle + slice;
      var x1=cx+r*Math.cos(startAngle), y1=cy+r*Math.sin(startAngle);
      var x2=cx+r*Math.cos(end),        y2=cy+r*Math.sin(end);
      var large = slice > Math.PI ? 1 : 0;
      var col = COLORS[i % COLORS.length];

      s += '<path d="M' + cx + ',' + cy + ' L' + x1.toFixed(1) + ',' + y1.toFixed(1) +
           ' A' + r + ',' + r + ' 0 ' + large + ',1 ' + x2.toFixed(1) + ',' + y2.toFixed(1) +
           ' Z" fill="' + col + '" stroke="#fff" stroke-width="2"/>';

      if (slice > 0.28) {
        var mid = startAngle + slice/2;
        var lx  = cx + r*0.65*Math.cos(mid), ly = cy + r*0.65*Math.sin(mid);
        s += '<text x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) +
             '" text-anchor="middle" dominant-baseline="middle" font-size="9" font-weight="700" fill="#fff">' +
             (Math.abs(parseFloat(vals[i])||0)/total*100).toFixed(1) + '%</text>';
      }

      var ly2 = 22 + i*18;
      if (ly2 < H-4) {
        s += '<rect x="210" y="' + (ly2-9) + '" width="10" height="10" rx="2" fill="' + col + '"/>';
        var cleanStr = String(labels[i]||'').replace(/^\d+\s*[\u2013\u2014\-]\s*/, '').trim();
        var nm = cleanStr.slice(0,22) + (cleanStr.length>22?'…':'');
        var pieTip = cleanStr.length > 22 ? ' data-tooltip="' + _esc(cleanStr) + '"' : '';
        s += '<text x="224" y="' + ly2 + '" font-size="10" fill="#334155"' + pieTip + '>' +
             _esc(nm) + ' — ' + _fmt(parseFloat(vals[i])||0, isPct, isUnits) + '</text>';
      }
      startAngle = end;
    }
    s += '</svg>';
    return s;
  }

  // ── Render chart from spec ───────────────────────────────────────

  function renderSpec(spec, container) {
    if (!spec || !spec.labels || !spec.values || spec.labels.length < 2) return;

    var type = (spec.type || 'bar').toLowerCase();
    var canPie = spec.labels.length <= 8 && !spec.values2 && spec.type !== 'mixed';
    if (type === 'pie' && !canPie) type = 'bar';
    var svg  = type === 'pie'  ? _pie(spec)
             : type === 'line' ? _line(spec)
             :                   _bar(spec);

    var cd = document.createElement('div');
    cd.className = 'chat-chart-card';
    cd.style.cssText = 'background:#fff;border:1px solid #e2e8f0;border-radius:10px;' +
                       'padding:14px 16px;margin-top:8px;overflow-x:auto;' +
                       'min-height:200px;width:100%;box-sizing:border-box';

    // Toggle buttons
    var toggleHtml = '<div style="display:flex;gap:6px;margin-bottom:8px">' +
      _btn('bar',  type) + _btn('line', type) + (canPie ? _btn('pie', type) : '') +
      '</div>';

    cd.innerHTML = toggleHtml + '<div class="chart-svg-wrap">' + svg + '</div>';

    cd.querySelectorAll('.chart-type-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var t   = btn.getAttribute('data-type');
        var svg = t==='pie' ? _pie(spec) : t==='line' ? _line(spec) : _bar(spec);
        cd.querySelector('.chart-svg-wrap').innerHTML = svg;
        cd.querySelectorAll('.chart-type-btn').forEach(function(b){
          b.style.background = b===btn ? '#2563eb' : '#f8fafc';
          b.style.color      = b===btn ? '#fff'    : '#475569';
          b.style.borderColor= b===btn ? '#2563eb' : '#e2e8f0';
        });
      });
    });

    container.appendChild(cd);
  }

  function _btn(type, active) {
    var icons = {bar:'▦', line:'〜', pie:'◕'};
    var on = type === active;
    return '<button class="chart-type-btn" data-type="' + type + '" style="' +
      'padding:3px 10px;border-radius:6px;border:1px solid ' + (on?'#2563eb':'#e2e8f0') + ';' +
      'cursor:pointer;font-size:10px;font-family:inherit;' +
      'background:' + (on?'#2563eb':'#f8fafc') + ';' +
      'color:' + (on?'#fff':'#475569') + '">' +
      icons[type] + ' ' + type.charAt(0).toUpperCase() + type.slice(1) + '</button>';
  }

  // ── Public API ───────────────────────────────────────────────────

  return {
    parseChartBlock: parseChartBlock,
    renderSpec:      renderSpec,
  };

})();

/* heatmap.js */
window.Heatmap = (function () {

  var BLUE = ['#eff6ff', '#dbeafe', '#bfdbfe', '#93c5fd', '#60a5fa', '#2563eb', '#1e3a8a'];

  function normalise(vals) {
    var pos = vals.filter(function (v) { return v > 0; });
    var mn = pos.length ? Math.min.apply(null, pos) : 0;
    var mx = vals.length ? Math.max.apply(null, vals) : 1;
    if (mx === mn) return function () { return 0.5; };
    return function (v) { return Math.max(0, Math.min(1, (v - mn) / (mx - mn))); };
  }
  function blueN(n) {
    var i = Math.round(n * (BLUE.length - 1));
    return BLUE[Math.max(0, Math.min(BLUE.length - 1, i))];
  }
  function txtCol(n) { return n > 0.55 ? '#fff' : '#1e293b'; }
  function subCol(n) { return n > 0.55 ? 'rgba(255,255,255,.7)' : '#64748b'; }

  function fmtVal(v, metric) {
    if (v === null || v === undefined || isNaN(parseFloat(v))) return '—';
    var n = parseFloat(v);
    var k = (metric || '').toUpperCase();
    if (k.includes('AGP_PCT') || k.includes('MARKET_SHARE') || k.includes('MARKDOWN_PCT') || k.includes('PCT'))
      return window.Fmt ? Fmt.pct(n, 2) : n.toFixed(2) + '%';
    if (k.includes('UNITS'))
      return window.Fmt ? Fmt.units(n) : (Math.abs(n) >= 1e3 ? (n/1e3).toFixed(1)+'K' : Math.round(n).toLocaleString());
    return window.Fmt ? Fmt.money(n) : '$' + n.toFixed(0);
  }

  function deltaHtml(chgVal) {
    if (chgVal === null || isNaN(chgVal)) return '';
    var pos = chgVal >= 0;
    return '<div class="hm-delta" style="color:' + (pos ? 'rgba(22,163,74,.9)' : 'rgba(220,38,38,.9)') + '">' +
      (pos ? '▲ +' : '▼ ') + Math.abs(chgVal).toFixed(1) + '% vs LY</div>';
  }

  var PCT_CHG_MAP = {
    SALES_P2: 'SALES_PCT_CHG', UNITS_P2: 'UNITS_PCT_CHG',
    AGP_PCT_P2: 'AGP_PCT_CHG', AGP_DOLLAR_P2: 'AGP_DOLLAR_PCT_CHG',
    MARKET_SHARE_FOOD_P2: 'MARKET_SHARE_FOOD_CHG'
  };

  var LY_MAP = {
    SALES_P2: 'SALES_P1', UNITS_P2: 'UNITS_P1',
    AGP_PCT_P2: 'AGP_PCT_P1', AGP_DOLLAR_P2: 'AGP_DOLLAR_P1',
    MARKET_SHARE_FOOD_P2: 'MARKET_SHARE_FOOD_P1',
    DEADNET_COST_P2: 'DEADNET_COST_P1',
    TOTAL_ALLOWANCES_P2: 'TOTAL_ALLOWANCES_P1',
    AIV_P2: 'AIV_P1',
    MARKDOWN_PCT_P2: 'MARKDOWN_PCT_P1',
  };

  function lyHtml(lyV, metric, sc) {
    if (lyV === null || isNaN(lyV)) return '';
    return '<div class="hm-ly" style="color:' + sc + '">LY: ' + fmtVal(lyV, metric) + '</div>';
  }

  function showSkeleton(gridId, count) {
    var grid = document.getElementById(gridId);
    if (!grid) return;
    grid.innerHTML = '';
    for (var i = 0; i < (count || 10); i++) {
      var cell = document.createElement('div');
      cell.className = 'hm-cell loading';
      grid.appendChild(cell);
    }
  }

  function _ripple(cell, e) {
    var rd = document.createElement('div');
    rd.className = 'hm-ripple';
    var size = Math.max(cell.offsetWidth, cell.offsetHeight);
    var rect = cell.getBoundingClientRect();
    rd.style.cssText = 'width:'+size+'px;height:'+size+'px;left:'+(e.clientX-rect.left-size/2)+'px;top:'+(e.clientY-rect.top-size/2)+'px';
    cell.appendChild(rd);
    setTimeout(function(){ if(rd.parentNode) rd.parentNode.removeChild(rd); }, 600);
  }

  function render(gridId, rows, metric, nameField, idField, onClickFn, legendRangeId) {
    var grid = document.getElementById(gridId);
    if (!grid) return;

    /* Strip tiles where the displayed metric is zero — they add no colour signal
       and make the heatmap look sparse. Fall back to all rows only if every
       single row is zero (unlikely, but safe). */
    var nonZero = (rows || []).filter(function(r) { return parseFloat(r[metric]) > 0; });
    if (nonZero.length) rows = nonZero;

    if (!rows || !rows.length) {
      grid.innerHTML =
        '<div class="hm-empty">' +
        '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">' +
        '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
        '<path d="M9 9h6M9 12h6M9 15h4"/>' +
        '</svg>' +
        '<div>No data available for this period</div>' +
        '<button class="hm-empty-btn" onclick="location.reload()">Retry</button>' +
        '</div>';
      return;
    }

    var vals = rows.map(function (r) { return parseFloat(r[metric]) || 0; });
    var norm = normalise(vals);
    var chgKey = PCT_CHG_MAP[metric];

    grid.innerHTML = '';
    rows.forEach(function (r, idx) {
      var v = parseFloat(r[metric]) || 0;
      var n = norm(v);
      var bg = blueN(n);
      var tc = txtCol(n);
      var sc = subCol(n);
      var name = (r[nameField] || (nameField + ' ' + r[idField] || '')).toString().trim();
      var id = String(r[idField] || '').trim();
      var chgVal = chgKey && r[chgKey] !== undefined ? parseFloat(r[chgKey]) : null;
      var lyKey = LY_MAP[metric];
      var lyV = lyKey && r[lyKey] !== undefined ? parseFloat(r[lyKey]) : null;

      var cell = document.createElement('div');
      cell.className = 'hm-cell';
      cell.style.background = bg;
      /* Staggered entrance — later tiles capped at 350ms so large grids don't drag */
      cell.style.animation = 'hmCellIn .32s cubic-bezier(0.22,1,0.36,1) '+Math.min(idx*28,350)+'ms both';
      cell.setAttribute('data-name', name);
      /* Store the FULL row of data (all metrics) so right-click can capture
         the entire row, not just the currently-displayed metric. */
      cell._rowData = r;
      cell._rowName = name;
      cell._rowId   = id;
      cell.innerHTML =
        '<div class="hm-name" style="color:' + sc + '" data-tooltip="' + _esc(_stripLeadingId(name)) + '">' + _esc(_stripLeadingId(name)) + '</div>' +
        '<div class="hm-id"   style="color:' + sc + '" data-tooltip="' + _esc(id) + '">' + _esc(id) + '</div>' +
        '<div class="hm-val"  style="color:' + tc + '">' + fmtVal(v, metric) + '</div>' +
        lyHtml(lyV, metric, sc) +
        deltaHtml(chgVal) +
        (onClickFn ? '<button class="hm-nav-btn" style="' + (n < 0.45 ? 'color:#1e3a8a;background:rgba(30,58,138,.10);border-color:rgba(30,58,138,.25)' : '') + '" tabindex="-1">View →</button>' : '');

      /* Click → navigate */
      if (onClickFn) {
        cell.addEventListener('click', function (e) {
          _ripple(cell, e);
          if (e.target.classList.contains('hm-nav-btn')) return;
          onClickFn(r, name, id);
        });
        var navBtn = cell.querySelector('.hm-nav-btn');
        if (navBtn) navBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          _ripple(cell, e);
          onClickFn(r, name, id);
        });
      }

      grid.appendChild(cell);
    });

    /* Legend range */
    if (legendRangeId) {
      var posV = vals.filter(function (v) { return v > 0; });
      var mn = posV.length ? Math.min.apply(null, posV) : 0, mx = vals.length ? Math.max.apply(null, vals) : 1;
      var el = document.getElementById(legendRangeId);
      if (el) el.textContent = fmtVal(mn, metric) + ' – ' + fmtVal(mx, metric);
    }
  }

  function _esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function _stripLeadingId(s) { return s.replace(/^\d+\s*[-–—]\s*/, ''); }

  return { render, showSkeleton, fmtVal };
})();
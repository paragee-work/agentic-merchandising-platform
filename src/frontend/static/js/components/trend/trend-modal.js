/* trend-modal.js — Multi-Period Trend Analysis
   Professional redesign: grouped bar chart, sparklines, KPI summary strip,
   sortable table with inline trend indicators.
   Opens via: TrendModal.open()
*/
window.TrendModal = (function () {

  var _data = null;
  var _selDept = 'all';
  var _selMetric = 'SALES_P2';
  var _selRange = 'all';
  var _sortCol = -1;
  var _sortAsc = false;

  var PERIODS = [
    { key: 'year_to_date', label: 'YTD', short: 'YTD' },
    { key: 'last_12_weeks', label: 'L12W', short: 'L12W' },
    { key: 'last_26_weeks', label: 'L26W', short: 'L26W' },
    { key: 'last_52_weeks', label: 'L52W', short: 'L52W' },
  ];

  var METRICS = [
    { key: 'SALES_P2', lyKey: 'SALES_P1', label: 'Revenue', type: 'money', chgKey: 'SALES_PCT_CHG' },
    { key: 'UNITS_P2', lyKey: 'UNITS_P1', label: 'Units', type: 'units', chgKey: 'UNITS_PCT_CHG' },
    { key: 'AGP_PCT_P2', lyKey: 'AGP_PCT_P1', label: 'Margin %', type: 'pct', chgKey: 'AGP_PCT_CHG' },
    { key: 'MARKET_SHARE_FOOD_P2', lyKey: 'MARKET_SHARE_FOOD_P1', label: 'Market Share %', type: 'pct', chgKey: 'MARKET_SHARE_FOOD_CHG' },
    { key: 'AGP_DOLLAR_P2', lyKey: 'AGP_DOLLAR_P1', label: 'Margin $', type: 'money', chgKey: 'AGP_DOLLAR_PCT_CHG' },
    { key: 'DEADNET_COST_P2', lyKey: 'DEADNET_COST_P1', label: 'Cost', type: 'money', chgKey: 'DEADNET_COST_PCT_CHG' },
    { key: 'TOTAL_ALLOWANCES_P2', lyKey: 'TOTAL_ALLOWANCES_P1', label: 'Allowances', type: 'money', chgKey: null },
    { key: 'MARKDOWN_PCT_P2', lyKey: 'MARKDOWN_PCT_P1', label: 'Markdown %', type: 'pct', chgKey: 'MARKDOWN_PCT_CHG' },
  ];

  var COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d', '#65a30d', '#0284c7', '#9333ea'];
  var COLORS_LY = ['#bfdbfe', '#bbf7d0', '#fde68a', '#fecaca', '#ddd6fe', '#a5f3fc', '#fbcfe8', '#d9f99d', '#bae6fd', '#e9d5ff'];

  /* ── FORMATTERS ── */
  function fmt(v, type) {
    if (v === null || v === undefined || isNaN(parseFloat(v))) return '\u2014';
    v = parseFloat(v);
    if (type === 'pct') return v.toFixed(2) + '%';
    if (type === 'units') { var a = Math.abs(v); return a >= 1e6 ? (v / 1e6).toFixed(1) + ' M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : Math.round(v).toLocaleString(); }
    if (type === 'money') { var a = Math.abs(v); return a >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'K' : '$' + v.toFixed(0); }
    return String(v);
  }

  function fmtChg(chg, isPts) {
    if (chg === null || chg === undefined || isNaN(parseFloat(chg))) return { html: '<span style="color:#94a3b8">\u2014</span>', val: null };
    var v = parseFloat(chg), pos = v >= 0;
    var col = pos ? '#16a34a' : '#dc2626';
    var bg = pos ? '#f0fdf4' : '#fff1f2';
    var arrow = pos ? '\u25b2' : '\u25bc';
    var suffix = isPts ? ' pts' : '%';
    return {
      val: v,
      html: '<span style="display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border-radius:99px;font-size:10.5px;font-weight:700;color:' + col + ';background:' + bg + '">' +
        arrow + ' ' + (pos ? '+' : '') + Math.abs(v).toFixed(1) + suffix + '</span>'
    };
  }

  function _titleCase(s) { return String(s).toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); }); }

  /* ── OPEN / CLOSE ── */
  function open() {
    _ensureModal();
    document.getElementById('trendModal').style.display = 'flex';
    if (_data) { _refresh(); return; }
    _setLoading(true);
    fetch('/api/trend-data')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        _data = d;
        _setLoading(false);
        _populateDeptSelect();
        _refresh();
      })
      .catch(function () { _setMsg('Failed to load data. Ensure app.py is running.'); });
  }

  function close() {
    var m = document.getElementById('trendModal');
    if (m) m.style.display = 'none';
  }

  function _populateDeptSelect() {
    var sel = document.getElementById('tmDeptSel'); if (!sel || !_data) return;
    sel.innerHTML = '<option value="all">All Departments</option>' +
      _data.map(function (d) {
        return '<option value="' + d.id + '">' + _titleCase(d.name) + '</option>';
      }).join('');
  }

  /* ── FILTER ── */
  function _onFilter() {
    _selDept = (document.getElementById('tmDeptSel') || {}).value || 'all';
    _selMetric = (document.getElementById('tmMetricSel') || {}).value || 'SALES_P2';
    _selRange = (document.getElementById('tmRangeSel') || {}).value || 'all';
    _refresh();
    // Sync metric dropdown label
    var mSel = document.getElementById('tmMetricSel');
    if (mSel) {
      var title = document.getElementById('tmChartTitle');
      if (title) title.textContent = (mSel.options[mSel.selectedIndex] || {}).text || 'Revenue';
    }
  }

  /* ── REFRESH ── */
  function _refresh() {
    var meta = METRICS.find(function (m) { return m.key === _selMetric; }) || METRICS[0];
    var depts = _selDept === 'all' ? _data : _data.filter(function (d) { return d.id === _selDept; });
    var periods = _selRange === 'all' ? PERIODS : PERIODS.filter(function (p) { return p.key === _selRange; });

    _renderKPIStrip(depts, meta, periods);
    _renderChart(depts, meta, periods);
    _renderTable(depts, meta, periods);
  }

  /* ── KPI STRIP ── */
  function _renderKPIStrip(depts, meta, periods) {
    var el = document.getElementById('tmKPIStrip'); if (!el) return;
    var ytdP = PERIODS[0]; // YTD always for KPI strip
    var allVals = [], allChg = [];
    depts.forEach(function (d) {
      var pd = d.periods[ytdP.key];
      if (!pd || !pd[meta.key]) return;
      var cy = pd[meta.key].cy, chg = pd[meta.key].chg;
      if (cy !== null) allVals.push(cy);
      if (chg !== null) allChg.push(chg);
    });

    var totalCY = allVals.reduce(function (a, b) { return a + b; }, 0);
    var avgChg = allChg.length ? allChg.reduce(function (a, b) { return a + b; }, 0) / allChg.length : null;
    var bestD = depts.slice().sort(function (a, b) {
      var av = (a.periods[ytdP.key] && a.periods[ytdP.key][meta.key] ? a.periods[ytdP.key][meta.key].cy : 0) || 0;
      var bv = (b.periods[ytdP.key] && b.periods[ytdP.key][meta.key] ? b.periods[ytdP.key][meta.key].cy : 0) || 0;
      return bv - av;
    })[0];
    var worstD = depts.slice().sort(function (a, b) {
      var ac = (a.periods[ytdP.key] && a.periods[ytdP.key][meta.key] ? a.periods[ytdP.key][meta.key].chg : 0) || 0;
      var bc = (b.periods[ytdP.key] && b.periods[ytdP.key][meta.key] ? b.periods[ytdP.key][meta.key].chg : 0) || 0;
      return ac - bc;
    })[0];

    var isPct = meta.type === 'pct';
    var kpis = [
      { label: 'Total YTD ' + meta.label, val: fmt(meta.isSum !== false ? totalCY : totalCY / Math.max(depts.length, 1), meta.type), sub: depts.length + ' departments' },
      { label: 'Avg Growth vs LY', val: (avgChg !== null ? (avgChg >= 0 ? '+' : '') + avgChg.toFixed(1) + '%' : '\u2014'), sub: 'YTD period', chg: avgChg },
      {
        label: 'Top Performer', val: bestD ? _titleCase(bestD.name).replace('Department ', 'Dept ') : '\u2014',
        sub: bestD && bestD.periods[ytdP.key] && bestD.periods[ytdP.key][meta.key] ? fmt(bestD.periods[ytdP.key][meta.key].cy, meta.type) : '\u2014', isTop: true
      },
      {
        label: 'Lowest Growth', val: worstD ? _titleCase(worstD.name).replace('Department ', 'Dept ') : '\u2014',
        sub: worstD && worstD.periods[ytdP.key] && worstD.periods[ytdP.key][meta.key] ?
          (worstD.periods[ytdP.key][meta.key].chg !== null ? (worstD.periods[ytdP.key][meta.key].chg >= 0 ? '+' : '') + worstD.periods[ytdP.key][meta.key].chg.toFixed(1) + '% vs LY' : '\u2014') : '\u2014', isBot: true
      },
    ];

    el.innerHTML = kpis.map(function (k) {
      var chgColor = k.chg !== null && k.chg !== undefined ? (parseFloat(k.chg) >= 0 ? '#16a34a' : '#dc2626') : '#64748b';
      var valColor = k.isTop ? '#2563eb' : k.isBot ? '#dc2626' : '#0f172a';
      return '<div style="flex:1;min-width:160px;padding:14px 18px;border:1px solid #e2e8f0;border-radius:10px;background:#fff">' +
        '<div style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;margin-bottom:6px">' + k.label + '</div>' +
        '<div style="font-size:18px;font-weight:700;color:' + valColor + ';line-height:1.1">' + k.val + '</div>' +
        '<div style="font-size:11px;margin-top:3px;color:' + (k.chg !== null && k.chg !== undefined ? chgColor : '#94a3b8') + '">' + k.sub + '</div>' +
        '</div>';
    }).join('');
  }

  /* ── CHART — Grouped Bar (CY solid, LY faded) ── */
  function _renderChart(depts, meta, periods) {
    var el = document.getElementById('tmChart'); if (!el) return;

    /* Collect all values for scale */
    var allVals = [];
    depts.forEach(function (d) {
      periods.forEach(function (p) {
        var pd = d.periods[p.key]; if (!pd || !pd[meta.key]) return;
        if (pd[meta.key].cy) allVals.push(Math.abs(parseFloat(pd[meta.key].cy) || 0));
        if (pd[meta.key].ly) allVals.push(Math.abs(parseFloat(pd[meta.key].ly) || 0));
      });
    });
    if (!allVals.length) { el.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8;font-size:13px">No data for selected filters.</div>'; return; }

    var maxV = Math.max.apply(null, allVals) || 1;
    var W = 920, H = 300, pL = 75, pR = 24, pT = 24, pB = 60, cW = W - pL - pR, cH = H - pT - pB;
    var nD = depts.length, nP = periods.length;
    var groupW = cW / (nD || 1);
    var barW = Math.max(5, Math.min(18, Math.floor(groupW / (nP * 2 + 1))));
    var isPts = meta.type === 'pct';

    var svg = '<svg width="100%" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="display:block">';
    svg += '<defs>';
    COLORS.forEach(function (c, i) { svg += '<linearGradient id="tg' + i + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + c + '"/><stop offset="100%" stop-color="' + c + '" stop-opacity="0.75"/></linearGradient>'; });
    svg += '</defs>';

    /* Y-axis grid + labels */
    var ySteps = 5;
    for (var yi = 0; yi <= ySteps; yi++) {
      var yv = maxV * yi / ySteps;
      var yp = pT + cH - Math.round(cH * yi / ySteps);
      var isZero = yi === 0;
      svg += '<line x1="' + pL + '" y1="' + yp + '" x2="' + (pL + cW) + '" y2="' + yp + '" stroke="' + (isZero ? '#cbd5e1' : '#f1f5f9') + '" stroke-width="' + (isZero ? 1.5 : 1) + '"/>';
      svg += '<text x="' + (pL - 8) + '" y="' + (yp + 4) + '" text-anchor="end" font-size="9.5" fill="#94a3b8" font-family="DM Sans,sans-serif">' + fmt(yv, meta.type) + '</text>';
    }

    /* Bars per dept × period */
    depts.forEach(function (d, di) {
      var gx = pL + di * groupW;
      var colCY = COLORS[di % COLORS.length];
      var colLY = COLORS_LY[di % COLORS_LY.length];

      periods.forEach(function (p, pi) {
        var pd = d.periods[p.key]; if (!pd || !pd[meta.key]) return;
        var cy = parseFloat(pd[meta.key].cy) || 0;
        var ly = parseFloat(pd[meta.key].ly) || 0;
        var bx = gx + groupW * 0.08 + pi * (barW * 2 + 3);

        /* LY bar */
        if (ly > 0) {
          var lyH = Math.max(2, Math.round(ly / maxV * cH));
          svg += '<rect x="' + bx + '" y="' + (pT + cH - lyH) + '" width="' + barW + '" height="' + lyH + '" fill="' + colLY + '" rx="2" stroke="' + colCY + '" stroke-width="0.5" opacity="0.9"/>';
        }
        /* CY bar */
        if (cy > 0) {
          var cyH = Math.max(2, Math.round(cy / maxV * cH));
          var bx2 = bx + barW + 1;
          svg += '<rect x="' + bx2 + '" y="' + (pT + cH - cyH) + '" width="' + barW + '" height="' + cyH + '" fill="url(#tg' + (di % COLORS.length) + ')" rx="2"/>';
          /* Period label above if showing single dept */
          if (nD === 1) {
            svg += '<text x="' + (bx2 + barW / 2) + '" y="' + (pT + cH - cyH - 4) + '" text-anchor="middle" font-size="8" fill="' + colCY + '" font-weight="600" font-family="DM Sans,sans-serif">' + p.short + '</text>';
          }
        }
      });

      /* X-axis dept label */
      var cx = gx + groupW / 2;
      var shortName = _titleCase(d.name).replace('Department ', 'Dept ');
      /* Two lines if needed */
      var parts = shortName.split(' ');
      if (parts.length > 1) {
        svg += '<text x="' + cx + '" y="' + (pT + cH + 16) + '" text-anchor="middle" font-size="9.5" fill="' + COLORS[di % COLORS.length] + '" font-weight="600" font-family="DM Sans,sans-serif">' + parts[0] + '</text>';
        svg += '<text x="' + cx + '" y="' + (pT + cH + 28) + '" text-anchor="middle" font-size="9.5" fill="' + COLORS[di % COLORS.length] + '" font-weight="600" font-family="DM Sans,sans-serif">' + parts.slice(1).join(' ') + '</text>';
      } else {
        svg += '<text x="' + cx + '" y="' + (pT + cH + 16) + '" text-anchor="middle" font-size="9.5" fill="' + COLORS[di % COLORS.length] + '" font-weight="600" font-family="DM Sans,sans-serif">' + shortName + '</text>';
      }
    });

    /* Legend */
    var lx = pL, ly2 = pT + cH + 44;
    svg += '<rect x="' + lx + '" y="' + (ly2 - 7) + '" width="11" height="9" rx="2" fill="#2563eb"/>';
    svg += '<text x="' + (lx + 14) + '" y="' + ly2 + '" font-size="9.5" fill="#475569" font-family="DM Sans,sans-serif">Current Year</text>';
    svg += '<rect x="' + (lx + 98) + '" y="' + (ly2 - 7) + '" width="11" height="9" rx="2" fill="#bfdbfe" stroke="#2563eb" stroke-width="0.5"/>';
    svg += '<text x="' + (lx + 112) + '" y="' + ly2 + '" font-size="9.5" fill="#475569" font-family="DM Sans,sans-serif">Prior Year</text>';
    /* Period legend (colour coded) */
    if (nD > 1 && nP > 1) {
      periods.forEach(function (p, pi) {
        var lxi = lx + 200 + pi * 70;
        svg += '<rect x="' + lxi + '" y="' + (ly2 - 7) + '" width="11" height="9" rx="2" fill="' + (pi === 0 ? '#1e3a8a' : pi === 1 ? '#1d4ed8' : pi === 2 ? '#2563eb' : '#60a5fa') + '"/>';
        svg += '<text x="' + (lxi + 14) + '" y="' + ly2 + '" font-size="9.5" fill="#475569" font-family="DM Sans,sans-serif">' + p.label + '</text>';
      });
    }

    svg += '</svg>';
    el.innerHTML = svg;
  }

  /* ── TABLE ── */
  function _renderTable(depts, meta, periods) {
    var el = document.getElementById('tmTable'); if (!el) return;
    var isPts = meta.type === 'pct';

    /* Sort */
    var sortedDepts = depts.slice();
    if (_sortCol >= 0) {
      sortedDepts.sort(function (a, b) {
        var p = periods[_sortCol];
        if (!p) return 0;
        var av = (a.periods[p.key] && a.periods[p.key][meta.key] ? parseFloat(a.periods[p.key][meta.key].cy) : 0) || 0;
        var bv = (b.periods[p.key] && b.periods[p.key][meta.key] ? parseFloat(b.periods[p.key][meta.key].cy) : 0) || 0;
        return _sortAsc ? av - bv : bv - av;
      });
    }

    var thStyle = 'padding:10px 14px;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0;white-space:nowrap;cursor:pointer;user-select:none;background:#f8fafc';
    var thRStyle = thStyle + ';text-align:right';

    var html = '<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:700px">';

    /* Header */
    html += '<thead><tr>';
    html += '<th style="' + thStyle + ';text-align:left">Department</th>';
    periods.forEach(function (p, pi) {
      var arr = _sortCol === pi ? (_sortAsc ? '\u2191' : '\u2193') : '\u21c5';
      html += '<th onclick="TrendModal._sort(' + pi + ')" style="' + thRStyle + '">' + p.label + ' CY ' +
        '<span style="font-size:9px;color:#94a3b8">' + arr + '</span></th>';
      html += '<th style="' + thRStyle + '">vs LY</th>';
    });
    html += '<th style="' + thStyle + ';text-align:center">Trend</th>';
    html += '</tr></thead><tbody>';

    /* Rows */
    sortedDepts.forEach(function (d, ri) {
      var bg = ri % 2 === 0 ? '#fff' : '#f8fafc';
      html += '<tr style="background:' + bg + '">';

      /* Dept name + sparkline */
      var ytdChg = (d.periods.year_to_date && d.periods.year_to_date[meta.key]) ? d.periods.year_to_date[meta.key].chg : null;
      var col = COLORS[_data.indexOf(d) % COLORS.length];
      html += '<td style="padding:10px 14px;border-bottom:1px solid #f1f5f9">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
        '<div style="width:3px;height:28px;border-radius:2px;background:' + col + '"></div>' +
        '<div>' +
        '<div style="font-weight:600;color:#0f172a;font-size:12px">' + _titleCase(d.name) + '</div>' +
        '<div style="font-size:10px;color:#94a3b8">Dept ' + d.id + '</div>' +
        '</div>' +
        '</div></td>';

      /* Period values */
      var prevChg = null;
      periods.forEach(function (p) {
        var pd = d.periods[p.key];
        var cy = pd && pd[meta.key] ? pd[meta.key].cy : null;
        var chg = pd && pd[meta.key] ? pd[meta.key].chg : null;
        var chgFmt = fmtChg(chg, isPts);

        /* Momentum indicator: is this period better than previous? */
        var momentum = '';
        if (prevChg !== null && chg !== null) {
          momentum = chg > prevChg ? ' <span style="color:#16a34a;font-size:9px">\u25b2</span>' :
            chg < prevChg ? ' <span style="color:#dc2626;font-size:9px">\u25bc</span>' : '';
        }
        prevChg = chg;

        html += '<td style="padding:10px 14px;text-align:right;border-bottom:1px solid #f1f5f9">' +
          '<div style="font-weight:600;color:#0f172a">' + fmt(cy, meta.type) + '</div>' +
          '</td>';
        html += '<td style="padding:10px 14px;text-align:right;border-bottom:1px solid #f1f5f9">' +
          chgFmt.html + momentum + '</td>';
      });

      /* Trend badge based on YTD vs L52W trajectory */
      var ytdVal = (d.periods.year_to_date && d.periods.year_to_date[meta.key]) ? d.periods.year_to_date[meta.key].chg : null;
      var l52Val = (d.periods.last_52_weeks && d.periods.last_52_weeks[meta.key]) ? d.periods.last_52_weeks[meta.key].chg : null;
      var trendLabel, trendColor, trendBg, trendIcon;
      if (ytdVal === null) {
        trendLabel = 'N/A'; trendColor = '#94a3b8'; trendBg = '#f8fafc'; trendIcon = '';
      } else if (ytdVal > 5 && (l52Val === null || ytdVal > l52Val)) {
        trendLabel = 'Accelerating'; trendColor = '#16a34a'; trendBg = '#f0fdf4'; trendIcon = '\u25b2\u25b2';
      } else if (ytdVal > 0) {
        trendLabel = 'Positive'; trendColor = '#16a34a'; trendBg = '#f0fdf4'; trendIcon = '\u25b2';
      } else if (ytdVal > -5) {
        trendLabel = 'Declining'; trendColor = '#d97706'; trendBg = '#fffbeb'; trendIcon = '\u25bc';
      } else {
        trendLabel = 'At Risk'; trendColor = '#dc2626'; trendBg = '#fff1f2'; trendIcon = '\u25bc\u25bc';
      }
      html += '<td style="padding:10px 14px;text-align:center;border-bottom:1px solid #f1f5f9">' +
        '<span style="padding:3px 10px;border-radius:99px;font-size:10px;font-weight:700;color:' + trendColor + ';background:' + trendBg + '">' +
        trendIcon + ' ' + trendLabel + '</span></td>';
      html += '</tr>';
    });

    /* Footer — totals/avg */
    html += '<tr style="background:#f8fafc;border-top:1.5px solid #e2e8f0">';
    html += '<td style="padding:9px 14px;font-size:10px;font-weight:700;color:#64748b">TOTAL / AVG</td>';
    periods.forEach(function (p) {
      var cys = depts.map(function (d) { return d.periods[p.key] && d.periods[p.key][meta.key] ? parseFloat(d.periods[p.key][meta.key].cy) || 0 : 0; });
      var chgs = depts.map(function (d) { return d.periods[p.key] && d.periods[p.key][meta.key] && d.periods[p.key][meta.key].chg !== null ? parseFloat(d.periods[p.key][meta.key].chg) : null; }).filter(function (v) { return v !== null; });
      var totalCY = cys.reduce(function (a, b) { return a + b; }, 0);
      var avgChg = chgs.length ? chgs.reduce(function (a, b) { return a + b; }, 0) / chgs.length : null;
      var chgFmt = fmtChg(avgChg, isPts);
      html += '<td style="padding:9px 14px;text-align:right;font-size:11px;font-weight:700;color:#0f172a">' + fmt(totalCY, meta.type) + '</td>';
      html += '<td style="padding:9px 14px;text-align:right">' + chgFmt.html + '</td>';
    });
    html += '<td></td></tr>';
    html += '</tbody></table>';
    el.innerHTML = html;
  }

  function _sort(col) {
    if (_sortCol === col) _sortAsc = !_sortAsc;
    else { _sortCol = col; _sortAsc = false; }
    if (_data) _refresh();
  }

  function exportCSV() {
    if (!_data) return;
    var meta = METRICS.find(function (m) { return m.key === _selMetric; }) || METRICS[0];
    var depts = _selDept === 'all' ? _data : _data.filter(function (d) { return d.id === _selDept; });
    var periods = _selRange === 'all' ? PERIODS : PERIODS.filter(function (p) { return p.key === _selRange; });
    var headers = ['Department'].concat(periods.map(function (p) { return [p.label + ' CY', p.label + ' vs LY%']; })).flat();
    var rows = depts.map(function (d) {
      var row = [d.name];
      periods.forEach(function (p) {
        var pd = d.periods[p.key];
        row.push(pd && pd[meta.key] ? pd[meta.key].cy : '');
        row.push(pd && pd[meta.key] ? pd[meta.key].chg : '');
      });
      return row;
    });
    var csv = [headers].concat(rows).map(function (r) {
      return r.map(function (c) { return '"' + (c === null || c === undefined ? '' : String(c).replace(/"/g, '""')) + '"'; }).join(',');
    }).join('\n');
    var a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = 'trend_analysis.csv'; a.click();
  }

  function _setLoading(on) {
    var c = document.getElementById('tmChart');
    if (c && on) c.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:260px;color:#94a3b8">' +
      '<div style="width:20px;height:20px;border:2px solid #e2e8f0;border-top-color:#2563eb;border-radius:50%;animation:spin .7s linear infinite;margin-right:10px"></div>' +
      'Loading trend data\u2026</div>';
  }
  function _setMsg(msg) {
    var c = document.getElementById('tmChart');
    if (c) c.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8">' + msg + '</div>';
  }

  /* ── MODAL SHELL ── */
  function _ensureModal() {
    if (document.getElementById('trendModal')) return;
    var el = document.createElement('div');
    el.id = 'trendModal';
    el.style.cssText = 'position:fixed;inset:0;z-index:3000;background:rgba(15,23,42,.6);display:none;align-items:flex-start;justify-content:center;padding:20px 16px;overflow-y:auto;backdrop-filter:blur(4px)';

    el.innerHTML =
      '<div style="background:#f8fafc;border-radius:18px;box-shadow:0 32px 80px rgba(0,0,0,.25);width:100%;max-width:1080px;margin:auto;overflow:hidden;display:flex;flex-direction:column">' +

      /* ── HEADER ── */
      '<div style="padding:20px 24px 16px;background:#fff;border-bottom:1px solid #e2e8f0;display:flex;align-items:flex-start;justify-content:space-between;flex-shrink:0">' +
      '<div>' +
      '<div style="font-size:17px;font-weight:700;color:#0f172a">Multi-Period Trend Analysis</div>' +
      '<div style="font-size:12px;color:#94a3b8;margin-top:3px">Department performance across YTD &middot; L12W &middot; L26W &middot; L52W vs prior year</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
      '<button onclick="TrendModal.exportCSV()" style="padding:7px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:8px;font-size:12px;color:#475569;cursor:pointer;font-family:inherit;display:flex;align-items:center;gap:5px">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>' +
      'Export CSV</button>' +
      '<button onclick="TrendModal.close()" style="width:34px;height:34px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:20px;line-height:1;font-family:inherit">&times;</button>' +
      '</div>' +
      '</div>' +

      /* ── KPI STRIP ── */
      '<div id="tmKPIStrip" style="padding:16px 24px;background:#fff;border-bottom:1px solid #e2e8f0;display:flex;gap:12px;flex-wrap:wrap;flex-shrink:0"></div>' +

      /* ── CONTROLS ── */
      '<div style="padding:12px 24px;background:#f1f5f9;border-bottom:1px solid #e2e8f0;display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap;flex-shrink:0">' +
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#64748b">Department</label>' +
      '<select id="tmDeptSel" onchange="TrendModal._onFilter()" style="padding:7px 10px;min-width:170px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      '<option value="all">All Departments</option>' +
      '</select>' +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#64748b">Metric</label>' +
      '<select id="tmMetricSel" onchange="TrendModal._onFilter()" style="padding:7px 10px;min-width:160px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      METRICS.map(function (m) { return '<option value="' + m.key + '"' + (m.key === _selMetric ? ' selected' : '') + '>' + m.label + '</option>'; }).join('') +
      '</select>' +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#64748b">Time Range</label>' +
      '<select id="tmRangeSel" onchange="TrendModal._onFilter()" style="padding:7px 10px;min-width:140px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      '<option value="all">All 4 Periods</option>' +
      PERIODS.map(function (p) { return '<option value="' + p.key + '">' + p.label + ' Only</option>'; }).join('') +
      '</select>' +
      '</div>' +
      '</div>' +

      /* ── CHART ── */
      '<div style="padding:20px 24px 12px;background:#fff;flex-shrink:0">' +
      '<div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:12px">' +
      '<div>' +
      '<div style="font-size:13px;font-weight:700;color:#0f172a" id="tmChartTitle">Revenue</div>' +
      '<div style="font-size:11px;color:#94a3b8;margin-top:2px">CY (solid) vs LY (faded) &mdash; grouped by department, coloured by period</div>' +
      '</div>' +
      '</div>' +
      '<div id="tmChart" style="overflow-x:auto;min-height:260px"></div>' +
      '</div>' +

      /* ── TABLE ── */
      '<div style="padding:0 24px 24px;background:#fff;border-top:1px solid #e2e8f0;overflow-y:auto;max-height:380px">' +
      '<div style="font-size:13px;font-weight:700;color:#0f172a;padding:16px 0 10px">Department Performance Summary</div>' +
      '<div style="overflow-x:auto;border:1px solid #e2e8f0;border-radius:10px" id="tmTable"></div>' +
      '</div>' +

      '</div>';

    el.addEventListener('click', function (e) { if (e.target === el) close(); });
    document.body.appendChild(el);
  }

  return { open, close, exportCSV, _onFilter, _sort };
})();

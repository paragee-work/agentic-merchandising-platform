/* weekly-trends.js
   Shows W1-W52 line chart (CY vs LY) + summary table
   - Uses /api/weekly-trends endpoint backed by trends_data Unity Catalog table
   - Falls back to synthetic weekly data from window.TRENDS_DATA if not
*/
window.WeeklyTrends = (function () {

  var _cache    = {};
  var _selDept  = '';
  var _selCat   = '';
  var _selClass = '';
  var _selPeriod = 'year_to_date';
  var _selCompar = 'same_period_ly';
  var _metric   = 'NET_AMT';
  var _range    = '52'; /* '52'|'26'|'13'|'8' */
  var _level    = '';   /* caller context: 'division'|'department'|'category' */
  var _depts    = [];
  var _series   = [];
  var _seriesLY = [];

  var METRICS = [
    { key: 'NET_AMT', label: 'Sales', type: 'money' },
    { key: 'ITEM_QTY', label: 'Units', type: 'units' },
    { key: 'AGP_RATE', label: 'AGP %', type: 'pct' },
    { key: 'AGP_AMT', label: 'AGP $', type: 'money' },
    { key: 'COGS', label: 'COGS', type: 'money' },
    { key: 'TOTAL_MARKDOWN_AMT', label: 'Markdowns', type: 'money' },
    { key: 'AIV', label: 'AIV', type: 'money' },
    { key: 'SALES_MIX', label: 'Sales Mix %', type: 'pct' },
  ];

  /* Fallback metric map: TRENDS_DATA keys -> weekly metric keys */
  /* LY values come as metric_key + '_LY' from the API */
  var FALLBACK_MAP = {};

  /* ── OPEN ── */
  function open(cfg) {
    _selDept  = (cfg && cfg.deptId)  || '';
    _selCat   = (cfg && cfg.catId)   || '';
    _selClass = '';
    _selPeriod = (cfg && cfg.period) || 'year_to_date';
    _selCompar = (cfg && cfg.comparison) || 'same_period_ly';
    _level    = (cfg && cfg.level)   || '';
    _metric   = 'NET_AMT';
    _range    = '52';
    _cache    = {};  /* clear cache when reopening */
    _ensureModal();

    /* Dynamic title/subtitle based on caller context */
    var titleEl = document.getElementById('wtModalTitle');
    var subEl   = document.getElementById('wtModalSub');
    if (_level === 'category') {
      if (titleEl) titleEl.textContent = 'Weekly Category Trend Analysis';
      if (subEl)   subEl.textContent   = 'Class performance by week vs last year';
    } else {
      if (titleEl) titleEl.textContent = 'Weekly Department Trends Analysis';
      if (subEl)   subEl.textContent   = 'Department performance by week vs last year with forecast projections';
    }

    _populateCatDropdown(_selDept);
    _populateClassDropdown(_selCat);
    document.getElementById('weeklyTrendsModal').style.display = 'flex';
    _load();
  }

  function close() {
    var m = document.getElementById('weeklyTrendsModal');
    if (m) m.style.display = 'none';
  }

  /* ── LOAD ── */
  function _load() {
    /* On category page: if no class data exists for this selection, show empty state immediately */
    if (_level === 'category') {
      var classes = (window.PAGE_CLASSES || []).filter(function(r){
        return !_selCat || String(r.CATEGORY_ID||'').trim() === _selCat;
      });
      if (!classes.length) {
        _setLoading(false);
        _setMsg('No class data available for this category.');
        var sumEl = document.getElementById('wtSummaryTable');
        if (sumEl) sumEl.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px">No class data available for this selection.</div>';
        return;
      }
    }

    var key = [_selDept, _selPeriod, _selCompar].join('|');
    if (_cache[key]) { _apply(_cache[key]); return; }
    _setLoading(true);

    /* Update UI selectors to reflect current state */
    var pSel = document.getElementById('wtPeriodSel');
    if (pSel && pSel.value !== _selPeriod) pSel.value = _selPeriod;
    var cSel = document.getElementById('wtCompSel');
    if (cSel && cSel.value !== _selCompar) cSel.value = _selCompar;
    var dSel2 = document.getElementById('wtDeptSel');
    if (dSel2 && _selDept) dSel2.value = _selDept;

    /* GET /api/weekly-trends — uses trends_data table with timeseries_json */
    var url = '/api/weekly-trends';
    var params = [];
    if (_selDept) params.push('dept=' + encodeURIComponent(_selDept));
    if (params.length) url += '?' + params.join('&');

    fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        /* /api/weekly-trends returns {series:[], depts:[]} format */
        var rawRows = d.series || d.rows || [];
        if (d.error || !rawRows || rawRows.length === 0) {
          /* No live data from Databricks — use TRENDS_DATA synthetic fallback */
          console.log('[WeeklyTrends] No live data, using synthetic:', d.error || 'empty');
          var synth = _buildSynthetic();
          _cache[key] = synth;
          _apply(synth);
        } else {
          /* Normalise live series: map Databricks column names to METRIC keys */
          var normSeries = rawRows.map(function (r) {
            var row = {};
            row.week = r.week || r.FISCAL_WEEK_NBR || r.week_nbr;
            row.DEPARTMENT_ID = r.DEPARTMENT_ID;
            row.dept_id = r.dept_id || r.DEPARTMENT_ID;
            /* Map all known aliases to canonical metric keys */
            row.NET_AMT = parseFloat(r.NET_AMT) || 0;
            row.NET_AMT_LY = parseFloat(r.NET_AMT_LY) || 0;
            row.ITEM_QTY = parseFloat(r.ITEM_QTY) || 0;
            row.ITEM_QTY_LY = parseFloat(r.ITEM_QTY_LY) || 0;
            row.AGP_RATE = parseFloat(r.AGP_RATE) || 0;
            row.AGP_RATE_LY = parseFloat(r.AGP_RATE_LY) || 0;
            row.AGP_AMT = parseFloat(r.AGP_AMT) || 0;
            row.AGP_AMT_LY = parseFloat(r.AGP_AMT_LY) || 0;
            row.COGS = parseFloat(r.COGS) || 0;
            row.COGS_LY = parseFloat(r.COGS_LY) || 0;
            row.TOTAL_MARKDOWN_AMT = parseFloat(r.TOTAL_MARKDOWN_AMT) || 0;
            row.TOTAL_MARKDOWN_AMT_LY = parseFloat(r.TOTAL_MARKDOWN_AMT_LY) || 0;
            row.AIV = parseFloat(r.AIV) || 0;
            row.AIV_LY = parseFloat(r.AIV_LY) || 0;
            row.SALES_MIX = parseFloat(r.SALES_MIX) || 0;
            row.SALES_MIX_LY = parseFloat(r.SALES_MIX_LY) || 0;
            return row;
          });
          /* Extract dept list from rows if not provided separately */
          var deptsFromRows = {};
          rawRows.forEach(function (r) {
            var did = String(r.DEPARTMENT_ID || r.dept_id || '').trim();
            var dnm = String(r.Department || r.DEPARTMENT || '').trim();
            if (did && !deptsFromRows[did]) deptsFromRows[did] = dnm || did;
          });
          var deptsList = d.depts || Object.keys(deptsFromRows).map(function (id) {
            return { id: id, name: deptsFromRows[id] };
          });
          _cache[key] = { series: normSeries, depts: deptsList, source: 'live' };
          _apply(_cache[key]);
        }
      })
      .catch(function () {
        var synth = _buildSynthetic();
        _cache[key] = synth;
        _apply(synth);
      });
  }

  /* ── SYNTHETIC WEEKLY DATA FROM TRENDS_DATA ── */
  function _buildSynthetic() {
    var data = window.TRENDS_DATA || [];
    var depts = data.map(function (d) { return { id: d.id, name: d.name }; });

    /* For each dept build 52 weekly points by distributing L52W total */
    var allSeries = [];
    data.forEach(function (d) {
      var s52 = d.series && d.series['last_52_weeks'];
      var s12 = d.series && d.series['last_12_weeks'];
      if (!s52) return;

      var totalCY = parseFloat(s52.SALES_P2) || 0;
      var totalLY = parseFloat(s52.SALES_P1) || 0;
      var totalCYU = parseFloat(s52.UNITS_P2) || 0;
      var totalLYU = parseFloat(s52.UNITS_P1) || 0;
      var agpCY = parseFloat(s52.AGP_PCT_P2) || 0;
      var agpLY = parseFloat(s52.AGP_PCT_P1) || 0;
      var msCY = parseFloat(s52.MARKET_SHARE_FOOD_P2) || 0;

      /* Generate 52 weekly points with seasonal sine wave + noise */
      for (var w = 1; w <= 52; w++) {
        /* Seasonal index: higher in mid-year (weeks 10-25) */
        var seasonal = 1 + 0.25 * Math.sin((w - 13) * Math.PI / 26);
        /* Add pseudo-random noise based on dept id + week */
        var seed = (parseInt(d.id) || 1) * 17 + w * 31;
        var noise = 1 + 0.08 * (((seed * 1664525 + 1013904223) >>> 0) % 1000 / 1000 - 0.5);
        var wCY = totalCY / 52 * seasonal * noise;
        var wLY = totalLY / 52 * seasonal * (noise * 0.97);
        var wCYU = totalCYU / 52 * seasonal * noise;
        var wLYU = totalLYU / 52 * seasonal * (noise * 0.95);
        allSeries.push({
          dept_id: d.id, week: w,
          NET_AMT: Math.round(wCY * 10) / 10,
          NET_AMT_LY: Math.round(wLY * 10) / 10,
          ITEM_QTY: Math.round(wCYU),
          ITEM_QTY_LY: Math.round(wLYU),
          AGP_RATE: agpCY + (noise - 1) * 2,
          AGP_RATE_LY: agpLY,
          MARKET_SHARE: msCY + (noise - 1) * 0.5,
          DEADNET_COST: parseFloat(s52.DEADNET_COST_P2 || 0) / 52 * seasonal * noise,
          TOTAL_ALLOWANCES: parseFloat(s52.TOTAL_ALLOWANCES_P2 || 0) / 52 * seasonal * noise,
        });
      }
    });

    /* Aggregate across depts if no filter */
    return { series: allSeries, depts: depts, source: 'synthetic' };
  }

  /* ── APPLY DATA ── */
  function _apply(data) {
    _setLoading(false);
    /* Populate dept dropdown — prefer PAGE_DEPTS for accurate options */
    var dSel = document.getElementById('wtDeptSel');
    if (dSel) {
      var deptsForDropdown = (window.PAGE_DEPTS && window.PAGE_DEPTS.length) ? window.PAGE_DEPTS : (data.depts || []);
      var _allDeptOpt = (!_level || _level === 'division') ? '<option value="">All Departments</option>' : '';
      dSel.innerHTML = _allDeptOpt +
        deptsForDropdown.map(function (d) {
          return '<option value="' + d.id + '"' + (String(d.id) === String(_selDept) ? ' selected' : '') + '>' + _titleCase(d.name) + '</option>';
        }).join('');
    }
    /* Filter series by dept */
    var raw = data.series || [];
    if (_selDept) {
      var filtered = raw.filter(function (r) {
        return String(r.dept_id || r.DEPARTMENT_ID || '').trim() === String(_selDept).trim();
      });
      raw = filtered.length > 0 ? filtered : raw;
    }
    /* Aggregate by week */
    var byWeek = {};
    raw.forEach(function (r) {
      var w = r.week || r.FISCAL_WEEK_NBR;
      if (!w) return;
      w = parseInt(w);
      if (!byWeek[w]) byWeek[w] = { week: w, count: 0 };
      METRICS.forEach(function (m) {
        var v = parseFloat(r[m.key]);
        if (!isNaN(v)) { byWeek[w][m.key] = (byWeek[w][m.key] || 0) + v; }
        var vly = parseFloat(r[m.key + '_LY']);
        if (!isNaN(vly)) { byWeek[w][m.key + '_LY'] = (byWeek[w][m.key + '_LY'] || 0) + vly; }
        var vfc = parseFloat(r[m.key + '_FC']);
        if (!isNaN(vfc)) { byWeek[w][m.key + '_FC'] = (byWeek[w][m.key + '_FC'] || 0) + vfc; }
      });
      byWeek[w].count++;
    });
    _series = Object.values(byWeek).sort(function (a, b) { return a.week - b.week; });

    /* Show all weeks returned by the selected time period */
    var shown = _series;

    _renderLineChart(shown);
    _renderTable(data.depts || []);
    _renderSummaryTable(data);
  }

  /* ── LINE CHART ── */
  function _renderLineChart(weeks) {
    var el = document.getElementById('wtLineChart');
    if (!el) return;
    if (!weeks.length) {
      el.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8">No data available.</div>';
      return;
    }

    var W = 880, H = 260, pL = 70, pR = 20, pT = 20, pB = 45;
    var cW = W - pL - pR, cH = H - pT - pB;
    var meta = METRICS.find(function (m) { return m.key === _metric; }) || METRICS[0];

    var cyVals = weeks.map(function (w) { return parseFloat(w[meta.key]) || 0; });
    var lyVals = weeks.map(function (w) { return parseFloat(w[meta.key + '_LY']) || 0; });
    var hasLY  = lyVals.some(function (v) { return v > 0; });
    var allVals = cyVals.concat(lyVals.filter(function (v) { return v > 0; }));
    var validVals = allVals.filter(function (v) { return isFinite(v) && !isNaN(v) && v > 0; });
    if (!validVals.length) {
      el.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8">No data available for this metric.</div>';
      return;
    }
    var maxV = Math.max.apply(null, validVals) || 1;
    var minV = Math.min.apply(null, validVals) * 0.85 || 0;
    var range = (maxV - minV) || 1;

    function xPos(i) { return weeks.length <= 1 ? pL + cW / 2 : pL + (i / (weeks.length - 1)) * cW; }
    function yPos(v) {
      if (!isFinite(v) || isNaN(v)) return pT + cH;
      var y = pT + cH - ((v - minV) / range) * cH;
      return isFinite(y) ? y : pT + cH;
    }
    function fmtY(v) {
      if (meta.type === 'pct') return v.toFixed(1) + '%';
      var a = Math.abs(v);
      if (a >= 1e9) return '$' + (v / 1e9).toFixed(1) + 'B';
      if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
      if (a >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
      return '$' + v.toFixed(0);
    }

    var svg = '<svg width="100%" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="display:block">';

    /* Grid */
    for (var yi = 0; yi <= 5; yi++) {
      var yv = minV + range * yi / 5;
      var yp = yPos(yv);
      svg += '<line x1="' + pL + '" y1="' + yp + '" x2="' + (pL + cW) + '" y2="' + yp + '" stroke="#f1f5f9" stroke-width="1"/>';
      svg += '<text x="' + (pL - 6) + '" y="' + (yp + 4) + '" text-anchor="end" font-size="9" fill="#94a3b8" font-family="DM Sans,sans-serif">' + fmtY(yv) + '</text>';
    }
    /* X axis labels */
    var step = weeks.length <= 13 ? 1 : weeks.length <= 26 ? 2 : 4;
    weeks.forEach(function (w, i) {
      if (i % step !== 0 && i !== weeks.length - 1) return;
      var xp = xPos(i);
      svg += '<text x="' + xp + '" y="' + (pT + cH + 14) + '" text-anchor="middle" font-size="8.5" fill="#94a3b8" font-family="DM Sans,sans-serif">W' + w.week + '</text>';
    });
    /* X axis line */
    svg += '<line x1="' + pL + '" y1="' + (pT + cH) + '" x2="' + (pL + cW) + '" y2="' + (pT + cH) + '" stroke="#e2e8f0" stroke-width="1"/>';

    /* Gradient for CY area fill */
    var gid = 'wtgrad' + Math.round(Math.random() * 9999);
    svg += '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#2563eb" stop-opacity="0.11"/>' +
      '<stop offset="100%" stop-color="#2563eb" stop-opacity="0"/>' +
      '</linearGradient></defs>';

    /* LY line (gray) */
    var lyPath = '';
    lyVals.forEach(function (v, i) {
      if (!v || isNaN(v)) return;
      lyPath += (lyPath ? 'L' : 'M') + xPos(i) + ' ' + yPos(v);
    });
    if (lyPath) svg += '<path id="wt-ly-path" d="' + lyPath + '" fill="none" stroke="#cbd5e1" stroke-width="1.5" stroke-linecap="round"/>';

    /* CY area fill + line */
    var cyPath = '', cyFirst = null, cyLast = null;
    cyVals.forEach(function (v, i) {
      if (!v || isNaN(v)) return;
      if (cyFirst === null) cyFirst = i;
      cyLast = i;
      cyPath += (cyPath ? 'L' : 'M') + xPos(i) + ' ' + yPos(v);
    });
    if (cyPath && cyFirst !== null) {
      var areaD = cyPath + 'L' + xPos(cyLast) + ' ' + (pT + cH) + 'L' + xPos(cyFirst) + ' ' + (pT + cH) + 'Z';
      svg += '<path id="wt-area-fill" d="' + areaD + '" fill="url(#' + gid + ')" style="opacity:0"/>';
      svg += '<path id="wt-cy-path" d="' + cyPath + '" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round"/>';
    }

    /* Data points on CY line (only a few) */
    cyVals.forEach(function (v, i) {
      if (!v || isNaN(v)) return;
      if (i % step !== 0 && i !== cyVals.length - 1) return;
      svg += '<circle data-dot cx="' + xPos(i) + '" cy="' + yPos(v) + '" r="3" fill="#2563eb" stroke="#fff" stroke-width="1.5"/>';
    });

    /* Legend */
    var ly2 = pT + cH + 32;
    svg += '<circle cx="' + (pL) + '" cy="' + (ly2 - 2) + '" r="4" fill="none" stroke="#2563eb" stroke-width="1.5"/>';
    svg += '<text x="' + (pL + 10) + '" y="' + ly2 + '" font-size="9.5" fill="#475569" font-family="DM Sans,sans-serif">Current Year</text>';
    if (hasLY) {
      svg += '<circle cx="' + (pL + 100) + '" cy="' + (ly2 - 2) + '" r="4" fill="none" stroke="#cbd5e1" stroke-width="1.5"/>';
      svg += '<text x="' + (pL + 110) + '" y="' + ly2 + '" font-size="9.5" fill="#475569" font-family="DM Sans,sans-serif">Previous Year</text>';
    }

    svg += '</svg>';
    el.innerHTML = svg;
    _animateLinePaths(el);
  }

  /* ── LINE DRAW ANIMATION ── */
  function _animatePath(el, duration, delayMs) {
    if (!el || !el.getTotalLength) return;
    var len = el.getTotalLength();
    if (len <= 0) return;
    el.setAttribute('stroke-dasharray', len + ' ' + len);
    el.setAttribute('stroke-dashoffset', len);
    setTimeout(function() {
      var start = performance.now();
      (function step(ts) {
        var t = Math.min((ts - start) / duration, 1);
        var ease = 1 - Math.pow(1 - t, 3);
        el.setAttribute('stroke-dashoffset', String(len * (1 - ease)));
        if (t < 1) requestAnimationFrame(step);
      })(performance.now());
    }, delayMs || 0);
  }

  function _animateLinePaths(container) {
    _animatePath(container.querySelector('#wt-ly-path'), 420, 0);
    _animatePath(container.querySelector('#wt-cy-path'), 450, 0);
    var areaEl = container.querySelector('#wt-area-fill');
    if (areaEl) setTimeout(function() { areaEl.style.transition = 'opacity .35s'; areaEl.style.opacity = '1'; }, 120);
    container.querySelectorAll('circle[data-dot]').forEach(function(dot, i) {
      var target = parseFloat(dot.getAttribute('r')) || 3;
      dot.setAttribute('r', '0');
      setTimeout(function() {
        var start = performance.now(), dur = 140;
        (function tick(ts) {
          var t = Math.min((ts - start) / dur, 1), e = 1 - Math.pow(1 - t, 3);
          dot.setAttribute('r', String(target * e));
          if (t < 1) requestAnimationFrame(tick);
        })(performance.now());
      }, 360 + i * 22);
    });
  }

  /* ── SUMMARY TABLE ── */
  function _renderSummaryTable(data) {
    var el = document.getElementById('wtSummaryTable');
    if (!el) return;

    /* Category-overview context: show class breakdown from PAGE_CLASSES */
    if (_level === 'category' && window.PAGE_CLASSES && window.PAGE_CLASSES.length) {
      _renderClassSummaryTable(el, window.PAGE_CLASSES);
      return;
    }

    /* When a dept is selected and category rows are available, show category breakdown */
    var catRows = window.DEPT_CAT_ROWS || [];
    if (_selDept && catRows.length > 0) {
      _renderCatSummaryTable(el, catRows);
      return;
    }

    /* Default: dept-level summary from TRENDS_DATA */
    var td = window.TRENDS_DATA || [];
    var html = '<div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:14px">Department Performance Summary</div>';
    html += '<div style="overflow-x:auto;border:1px solid #e2e8f0;border-radius:10px">';
    html += '<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:800px">';
    html += '<thead><tr style="background:#f8fafc">' +
      '<th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Department</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Sales (YTD)</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Same Wk LY</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Growth %</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">L52W Total</th>' +
      '<th style="padding:9px 14px;text-align:center;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Trend</th>' +
      '</tr></thead><tbody>';

    var rows = td.filter(function (d) { return !_selDept || d.id === _selDept; });
    rows.sort(function (a, b) { return parseFloat((b.series.year_to_date || {}).SALES_P2 || 0) - parseFloat((a.series.year_to_date || {}).SALES_P2 || 0); });
    rows.forEach(function (d, i) {
      var ytd = d.series.year_to_date || {};
      var l52 = d.series.last_52_weeks || {};
      var cy = parseFloat(ytd.SALES_P2 || 0);
      var ly = parseFloat(ytd.SALES_P1 || 0);
      var chg = ly > 0 ? ((cy - ly) / ly * 100) : null;
      var l52tot = parseFloat(l52.SALES_P2 || 0);
      var pos = chg !== null && chg >= 0;
      var bg = i % 2 === 0 ? '#fff' : '#f8fafc';
      html += '<tr style="background:' + bg + '">' +
        '<td style="padding:9px 14px;border-bottom:1px solid #f1f5f9;font-weight:600;color:#1e293b">' + _titleCase(d.name) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:#0f172a">' + _fmtMoney(cy) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#64748b">' + _fmtMoney(ly) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:' + (chg === null ? '#94a3b8' : pos ? '#16a34a' : '#dc2626') + '">' +
        (chg === null ? '—' : (pos ? '▲ +' : '▼ ') + Math.abs(chg).toFixed(1) + '%') + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#334155">' + _fmtMoney(l52tot) + '</td>' +
        '<td style="padding:9px 14px;text-align:center;border-bottom:1px solid #f1f5f9">' +
        '<span style="padding:3px 10px;border-radius:99px;font-size:10.5px;font-weight:700;color:' + (chg === null ? '#94a3b8' : pos ? '#16a34a' : '#dc2626') +
        ';background:' + (chg === null ? '#f8fafc' : pos ? '#f0fdf4' : '#fff1f2') + '">' +
        (chg === null ? '—' : pos ? 'Positive' : 'Negative') + '</span></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    el.innerHTML = html;
  }

  function _renderClassSummaryTable(el, clsRows) {
    /* Filter to currently selected category if one is chosen */
    var rows = _selCat
      ? clsRows.filter(function(r){ return String(r.CATEGORY_ID||'').trim() === _selCat; })
      : clsRows;
    rows = rows.slice().sort(function(a,b){ return (parseFloat(b.SALES_P2)||0)-(parseFloat(a.SALES_P2)||0); });
    var html = '<div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:14px">Class Performance Summary</div>';
    html += '<div style="overflow-x:auto;border:1px solid #e2e8f0;border-radius:10px">';
    html += '<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:700px">';
    html += '<thead><tr style="background:#f8fafc">' +
      '<th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Class</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Sales (CY)</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Sales (LY)</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Growth %</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Units</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">AGP %</th>' +
      '<th style="padding:9px 14px;text-align:center;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Trend</th>' +
      '</tr></thead><tbody>';
    rows.forEach(function(r, i) {
      var cy  = parseFloat(r.SALES_P2)  || 0;
      var ly  = parseFloat(r.SALES_P1)  || 0;
      var chg = parseFloat(r.SALES_PCT_CHG);
      if (isNaN(chg)) chg = ly > 0 ? ((cy - ly) / ly * 100) : null;
      var units = parseFloat(r.UNITS_P2) || 0;
      var agp   = parseFloat(r.AGP_PCT_P2);
      var pos   = chg !== null && chg >= 0;
      var nm    = (r.CLASS || 'Class ' + r.CLASS_ID).toString().replace(/^\d+\s*[-–—]\s*/, '').trim();
      var bg    = i % 2 === 0 ? '#fff' : '#f8fafc';
      html += '<tr style="background:' + bg + '">' +
        '<td style="padding:9px 14px;border-bottom:1px solid #f1f5f9;font-weight:600;color:#1e293b">' + _titleCase(nm) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:#0f172a">' + _fmtMoney(cy) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#64748b">' + _fmtMoney(ly) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:' + (chg===null?'#94a3b8':pos?'#16a34a':'#dc2626') + '">' +
        (chg===null ? '—' : (pos ? '▲ +' : '▼ ') + Math.abs(chg).toFixed(1) + '%') + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#334155">' + (units>=1e3?(units/1e3).toFixed(1)+'K':Math.round(units).toLocaleString()) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#334155">' + (isNaN(agp)?'—':agp.toFixed(2)+'%') + '</td>' +
        '<td style="padding:9px 14px;text-align:center;border-bottom:1px solid #f1f5f9">' +
        '<span style="padding:3px 10px;border-radius:99px;font-size:10.5px;font-weight:700;color:' + (chg===null?'#94a3b8':pos?'#16a34a':'#dc2626') +
        ';background:' + (chg===null?'#f8fafc':pos?'#f0fdf4':'#fff1f2') + '">' +
        (chg===null ? '—' : pos ? 'Positive' : 'Negative') + '</span></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    el.innerHTML = html;
  }

  function _renderCatSummaryTable(el, catRows) {
    var rows = catRows.slice().sort(function (a, b) {
      return (parseFloat(b.SALES_P2) || 0) - (parseFloat(a.SALES_P2) || 0);
    });
    var html = '<div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:14px">Category Performance Summary</div>';
    html += '<div style="overflow-x:auto;border:1px solid #e2e8f0;border-radius:10px">';
    html += '<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:800px">';
    html += '<thead><tr style="background:#f8fafc">' +
      '<th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Category</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Sales (CY)</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Sales (LY)</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Growth %</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Units</th>' +
      '<th style="padding:9px 14px;text-align:right;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">AGP %</th>' +
      '<th style="padding:9px 14px;text-align:center;font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.05em;border-bottom:1.5px solid #e2e8f0">Trend</th>' +
      '</tr></thead><tbody>';
    rows.forEach(function (r, i) {
      var cy  = parseFloat(r.SALES_P2) || 0;
      var ly  = parseFloat(r.SALES_P1) || 0;
      var chg = parseFloat(r.SALES_PCT_CHG);
      if (isNaN(chg)) chg = ly > 0 ? ((cy - ly) / ly * 100) : null;
      var units = parseFloat(r.UNITS_P2) || 0;
      var agp   = parseFloat(r.AGP_PCT_P2);
      var pos   = chg !== null && chg >= 0;
      var catNm = (r.Category || 'Cat ' + r.CATEGORY_ID).toString().replace(/^\d+\s*[-–—]\s*/, '').trim();
      var bg    = i % 2 === 0 ? '#fff' : '#f8fafc';
      html += '<tr style="background:' + bg + '">' +
        '<td style="padding:9px 14px;border-bottom:1px solid #f1f5f9;font-weight:600;color:#1e293b">' + _titleCase(catNm) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:#0f172a">' + _fmtMoney(cy) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#64748b">' + _fmtMoney(ly) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;font-weight:600;color:' + (chg === null ? '#94a3b8' : pos ? '#16a34a' : '#dc2626') + '">' +
        (chg === null ? '—' : (pos ? '▲ +' : '▼ ') + Math.abs(chg).toFixed(1) + '%') + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#334155">' + (units >= 1e3 ? (units / 1e3).toFixed(1) + 'K' : Math.round(units).toLocaleString()) + '</td>' +
        '<td style="padding:9px 14px;text-align:right;border-bottom:1px solid #f1f5f9;color:#334155">' + (isNaN(agp) ? '—' : agp.toFixed(2) + '%') + '</td>' +
        '<td style="padding:9px 14px;text-align:center;border-bottom:1px solid #f1f5f9">' +
        '<span style="padding:3px 10px;border-radius:99px;font-size:10.5px;font-weight:700;color:' + (chg === null ? '#94a3b8' : pos ? '#16a34a' : '#dc2626') +
        ';background:' + (chg === null ? '#f8fafc' : pos ? '#f0fdf4' : '#fff1f2') + '">' +
        (chg === null ? '—' : pos ? 'Positive' : 'Negative') + '</span></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    el.innerHTML = html;
  }

    function _renderTable(depts) {
    /* dept dropdown already handled in _apply */
    var dSel = document.getElementById('wtDeptSel');
    if (dSel) dSel.value = _selDept;
  }

  function _sortTable(col) { /* simple - re-render with sort */ }

  /* ── FILTER HANDLERS ── */
  function _onDept() {
    _selDept = (document.getElementById('wtDeptSel') || {}).value || '';
    _selCat   = '';
    _selClass = '';
    _populateCatDropdown(_selDept);
    _populateClassDropdown('');
    _cache = {};
    _load();
  }

  function _onCat() {
    _selCat   = (document.getElementById('wtCatSel') || {}).value || '';
    _selClass = '';
    _populateClassDropdown(_selCat);
    _cache = {};
    _load();
  }

  function _onClass() {
    _selClass = (document.getElementById('wtClassSel') || {}).value || '';
    _cache = {};
    _load();
  }

  function _onPeriod() {
    _selPeriod = (document.getElementById('wtPeriodSel') || { value: 'year_to_date' }).value || 'year_to_date';
    _cache = {};
    _load();
  }

  function _onComparison() {
    _selCompar = (document.getElementById('wtCompSel') || { value: 'same_period_ly' }).value || 'same_period_ly';
    _cache = {};
    _load();
  }

  /* Populate category dropdown from PAGE_CATS or rows filtered by dept */
  function _populateCatDropdown(deptId) {
    var sel = document.getElementById('wtCatSel');
    if (!sel) return;
    var map  = window.DEPT_CATS_MAP  || {};
    var cats = deptId ? (map[deptId] || []) : (window.PAGE_CATS || []);
    sel.innerHTML = '<option value="">All Categories</option>' +
      cats.map(function (c) {
        var nm = c.name || c.Category || ('Cat ' + (c.id || c.CATEGORY_ID));
        var id = c.id   || c.CATEGORY_ID;
        return '<option value="' + id + '"' + (id === _selCat ? ' selected' : '') + '>' + nm + '</option>';
      }).join('');
  }

  /* Populate class dropdown from PAGE_CLASSES filtered by category */
  function _populateClassDropdown(catId) {
    var sel = document.getElementById('wtClassSel');
    if (!sel) return;
    var classes = (window.PAGE_CLASSES || []).filter(function (r) {
      return !catId || String(r.CATEGORY_ID || '').trim() === String(catId).trim();
    });
    sel.innerHTML = '<option value="">All Classes</option>' +
      classes.map(function (r) {
        var nm = r.CLASS || ('Class ' + r.CLASS_ID);
        var id = r.CLASS_ID;
        return '<option value="' + id + '"' + (String(id) === _selClass ? ' selected' : '') + '>' + nm + '</option>';
      }).join('');
  }

  function _onMetric(key) {
    _metric = key;
    document.querySelectorAll('#wtMetricTabs .wt-tab').forEach(function (b) {
      var active = b.getAttribute('data-key') === key;
      b.style.background = active ? '#2563eb' : '#fff';
      b.style.color = active ? '#fff' : '#64748b';
      b.style.borderColor = active ? '#2563eb' : '#e2e8f0';
      b.style.fontWeight = active ? '600' : '400';
    });
    var cacheKey = [_selDept, _selPeriod, _selCompar].join('|');
    if (_cache[cacheKey]) { _apply(_cache[cacheKey]); }
  }


  /* ── EXPORT ── */
  function exportCSV() {
    var key = _selDept + '|all';
    var d = _cache[key]; if (!d) return;
    var rows = [['Week', 'CY Sales', 'LY Sales', 'CY Units', 'LY Units', 'AGP %']];
    (_series || []).forEach(function (w) {
      rows.push([w.week, w.NET_AMT || '', w.NET_AMT_LY || '', w.ITEM_QTY || '', w.ITEM_QTY_LY || '', w.AGP_RATE || '']);
    });
    var csv = rows.map(function (r) { return r.map(function (c) { return '"' + (c || '').toString().replace(/"/g, '""') + '"'; }).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = 'weekly_trends.csv'; a.click();
  }

  /* ── HELPERS ── */
  function _fmtMoney(v) {
    if (!v || isNaN(v)) return '\u2014';
    v = parseFloat(v); var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v.toFixed(0);
  }
  function _titleCase(s) { return String(s).toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); }); }
  function _setLoading(on) {
    var el = document.getElementById('wtLineChart');
    if (el && on) el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:200px;color:#94a3b8">' +
      '<div style="width:20px;height:20px;border:2px solid #e2e8f0;border-top-color:#2563eb;border-radius:50%;animation:spin .7s linear infinite;margin-right:10px"></div>Loading\u2026</div>';
  }
  function _setMsg(msg) {
    var el = document.getElementById('wtLineChart');
    if (el) el.innerHTML = '<div style="padding:32px;text-align:center;color:#94a3b8">' + msg + '</div>';
  }

  /* ── MODAL ── */
  function _ensureModal() {
    if (document.getElementById('weeklyTrendsModal')) return;
    var el = document.createElement('div');
    el.id = 'weeklyTrendsModal';
    el.style.cssText = 'position:fixed;inset:0;z-index:3000;background:rgba(15,23,42,.55);display:none;align-items:flex-start;justify-content:center;padding:24px 16px;overflow-y:auto;backdrop-filter:blur(3px)';

    el.innerHTML =
      '<div style="background:#fff;border-radius:16px;box-shadow:0 24px 80px rgba(0,0,0,.22);width:100%;max-width:1060px;margin:auto;display:flex;flex-direction:column;overflow:hidden">' +

      /* Header */
      '<div style="padding:20px 24px 16px;border-bottom:1px solid #f1f5f9;display:flex;align-items:flex-start;justify-content:space-between;flex-shrink:0">' +
      '<div>' +
      '<div id="wtModalTitle" style="font-size:16px;font-weight:700;color:#0f172a">Weekly Department Trends Analysis</div>' +
      '<div id="wtModalSub" style="font-size:12px;color:#94a3b8;margin-top:3px">Department performance by week vs last year with forecast projections</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
      '<button onclick="WeeklyTrends.exportCSV()" style="padding:7px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:7px;font-size:12px;color:#475569;cursor:pointer;font-family:inherit;display:flex;align-items:center;gap:5px">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Export</button>' +
      '<button onclick="WeeklyTrends.close()" style="width:32px;height:32px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:18px;font-family:inherit">&times;</button>' +
      '</div>' +
      '</div>' +

      /* Controls row — Department, Time Range, Metric */
      '<div style="padding:14px 24px;border-bottom:1px solid #f1f5f9;background:#f8fafc;display:flex;gap:14px;flex-wrap:wrap;align-items:flex-end">' +
      /* Department */
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Department</label>' +
      '<select id="wtDeptSel" onchange="WeeklyTrends._onDept()" style="padding:7px 10px;min-width:160px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      '<option value="">All Departments</option>' +
      '</select>' +
      '</div>' +
      /* Category — drill-down from Department */
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Category</label>' +
      '<select id="wtCatSel" onchange="WeeklyTrends._onCat()" style="padding:7px 10px;min-width:155px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      '<option value="">All Categories</option>' +
      '</select>' +
      '</div>' +
      /* Time Range */
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Time Range</label>' +
      '<select id="wtPeriodSel" onchange="WeeklyTrends._onPeriod()" style="padding:7px 10px;min-width:140px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      '<option value="year_to_date">Year to Date</option>' +
      '<option value="last_52_weeks">Last 52 Weeks</option>' +
      '<option value="last_26_weeks">Last 26 Weeks</option>' +
      '<option value="last_12_weeks">Last 12 Weeks</option>' +
      '</select>' +
      '</div>' +
      /* Metric (kept for chart selection) */
      '<div style="display:flex;flex-direction:column;gap:3px">' +
      '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Metric</label>' +
      '<select id="wtMetricDropSel" onchange="WeeklyTrends._onMetric(this.value)" style="padding:7px 10px;min-width:120px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">' +
      METRICS.map(function (m) { return '<option value="' + m.key + '">' + m.label + '</option>'; }).join('') +
      '</select>' +
      '</div>' +
      '</div>' +

      /* Chart section */
      '<div style="padding:20px 24px 12px;flex-shrink:0">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">' +
      '<div>' +
      '<div style="font-size:13px;font-weight:700;color:#0f172a" id="wtChartTitle">Weekly Total Sales Trends</div>' +
      '<div style="font-size:11px;color:#94a3b8;margin-top:2px">Week-by-week trend vs previous year</div>' +
      '</div>' +
      '</div>' +
      '<div id="wtLineChart" style="overflow:hidden"></div>' +
      '</div>' +

      /* Summary table */
      '<div style="padding:0 24px 24px;overflow-y:auto;max-height:400px"><div id="wtSummaryTable"></div></div>' +

      '</div>';

    el.addEventListener('click', function (e) { if (e.target === el) close(); });
    document.body.appendChild(el);

  }

  return { open, close, exportCSV, _onDept, _onCat, _onClass, _onMetric, _onPeriod, _onComparison, _sortTable };
})();
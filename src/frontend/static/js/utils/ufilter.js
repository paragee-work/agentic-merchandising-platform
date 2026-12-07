/* ufilter.js — Universal filter panel logic.
 * Exposes window.UFilter. Loaded by base.html before page scripts.
 *
 * Panel controls are purely presentational — no action fires on dropdown change.
 * "Apply Filters" collects all values and navigates exactly once.
 * "Reset Filters" navigates back to the page's default URL (latest data). */
window.UFilter = (function () {
  var _open = false;

  /* ── HTML builder helpers ── */
  function _lbl(t) {
    return '<div style="font-size:9.5px;font-weight:700;color:#2563eb;text-transform:uppercase;' +
           'letter-spacing:.06em;padding-top:2px;border-top:1px solid #f1f5f9;margin-top:2px">' + t + '</div>';
  }
  /* fn is optional — omit or pass '' to make the control deferred only */
  function _inp(id, lbl, ph, val, fn) {
    return '<div style="display:flex;flex-direction:column;gap:4px">' +
      '<label style="font-size:9.5px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em">' + lbl + '</label>' +
      '<input id="uf_' + id + '" type="text" placeholder="' + ph + '" value="' + (val || '') + '" ' +
      'style="padding:8px 10px;border:1.5px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;outline:none;background:#f8fafc"' +
      (fn ? ' oninput="' + fn + '"' : '') + '></div>';
  }
  function _sel(id, lbl, opts, val, fn, searchable) {
    return '<div style="display:flex;flex-direction:column;gap:4px">' +
      '<label style="font-size:9.5px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em">' + lbl + '</label>' +
      '<select id="uf_' + id + '" ' + (searchable ? 'data-searchable' : '') +
      ' style="padding:8px 10px;border:1.5px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#f8fafc;cursor:pointer;width:100%"' +
      (fn ? ' onchange="' + fn + '"' : '') + '>' +
      opts.map(function (o) {
        return '<option value="' + o.v + '"' + (o.v === (val || '') ? ' selected' : '') + '>' + o.l + '</option>';
      }).join('') +
      '</select></div>';
  }

  /* ── Option list builders ── */
  function _deptOpts() {
    var cfg = window.PAGE_FILTER_CONFIG || {};
    var opts = (cfg.level === 'division') ? [{ v: '', l: 'All Departments' }] : [];
    (window.PAGE_DEPTS || []).forEach(function (d) { opts.push({ v: d.id, l: d.name }); });
    return opts;
  }
  function _catOpts(deptId) {
    var opts = [{ v: '', l: 'All Categories' }];
    (window.PAGE_CATS || []).forEach(function (c) {
      if (!deptId || !c.dept_id || String(c.dept_id) === String(deptId)) opts.push({ v: c.id, l: c.name });
    });
    return opts;
  }
  function _classOpts(catId) {
    var opts = [{ v: '', l: 'All Classes' }];
    (window.PAGE_CLASSES || []).forEach(function (cl) {
      if (!catId || !cl.cat_id || String(cl.cat_id) === String(catId)) opts.push({ v: cl.id, l: cl.name });
    });
    return opts;
  }
  function _comparisonOpts(period) {
    if (period === 'year_to_date') {
      return [{ v: 'previous_year_to_date', l: 'vs Previous YTD' }];
    } else if (period === 'last_52_weeks') {
      return [{ v: 'same_period_ly', l: 'vs Same Period LY' }];
    } else {
      return [
        { v: 'same_period_ly',  l: 'vs Same Period LY' },
        { v: 'previous_period', l: 'vs Previous Period' }
      ];
    }
  }
  function _vendorComparisonOpts(period) {
    var map = {
      'last_12_weeks': [{ v: 'same_12_weeks_ly', l: 'vs Same 12 Weeks LY' }, { v: 'previous_12weeks', l: 'vs Previous 12 Weeks' }],
      'last_26_weeks': [{ v: 'same_26_weeks_ly', l: 'vs Same 26 Weeks LY' }, { v: 'previous_26weeks', l: 'vs Previous 26 Weeks' }],
      'last_52_weeks': [{ v: 'previous_52weeks', l: 'vs Previous 52 Weeks' }],
      'year_to_date':  [{ v: 'previous_year_to_date', l: 'vs Previous YTD' }]
    };
    return map[period] || map['last_52_weeks'];
  }

  /* ── Build panel body HTML ── */
  function _build() {
    var body = document.getElementById('uFilterBody'); if (!body) return;
    var cfg = window.PAGE_FILTER_CONFIG || {}, level = cfg.level || 'division', html = '';
    var curPeriod = cfg.time_period || 'year_to_date';

    /* PERIOD — onchange only updates comparison options, does NOT navigate */
    if (level !== 'vendor') {
      html += _sel('period', 'Time Period', [
        { v: 'year_to_date',  l: 'Year to Date' },
        { v: 'last_52_weeks', l: 'Last 52 Weeks' },
        { v: 'last_26_weeks', l: 'Last 26 Weeks' },
        { v: 'last_12_weeks', l: 'Last 12 Weeks' }
      ], curPeriod, 'UFilter._onPanelPeriodChange(this.value)', false);
    }

    /* COMPARISON — division only, fully deferred */
    if (level === 'division') {
      html += _sel('comparison', 'Compare Against', _comparisonOpts(curPeriod),
        cfg.comparison || _comparisonOpts(curPeriod)[0].v, '', false);
    }

    /* DIVISION / DEPARTMENT / CATEGORY / CATEGORY-OVERVIEW */
    if (level === 'division' || level === 'department' || level === 'category' || level === 'category-overview') {
      html += _lbl('Filters');
      html += _sel('dept', 'Department', _deptOpts(), cfg.dept_id || '', '', true);
      if (level !== 'division') {
        html += _sel('cat', 'Category', _catOpts(cfg.dept_id || ''), cfg.cat_id || '', '', true);
      }
      if (level === 'category') {
        html += _sel('cls', 'Class', _classOpts(cfg.cat_id || ''), cfg.class_id || '', '', true);
      }
      html += _lbl('Sort & Highlight');
      html += _sel('sort', 'Sort By', [
        { v: 'SALES_P2',      l: 'Revenue ↓' },
        { v: 'SALES_PCT_CHG', l: 'Growth % vs LY' },
        { v: 'AGP_PCT_P2',    l: 'Margin %' },
        { v: 'UNITS_P2',      l: 'Units ↓' }
      ], cfg.sort || 'SALES_P2', '', false);
      html += _sel('hl', 'Highlight', [
        { v: '',           l: 'None' },
        { v: 'top3',       l: 'Top 3 Revenue' },
        { v: 'growthUp',   l: 'Growing vs LY' },
        { v: 'growthDown', l: 'Declining vs LY' }
      ], cfg.hl || '', '', false);
    }

    /* VENDOR page */
    else if (level === 'vendor') {
      html += _lbl('Period & Comparison');
      html += _sel('period', 'Time Period', [
        { v: 'year_to_date',  l: 'Year to Date' },
        { v: 'last_52_weeks', l: 'Last 52 Weeks' },
        { v: 'last_26_weeks', l: 'Last 26 Weeks' },
        { v: 'last_12_weeks', l: 'Last 12 Weeks' }
      ], curPeriod, 'UFilter._onPanelVendorPeriodChange(this.value)', false);
      html += _sel('vendor_comparison', 'Compare Against', _vendorComparisonOpts(curPeriod),
        cfg.comparison || _vendorComparisonOpts(curPeriod)[0].v, '', false);
      html += _lbl('Filter By');
      html += _sel('dept', 'Department', _deptOpts(), cfg.dept_id || '', '', true);
      html += _sel('cat', 'Category', _catOpts(cfg.dept_id || ''), cfg.cat_id || '', '', true);
      html += _inp('vendor', 'Vendor Name', 'Search vendor…', cfg.vendor, '');
      html += _lbl('Status');
      html += _sel('status', 'Status', [
        { v: '',             l: 'All Statuses' },
        { v: 'Needs Review', l: 'Needs Review' },
        { v: 'On Track',     l: 'On Track' }
      ], cfg.status || '', '', false);
      html += _lbl('Sort By');
      html += _sel('sort', 'Sort By', [
        { v: 'SALES_P2',      l: 'Revenue ↓' },
        { v: 'SALES_PCT_CHG', l: 'Growth % vs LY' },
        { v: 'AGP_PCT_P2',    l: 'Margin %' },
        { v: 'UNITS_P2',      l: 'Units ↓' }
      ], cfg.sort || 'SALES_P2', '', false);
    }

    /* PRODUCT TRENDS page */
    else if (level === 'product') {
      html += _lbl('Division');
      html += '<div style="padding:8px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;font-weight:600;color:#374151;margin-bottom:12px">' +
              (window.PAGE_DIVISION || 'Division 1') + '</div>';
      html += _sel('dept', 'Department', _deptOpts(), cfg.dept_id || '', '', true);
      html += _lbl('Sort By');
      html += _sel('sort', 'Sort By', [
        { v: 'SALES_P2',      l: 'Revenue ↓' },
        { v: 'SALES_PCT_CHG', l: 'Growth % vs LY' },
        { v: 'AGP_PCT_P2',    l: 'Margin %' },
        { v: 'UNITS_P2',      l: 'Units ↓' }
      ], cfg.sort || 'SALES_P2', '', false);
    }

    body.innerHTML = html;
    if (window.SearchableSelect) {
      body.querySelectorAll('select[data-searchable]').forEach(function (el) {
        el._ss_done = false; SearchableSelect.init(el);
      });
    }
  }

  /* ── Panel open / close / toggle ── */
  function open() {
    _open = true;
    var p = document.getElementById('uFilterPanel');
    var tb = document.getElementById('chatTaskbar');
    if (p) p.style.display = 'flex';
    if (tb) tb.classList.add('chat-taskbar-hidden');
    _build();
    document.querySelectorAll('[id$="FilterBtn"]').forEach(function (b) {
      b.style.background = '#eff6ff'; b.style.color = '#2563eb';
    });
  }
  function close() {
    _open = false;
    var p = document.getElementById('uFilterPanel');
    var tb = document.getElementById('chatTaskbar');
    var panel = document.getElementById('chatPanel');
    if (p) p.style.display = 'none';
    if (tb && (!panel || panel.classList.contains('chat-hidden'))) tb.classList.remove('chat-taskbar-hidden');
    document.querySelectorAll('[id$="FilterBtn"]').forEach(function (b) {
      b.style.background = ''; b.style.color = '';
    });
  }
  function toggle() { _open ? close() : open(); }

  /* ── Panel period change: ONLY refreshes comparison options — no navigation ── */
  function _onPanelPeriodChange(v) {
    var compSel = document.getElementById('uf_comparison');
    if (!compSel) return;
    var opts = _comparisonOpts(v);
    compSel.innerHTML = opts.map(function (o) {
      return '<option value="' + o.v + '">' + o.l + '</option>';
    }).join('');
  }
  function _onPanelVendorPeriodChange(v) {
    var sel = document.getElementById('uf_vendor_comparison');
    if (!sel) return;
    var opts = _vendorComparisonOpts(v);
    sel.innerHTML = opts.map(function (o) {
      return '<option value="' + o.v + '">' + o.l + '</option>';
    }).join('');
  }

  /* ── Apply Filters — reads ALL panel values, navigates once ── */
  function apply() {
    var cfg   = window.PAGE_FILTER_CONFIG || {};
    var level = cfg.level || 'division';

    var period     = (document.getElementById('uf_period')            || {}).value || cfg.time_period || 'last_52_weeks';
    var comparison = (document.getElementById('uf_comparison')        || {}).value || cfg.comparison  || '';
    var vendorComp = (document.getElementById('uf_vendor_comparison') || {}).value || cfg.comparison  || 'previous_52weeks';
    var dept       = (document.getElementById('uf_dept')              || {}).value;
    var cat        = (document.getElementById('uf_cat')               || {}).value;
    var sort       = (document.getElementById('uf_sort')              || {}).value;
    var hl         = (document.getElementById('uf_hl')                || {}).value;
    var status     = (document.getElementById('uf_status')            || {}).value;

    /* Vendor — always navigate with full URL */
    if (level === 'vendor') {
      window.location.href = '/vendor' +
        '?period='     + encodeURIComponent(period) +
        '&comparison=' + encodeURIComponent(vendorComp) +
        '&dept='       + encodeURIComponent(dept !== undefined ? dept : (cfg.dept_id || '')) +
        '&cat='        + encodeURIComponent(cat  !== undefined ? cat  : (cfg.cat_id  || ''));
      return;
    }

    /* Department — navigate preserving dept id */
    if (level === 'department') {
      var targetDept = (dept !== undefined && dept !== '') ? dept : (cfg.dept_id || '1');
      window.location.href = '/department?id=' + encodeURIComponent(targetDept) +
                             '&period='         + encodeURIComponent(period);
      return;
    }

    /* Category-overview — navigate with dept + cat + period */
    if (level === 'category-overview') {
      var url = '/category-overview?period=' + encodeURIComponent(period);
      if (dept) url += '&dept=' + encodeURIComponent(dept);
      if (cat)  url += '&cat='  + encodeURIComponent(cat);
      window.location.href = url;
      return;
    }

    /* Category — period change navigates; sort/highlight applied in-memory */
    if (level === 'category') {
      var url = new URL(window.location.href);
      url.searchParams.set('period', period);
      window.location.href = url.toString();
      return;
    }

    /* Product Trends */
    if (level === 'product') {
      var url = new URL(window.location.href);
      url.searchParams.set('period', period);
      if (dept !== undefined) {
        if (dept) url.searchParams.set('dept', dept);
        else url.searchParams.delete('dept');
      }
      window.location.href = url.toString();
      return;
    }

    /* Division — if a specific dept is chosen, drill into that department page.
       If period/comparison changed, reload division with new params.
       Otherwise apply in-memory sort/highlight. */
    if (dept) {
      /* Specific department selected → navigate to its own page */
      window.location.href = '/department?id=' + encodeURIComponent(dept) +
                             '&period='         + encodeURIComponent(period);
      return;
    }

    var url = new URL(window.location.href);
    url.searchParams.set('period', period);
    if (comparison) url.searchParams.set('comparison', comparison);

    var periodChanged = period     !== cfg.time_period;
    var compChanged   = comparison !== cfg.comparison;

    if (periodChanged || compChanged) {
      window.location.href = url.toString();
      return;
    }

    /* No navigation: apply in-memory sort/highlight */
    if (sort) _sort(sort);
    if (hl)   _hl(hl);
    close();
  }

  /* ── Reset Filters — navigate to the page's default URL (no filter params) ── */
  function reset() {
    var cfg   = window.PAGE_FILTER_CONFIG || {};
    var level = cfg.level || 'division';
    localStorage.removeItem('savedUFilters_' + level);

    if (level === 'vendor') {
      window.location.href = '/vendor?period=last_52_weeks&comparison=previous_52weeks';
    } else if (level === 'department') {
      window.location.href = '/department?id=' + encodeURIComponent(cfg.dept_id || '1');
    } else if (level === 'category-overview') {
      window.location.href = '/category-overview';
    } else if (level === 'category') {
      var url = new URL(window.location.href);
      url.searchParams.delete('period');
      window.location.href = url.toString();
    } else if (level === 'product') {
      var url = new URL(window.location.href);
      url.searchParams.delete('period');
      url.searchParams.delete('dept');
      window.location.href = url.toString();
    } else {
      /* division */
      var url = new URL(window.location.href);
      url.searchParams.delete('period');
      url.searchParams.delete('comparison');
      window.location.href = url.toString();
    }
  }

  function saveFilters() {
    var cfg   = window.PAGE_FILTER_CONFIG || {};
    var level = cfg.level || 'all';
    var saved = {
      period:     (document.getElementById('uf_period')     || {}).value || cfg.time_period,
      dept:       (document.getElementById('uf_dept')       || {}).value || cfg.dept_id || '',
      cat:        (document.getElementById('uf_cat')        || {}).value || cfg.cat_id  || '',
      comparison: (document.getElementById('uf_comparison') || {}).value || cfg.comparison || '',
      sort:       (document.getElementById('uf_sort')       || {}).value || cfg.sort || ''
    };
    localStorage.setItem('savedUFilters_' + level, JSON.stringify(saved));
    var btn = document.getElementById('uFilterSaveBtn');
    if (btn) { btn.textContent = 'Saved!'; setTimeout(function () { btn.textContent = 'Save Filters'; }, 2000); }
  }

  /* ── In-memory helpers used by Apply (division sort / highlight) ── */
  function _sort(v) {
    var st = window.Dashboard && Dashboard._getState ? Dashboard._getState() : {};
    if (st.rows && window.Dashboard && Dashboard.init) {
      var rows = st.rows.slice().sort(function (a, b) { return (parseFloat(b[v]) || 0) - (parseFloat(a[v]) || 0); });
      Dashboard.init(Object.assign({}, st, { rows: rows, metric: v }));
    }
    if (window.VendorTable && VendorTable.sortCol) {
      var colMap = { 'SALES_P2': 4, 'SALES_PCT_CHG': 4, 'AGP_PCT_P2': 6, 'UNITS_P2': 5 };
      if (colMap[v] !== undefined) VendorTable.sortCol(colMap[v]);
    }
  }
  function _hl(v) {
    var st = window.Dashboard && Dashboard._getState ? Dashboard._getState() : {};
    if (!st.rows) return;
    var rows = st.rows.slice();
    if (v === 'growthUp')   rows = rows.filter(function (r) { return (parseFloat(r.SALES_PCT_CHG) || 0) >= 0; });
    else if (v === 'growthDown') rows = rows.filter(function (r) { return (parseFloat(r.SALES_PCT_CHG) || 0) < 0; });
    else if (v === 'top3')  rows = rows.sort(function (a, b) { return (parseFloat(b.SALES_P2) || 0) - (parseFloat(a.SALES_P2) || 0); }).slice(0, 3);
    if (window.Dashboard && Dashboard.init) Dashboard.init(Object.assign({}, st, { rows: rows }));
  }

  /* ── Page-header toolbar helpers (period / comparison dropdowns in page header) ── */
  function _period(v) {
    var cfg = window.PAGE_FILTER_CONFIG || {};
    if (cfg.level === 'vendor') {
      var defaults = {
        'last_12_weeks': 'same_12_weeks_ly', 'last_26_weeks': 'same_26_weeks_ly',
        'last_52_weeks': 'previous_52weeks',  'year_to_date':  'previous_year_to_date'
      };
      window.location.href = '/vendor?period=' + encodeURIComponent(v) +
        '&comparison=' + encodeURIComponent(defaults[v] || 'previous_year_to_date') +
        '&dept=' + encodeURIComponent(cfg.dept_id || '') +
        '&cat='  + encodeURIComponent(cfg.cat_id  || '');
      return;
    }
    var url = new URL(window.location.href);
    url.searchParams.set('period', v);
    window.location.href = url.toString();
  }
  function _comparison(v) {
    var url = new URL(window.location.href);
    url.searchParams.set('comparison', v);
    window.location.href = url.toString();
  }

  /* Called by initPageCompSel — sets up page-header period & comparison selects */
  function initPageCompSel(periodSelId, compSelId) {
    var pSel = document.getElementById(periodSelId);
    var cSel = document.getElementById(compSelId);
    if (!cSel) return;

    function populate(p) {
      var opts = _comparisonOpts(p);
      var cur  = (window.PAGE_FILTER_CONFIG || {}).comparison || '';
      cSel.innerHTML = opts.map(function (o) {
        return '<option value="' + o.v + '"' + (o.v === cur ? ' selected' : '') + '>' + o.l + '</option>';
      }).join('');
    }

    var initP = (window.PAGE_FILTER_CONFIG || {}).time_period || 'last_52_weeks';
    populate(initP);

    if (pSel) {
      pSel.addEventListener('change', function () {
        populate(this.value);
        UFilter._period(this.value);
      });
    }
    cSel.addEventListener('change', function () { UFilter._comparison(this.value); });
  }

  /* Close panel when clicking outside */
  document.addEventListener('click', function (e) {
    var p = document.getElementById('uFilterPanel');
    if (_open && p && !p.contains(e.target) && !e.target.closest('[id$="FilterBtn"]')) close();
  });

  return {
    open: open, close: close, toggle: toggle,
    apply: apply, reset: reset, saveFilters: saveFilters,
    _period: _period, _comparison: _comparison,
    _onPanelPeriodChange: _onPanelPeriodChange,
    _onPanelVendorPeriodChange: _onPanelVendorPeriodChange,
    _sort: _sort, _hl: _hl,
    initPageCompSel: initPageCompSel,
    comparisonOpts: _comparisonOpts
  };
})();

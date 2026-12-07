/* UPC3 promotion plan modal. */
window.Upc3Promo = (function () {
  var _state = null;
  var _scatterStore = {};
  var _binHideTimer = null;

  function mountDepartmentBadge(cfg) {
    cfg = cfg || {};
    var grid = document.getElementById('heatmapGrid');
    if (!grid) return;
    var availability = null;
    var availabilityPromise = null;

    function markAvailable(catId) {
      var raw = String(catId || '').trim();
      if (!raw) return;
      availability[raw] = true;
      availability[raw.replace(/^0+/, '') || raw] = true;
    }

    function loadAvailability() {
      if (availability) return Promise.resolve(availability);
      if (availabilityPromise) return availabilityPromise;
      availabilityPromise = fetch('/api/upc3-availability?dept=' + encodeURIComponent(cfg.deptId || '')).then(function (r) {
        return r.json();
      }).catch(function () {
        return null;
      }).then(function (data) {
        if (!data) {
          availability = null;
          return availability;
        }
        var counts = (data && data.counts) || {};
        availability = {};
        Object.keys(counts).forEach(function (catId) {
          if (_num(counts[catId]) > 0) markAvailable(catId);
        });
        ((data && data.categories) || []).forEach(function (catId) {
          markAvailable(catId);
        });
        return availability;
      });
      availabilityPromise.then(pruneUnavailable);
      return availabilityPromise;
    }

    function isAvailable(catId) {
      if (!availability) return true;
      catId = String(catId || '').trim();
      return !!(availability[catId] || availability[catId.replace(/^0+/, '') || catId]);
    }

    function pruneUnavailable() {
      if (!availability) return;
      Array.prototype.slice.call(grid.querySelectorAll('.upc3-badge')).forEach(function (btn) {
        if (!isAvailable(btn.getAttribute('data-cat-id'))) btn.remove();
      });
    }

    function inject() {
      var rows = (window.Dashboard && Dashboard._getRows ? Dashboard._getRows() : cfg.catRows) || [];
      var realRows = rows.filter(function (r) {
        var id = String(r.CATEGORY_ID || '').trim().toLowerCase();
        var name = String(r.Category || r.CATEGORY || '').trim().toLowerCase();
        return id && id !== 'all categories id' && id !== 'all' && name.indexOf('all categories') === -1;
      });
      realRows.forEach(function (row) {
        var catId = String(row.CATEGORY_ID || '').trim();
        if (!isAvailable(catId)) return;
        var cell = _findCategoryCell(grid, row);
        if (!cell || cell.querySelector('.upc3-badge')) return;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'upc3-badge';
        btn.setAttribute('data-cat-id', catId);
        btn.textContent = 'Promo Action';
        btn.style.cssText = 'display:block;margin-top:8px;width:100%';
        btn.onclick = function (e) {
          e.stopPropagation();
          open({
            catRow: row,
            deptId: cfg.deptId,
            deptName: cfg.deptName,
            divisionName: cfg.divisionName,
            period: cfg.period || (window.currentPeriod || 'year_to_date')
          });
        };
        cell.appendChild(btn);
      });
    }

    function injectAndRefreshAvailability() {
      inject();
      loadAvailability();
    }

    setTimeout(injectAndRefreshAvailability, 0);
    setTimeout(injectAndRefreshAvailability, 250);
    setTimeout(injectAndRefreshAvailability, 800);
    if (!grid._upc3Observer) {
      grid._upc3Observer = new MutationObserver(function () { setTimeout(injectAndRefreshAvailability, 20); });
      grid._upc3Observer.observe(grid, { childList: true, subtree: true });
    }
  }

  function open(payload) {
    payload = payload || {};
    var catRow = payload.catRow || {};
    _state = {
      catRow: catRow,
      deptId: String(payload.deptId || catRow.DEPARTMENT_ID || ''),
      deptName: payload.deptName || catRow.Department || 'Department',
      divisionName: payload.divisionName || catRow.Division || 'Division',
      period: payload.period || catRow.time_period || 'year_to_date',
      classRows: [],
      upcRows: [],
      ncrcRows: [],
      allNcrcRows: [],
      vendors: [],
      allVendors: [],
      plans: [],
      weeks: [],
      dataSource: '',
      filters: {},
      summary: {},
      isLoading: true,
      loadError: '',
      requestSeq: 0,
      selectedVendor: '',
      selectedBin: '',
      search: '',
      selectedClass: '',
      selectedCig: '',
      selectedPlan: 'revenue',
      selectedNcrc: null,
      selectedPromoEntryWeek: '',
      detailMode: 'overview',
      promoMixView: 'all',
      promoMixZoom: 1.3,
      promoMixPanX: 0,
      promoMixPanY: 0,
      promoMixDrag: null,
      tacticEditor: null,
      weekly: null,
      // Previous flow started at strategy. Keep it here for reference:
      // screen: 'strategy',
      screen: 'plan',
      planMode: 'week',
      expandedPlanKey: null
    };
    _ensureModal();
    _render();
    document.getElementById('upc3Overlay').classList.add('open');
    _loadBackendData();
  }

  function close() {
    var el = document.getElementById('upc3Overlay');
    if (el) el.remove();
    var tip = document.getElementById('upc3ScatterTip');
    if (tip) tip.remove();
    var binTip = document.getElementById('upc3BinPopover');
    if (binTip) binTip.remove();
    _state = null;
  }

  function getAssistantContext() {
    if (!_state || !document.getElementById('upc3Overlay')) return '';
    var c = _state.catRow || {};
    var rows = _filteredNcrcRows();
    var selectedPlan = _state.selectedPlan || 'revenue';
    var visibleSummary = _visiblePlanSummary(selectedPlan);
    var visibleVendorRollup = _assistantVendorRollup(rows, selectedPlan);
    var topRows = rows.slice().sort(function (a, b) {
      return _num(_visibleMetricForItem(b, selectedPlan).sales) - _num(_visibleMetricForItem(a, selectedPlan).sales);
    }).slice(0, 8);
    var selected = _state.selectedNcrc || null;
    var lines = [
      '[UPC3_PROMO_UI]',
      'Screen: ' + (_state.screen === 'detail' ? 'NCRC Detail' : 'Promo Plan'),
      'Department: ' + _state.deptName + ' (' + _state.deptId + ')',
      'Category: ' + _clean(c.Category || c.CATEGORY || '') + ' (' + String(c.CATEGORY_ID || '').trim() + ')',
      'Period: ' + _state.period,
      'Selected optimizer: ' + _planLabel(selectedPlan),
      'Plan mode: ' + (_state.planMode || 'week'),
      'Loading: ' + (_state.isLoading ? 'yes' : 'no') + (_state.loadError ? ' | Error: ' + _state.loadError : ''),
      'Active filters: vendor=' + (_state.selectedVendor || 'All') +
        ', velocity_bin=' + (_state.selectedBin || 'All') +
        ', class=' + (_state.selectedClass || 'All') +
        ', CIG=' + (_state.selectedCig || 'All') +
        ', search=' + (_state.search || 'None'),
      'Counts: visible_ncrcs=' + rows.length +
        ', total_ncrcs=' + ((_state.allNcrcRows || []).length || _ncrcCount()) +
        ', vendors=' + (_state.vendors || []).length,
      _loadedUpc3SectionsContext(),
      'Visible table total (' + visibleSummary.label + '): sales=' + _fmtMoney(visibleSummary.sales) +
        ', units=' + _fmtUnits(visibleSummary.units) +
        ', agp=' + _fmtMoney(visibleSummary.agp) +
        ', aiv=' + _fmtMoney(visibleSummary.aiv) +
        ', margin=' + (_num(visibleSummary.margin)).toFixed(1) + '%' +
        ', households=' + _fmtUnits(visibleSummary.hh) +
        ', ly_sales=' + _fmtMoney(visibleSummary.ly_sales) +
        ', ly_units=' + _fmtUnits(visibleSummary.ly_units) +
        ', ly_agp=' + _fmtMoney(visibleSummary.ly_agp),
      'Available optimizers: ' + ((_state.plans || []).map(function (p) {
        return _planLabel(p.key) + ' sales=' + _fmtMoney(p.sales) + ', units=' + _fmtUnits(p.units) + ', agp=' + _fmtMoney(p.agp);
      }).join(' | ') || 'loading'),
      'Top vendors shown in UI: ' + (visibleVendorRollup.slice(0, 6).map(function (v) {
        return v.name + ' sales=' + _fmtMoney(v.sales) + ', share=' + v.share + '%, ncrcs=' + v.ncrc_count;
      }).join(' | ') || 'loading'),
      'Weeks: ' + (_visiblePlanRows().slice(0, 8).map(function (w) {
        return (w.title || 'Week') + ' sales=' + _fmtMoney(w.sales) + ', units=' + _fmtUnits(w.units) + ', agp=' + _fmtMoney(w.agp);
      }).join(' | ') || 'loading'),
      'Top NCRCs for selected plan: ' + (topRows.map(function (r, i) {
        var m = _planMetricForItem(r, selectedPlan);
        var vm = _visibleMetricForItem(r, selectedPlan);
        return (i + 1) + '. ' + (r.ncrc_id || '') + ' ' + _detailName(r) +
          ' vendor=' + (r.vendor || '') +
          ' class=' + (r.class_name || r.class_id || '') +
          ' bin=' + (r.velocity_bin || '') +
          ' visible_sales=' + _fmtMoney(vm.sales) +
          ' visible_units=' + _fmtUnits(vm.units) +
          ' visible_agp=' + _fmtMoney(vm.agp) +
          ' total_plan_sales=' + _fmtMoney(m.sales) +
          ' allowance=' + _fmtMoney(m.allowance);
      }).join(' | ') || 'none'),
      _selectedNcrcDetailContext(selectedPlan),
      _promoMixContext(selected),
      _tacticEditorContext()
    ];
    if (selected) {
      var sm = _planMetricForItem(selected, selectedPlan);
      lines.push('Selected NCRC: ' + (selected.ncrc_id || '') + ' ' + _detailName(selected) +
        ' vendor=' + (selected.vendor || '') +
        ' class=' + (selected.class_name || selected.class_id || '') +
        ' sales=' + _fmtMoney(sm.sales) +
        ' units=' + _fmtUnits(sm.units) +
        ' agp=' + _fmtMoney(sm.agp) +
        ' base_sales=' + _fmtMoney(sm.base_sales) +
        ' ly_sales=' + _fmtMoney(sm.ly_sales));
      lines.push('Selected NCRC promo entries: ' + ((selected.promo_entries || []).slice(0, 10).map(function (e) {
        return 'W' + (e.week || '') +
          ' price_area=' + (e.price_area || '') +
          ' tactic=' + (_promoText(e.tactic, e.discount_type, e.discount_value, e.depth) || e.tactic || 'No Promotion') +
          ' digital=' + (_promoText(e.digital_tactic, e.digital_discount_type, e.digital_discount_value, e.digital_depth) || '-') +
          ' reg=' + _fmtMoney(e.reg_price) +
          ' promo=' + _fmtMoney(e.promo_price) +
          ' funding=' + _fmtMoney(e.vendor_funding);
      }).join(' | ') || 'none'));
      lines.push('Selected NCRC promo history: ' + ((selected.promo_history || []).slice(0, 6).map(function (h) {
        return 'FY' + (h.fiscal_year || '') + ' W' + (h.fiscal_week || '') +
          ' sales=' + _fmtMoney(h.actual_sales) +
          ' units=' + _fmtUnits(h.actual_units) +
          ' agp=' + _fmtMoney(h.actual_agp) +
          ' tactic=' + (_promoText(h.promo_tactic, h.discount_type, h.discount_value, h.depth) || 'not available');
      }).join(' | ') || 'none'));
    }
    lines.push('Instruction: Answer as a UPC3 promo-planning analyst. Use Visible table total for plan-summary metrics and Top vendors shown in UI for vendor percentage/share answers. Do not recompute displayed vendor percentages. For tactic/offer recommendations, use Tactic editor content only when candidate rows are loaded; otherwise say tactic-level lift/candidate proof is not available in the current UI context. If the user asks about this/selected/current promo UI, refer to the active UPC3 modal, selected optimizer, selected filters, and selected NCRC.');
    return lines.join('\n');
  }

  function _tacticEditorContext() {
    if (!_state || !_state.tacticEditor) {
      return 'Tactic editor content: not open; tactic candidate metrics are not available from the current UI context.';
    }
    var ed = _state.tacticEditor;
    var item = (_state.ncrcRows || []).filter(function (r) { return String(r.ncrc_id || '') === String(ed.ncrcId || ''); })[0] || {};
    var candidates = ed.candidates && ed.candidates.length
      ? ed.candidates
      : _tacticCandidatesFor(item, ed.weekKey, ed.optimize);
    var selected = candidates[ed.stagedIndex] || candidates[0] || {};
    return 'Tactic editor content: ncrc=' + (item.ncrc_id || ed.ncrcId || '') +
      ', item=' + _detailName(item) +
      ', week=' + String(ed.weekKey || '').replace(/^w/i, '') +
      ', optimize=' + (ed.optimize || '') +
      ', loading=' + (ed.isLoading ? 'yes' : 'no') +
      (ed.loadError ? ', error=' + ed.loadError : '') +
      ', staged=' + _tacticCandidateContext(selected) +
      ', candidates=' + (candidates.slice(0, 5).map(function (c, i) {
        return (i + 1) + '. ' + _tacticCandidateContext(c);
      }).join(' | ') || 'none loaded');
  }

  function _loadedUpc3SectionsContext() {
    var sections = ['promo_plan'];
    if (_state && (_state.selectedNcrc || (_state.ncrcRows || [])[0])) sections.push('ncrc_detail');
    sections.push('promo_mix');
    if (_state && _state.tacticEditor) sections.push('tactic_editor');
    return 'Loaded UPC3 sections available to assistant: ' + sections.join(', ') +
      '. Tactic candidate rows require the tactic editor to be opened/loaded.';
  }

  function _selectedNcrcDetailContext(selectedPlan) {
    var item = (_state && (_state.selectedNcrc || (_filteredNcrcRows()[0] || null))) || null;
    if (!item) return 'NCRC detail content: no selected NCRC available.';
    var m = _planMetricForItem(item, selectedPlan || (_state.selectedPlan || 'revenue'));
    var baseAiv = _num(m.base_units) ? _num(m.base_sales) / Math.max(_num(m.base_units), 1) : 0;
    var promoAiv = _num(m.units) ? _num(m.sales) / Math.max(_num(m.units), 1) : _num(m.aiv);
    var promoMargin = _num(m.sales) ? _num(m.agp) / Math.max(_num(m.sales), 1) * 100 : _num(m.margin);
    var baseMargin = _num(m.base_sales) ? _num(m.base_agp) / Math.max(_num(m.base_sales), 1) * 100 : 0;
    return 'NCRC detail content: ncrc=' + (item.ncrc_id || item.UPC_NBR || '') +
      ', item=' + _detailName(item) +
      ', vendor=' + (item.vendor || '') +
      ', class=' + (item.class_name || item.class_id || '') +
      ', promo_sales=' + _fmtMoney(m.sales) +
      ', promo_units=' + _fmtUnits(m.units) +
      ', promo_agp=' + _fmtMoney(m.agp) +
      ', promo_aiv=' + _fmtMoney(promoAiv) +
      ', promo_margin=' + promoMargin.toFixed(1) + '%' +
      ', base_sales=' + _fmtMoney(m.base_sales) +
      ', base_units=' + _fmtUnits(m.base_units) +
      ', base_agp=' + _fmtMoney(m.base_agp) +
      ', base_aiv=' + _fmtMoney(baseAiv) +
      ', base_margin=' + baseMargin.toFixed(1) + '%' +
      ', ly_sales=' + _fmtMoney(m.ly_sales) +
      ', ly_units=' + _fmtUnits(m.ly_units) +
      ', ly_agp=' + _fmtMoney(m.ly_agp) +
      ', markdown=' + _fmtMoney(m.markdown) +
      ', allowance=' + _fmtMoney(m.allowance);
  }

  function _promoMixContext(item) {
    item = item || (_state && (_state.selectedNcrc || (_filteredNcrcRows()[0] || null))) || null;
    if (!item) return 'Promo Mix content: no selected NCRC available.';
    var mix = _promoMixRelationships(item);
    return 'Promo Mix content: hero=' + _detailName(item) +
      ', stores_analyzed=1118,348' +
      ', top_complement=' + mix.complements[0].name + ' (8.2%)' +
      ', top_substitute=' + mix.cannibalizers[0].name + ' (4.1%)' +
      ', complements=' + mix.complements.map(function (r) { return r.name + ' - ' + r.note; }).join(' | ') +
      ', cannibalizers=' + mix.cannibalizers.map(function (r) { return r.name + ' - ' + r.note; }).join(' | ') +
      ', recommended_pairing=' + mix.complements[0].name +
      ', stagger_vs=' + mix.cannibalizers.slice(1, 4).map(function (r) { return r.name; }).join(', ');
  }

  function _tacticCandidateContext(c) {
    c = c || {};
    var tactic = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    var digital = _promoText(c.digital_tactic, c.digital_discount_type, c.digital_discount_value, c.digital_depth);
    return 'rank=' + (c.rank === null || c.rank === undefined || c.rank === '' ? '-' : c.rank) +
      ', tactic=' + tactic +
      (digital ? ', digital=' + digital : '') +
      ', reg=' + _fmtMoney(c.reg_price) +
      ', promo=' + _fmtMoney(c.promo_price) +
      ', units=' + _fmtUnits(c.units) +
      ', sales=' + _fmtMoney(c.sales) +
      ', agp=' + _fmtMoney(c.agp) +
      ', base_units=' + _fmtUnits(c.base_units) +
      ', base_sales=' + _fmtMoney(c.base_sales) +
      ', base_agp=' + _fmtMoney(c.base_agp) +
      ', unit_lift=' + _signed(_liftPct(c.units, c.base_units), 0) + '%' +
      ', sales_lift=' + _signed(_liftPct(c.sales, c.base_sales), 0) + '%' +
      ', funding=' + _fmtMoney(c.vendor_funding) +
      ', reliability=' + _fmtPctValueMaybe(c.reliability) +
      ', guardrail=' + _fmtScore(c.guardrail) +
      ', score=' + _fmtTotalScore(c.score);
  }

  function _loadBackendData() {
    if (!_state) return;
    _state.isLoading = true;
    _state.loadError = '';
    var requestSeq = ++_state.requestSeq;
    _render();
    var catId = String(_state.catRow.CATEGORY_ID || '10').trim();
    var qs = '?dept=' + encodeURIComponent(_state.deptId) +
      '&cat=' + encodeURIComponent(catId) +
      '&period=' + encodeURIComponent(_state.period);
    fetch('/api/upc3-ncrcs' + qs).then(function (r) { return r.json(); }).catch(function () {
      return { ncrcs: [], vendors: [], summary: {}, error: 'Unable to load NCRC data' };
    }).then(function (data) {
      if (!_state || requestSeq !== _state.requestSeq) return;
      _state.allNcrcRows = (data || {}).ncrcs || [];
      _state.ncrcRows = _state.allNcrcRows;
      _state.allVendors = (data || {}).vendors || [];
      _state.vendors = _state.allVendors;
      _state.plans = (data || {}).plans || [];
      _state.weeks = (data || {}).weeks || [];
      if (!_state.expandedPlanKey && _state.weeks.length) _state.expandedPlanKey = _state.weeks[0].key || 'w1';
      _state.dataSource = (data || {}).data_source || '';
      _state.filters = (data || {}).filters || {};
      _state.summary = (data || {}).summary || {};
      _state.isLoading = false;
      _state.loadError = (data || {}).error || '';
      _normalizeNcrcRows();
      _render();
    });

    fetch('/api/class-rows' + qs).then(function (r) { return r.json(); }).catch(function () { return []; }).then(function (rows) {
      if (!_state || requestSeq !== _state.requestSeq) return;
      _state.classRows = Array.isArray(rows) ? rows : [];
      _render();
    });
    fetch('/api/upc-weekly' + qs).then(function (r) { return r.json(); }).catch(function () { return null; }).then(function (weekly) {
      if (!_state || requestSeq !== _state.requestSeq) return;
      _state.weekly = weekly || null;
      _render();
    });
    fetch('/api/pt-rows' + qs).then(function (r) { return r.json(); }).catch(function () { return { rows: [] }; }).then(function (data) {
      if (!_state || requestSeq !== _state.requestSeq) return;
      _state.upcRows = ((data || {}).rows || []).filter(function (r) {
        return String(r.CATEGORY_ID || '').trim() === String(_state.catRow.CATEGORY_ID || '10').trim();
      }).slice(0, 147);
      if (!_state.ncrcRows.length) _render();
    });
  }

  function _ensureModal() {
    if (document.getElementById('upc3Overlay')) return;
    var div = document.createElement('div');
    div.innerHTML =
      '<div id="upc3Overlay" class="upc3-overlay" onclick="if(event.target===this)Upc3Promo.close()">' +
        '<div class="upc3-modal" role="dialog" aria-modal="true">' +
          '<div id="upc3Top" class="upc3-top"></div>' +
          '<div id="upc3Nav" class="upc3-nav"></div>' +
          '<div class="upc3-main">' +
            '<div id="upc3Analysis" class="upc3-analysis"></div>' +
            '<aside id="upc3Right" class="upc3-right"></aside>' +
          '</div>' +
          '<div id="upc3Impact" class="upc3-impact"></div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(div.firstChild);
  }

  function _render() {
    if (!_state) return;
    var modal = document.querySelector('#upc3Overlay .upc3-modal');
    if (modal) modal.classList.toggle('plan', _state.screen === 'plan');
    if (modal) modal.classList.toggle('detail', _state.screen === 'detail');
    _renderTop();
    _renderNav();
    if (_state.screen === 'detail') {
      _renderNcrcDetail();
      return;
    }
    if (_state.screen === 'plan') {
      _renderPromotionPlan();
      return;
    }
    _state.screen = 'plan';
    _renderPromotionPlan();
  }

  function _ensureStrategyLayout() {
    var main = document.querySelector('#upc3Overlay .upc3-main');
    var footer = document.getElementById('upc3Impact');
    if (main && !document.getElementById('upc3Analysis')) {
      main.innerHTML = '<div id="upc3Analysis" class="upc3-analysis"></div><aside id="upc3Right" class="upc3-right"></aside>';
    }
    if (footer) footer.className = 'upc3-impact';
  }

  function _renderTop() {
    var c = _state.catRow;
    var title = _state.screen === 'detail' && _state.selectedNcrc ? _detailName(_state.selectedNcrc) : _clean(c.Category || 'Category 10');
    var deptLabel = _departmentLabel(c);
    var sales = _state.isLoading ? null : _metricOrFallback('sales', c.SALES_P2);
    var allowance = _state.isLoading ? null : _metricOrFallback('allowance', c.TOTAL_ALLOWANCES_P2);
    var categorySales = _num(c.SALES_P2 || sales);
    var ncrcLabel = _state.isLoading ? 'Loading' : String(_ncrcCount());
    var top = document.getElementById('upc3Top');
    var onPlan = _state.screen === 'plan';
    var onDetail = _state.screen === 'detail';
    top.innerHTML =
      '<div class="upc3-product">' +
        '<div class="upc3-photo" aria-hidden="true"></div>' +
        '<div>' +
          '<div class="upc3-title-row"><div class="upc3-title">' + _esc(title) + '</div><span class="upc3-pill">' + _esc(deptLabel) + '</span>' + (_state.screen === 'detail' ? '<span class="upc3-pill">NCRC Breakdown · ' + _esc(_planTitle(_state.selectedPlan)) + '</span>' : '') + '</div>' +
          '<div class="upc3-kpis">' +
            _kpiIcon('box', 'NCRC', ncrcLabel) +
            _kpiIcon('users', 'Vendors', String(_state.vendors.length || '...')) +
            _kpiIcon('wallet', 'Allowance', _fmtMoney(allowance) + ' (' + _pctOf(allowance, sales) + ')', 'wide') +
            _kpiIcon('dollar', 'Promo Sales', _fmtMoney(sales) + ' (' + _pctOf(sales, categorySales || sales) + ')', 'wide') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="upc3-steps">' +
        '<div class="upc3-step ' + (onDetail ? 'done' : 'active') + '"><span class="upc3-step-dot">' + (onDetail ? '&check;' : '1') + '</span>Promo Plan</div><div class="upc3-step-line"></div>' +
        '<div class="upc3-step ' + (onDetail ? 'active' : '') + '"><span class="upc3-step-dot">2</span>NCRC Detail</div>' +
      '</div>' +
      '<button class="upc3-close" onclick="Upc3Promo.close()" aria-label="Close">&times;</button>';
  }

  function _departmentLabel(row) {
    row = row || {};
    return _clean(_state.deptName || row.Department || row.DEPARTMENT || row.dept_name || row.DEPARTMENT_ID_NAME || '') ||
      (String(_state.deptId || row.DEPARTMENT_ID || '').trim() ? 'Department ' + String(_state.deptId || row.DEPARTMENT_ID).trim() : 'Department');
  }

  function _renderNav() {
    var nav = document.getElementById('upc3Nav');
    var vendors = (_state.vendors && _state.vendors.length ? _state.vendors : []).slice(0, 3);
    nav.innerHTML =
      '<button class="primary" onclick="Upc3Promo.clearFilters()">' + (_state.isLoading ? 'Loading NCRCs...' : 'All ' + _ncrcCount() + ' NCRCs') + '</button>' +
      '<span class="upc3-sep"></span>' +
      '<span class="upc3-nav-label">Navigate By</span>' +
      '<span class="upc3-nav-label" style="color:#9aa8ba">&lt; Top Vendors</span>' +
      (vendors.length ? vendors.map(function (v) { return '<button class="ghost ' + (_sameVendor(_state.selectedVendor, v.name) ? 'active' : '') + '" onclick="Upc3Promo.setVendor(decodeURIComponent(\'' + _urlArg(v.name) + '\'))">' + _esc(_shortVendor(v.name)) + (v.share ? ' (' + v.share + '%)' : '') + '</button>'; }).join('') : '<button class="ghost" disabled>Loading vendors</button>') +
      '<span class="upc3-sep"></span>' +
      '<span class="upc3-nav-label">Item Velocity</span>' +
      '<div class="upc3-bins">' +
        _bin('Bin 1', _binCount(1), '#1e3a8a', 1) + _bin('Bin 2', _binCount(2), '#5b7fe0', 2) + _bin('Bin 3', _binCount(3), '#86b7ff', 3) + _bin('Bin 4', _binCount(4), '#badcff', 4) + _bin('Bin 5', _binCount(5), '#deefff', 5) +
      '</div>' +
      '<span style="margin-left:auto;color:#94a3b8;font-size:20px">&rsaquo;</span>';
  }

  function _renderAnalysis() {
    var c = _state.catRow;
    if (_state.isLoading) {
      document.getElementById('upc3Analysis').innerHTML =
        '<h3 class="upc3-section-title">Promotion Strategy and Analysis - 6 Weeks</h3>' +
        '<div class="upc3-loading-card"><span></span><div><strong>Loading NCRC promotion data</strong><small>Fetching vendor, NCRC, and weekly metrics...</small></div></div>';
      return;
    }
    var sales = _metricOrFallback('sales', c.SALES_P2);
    var lySales = _num(c.SALES_P1) || sales * .94;
    var units = _metricOrFallback('units', c.UNITS_P2);
    var lyUnits = _num(c.UNITS_P1) || units * 1.05;
    var agp = _metricOrFallback('agp', c.AGP_DOLLAR_P2) || sales * (_num(c.AGP_PCT_P2) / 100);
    var lyAgp = _num(c.AGP_DOLLAR_P1) || lySales * .23;
    var allowance = _metricOrFallback('allowance', c.TOTAL_ALLOWANCES_P2);
    var lyAllowance = _num(c.TOTAL_ALLOWANCES_P1) || allowance * 1.02;
    var hh = _metricOrFallback('hh', units * .46);
    var lyHh = hh * 1.72;
    var plan = _selectedPlanOption(sales, units, agp, hh);
    var opt = { sales: plan.sales, units: plan.units, agp: plan.agp, hh: plan.hh, allowance: allowance * .99 };
    document.getElementById('upc3Analysis').innerHTML =
      '<h3 class="upc3-section-title">Promotion Strategy and Analysis - 6 Weeks</h3>' +
      '<div class="upc3-muted">Showing ' + _filteredNcrcRows().length + ' of ' + _ncrcCount() + ' NCRCs' + (_state.selectedVendor ? ' - ' + _esc(_state.selectedVendor) : ' - All Items') + '</div>' +
      '<div class="upc3-info"><strong>' + _esc(_planTitle(_state.selectedPlan)) + '</strong> - ' + _esc(_planDescription(_state.selectedPlan)) + '</div>' +
      '<div class="upc3-table-title">Performance Metrics</div>' +
      '<table class="upc3-perf">' +
        '<thead><tr><th>Period</th><th>Sales</th><th>Unit</th><th>AGP</th><th>HH</th><th>Allowance</th></tr></thead>' +
        '<tbody>' +
          _perfRow('LY 6 Week', lySales, lyUnits, lyAgp, lyHh, lyAllowance) +
          _perfRow('LY Promo Margin', sales * .168, units * .268, agp * -.65, hh * .566, allowance, true) +
          _perfRow('Optimized CY 6 Week Plan', opt.sales, opt.units, opt.agp, opt.hh, opt.allowance, false, 'opt') +
          _deltaRow(opt, { sales: lySales, units: lyUnits, agp: lyAgp, hh: lyHh, allowance: lyAllowance }) +
          _perfRow('Forecast if no promo', sales * .94, units * .78, agp * 1.71, hh * .45, null) +
        '</tbody>' +
      '</table>';
  }

  function _renderRight() {
    var c = _state.catRow;
    if (_state.isLoading) {
      document.getElementById('upc3Right').innerHTML =
        '<div class="upc3-right-title">Select Plan</div>' +
        '<div class="upc3-plan-card upc3-loading-plan"><div></div><div></div><div></div></div>';
      return;
    }
    var sales = _metricOrFallback('sales', c.SALES_P2);
    var units = _metricOrFallback('units', c.UNITS_P2);
    var agp = _metricOrFallback('agp', c.AGP_DOLLAR_P2) || sales * (_num(c.AGP_PCT_P2) / 100);
    var hh = _metricOrFallback('hh', units * .46);
    var plans = _planOptions(sales, units, agp, hh);
    document.getElementById('upc3Right').innerHTML =
      '<div class="upc3-right-title">Select Plan</div>' +
      '<div class="upc3-plan-card"><table>' +
        '<thead><tr><th style="text-align:left">Optimizing for</th><th>Sales</th><th>Units</th><th>AGP</th></tr></thead>' +
        '<tbody>' +
          plans.map(function (p) { return _planOptionRow(p); }).join('') +
        '</tbody></table></div>' +
      '<div class="upc3-progress">' +
        '<div class="upc3-right-title">Approval Progress</div><div class="upc3-progress-bar"></div>' +
        _status('Approved', 23, '16%', '#22c55e') + _status('Submitted', 86, '59%', '#60a5fa') + _status('Pending', 20, '14%', '#cbd5e1') +
      '</div>' +
      '<button class="upc3-apply">&check; Apply ' + _esc(_planLabel(_state.selectedPlan)) + '-Optimized Plan</button>' +
      '<button class="upc3-review" onclick="Upc3Promo.showPromotionPlan()">Review Full Promo Plan &rsaquo;</button>';
  }

  function _renderImpact() {
    var el = document.getElementById('upc3Impact');
    var selected = _state.selectedPlan || 'revenue';
    el.innerHTML =
      '<div class="upc3-impact-head"><strong>NCRC Promo Impact</strong><span style="color:#0b5cff">Win-Win Zone</span>' +
      '<span class="upc3-velocity">Velocity <span class="upc3-dot" style="background:#405aa8"></span>1 <span class="upc3-dot" style="background:#5270c5"></span>2 <span class="upc3-dot"></span>3 <span class="upc3-dot" style="background:#8fc2ff"></span>4 <span class="upc3-dot" style="background:#bddfff"></span>5</span></div>' +
      '<div class="upc3-charts">' + _chart('Opt.Sales', 'revenue', selected === 'revenue') + _chart('Opt.Units', 'units', selected === 'units') + _chart('Opt.AGP', 'agp', selected === 'agp') + '</div>';
    setTimeout(function () { ['revenue', 'units', 'agp'].forEach(function (k) { _drawScatter('upc3-chart-' + k, k, false); }); }, 30);
  }

  function showPromotionPlan() {
    if (!_state) return;
    _state.screen = 'plan';
    _state.planMode = 'week';
    _state.expandedPlanKey = null;
    _render();
  }

  function showStrategy() {
    if (!_state) return;
    _state.screen = 'plan';
    _render();
  }

  function showPlanFromDetail() {
    if (!_state) return;
    _state.screen = 'plan';
    _state.detailMode = 'overview';
    _render();
  }

  function openNcrcDetail(id) {
    if (!_state) return;
    var rows = _filteredNcrcRows();
    var item = rows.filter(function (r) {
      return String(r.ncrc_id || r.UPC_NBR || r.UPC || '') === String(id || '');
    })[0] || rows[0] || null;
    if (!item) return;
    _state.selectedNcrc = item;
    _state.selectedPromoEntryWeek = _firstPromoWeek(item);
    _state.detailMode = 'overview';
    _state.screen = 'detail';
    _render();
  }

  function openNcrcPromoMix(id) {
    if (!_state) return;
    var rows = _filteredNcrcRows();
    var item = rows.filter(function (r) {
      return String(r.ncrc_id || r.UPC_NBR || r.UPC || '') === String(id || '');
    })[0] || rows[0] || null;
    if (!item) return;
    _state.selectedNcrc = item;
    _state.selectedPromoEntryWeek = _firstPromoWeek(item);
    _state.detailMode = 'mix';
    _state.screen = 'detail';
    _render();
    setTimeout(_drawNcrcNetwork, 30);
  }

  function showNcrcPromoMix() {
    if (!_state) return;
    _state.detailMode = 'mix';
    _render();
    setTimeout(_drawNcrcNetwork, 30);
  }

  function showNcrcOverview() {
    if (!_state) return;
    _state.detailMode = 'overview';
    _render();
  }

  function selectPromoEntryWeek(week) {
    if (!_state) return;
    _state.selectedPromoEntryWeek = String(week || '');
    _renderNcrcDetail();
  }

  function setPromoMixView(view) {
    if (!_state) return;
    _state.promoMixView = ['together', 'switch', 'all'].indexOf(view) >= 0 ? view : 'all';
    _render();
    setTimeout(_drawNcrcNetwork, 30);
  }

  function zoomPromoNetwork(delta) {
    if (!_state) return;
    var zoom = _num(_state.promoMixZoom) || 1.3;
    _state.promoMixZoom = Math.max(.75, Math.min(2.2, zoom + _num(delta)));
    _drawNcrcNetwork();
  }

  function resetPromoNetwork() {
    if (!_state) return;
    _state.promoMixZoom = 1.3;
    _state.promoMixPanX = 0;
    _state.promoMixPanY = 0;
    _state.promoMixDrag = null;
    _drawNcrcNetwork();
  }

  function setPlanMode(mode) {
    if (!_state) return;
    _state.planMode = mode === 'period' ? 'period' : 'week';
    _state.expandedPlanKey = null;
    _renderPromotionPlan();
  }

  function setPlanKind(kind) {
    if (!_state) return;
    _state.selectedPlan = ['units', 'revenue', 'agp'].indexOf(kind) >= 0 ? kind : 'revenue';
    _render();
  }

  function togglePlanRow(key) {
    if (!_state) return;
    _state.expandedPlanKey = _state.expandedPlanKey === key ? null : key;
    _renderPromotionPlan();
  }

  function setVendor(name) {
    if (!_state) return;
    _state.selectedVendor = name || '';
    _state.expandedPlanKey = null;
    _render();
  }

  function setBin(bin) {
    if (!_state) return;
    var val = String(bin || '');
    _state.selectedBin = _state.selectedBin === val ? '' : val;
    hideBinPopover();
    _render();
  }

  function showBinPopover(e, bin) {
    if (!_state || _state.isLoading) return;
    var rows = _binRows(bin);
    var pop = document.getElementById('upc3BinPopover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'upc3BinPopover';
      pop.className = 'upc3-bin-popover';
      pop.onmouseenter = function () {
        if (_binHideTimer) clearTimeout(_binHideTimer);
      };
      pop.onmouseleave = hideBinPopover;
      document.body.appendChild(pop);
    }
    if (_binHideTimer) clearTimeout(_binHideTimer);
    var totalSales = _sum(rows, 'sales');
    pop.innerHTML =
      '<div class="upc3-bin-pop-head"><div><span>Bin ' + _esc(bin) + '</span><strong>' + rows.length + ' NCRCs</strong><em>' + _fmtMoney(totalSales).replace('$', '') + ' rev</em></div><button onclick="Upc3Promo.hideBinPopover()" aria-label="Close">&times;</button></div>' +
      '<div class="upc3-bin-pop-list">' +
        (rows.length ? rows.slice(0, 8).map(function (r) {
          return '<button onclick="Upc3Promo.hideBinPopover();Upc3Promo.openNcrcDetail(decodeURIComponent(\'' + _urlArg(r.ncrc_id || r.UPC_NBR || r.UPC || '') + '\'))">' +
            '<span><b>' + _esc(_detailName(r)) + '</b><small>' + _esc(r.ncrc_id || r.UPC_NBR || r.UPC || '') + ' &middot; ' + _esc(r.vendor || 'Vendor') + '</small></span>' +
            '<span><b>' + _fmtMoney(r.sales) + '</b><small>Rev</small></span>' +
            '<span><b>' + _fmtUnits(r.units) + '</b><small>Units</small></span>' +
          '</button>';
        }).join('') : '<div class="upc3-bin-pop-empty">No NCRCs in this bin for the current filters.</div>') +
      '</div>';
    _placeBinPopover(pop, e && e.currentTarget ? e.currentTarget : null);
    pop.classList.add('open');
  }

  function hideBinPopover() {
    if (_binHideTimer) clearTimeout(_binHideTimer);
    var pop = document.getElementById('upc3BinPopover');
    if (pop) pop.classList.remove('open');
  }

  function hideBinPopoverSoon() {
    if (_binHideTimer) clearTimeout(_binHideTimer);
    _binHideTimer = setTimeout(hideBinPopover, 140);
  }

  function setSearch(value) {
    if (!_state) return;
    _state.search = value || '';
    if (_state.screen === 'plan') _renderPromotionPlan();
    else _render();
  }

  function setClass(value) {
    if (!_state) return;
    _state.selectedClass = value || '';
    _state.expandedPlanKey = null;
    _render();
  }

  function setCig(value) {
    if (!_state) return;
    _state.selectedCig = value || '';
    _state.expandedPlanKey = null;
    _render();
  }

  function clearFilters() {
    if (!_state) return;
    _state.selectedVendor = '';
    _state.selectedBin = '';
    _state.search = '';
    _state.selectedClass = '';
    _state.selectedCig = '';
    _state.expandedPlanKey = null;
    _render();
  }

  function _planOptions(sales, units, agp, hh) {
    if (_state && _state.plans && _state.plans.length) {
      return ['revenue', 'units', 'agp'].map(function (key) {
        var p = (_state.plans || []).filter(function (x) { return x.key === key; })[0] || {};
        return {
          key: key,
          label: p.label || _planLabel(key),
          sales: _num(p.sales),
          units: _num(p.units),
          agp: _num(p.agp),
          hh: _num(p.hh),
          allowance: _num(p.allowance),
          base_sales: _num(p.base_sales),
          base_units: _num(p.base_units),
          base_agp: _num(p.base_agp),
          ly_sales: _num(p.ly_sales),
          ly_units: _num(p.ly_units),
          ly_agp: _num(p.ly_agp),
          markdown: _num(p.markdown)
        };
      });
    }
    hh = hh || units * .46;
    return [
      { key: 'revenue', label: 'Revenue', sales: sales * 1.06, units: units * .936, agp: agp * 1.425, hh: hh * 1.03 },
      { key: 'units', label: 'Units', sales: sales * .995, units: units * 1.15, agp: agp * .65, hh: hh * 1.18 },
      { key: 'agp', label: 'AGP', sales: sales, units: units * .78, agp: agp * 1.71, hh: hh * .92 }
    ];
  }

  function _selectedPlanOption(sales, units, agp, hh) {
    return _planOptions(sales, units, agp, hh).filter(function (p) {
      return p.key === (_state.selectedPlan || 'revenue');
    })[0] || _planOptions(sales, units, agp, hh)[0];
  }

  function _planOptionRow(p) {
    return '<tr class="' + (_state.selectedPlan === p.key ? 'selected' : '') + '" onclick="Upc3Promo.setPlanKind(\'' + p.key + '\')"><td>' + _esc(p.label) + '</td><td>' + _fmtMoney(p.sales) + '</td><td>' + _fmtUnits(p.units) + '</td><td>' + _fmtMoney(p.agp) + '</td></tr>';
  }

  function _planMetricForItem(item, key) {
    item = item || {};
    key = key || (_state && _state.selectedPlan) || 'revenue';
    var metric = item.plan_metrics && item.plan_metrics[key] ? item.plan_metrics[key] : null;
    return metric || {
      sales: _num(item.sales || item.SALES_P2),
      units: _num(item.units || item.UNITS_P2),
      agp: _num(item.agp || item.AGP_DOLLAR_P2),
      aiv: _num(item.aiv || item.AIV_P2),
      margin: _num(item.margin),
      hh: _num(item.hh),
      base_sales: _num(item.base_sales),
      base_units: _num(item.base_units),
      base_agp: _num(item.base_agp),
      ly_sales: _num(item.ly_sales),
      ly_units: _num(item.ly_units),
      ly_agp: _num(item.ly_agp),
      allowance: _num(item.allowance),
      markdown: _num(item.markdown)
    };
  }

  function _planLabel(key) {
    return key === 'units' ? 'Units' : key === 'agp' ? 'AGP' : 'Sales';
  }

  function _planTitle(key) {
    return 'Optimize ' + _planLabel(key);
  }

  function _planDescription(key) {
    return {
      units: 'Prioritizes unit lift and basket reach while keeping promo economics within guardrails.',
      revenue: 'Balances unit lift with price optimization to maximize top-line revenue across the class.',
      agp: 'Prioritizes gross profit dollars by favoring offers with stronger margin recovery.',
    }[key] || 'Balances unit lift with price optimization to maximize top-line revenue across the class.';
  }

  function _renderPromotionPlan() {
    var main = document.querySelector('#upc3Overlay .upc3-main');
    var footer = document.getElementById('upc3Impact');
    if (!main || !footer) return;
    if (_state.isLoading) {
      main.innerHTML =
        '<div class="upc3-plan-view">' +
          '<div class="upc3-plan-toolbar"><div class="upc3-search">Search NCRCs...</div><span class="upc3-filter-icon">Loading</span></div>' +
          '<div class="upc3-plan-loading"><span></span><strong>Loading NCRC products</strong><small>Refreshing metrics for ' + (_state.selectedVendor ? _esc(_state.selectedVendor) : 'all vendors') + '...</small></div>' +
        '</div>';
      footer.innerHTML =
        '<div class="upc3-plan-footer"><span></span>' +
        '<div><button class="upc3-cancel" onclick="Upc3Promo.close()">Cancel</button><button class="upc3-final-apply" disabled>Apply Optimize ' + _esc(_planLabel(_state.selectedPlan)) + '</button></div></div>';
      _hydratePlanToolbar();
      return;
    }
    if (!_state.ncrcRows.length) {
      main.innerHTML =
        '<div class="upc3-plan-view">' +
          '<div class="upc3-plan-empty"><strong>No promo plan data available</strong><span>This department/category has no rows in look_forward_transformed_data.</span></div>' +
        '</div>';
      footer.innerHTML =
        '<div class="upc3-plan-footer"><span></span>' +
        '<div><button class="upc3-cancel" onclick="Upc3Promo.close()">Close</button><button class="upc3-final-apply" disabled>Apply Optimize ' + _esc(_planLabel(_state.selectedPlan)) + '</button></div></div>';
      return;
    }
    var rows = _state.planMode === 'period' ? _periodRows() : _weekRows();
    var vendorOptions = '<option value="">All Vendors</option>' + ((_state.vendors || []).map(function (v) {
      return '<option value="' + _escAttr(v.name) + '"' + (_state.selectedVendor === v.name ? ' selected' : '') + '>' + _esc(v.name) + '</option>';
    }).join(''));
    var classOptions = '<option value="">All Classes</option>' + _uniqueClasses().map(function (c) {
      return '<option value="' + _escAttr(c.id) + '"' + (_state.selectedClass === c.id ? ' selected' : '') + '>' + _esc(c.name || c.id) + '</option>';
    }).join('');
    main.innerHTML =
      '<div class="upc3-plan-view">' +
        '<div class="upc3-plan-toolbar">' +
          _planToolbarButtons() +
          '<div class="upc3-search">Search NCRCs...</div><span class="upc3-filter-icon">⌯</span>' +
          '<select onchange="Upc3Promo.setVendor(this.value)">' + vendorOptions + '</select><select><option>All Price Areas</option></select><select onchange="Upc3Promo.setClass(this.value)">' + classOptions + '</select><select><option>All Item Roles</option></select>' +
          '<div class="upc3-segment"><button class="' + (_state.planMode === 'week' ? 'active' : '') + '" onclick="Upc3Promo.setPlanMode(\'week\')">Week</button><button class="' + (_state.planMode === 'period' ? 'active' : '') + '" onclick="Upc3Promo.setPlanMode(\'period\')">Period</button></div>' +
          '<button class="upc3-tool warn">Last Yr</button><span class="upc3-export">Export</span>' +
        '</div>' +
        '<div class="upc3-plan-scroll">' +
          '<table class="upc3-plan-table">' +
            '<thead>' + _planHead() + '</thead>' +
            '<tbody>' + rows.map(_planRow).join('') + _totalRow(rows) + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>';
    footer.innerHTML =
      '<div class="upc3-plan-footer"><span></span>' +
      '<div><button class="upc3-cancel" onclick="Upc3Promo.close()">Cancel</button><button class="upc3-final-apply">&check; Apply Optimize ' + _esc(_planLabel(_state.selectedPlan)) + '</button></div></div>';
    _bindPlanFilters();
    _bindNcrcItemClicks();
  }

  function _planToolbarButtons() {
    return '<span class="upc3-nav-label">Plan</span>' +
      ['revenue', 'units', 'agp'].map(function (key) {
        return '<button class="upc3-tool ' + (_state.selectedPlan === key ? 'active' : '') + '" onclick="Upc3Promo.setPlanKind(\'' + key + '\')">' + _esc(_planLabel(key)) + '</button>';
      }).join('');
  }

  function _hydratePlanToolbar() {
    var toolbar = document.querySelector('#upc3Overlay .upc3-plan-toolbar');
    if (!toolbar) return;
    toolbar.innerHTML = _planToolbarButtons() +
      '<div class="upc3-segment"><button class="' + (_state.planMode === 'week' ? 'active' : '') + '" onclick="Upc3Promo.setPlanMode(\'week\')">Week</button><button class="' + (_state.planMode === 'period' ? 'active' : '') + '" onclick="Upc3Promo.setPlanMode(\'period\')">Period</button></div>' +
      '<button class="upc3-tool warn">Last Yr</button><span class="upc3-export">Export</span>';
  }

  function _bindPlanFilters() {
    var search = document.querySelector('#upc3Overlay .upc3-plan-toolbar .upc3-search');
    if (search && search.tagName !== 'INPUT') {
      var input = document.createElement('input');
      input.className = search.className;
      input.value = _state.search || '';
      input.placeholder = 'Search NCRCs...';
      input.oninput = function () { setSearch(input.value); };
      search.parentNode.replaceChild(input, search);
    }
  }

  function _bindNcrcItemClicks() {
    var trs = Array.prototype.slice.call(document.querySelectorAll('#upc3Overlay .upc3-item-row'));
    if (!trs.length || !_state.expandedPlanKey) return;
    var rows = _filteredNcrcRows();
    if (!rows.length && _state.upcRows[0]) rows = [_state.upcRows[0]];
    rows = rows.sort(function (a, b) {
      return _sortMetricValue(_metricForPlanRow(b, { key: _state.expandedPlanKey })) -
        _sortMetricValue(_metricForPlanRow(a, { key: _state.expandedPlanKey }));
    }).slice(0, trs.length);
    trs.forEach(function (tr, i) {
      var item = rows[i];
      if (!item) return;
      tr.onclick = function () { openNcrcDetail(item.ncrc_id || item.UPC_NBR || item.UPC); };
    });
  }

  function _renderNcrcDetail() {
    var main = document.querySelector('#upc3Overlay .upc3-main');
    var footer = document.getElementById('upc3Impact');
    if (!main || !footer) return;
    var item = _state.selectedNcrc || _filteredNcrcRows()[0] || {};
    if (_state.detailMode === 'mix') {
      main.innerHTML = _promoMixHtml(item);
    } else {
      main.innerHTML = _ncrcDetailHtml(item);
    }
    footer.innerHTML =
      '<div class="upc3-plan-footer"><button onclick="Upc3Promo.showPlanFromDetail()" class="upc3-back">&larr; Back to Promo Plan</button>' +
      '<div><button class="upc3-cancel" onclick="Upc3Promo.close()">Cancel</button><button class="upc3-final-apply">Apply Optimize ' + _esc(_planLabel(_state.selectedPlan)) + '</button></div></div>';
    if (_state.detailMode === 'mix') setTimeout(_drawNcrcNetwork, 30);
  }

  function _ncrcDetailHtml(item) {
    var name = _detailName(item);
    var id = item.ncrc_id || item.UPC_NBR || 'NCRC';
    var metric = _planMetricForItem(item, _state.selectedPlan || 'revenue');
    var sales = _num(metric.sales), units = _num(metric.units), agp = _num(metric.agp);
    var aiv = _num(item.aiv) || sales / Math.max(units, 1);
    var margin = _num(metric.margin) || (sales ? agp / sales * 100 : 0);
    var hh = _num(metric.hh) || units * .46;
    var baseSales = _num(metric.base_sales) || sales * .94;
    var baseUnits = _num(metric.base_units) || units * .88;
    var baseAgp = _num(metric.base_agp) || agp * .9;
    var baseAiv = baseSales / Math.max(baseUnits, 1);
    var lySales = _num(metric.ly_sales), lyUnits = _num(metric.ly_units), lyAgp = _num(metric.ly_agp);
    var lyAiv = lySales / Math.max(lyUnits, 1);
    var mkdn = Math.abs(_num(metric.markdown));
    return '<div class="upc3-detail-view">' +
      '<div class="upc3-detail-toolbar"><button onclick="Upc3Promo.showPlanFromDetail()" class="upc3-detail-back">&larr; All NCRCs</button><div class="upc3-detail-actions"><button onclick="Upc3Promo.showNcrcPromoMix()" class="upc3-tool mix">Promo Mix <span class="bad">3</span> <span class="good">2</span></button><span class="upc3-export">Export</span></div></div>' +
      '<div class="upc3-detail-grid">' +
        '<section class="upc3-detail-body">' +
          '<div class="upc3-ncrc-title"><span>' + _esc(id) + '</span><h3>' + _esc(name) + '</h3><p>' + _esc(item.vendor || 'Vendor') + ' · ' + _esc(item.class_name || item.class_id || 'Class') + '</p></div>' +
          _sectionTitle('Forecast') +
          '<table class="upc3-detail-table"><thead><tr><th></th><th>Sales</th><th>Units</th><th>AIV</th><th>Gross $</th><th>Gross %</th><th>HHs</th><th>Mkdn $</th><th>Mkdn %</th></tr></thead><tbody>' +
            '<tr><td><b>Promo</b></td><td>' + _fmtMoney(sales) + '</td><td>' + _fmtUnits(units) + '</td><td>' + _fmtMoney(aiv) + '</td><td>' + _fmtMoney(agp) + '</td><td>' + margin.toFixed(1) + '%</td><td>' + _fmtUnits(hh) + '</td><td class="bad">' + _fmtMoney(mkdn) + '</td><td class="bad">' + (sales ? (mkdn / sales * 100).toFixed(1) : '0.0') + '%</td></tr>' +
            '<tr><td><b>Delta with Base</b></td><td class="' + (sales >= baseSales ? 'good' : 'bad') + '">' + _fmtMoney(sales - baseSales) + '</td><td class="' + (units >= baseUnits ? 'good' : 'bad') + '">' + _fmtUnits(units - baseUnits) + '</td><td>' + _fmtMoney(aiv - baseAiv) + '</td><td class="' + (agp >= baseAgp ? 'good' : 'bad') + '">' + _fmtMoney(agp - baseAgp) + '</td><td></td><td>' + _fmtUnits(hh - baseUnits * .46) + '</td><td></td><td></td></tr>' +
            '<tr><td><b>Base</b></td><td>' + _fmtMoney(baseSales) + '</td><td>' + _fmtUnits(baseUnits) + '</td><td>' + _fmtMoney(baseAiv) + '</td><td>' + _fmtMoney(baseAgp) + '</td><td>' + (baseSales ? (baseAgp / baseSales * 100).toFixed(1) : '0.0') + '%</td><td>' + _fmtUnits(baseUnits * .46) + '</td><td></td><td></td></tr>' +
            '<tr><td><b>LY</b></td><td>' + _fmtMoney(lySales) + '</td><td>' + _fmtUnits(lyUnits) + '</td><td>' + _fmtMoney(lyAiv) + '</td><td>' + _fmtMoney(lyAgp) + '</td><td>' + (lySales ? (lyAgp / lySales * 100).toFixed(1) : '0.0') + '%</td><td>' + _fmtUnits(lyUnits * .46) + '</td><td></td><td></td></tr>' +
          '</tbody></table>' +
          _sectionTitle('Promo Entry') + _promoEntryTable(item) +
          _sectionTitle('Promo History - SPRT04') + _promoHistoryTable(item) +
        '</section>' +
        '<aside class="upc3-cost-panel">' + _costLadder(item) + '</aside>' +
      '</div>' +
    '</div>';
  }

  function _promoMixHtml(item) {
    var name = _detailName(item);
    var mix = _promoMixRelationships(item);
    var complement = mix.complements[0].name;
    var substitute = mix.cannibalizers[0].name;
    return '<div class="upc3-detail-view">' +
      '<div class="upc3-detail-toolbar"><button onclick="Upc3Promo.showNcrcOverview()" class="upc3-detail-back">&larr; Back to Plan</button><h3 class="upc3-mix-title">Promo Mix</h3><div class="upc3-detail-actions"><span class="upc3-export">Export</span></div></div>' +
      '<div class="upc3-mix-body">' +
        '<div class="upc3-mix-hero"><span>' + _esc(item.class_name || item.class_id || 'NCRC Breakdown') + ' &rarr; Promo Mix</span><h4>' + _esc(name) + ' &mdash; Promo Mix Analysis</h4><p>Purchase-together and switching behavior across related NCRCs</p></div>' +
        '<div class="upc3-mix-summary"><strong>Classes analysed: ' + _esc(_uniqueClasses().length || 9) + '</strong><span>Top complement: <b class="good">' + _esc(complement) + ' (+8.0% attach)</b></span><span>Top substitute: <b class="bad">' + _esc(substitute) + '</b></span></div>' +
        '<div class="upc3-mix-grid">' +
          '<section class="upc3-mix-left">' +
            '<div class="upc3-relation-panels"><div class="upc3-relation-panel comp"><h4><span>&check;</span><b>Complement<small>Attach together</small></b></h4>' + _relationshipTable(mix.complements, 'attach', 'good') + '</div><div class="upc3-relation-panel sub"><h4><span>&times;</span><b>Cannibalise<small>Lose sales to these</small></b></h4>' + _relationshipTable(mix.cannibalizers, 'switch', 'bad') + '</div></div>' +
            '<div class="upc3-mix-stats"><div><small>Net Basket Effect</small><b class="good">+$0.47 / basket</b></div><div><small>Cannibalization Risk</small><b>Medium</b></div><div><small>Top Pairing</small><b class="link">' + _esc(complement) + '</b></div></div>' +
            '<div class="upc3-action-list"><h4>Recommended Actions</h4><p class="good">&check; Co-promote with: ' + _esc(complement) + ', ' + _esc(mix.complements[1].name) + '</p><p class="warn">&#9888; Stagger vs: ' + _esc(substitute) + '</p><p class="bad">&times; Avoid same-week pairing: ' + _esc(substitute) + '</p></div>' +
          '</section>' +
          '<section class="upc3-mix-card upc3-network-card"><div class="upc3-network-head"><h4>Relationship Network</h4><div><button onclick="Upc3Promo.setPromoMixView(\'together\')" class="' + (_state.promoMixView === 'together' ? 'active' : '') + '">Together</button><button onclick="Upc3Promo.setPromoMixView(\'switch\')" class="' + (_state.promoMixView === 'switch' ? 'active' : '') + '">Switch</button><button onclick="Upc3Promo.setPromoMixView(\'all\')" class="' + (_state.promoMixView === 'all' ? 'active' : '') + '">All</button></div></div><div class="upc3-network-wrap"><svg id="upc3NcrcNetwork"></svg><div class="upc3-network-legend"><span class="line comp"></span> Complement <span class="line sub"></span> Substitute <i class="hero"></i> Hero NCRC</div></div><div class="upc3-network-zoom"><button onclick="Upc3Promo.zoomPromoNetwork(-0.15)">-</button><span id="upc3NetworkZoomPct">' + Math.round((_state.promoMixZoom || 1.3) * 100) + '%</span><button onclick="Upc3Promo.zoomPromoNetwork(0.15)">+</button><button onclick="Upc3Promo.resetPromoNetwork()">&#8635;</button></div></section>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function _relationshipTable(items, suffix, cls) {
    return '<div class="upc3-relation-table">' + items.map(function (item) {
      return '<div><span>' + _esc(item.name) + '</span><b class="' + cls + '">' + _esc(item.score) + ' ' + suffix + '</b></div>';
    }).join('') + '</div>';
  }

  function _promoMixRelationships() {
    var complement = _relatedName(1, 'Nat. Valley Granola 18oz');
    var substitute = _relatedName(2, 'Chobani Vanilla 32oz');
    return {
      complements: [
        { name: complement, score: '+8.0%' },
        { name: 'Fresh Blueberries Pint', score: '+10.3%' },
        { name: 'Honey Almonds 12oz', score: '+12.6%' }
      ],
      cannibalizers: [
        { name: substitute, score: '-3.0%' },
        { name: 'Dannon Oikos Plain 32oz', score: '-4.2%' },
        { name: 'Fage Total 0% 35oz', score: '-5.4%' }
      ]
    };
  }

  function _promoEntryTable(item) {
    if (item && item.promo_entries && item.promo_entries.length) {
      var weeks = _promoEntryWeeks(item);
      var selected = _state.selectedPromoEntryWeek || (weeks[0] || {}).week || '';
      if (!weeks.some(function (w) { return String(w.week) === String(selected); })) selected = (weeks[0] || {}).week || '';
      var rows = item.promo_entries.filter(function (e) {
        return String(e.week || '') === String(selected || '');
      });
      if (!rows.length) rows = item.promo_entries.slice(0, 10);
      var tabs = weeks.map(function (w, i) {
        var active = String(w.week) === String(selected);
        return '<button type="button" class="' + (active ? 'active' : '') + '" onclick="Upc3Promo.selectPromoEntryWeek(\'' + _escAttr(w.week) + '\')">Week ' + _esc(w.week || (i + 1)) + ' ' + _esc(w.date) + '</button>';
      }).join('');
      return '<div class="upc3-week-tabs">' + tabs + '</div><div class="upc3-week-detail-count">' + rows.length + ' promo entr' + (rows.length === 1 ? 'y' : 'ies') + ' for Week ' + _esc(selected) + '</div>' +
        '<table class="upc3-detail-table"><thead><tr><th>Price Area</th><th>Stores</th><th>Reg Retail $</th><th>Promo Tactic</th><th>Promo Retail $</th><th>Display</th></tr></thead><tbody>' +
        rows.slice(0, 25).map(function (e) {
          var tactic = _promoText(e.tactic, e.discount_type, e.discount_value, e.depth) || 'Promo';
          var digitalPromo = _promoText(e.digital_tactic, e.digital_discount_type, e.digital_discount_value, e.digital_depth);
          var lyTactic = _promoText(e.ly_tactic, e.ly_discount_type, '', e.ly_depth) || 'No Promo';
          var display = _yesNo(e.display_bool !== undefined ? e.display_bool : e.display);
          return '<tr><td><b>' + _esc(e.price_area || 'N/A') + '</b></td><td>' + _esc(e.stores || 'All') + '</td><td>' + _fmtMoney(e.reg_price) + '</td><td><a>' + _esc(tactic) + '</a>' + (digitalPromo ? '<br><small><span class="four-u">4U</span> ' + _esc(digitalPromo) + '</small>' : '') + '<br><small>LY ' + _esc(lyTactic) + '</small></td><td>' + _fmtMoney(e.promo_price) + '</td><td>' + display + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    return '<div class="upc3-empty-inline">No promo entry rows found for this NCRC.</div>';
  }

  function _promoHistoryTable(item) {
    var rows = (item && item.promo_history) || [];
    if (!rows.length) return '<div class="upc3-empty-inline">No historical weekly metrics found for this NCRC.</div>';
    return '<table class="upc3-detail-table"><thead><tr><th>Week</th><th>Actual Sales</th><th>Actual Units</th><th>Actual AGP</th><th>AIV</th><th>Markdown</th><th>Allowances</th><th>Promo Tactic</th></tr></thead><tbody>' +
      rows.slice(0, 10).map(function (r) {
        var tactic = _promoText(r.promo_tactic, r.discount_type, r.discount_value, r.depth) || 'Not available';
        var digitalPromo = _promoText(r.digital_tactic, r.digital_discount_type, r.digital_discount_value, r.digital_depth);
        return '<tr><td>FY' + _esc(r.fiscal_year || '') + ' W' + _esc(r.fiscal_week || '') + '</td><td>' + _fmtMoney(r.actual_sales) + '</td><td>' + _fmtUnits(r.actual_units) + '</td><td>' + _fmtMoney(r.actual_agp) + '</td><td>' + _fmtMoney(r.aiv) + '</td><td>' + _fmtMoney(r.markdown) + '</td><td>' + _fmtMoney(r.allowances) + '</td><td>' + _esc(tactic) + (digitalPromo ? '<br><small><span class="four-u">4U</span> ' + _esc(digitalPromo) + '</small>' : '') + '</td></tr>';
      }).join('') +
      '</tbody></table>';
  }

  function _costLadder(item) {
    var ladder = (item && item.cost_ladder) || {};
    var base = _firstNumber(ladder.base_cost, item && item.net_cost);
    var net = _firstNumber(ladder.net_cost, item && item.net_cost);
    var deadNet = _firstNumber(ladder.dead_net_cost);
    var reg = _firstNumber(ladder.regular_retail, item && item.reg_price);
    var promo = _firstNumber(ladder.promotional_retail, item && item.promo_price);
    return '<h3>Cost Ladder</h3><p>From look-forward pricing and UPC drivers</p>' +
      _costRow('Base Cost:', _fmtUnitMoney(base), true) +
      _costRow('Off Invoice Allow.:', _fmtAllowanceMoney(ladder.off_invoice_allowance)) +
      _costRow('Bill Back Allow.:', _fmtAllowanceMoney(ladder.bill_back_allowance)) +
      _costRow('Price Break Allow.:', _fmtAllowanceMoney(ladder.price_break_allowance)) +
      _costRow('Freight Allow.:', _fmtAllowanceMoney(ladder.freight_allowance)) +
      _costRow('Other Allow.:', _fmtAllowanceMoney(ladder.other_allowance)) +
      _costRule() + _costRow('Net Cost:', _fmtUnitMoney(net), true) +
      _costRow('Ship to Store Allow.:', _fmtAllowanceMoney(ladder.ship_to_store_allowance)) +
      _costRow('Total Allowance:', _fmtAllowanceMoney(ladder.total_allowance), true) +
      _costRule() + _costRow('Dead Net Cost:', _fmtUnitMoney(deadNet), true) +
      _costRule() + _costRow('Regular Retail:', _fmtUnitMoney(reg), true) +
      _costRow('Promotional Retail:', _fmtUnitMoney(promo), true) +
      _costRule() + _costRow('Bill-Out Gross:', _fmtUnitMoney(ladder.bill_out_gross)) +
      _costRow('Dead Net Gross:', _fmtUnitMoney(ladder.dead_net_gross));
  }

  function _drawNcrcNetwork() {
    var svg = document.getElementById('upc3NcrcNetwork');
    if (!svg || !_state) return;
    var item = _state.selectedNcrc || {};
    var name = _detailName(item).slice(0, 18);
    var view = _state.promoMixView || 'all';
    var mix = _promoMixRelationships(item);
    var nodes = [
      [mix.cannibalizers[0].name, 'sub', 98, 88, mix.cannibalizers[0].score],
      [mix.cannibalizers[1].name, 'sub', 62, 180, mix.cannibalizers[1].score],
      [mix.cannibalizers[2].name, 'sub', 104, 270, mix.cannibalizers[2].score],
      [mix.complements[0].name, 'comp', 342, 92, mix.complements[0].score],
      [mix.complements[1].name, 'comp', 410, 178, mix.complements[1].score],
      [mix.complements[2].name, 'comp', 352, 266, mix.complements[2].score]
    ].filter(function (n) { return view === 'all' || (view === 'together' && n[1] === 'comp') || (view === 'switch' && n[1] === 'sub'); });
    var cx = 230, cy = 180;
    var html = '<rect width="100%" height="100%" fill="#f8fafc"/><g>';
    nodes.forEach(function (n, i) {
      var color = n[1] === 'comp' ? '#22c55e' : '#f97316';
      var dash = n[1] === 'comp' ? '0' : '8 6';
      var width = n[1] === 'comp' ? 4 : 3;
      html += '<line x1="' + cx + '" y1="' + cy + '" x2="' + n[2] + '" y2="' + n[3] + '" stroke="' + color + '" stroke-width="' + width + '" stroke-dasharray="' + dash + '" opacity=".9"/>';
    });
    html += '<circle cx="' + cx + '" cy="' + cy + '" r="58" fill="#2563eb" stroke="#1d4ed8" stroke-width="2"/><text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" font-size="12" font-weight="900" fill="#fff">' + _esc(name.split(' ')[0]) + '</text><text x="' + cx + '" y="' + (cy + 14) + '" text-anchor="middle" font-size="10" fill="#dbeafe">' + _esc(name.split(' ').slice(1).join(' ').slice(0, 16)) + '</text>';
    nodes.forEach(function (n) {
      var color = n[1] === 'comp' ? '#22c55e' : '#f97316';
      var fill = n[1] === 'comp' ? '#dcfce7' : '#ffedd5';
      var words = n[0].split(' ');
      html += '<circle cx="' + n[2] + '" cy="' + n[3] + '" r="34" fill="' + fill + '" stroke="' + color + '" stroke-width="3"/>';
      html += '<text x="' + n[2] + '" y="' + (n[3] - 5) + '" text-anchor="middle" font-size="9" font-weight="900" fill="#334155">' + _esc(words.slice(0, 2).join(' ').slice(0, 13)) + '</text>';
      html += '<text x="' + n[2] + '" y="' + (n[3] + 9) + '" text-anchor="middle" font-size="9" fill="#64748b">' + _esc(n[4]) + '</text>';
    });
    html += '</g>';
    _applyNetworkViewBox(svg);
    svg.innerHTML = html;
    _bindNetworkPan(svg);
  }

  function _applyNetworkViewBox(svg) {
    var base = { x: 20, y: 28, w: 430, h: 304 };
    var zoom = Math.max(.75, Math.min(2.2, _num(_state && _state.promoMixZoom) || 1.3));
    var w = base.w / zoom;
    var h = base.h / zoom;
    var x = base.x + (base.w - w) / 2 - _num(_state && _state.promoMixPanX);
    var y = base.y + (base.h - h) / 2 - _num(_state && _state.promoMixPanY);
    svg.setAttribute('viewBox', [x.toFixed(1), y.toFixed(1), w.toFixed(1), h.toFixed(1)].join(' '));
    var label = document.getElementById('upc3NetworkZoomPct');
    if (label) label.textContent = Math.round(zoom * 100) + '%';
  }

  function _bindNetworkPan(svg) {
    if (svg._upc3PanBound) return;
    svg._upc3PanBound = true;
    svg.addEventListener('pointerdown', function (e) {
      if (!_state) return;
      svg.setPointerCapture(e.pointerId);
      var vb = svg.viewBox.baseVal;
      var rect = svg.getBoundingClientRect();
      _state.promoMixDrag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        panX: _num(_state.promoMixPanX),
        panY: _num(_state.promoMixPanY),
        scaleX: vb.width / Math.max(rect.width, 1),
        scaleY: vb.height / Math.max(rect.height, 1)
      };
      svg.classList.add('dragging');
    });
    svg.addEventListener('pointermove', function (e) {
      var drag = _state && _state.promoMixDrag;
      if (!drag || drag.id !== e.pointerId) return;
      _state.promoMixPanX = drag.panX + (e.clientX - drag.x) * drag.scaleX;
      _state.promoMixPanY = drag.panY + (e.clientY - drag.y) * drag.scaleY;
      _applyNetworkViewBox(svg);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (type) {
      svg.addEventListener(type, function () {
        if (_state) _state.promoMixDrag = null;
        svg.classList.remove('dragging');
      });
    });
    svg.addEventListener('wheel', function (e) {
      if (!_state) return;
      e.preventDefault();
      zoomPromoNetwork(e.deltaY < 0 ? .1 : -.1);
    }, { passive: false });
  }

  function _sectionTitle(t) { return '<h3 class="upc3-detail-section"><span></span>' + _esc(t) + '</h3>'; }
  function _detailName(item) { return _clean(item.ncrc_name || item.product || item.ITEM_DESC || item.UPC_ID_NAME || 'NCRC Item'); }
  function _relatedName(i, fallback) { return ((_filteredNcrcRows()[i] || {}).ncrc_name || fallback); }
  function _costRow(label, value, strong, cls) { return '<div class="upc3-cost-row ' + (strong ? 'strong ' : '') + (cls || '') + '"><span>' + _esc(label) + '</span><b>' + value + '</b></div>'; }
  function _costRule() { return '<div class="upc3-cost-rule"></div>'; }

  function _planHead() {
    return '<tr class="upc3-plan-group"><th colspan="4"></th><th>TACTICS</th><th colspan="6" class="metric">METRICS <small>(Promo vs LY)</small></th><th colspan="3"></th></tr>' +
      '<tr><th>NCRC</th><th>Net<br>Cost</th><th>Reg<br>$</th><th>Promo $</th><th>In-store</th>' +
      '<th class="metric">Sales</th><th class="metric">Unit</th><th class="metric">AGP</th><th class="metric">AIV</th><th class="metric">Margin</th><th class="metric">HH</th>' +
      '<th>Circ Ad</th><th>Cost Ladder</th><th>Promo Mix</th></tr>';
  }

  function _weekRows() {
    if (_state.weeks && _state.weeks.length) {
      var count = _filteredNcrcRows().length || _ncrcCount();
      return _state.weeks.slice(0, 6).map(function (w, i) {
        var plan = (w.plans && w.plans[_state.selectedPlan || 'revenue']) || w;
        var weekKey = w.key || ('w' + (i + 1));
        var filteredPlan = _hasActiveFilter() ? _filteredWeekMetric(weekKey) : null;
        if (filteredPlan) plan = filteredPlan;
        return {
          key: weekKey,
          title: 'Week ' + (w.week || (i + 1)),
          date: _dateRange(w.start, w.end) || _weekDate(i),
          ncrc: count + ' NCRCs',
          sales: _num(plan.sales),
          units: _num(plan.units),
          agp: _num(plan.agp),
          aiv: _num(plan.aiv) || (_num(plan.sales) / Math.max(_num(plan.units), 1)),
          margin: _num(plan.margin),
          hh: _num(plan.hh),
          ly_sales: _num(plan.ly_sales),
          ly_units: _num(plan.ly_units),
          ly_agp: _num(plan.ly_agp),
          ly_aiv: _num(plan.ly_sales) / Math.max(_num(plan.ly_units), 1),
          ly_margin: _num(plan.ly_sales) ? _num(plan.ly_agp) / Math.max(_num(plan.ly_sales), 1) * 100 : 0,
          ly_hh: _num(plan.ly_units) * .46,
          plans: w.plans || {}
        };
      });
    }
    var weekly = _weeklyPoints(6);
    var count = _filteredNcrcRows().length || _ncrcCount();
    return weekly.map(function (w, i) {
      return {
        key: 'w' + (i + 1),
        title: 'Week ' + (i + 1),
        date: _weekDate(i),
        ncrc: count + ' NCRCs',
        sales: w.sales,
        units: w.units,
        agp: w.agp,
        aiv: w.aiv,
        margin: w.margin,
        hh: w.hh,
        ly_sales: w.sales * .74,
        ly_units: w.units * .74,
        ly_agp: w.agp * .74,
        ly_aiv: w.aiv * 1.01,
        ly_margin: w.margin - .4,
        ly_hh: w.hh * .75
      };
    });
  }

  function _filteredWeekMetric(weekKey) {
    var rows = _filteredNcrcRows();
    if (!rows.length) {
      return {
        sales: 0, units: 0, agp: 0, aiv: 0, margin: 0, hh: 0,
        ly_sales: 0, ly_units: 0, ly_agp: 0, ly_aiv: 0, ly_margin: 0, ly_hh: 0
      };
    }
    var metrics = rows.map(function (item) {
      return _metricForPlanRow(item, { key: weekKey }) || {};
    });
    var sales = _sum(metrics, 'sales');
    var units = _sum(metrics, 'units');
    var agp = _sum(metrics, 'agp');
    var lySales = _sum(metrics, 'ly_sales');
    var lyUnits = _sum(metrics, 'ly_units');
    var lyAgp = _sum(metrics, 'ly_agp');
    return {
      sales: sales,
      units: units,
      agp: agp,
      aiv: units ? sales / Math.max(units, 1) : _avg(metrics, 'aiv'),
      margin: sales ? agp / Math.max(sales, 1) * 100 : _avg(metrics, 'margin'),
      hh: _sum(metrics, 'hh') || units * .46,
      ly_sales: lySales,
      ly_units: lyUnits,
      ly_agp: lyAgp,
      ly_aiv: lyUnits ? lySales / Math.max(lyUnits, 1) : _avg(metrics, 'ly_aiv'),
      ly_margin: lySales ? lyAgp / Math.max(lySales, 1) * 100 : _avg(metrics, 'ly_margin'),
      ly_hh: _sum(metrics, 'ly_hh') || lyUnits * .46
    };
  }

  function _periodRows() {
    if (_state.weeks && _state.weeks.length) {
      var weekRows = _weekRows();
      var count = _filteredNcrcRows().length || _ncrcCount();
      return [0, 1].map(function (p) {
        var slice = weekRows.slice(p * 4, p * 4 + 4);
        return {
          key: 'p' + (p + 1),
          title: 'Period ' + (p + 1),
          badge: 'P' + (p + 1),
          date: slice.length ? (slice[0].date.split(' - ')[0] + ' - ' + slice[slice.length - 1].date.split(' - ').slice(-1)[0]) : 'Period ' + (p + 1),
          ncrc: count + ' NCRCs - ' + slice.length + ' wks',
          sales: _sum(slice, 'sales'),
          units: _sum(slice, 'units'),
          agp: _sum(slice, 'agp'),
          aiv: _avg(slice, 'aiv'),
          margin: _avg(slice, 'margin'),
          hh: _sum(slice, 'hh'),
          ly_sales: _sum(slice, 'ly_sales'),
          ly_units: _sum(slice, 'ly_units'),
          ly_agp: _sum(slice, 'ly_agp'),
          ly_aiv: _avg(slice, 'ly_aiv'),
          ly_margin: _avg(slice, 'ly_margin'),
          ly_hh: _sum(slice, 'ly_hh')
        };
      }).filter(function (r) { return r.sales || r.units || r.agp; });
    }
    var weeks = _weeklyPoints(8);
    return [0, 1].map(function (p) {
      var slice = weeks.slice(p * 4, p * 4 + 4);
      return {
        key: 'p' + (p + 1),
        title: 'Period ' + (p + 1),
        badge: 'P' + (p + 1),
        date: p === 0 ? 'Mar 2 - Mar 29' : 'Mar 30 - Apr 26',
        ncrc: '147 NCRCs · 4 wks',
        sales: _sum(slice, 'sales'),
        units: _sum(slice, 'units'),
        agp: _sum(slice, 'agp'),
        aiv: _avg(slice, 'aiv'),
        margin: _avg(slice, 'margin'),
        hh: _sum(slice, 'hh'),
        ly_sales: _sum(slice, 'ly_sales'),
        ly_units: _sum(slice, 'ly_units'),
        ly_agp: _sum(slice, 'ly_agp'),
        ly_aiv: _avg(slice, 'ly_aiv'),
        ly_margin: _avg(slice, 'ly_margin'),
        ly_hh: _sum(slice, 'ly_hh')
      };
    });
  }

  function _planRow(r) {
    var open = _state.expandedPlanKey === r.key;
    return '<tr class="upc3-plan-row" onclick="Upc3Promo.togglePlanRow(\'' + r.key + '\')">' +
      '<td class="ncrc"><span class="chev ' + (open ? 'open' : '') + '">' + (open ? '&#8964;' : '&rsaquo;') + '</span>' + (r.badge ? '<span class="period-badge">' + r.badge + '</span>' : '') + '<strong>' + r.title + '</strong><span>' + r.date + '</span><em>' + r.ncrc + '</em></td>' +
      '<td></td><td></td><td></td><td></td>' +
      _metricCells(r) + '<td></td><td></td><td></td></tr>' +
      (open ? _expandedItemRows(r) : '');
  }

  function _expandedItemRows(r) {
    var rows = _filteredNcrcRows();
    if (!rows.length && _state.upcRows[0]) rows = [_state.upcRows[0]];
    rows = rows.sort(function (a, b) {
      return _sortMetricValue(_metricForPlanRow(b, r)) - _sortMetricValue(_metricForPlanRow(a, r));
    });
    return rows.map(function (item) { return _expandedItemRowV2(r, item); }).join('');
  }

  function _metricForPlanRow(item, row) {
    var key = (_state && _state.selectedPlan) || 'revenue';
    if (row && row.key && item && item.weeks && item.weeks[String(row.key)]) {
      var overrideMetric = item.tactic_overrides && item.tactic_overrides[String(row.key)] && item.tactic_overrides[String(row.key)][key] && item.weeks[String(row.key)].plans && item.weeks[String(row.key)].plans[key];
      if (overrideMetric) return overrideMetric;
      var week = item.weeks[String(row.key)] || {};
      if (week.plans && week.plans[key]) return week.plans[key];
      if (week.plans) {
        var first = Object.keys(week.plans)[0];
        if (first) return week.plans[first];
      }
    }
    return _planMetricForItem(item, key);
  }

  function _visiblePlanRows() {
    if (!_state) return [];
    return _state.planMode === 'period' ? _periodRows() : _weekRows();
  }

  function _planTotalFromRows(rows) {
    rows = rows || [];
    var spanCount = rows.length || 0;
    var totalLabel = _state && _state.planMode === 'period'
      ? spanCount + ' Period Total'
      : spanCount + '-Week Total';
    return {
      label: totalLabel,
      span_count: spanCount,
      sales: _sum(rows, 'sales'),
      units: _sum(rows, 'units'),
      agp: _sum(rows, 'agp'),
      aiv: _avg(rows, 'aiv'),
      margin: _avg(rows, 'margin'),
      hh: _sum(rows, 'hh'),
      ly_sales: _sum(rows, 'ly_sales'),
      ly_units: _sum(rows, 'ly_units'),
      ly_agp: _sum(rows, 'ly_agp'),
      ly_aiv: _avg(rows, 'ly_aiv'),
      ly_margin: _avg(rows, 'ly_margin'),
      ly_hh: _sum(rows, 'ly_hh')
    };
  }

  function _visiblePlanSummary() {
    return _planTotalFromRows(_visiblePlanRows());
  }

  function _visibleWeekKeys() {
    if (!_state || !_state.weeks || !_state.weeks.length) return [];
    return _state.weeks.slice(0, _state.planMode === 'period' ? 8 : 6).map(function (w, i) {
      return String(w.key || ('w' + (i + 1)));
    });
  }

  function _visibleMetricForItem(item, selectedPlan) {
    item = item || {};
    selectedPlan = selectedPlan || (_state && _state.selectedPlan) || 'revenue';
    var keys = _visibleWeekKeys();
    var out = {
      sales: 0, units: 0, agp: 0, aiv: 0, margin: 0, hh: 0,
      base_sales: 0, base_units: 0, base_agp: 0,
      ly_sales: 0, ly_units: 0, ly_agp: 0,
      allowance: 0, markdown: 0
    };
    var used = false;
    keys.forEach(function (weekKey) {
      var week = item.weeks && item.weeks[String(weekKey)] ? item.weeks[String(weekKey)] : null;
      var metric = null;
      if (week) {
        if (item.tactic_overrides && item.tactic_overrides[String(weekKey)] && item.tactic_overrides[String(weekKey)][selectedPlan] && week.plans && week.plans[selectedPlan]) {
          metric = week.plans[selectedPlan];
        } else if (week.plans && week.plans[selectedPlan]) {
          metric = week.plans[selectedPlan];
        } else if (week.plans) {
          var first = Object.keys(week.plans)[0];
          if (first) metric = week.plans[first];
        }
      }
      if (!metric || (!metric.sales && !metric.units && !metric.agp)) return;
      used = true;
      out.sales += _num(metric.sales);
      out.units += _num(metric.units);
      out.agp += _num(metric.agp);
      out.hh += _num(metric.hh);
      out.base_sales += _num(metric.base_sales);
      out.base_units += _num(metric.base_units);
      out.base_agp += _num(metric.base_agp);
      out.ly_sales += _num(metric.ly_sales);
      out.ly_units += _num(metric.ly_units);
      out.ly_agp += _num(metric.ly_agp);
      out.allowance += _num(metric.allowance);
      out.markdown += _num(metric.markdown);
    });
    if (!used) return _planMetricForItem(item, selectedPlan);
    out.aiv = out.units ? out.sales / Math.max(out.units, 1) : 0;
    out.margin = out.sales ? out.agp / Math.max(out.sales, 1) * 100 : 0;
    out.hh = out.hh || out.units * .46;
    return out;
  }

  function _visibleVendorRollup(rows, selectedPlan) {
    var byVendor = {};
    (rows || []).forEach(function (item) {
      var vendor = item.vendor || item.VENDOR_NM || 'Unknown Vendor';
      var metric = _visibleMetricForItem(item, selectedPlan);
      var bucket = byVendor[vendor] || (byVendor[vendor] = {
        name: vendor,
        sales: 0,
        units: 0,
        agp: 0,
        ncrcSet: {}
      });
      bucket.sales += _num(metric.sales);
      bucket.units += _num(metric.units);
      bucket.agp += _num(metric.agp);
      bucket.ncrcSet[String(item.ncrc_id || item.UPC_NBR || item.UPC || vendor)] = true;
    });
    var totalSales = Object.keys(byVendor).reduce(function (sum, key) {
      return sum + _num(byVendor[key].sales);
    }, 0);
    return Object.keys(byVendor).map(function (key) {
      var v = byVendor[key];
      return {
        name: v.name,
        sales: v.sales,
        units: v.units,
        agp: v.agp,
        ncrc_count: Object.keys(v.ncrcSet).length,
        share: totalSales ? Math.round((v.sales / totalSales) * 1000) / 10 : 0
      };
    }).sort(function (a, b) { return _num(b.sales) - _num(a.sales); });
  }

  function _assistantVendorRollup(rows, selectedPlan) {
    var visible = _visibleVendorRollup(rows, selectedPlan);
    var byName = {};
    visible.forEach(function (v) {
      byName[_vendorKey(v.name)] = v;
    });
    var displayed = (_state && _state.vendors && _state.vendors.length ? _state.vendors : []);
    if (!displayed.length) return visible;
    var out = displayed.map(function (v) {
      var match = byName[_vendorKey(v.name)] || {};
      return {
        name: v.name || match.name || 'Unknown Vendor',
        sales: match.sales !== undefined ? match.sales : _num(v.sales),
        units: match.units !== undefined ? match.units : _num(v.units),
        agp: match.agp !== undefined ? match.agp : _num(v.agp),
        ncrc_count: match.ncrc_count !== undefined ? match.ncrc_count : _num(v.ncrc_count),
        share: v.share !== undefined && v.share !== null ? _num(v.share) : _num(match.share)
      };
    });
    visible.forEach(function (v) {
      if (!displayed.some(function (d) { return _vendorKey(d.name) === _vendorKey(v.name); })) out.push(v);
    });
    return out;
  }

  function _sortMetricValue(metric) {
    var key = (_state && _state.selectedPlan) || 'revenue';
    metric = metric || {};
    return _num(key === 'units' ? metric.units : key === 'agp' ? metric.agp : key === 'hh' ? metric.hh : metric.sales);
  }

  function _expandedItemRowV2(r, item) {
    item = item || {};
    var name = _clean(item.ncrc_name || item.product || item.ITEM_DESC || item.UPC_ID_NAME || 'NCRC Item');
    var upc = item.ncrc_id || item.UPC_NBR || item.UPC || 'NCRC';
    var vendor = item.vendor || item.VENDOR_NM || 'Vendor';
    var classId = item.class_id || item.CLASS_ID || 'N/A';
    var metric = _metricForPlanRow(item, r);
    var sales = _num(metric.sales) || r.sales / Math.max(_ncrcCount(), 1);
    var units = _num(metric.units) || r.units / Math.max(_ncrcCount(), 1);
    var agp = _num(metric.agp) || r.agp / Math.max(_ncrcCount(), 1);
    var aiv = _num(metric.aiv) || sales / Math.max(units, 1);
    var margin = _num(metric.margin) || (sales ? agp / sales * 100 : 0);
    var entry = _entryForPlanRow(item, r);
    var netCost = _num(item.net_cost) || 3.48;
    var regPrice = _num(item.reg_price) || 5.76;
    var promoPrice = _num(entry.promo_price) || _num(item.promo_price) || aiv;
    var tactic = _promoText(entry.tactic, entry.discount_type, entry.discount_value, entry.depth) || '$2 Off';
    var digitalPromo = _promoText(entry.digital_tactic, entry.digital_discount_type, entry.digital_discount_value, entry.digital_depth);
    var lyTactic = _promoText(entry.ly_tactic, entry.ly_discount_type, '', entry.ly_depth) || 'No Promo';
    var lyDigital = _promoText(entry.ly_digital_tactic, entry.ly_digital_discount_type, '', entry.ly_digital_depth);
    var circAd = _yesNo(entry.circ_ad_bool !== undefined ? entry.circ_ad_bool : entry.circ_ad, '1', '0');
    var lySales = _num(metric.ly_sales);
    var lyUnits = _num(metric.ly_units);
    var lyAgp = _num(metric.ly_agp);
    var lyAiv = lySales / Math.max(lyUnits, 1);
    var lyMargin = lySales ? lyAgp / Math.max(lySales, 1) * 100 : 0;
    var lyHh = lyUnits * .46;
    var hh = _num(metric.hh) || units * .46;
    var salesLift = lySales ? (sales / Math.max(lySales, 1) - 1) * 100 : 0;
    var unitsLift = lyUnits ? (units / Math.max(lyUnits, 1) - 1) * 100 : 0;
    var agpLift = lyAgp ? (agp / Math.max(lyAgp, 1) - 1) * 100 : 0;
    var aivLift = lyAiv ? (aiv / Math.max(lyAiv, 1) - 1) * 100 : 0;
    var marginLift = lyMargin ? margin - lyMargin : 0;
    var hhLift = lyHh ? (hh / Math.max(lyHh, 1) - 1) * 100 : 0;
    var promoCell = _fmtMoney(promoPrice) + (digitalPromo ? '<br><small><span class="four-u">4U</span> ' + _esc(_promoPriceText(entry, digitalPromo)) + '</small>' : '') + '<br><small>LY ' + _fmtMoney(lyAiv || aiv) + '</small>';
    var tacticCell = '<button class="upc3-offer-link" onclick="event.stopPropagation();Upc3Promo.openTacticEditor(decodeURIComponent(\'' + _urlArg(upc) + '\'),decodeURIComponent(\'' + _urlArg(r.key || '') + '\'))">' + _esc(tactic) + '</button>' + (digitalPromo ? '<br><small><span class="four-u">4U</span> ' + _esc(digitalPromo) + '</small>' : '') + '<br><small>LY ' + _esc(lyTactic) + (lyDigital ? ' / 4U ' + _esc(lyDigital) : '') + '</small>';
    var costLink = _costLadderLink(upc);
    var mix = _promoMixSummary(item, upc);
    return '<tr class="upc3-item-row"><td class="item"><span class="chev">&rsaquo;</span><div><a>' + _esc(name) + '</a><small>' + _esc(classId) + ' PA<br>' + _esc(upc) + '<br>Background &middot; ' + _esc(vendor) + '</small></div></td>' +
      '<td>' + _fmtMoney(netCost) + '</td><td>' + _fmtMoney(regPrice) + '</td><td>' + promoCell + '</td><td>' + tacticCell + '</td>' +
      '<td>' + _fmtMoney(sales) + '<small class="' + (salesLift >= 0 ? 'good' : 'bad') + '">' + (salesLift >= 0 ? '+' : '') + salesLift.toFixed(1) + '%</small><small>LY ' + _fmtMoney(lySales) + '</small></td><td>' + _fmtUnits(units) + '<small class="' + (unitsLift >= 0 ? 'good' : 'bad') + '">' + (unitsLift >= 0 ? '+' : '') + unitsLift.toFixed(1) + '%</small><small>LY ' + _fmtUnits(lyUnits) + '</small></td><td>' + _fmtMoney(agp) + '<small class="' + (agpLift >= 0 ? 'good' : 'bad') + '">' + (agpLift >= 0 ? '+' : '') + agpLift.toFixed(1) + '%</small><small>LY ' + _fmtMoney(lyAgp) + '</small></td><td>' + _fmtMoney(aiv) + '<small class="' + (aivLift >= 0 ? 'good' : 'bad') + '">' + (aivLift >= 0 ? '+' : '') + aivLift.toFixed(1) + '%</small><small>LY ' + _fmtMoney(lyAiv) + '</small></td><td>' + margin.toFixed(1) + '%<small class="' + (marginLift >= 0 ? 'good' : 'bad') + '">' + (marginLift >= 0 ? '+' : '') + marginLift.toFixed(1) + 'pp</small><small>LY ' + lyMargin.toFixed(1) + '%</small></td><td>' + _fmtUnits(hh) + '<small class="' + (hhLift >= 0 ? 'good' : 'bad') + '">' + (hhLift >= 0 ? '+' : '') + hhLift.toFixed(1) + '%</small><small>LY ' + _fmtUnits(lyHh) + '</small></td>' +
      '<td>' + circAd + '</td><td>' + costLink + '</td><td>' + mix + '</td></tr>';
  }

  function _metricCells(r) {
    return _metricCell(r.sales, r.ly_sales, 'money') +
      _metricCell(r.units, r.ly_units, 'units') +
      _metricCell(r.agp, r.ly_agp, 'money') +
      _metricCell(r.aiv, r.ly_aiv, 'money') +
      _metricCell(r.margin, r.ly_margin, 'pct') +
      _metricCell(r.hh, r.ly_hh, 'units');
    return '<td class="metric"><b>' + _fmtMoney(r.sales) + '</b><small class="good">↗ +34.2%</small></td>' +
      '<td class="metric"><b>' + _fmtUnits(r.units) + '</b><small class="good">↗ +35.6%</small></td>' +
      '<td class="metric"><b>' + _fmtMoney(r.agp) + '</b><small class="good">↗ +34.8%</small></td>' +
      '<td class="metric"><b>' + _fmtMoney(r.aiv) + '</b><small class="' + (r.aiv < 5.5 ? 'bad' : 'good') + '">' + (r.aiv < 5.5 ? '↘ -1.0%' : '↗ +0.9%') + '</small></td>' +
      '<td class="metric"><b>' + r.margin.toFixed(1) + '%</b><small class="good">↗ +0.4%</small></td>' +
      '<td class="metric"><b>' + _fmtUnits(r.hh) + '</b><small class="good">↗ +32.1%</small></td>';
  }

  function _metricCell(value, ly, type) {
    value = _num(value);
    ly = _num(ly);
    var pct = ly ? (value - ly) / Math.abs(ly) * 100 : 0;
    var cls = pct >= 0 ? 'good' : 'bad';
    var formatted = type === 'pct' ? value.toFixed(1) + '%' : type === 'units' ? _fmtUnits(value) : _fmtMoney(value);
    var lyFormatted = type === 'pct' ? ly.toFixed(1) + '%' : type === 'units' ? _fmtUnits(ly) : _fmtMoney(ly);
    return '<td class="metric"><b>' + formatted + '</b><small class="' + cls + '">' + (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%</small><small>LY ' + lyFormatted + '</small></td>';
  }

  function _totalRow(rows) {
    rows = rows || [];
    var total = _planTotalFromRows(rows);
    return '<tr class="upc3-total-row"><td><span>&Sigma;</span><strong>' + _esc(total.label) + '</strong><small>' + (_filteredNcrcRows().length || _ncrcCount()) + ' NCRCs - ' + total.span_count + ' visible ' + (_state.planMode === 'period' ? 'periods' : 'weeks') + '</small></td><td colspan="4"></td>' + _metricCells(total) + '<td colspan="3"></td></tr>';
  }

  function _weeklyPoints(count) {
    var w = _state.weekly || {};
    var sales = (w.sales_cy || []).slice(-count);
    var units = (w.units_cy || []).slice(-count);
    var agp = (w.agp_cy || []).slice(-count);
    var agpPct = (w.agp_pct_cy || []).slice(-count);
    var totalSales = _metricOrFallback('sales', _state.catRow.SALES_P2);
    var totalUnits = _metricOrFallback('units', _state.catRow.UNITS_P2);
    var totalAgp = _metricOrFallback('agp', _state.catRow.AGP_DOLLAR_P2) || totalSales * _num(_state.catRow.AGP_PCT_P2) / 100;
    var salesDen = _sumValues(sales);
    var unitsDen = _sumValues(units);
    var agpDen = _sumValues(agp);
    var baseSales = totalSales / Math.max(count, 1);
    var baseUnits = totalUnits / Math.max(count, 1);
    var baseAgp = totalAgp / Math.max(count, 1);
    var out = [];
    for (var i = 0; i < count; i++) {
      var s = salesDen ? totalSales * _num(sales[i]) / salesDen : baseSales * (0.96 + (i % 3) * .035);
      var u = unitsDen ? totalUnits * _num(units[i]) / unitsDen : baseUnits * (0.95 + (i % 4) * .03);
      var g = agpDen ? totalAgp * _num(agp[i]) / agpDen : baseAgp * (0.97 + (i % 2) * .045);
      var aiv = s / Math.max(u, 1);
      out.push({ sales: s, units: u, agp: g, aiv: aiv, margin: _num(agpPct[i]) || (s ? g / s * 100 : 45), hh: u * .46 });
    }
    return out;
  }

  function _weekDate(i) {
    var dates = ['Mar 2 - Mar 8', 'Mar 9 - Mar 15', 'Mar 16 - Mar 22', 'Mar 23 - Mar 29', 'Mar 30 - Apr 5', 'Apr 6 - Apr 12'];
    return dates[i] || 'Week ' + (i + 1);
  }

  function _dateRange(start, end) {
    if (!start && !end) return '';
    function fmt(s) {
      var d = new Date(s);
      if (isNaN(d.getTime())) return String(s || '');
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    return fmt(start) + (end ? ' - ' + fmt(end) : '');
  }

  function _firstPromoWeek(item) {
    var weeks = _promoEntryWeeks(item || {});
    return (weeks[0] || {}).week || '';
  }

  function _promoEntryWeeks(item) {
    var seen = {};
    return ((item && item.promo_entries) || []).map(function (e) {
      var week = String(e.week || '').trim() || '1';
      var year = String(e.year || e.promotion_year || '').trim();
      var date = _dateRange(e.week_start, e.week_end) || _dateRangeForWeekNumber(week, year);
      return { week: week, year: year, date: date };
    }).filter(function (w) {
      if (seen[w.week]) return false;
      seen[w.week] = true;
      return true;
    }).sort(function (a, b) {
      return _num(a.week) - _num(b.week);
    });
  }

  function _dateRangeForWeekNumber(week, year) {
    week = parseInt(week, 10);
    if (!week || isNaN(week)) return '';
    var found = ((_state && _state.weeks) || []).filter(function (w) {
      return String(w.week || '').trim() === String(week);
    })[0];
    if (found) return _dateRange(found.start, found.end);
    year = parseInt(year, 10) || new Date().getFullYear();
    var d = new Date(year, 0, 1 + (week - 1) * 7);
    var day = d.getDay();
    var mondayOffset = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + mondayOffset);
    var end = new Date(d.getTime());
    end.setDate(d.getDate() + 6);
    return _dateRange(d.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
  }

  function _sum(rows, key) {
    return (rows || []).reduce(function (a, r) { return a + _num(r[key]); }, 0);
  }

  function _sumValues(values) {
    return (values || []).reduce(function (a, v) { return a + _num(v); }, 0);
  }

  function _avg(rows, key) {
    rows = rows || [];
    return rows.length ? _sum(rows, key) / rows.length : 0;
  }

  function _drawScatter(id, kind, full, weekIndex) {
    var svg = document.getElementById(id);
    if (!svg) return;
    var w = full ? 860 : 320, h = full ? 260 : 160, pl = 42, pr = 20, pt = 24, pb = 28;
    var pts = _scatterPoints(kind, weekIndex);
    var xs = pts.map(function (p) { return p.x; });
    var ys = pts.map(function (p) { return p.y; });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    function sx(x) { return pl + (x - minX) / (maxX - minX || 1) * (w - pl - pr); }
    function sy(y) { return h - pb - (y - minY) / (maxY - minY || 1) * (h - pt - pb); }
    var colors = ['#38539b', '#4d72c8', '#3b82f6', '#86b7ff', '#b9dcff'];
    var zeroX = sx(0), zeroY = sy(0);
    var html = '<rect width="100%" height="100%" fill="#fff"/>';
    for (var gx = 0; gx < 5; gx++) html += '<line x1="' + (pl + gx * (w - pl - pr) / 4) + '" y1="' + pt + '" x2="' + (pl + gx * (w - pl - pr) / 4) + '" y2="' + (h - pb) + '" stroke="#edf2f7" stroke-dasharray="3 3"/>';
    for (var gy = 0; gy < 4; gy++) html += '<line x1="' + pl + '" y1="' + (pt + gy * (h - pt - pb) / 3) + '" x2="' + (w - pr) + '" y2="' + (pt + gy * (h - pt - pb) / 3) + '" stroke="#edf2f7" stroke-dasharray="3 3"/>';
    html += '<rect x="' + zeroX + '" y="' + pt + '" width="' + (w - pr - zeroX) + '" height="' + Math.max(0, zeroY - pt) + '" fill="#eaf4ff" opacity=".65"/>';
    html += '<line x1="' + zeroX + '" y1="' + pt + '" x2="' + zeroX + '" y2="' + (h - pb) + '" stroke="#9aa7b8" stroke-dasharray="3 2"/>';
    html += '<line x1="' + pl + '" y1="' + zeroY + '" x2="' + (w - pr) + '" y2="' + zeroY + '" stroke="#9aa7b8" stroke-dasharray="3 2"/>';
    html += '<text x="' + (zeroX + 7) + '" y="' + (pt + 13) + '" fill="#9ac4ff" font-size="9" font-weight="800">WIN-WIN</text>';
    pts.forEach(function (p, i) {
      html += '<circle class="upc3-point" data-idx="' + i + '" cx="' + sx(p.x).toFixed(1) + '" cy="' + sy(p.y).toFixed(1) + '" r="' + (full ? 5 : 3.7) + '" fill="' + colors[p.v] + '" opacity=".82"/>';
    });
    html += '<text x="12" y="88" transform="rotate(-90 12 88)" fill="#48617e" font-size="9" font-weight="700">' + (kind === 'revenue' || kind === 'agp' ? 'Delta Units' : 'Delta Sales') + '</text>';
    html += '<text x="' + (w - 16) + '" y="' + (h - 8) + '" text-anchor="end" fill="#48617e" font-size="9" font-weight="700">' + (kind === 'agp' ? 'Delta Sales (Promo-Base)' : 'Delta AGP (pp)') + '</text>';
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.innerHTML = html;
    _scatterStore[id] = { kind: kind, pts: pts };
    _bindScatterEvents(svg, kind);
  }

  function _scatterPoints(kind, weekIndex) {
    var source = (_state ? _filteredNcrcRows() : []);
    if (!source.length && _state && _state.upcRows) source = _state.upcRows;
    var count = source.length ? Math.min(source.length, _ncrcCount()) : _ncrcCount();
    var weekly = _weeklyPoints(6);
    var week = weekly[weekIndex || 0] || weekly[0] || { sales: 1, units: 1, agp: 1 };
    var totals = _metricSnapshot();
    var pts = [];
    for (var i = 0; i < count; i++) {
      var r = source[i % Math.max(source.length, 1)] || {};
      var metric = _planMetricForItem(r, _state.selectedPlan || 'revenue');
      var sales = _num(metric.sales || r.sales || r.SALES_P2);
      var units = _num(metric.units || r.units || r.UNITS_P2);
      var agp = _num(metric.agp || r.agp || r.AGP_DOLLAR_P2);
      var aiv = _num(metric.aiv || r.aiv || r.AIV_P2) || sales / Math.max(units, 1);
      var margin = _num(metric.margin || r.margin) || (sales ? agp / sales * 100 : 0);
      var avgSales = totals.sales / Math.max(count, 1);
      var avgUnits = totals.units / Math.max(count, 1);
      var avgAgp = totals.agp / Math.max(count, 1);
      var deltaSales = avgSales ? (sales / avgSales - 1) * 100 : 0;
      var deltaUnits = avgUnits ? (units / avgUnits - 1) * 100 : 0;
      var deltaAgp = avgAgp ? (agp / avgAgp - 1) * 100 : 0;
      var deltaMargin = margin - (totals.margin || 0);
      var x = kind === 'agp' ? deltaSales : deltaMargin;
      var y = kind === 'revenue' || kind === 'agp' ? deltaUnits : deltaSales;
      if (kind === 'hh') y = (_num(metric.hh || r.hh) / Math.max(totals.hh / Math.max(count, 1), 1) - 1) * 100;
      if (kind === 'units') y = deltaSales;
      pts.push({
        x: x,
        y: y,
        v: (_num(r.velocity_bin) ? _num(r.velocity_bin) - 1 : i % 5),
        name: _clean(r.ncrc_name || r.product || r.ITEM_DESC || r.UPC_ID_NAME || ('NCRC ' + (i + 1))),
        ncrc: r.ncrc_id || r.UPC_NBR || r.UPC || ('N' + String(1000 + i)),
        vendor: r.vendor || r.VENDOR_NM || ((_state.vendors[0] || {}).name) || 'Vendor',
        price: _num(r.promo_price) || aiv,
        sales: sales,
        units: units,
        agp: deltaMargin,
        velocity: 'Bin ' + (_num(r.velocity_bin) || ((i % 5) + 1))
      });
    }
    return pts;
  }

  function _bindScatterEvents(svg, kind) {
    svg.onmousemove = function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('upc3-point')) {
        _hideScatterTip();
        return;
      }
      var item = (_scatterStore[svg.id] || {}).pts[parseInt(t.getAttribute('data-idx'), 10)];
      if (item) _showScatterTip(e, item);
    };
    svg.onmouseleave = _hideScatterTip;
    svg.onclick = function (e) {
      var t = e.target;
      if (t && t.classList && t.classList.contains('upc3-point')) {
        openImpactModal(kind);
      }
    };
  }

  function _showScatterTip(e, p) {
    var tip = document.getElementById('upc3ScatterTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'upc3ScatterTip';
      tip.className = 'upc3-scatter-tip';
      document.body.appendChild(tip);
    }
    tip.innerHTML = '<strong>' + _esc(p.name) + '</strong> <span>' + _esc(p.ncrc) + '</span>' +
      '<div>Tactic: <b>BOGO 50% Off</b></div>' +
      '<div>Promo Price: <b>' + _fmtMoney(p.price) + '</b></div>' +
      '<div>Delta Unit: <em>+' + _fmtUnits(Math.abs(p.units)) + '</em></div>' +
      '<div>Delta Sales: <em>+' + _fmtMoney(Math.abs(p.sales)) + '</em></div>' +
      '<div>Delta AGP: <em>+' + p.agp.toFixed(1) + ' pp</em></div>' +
      '<div>Velocity: <i></i> ' + _esc(p.velocity) + '</div>';
    tip.style.left = Math.min(window.innerWidth - 260, e.clientX + 14) + 'px';
    tip.style.top = Math.min(window.innerHeight - 190, e.clientY + 14) + 'px';
    tip.style.display = 'block';
  }

  function _hideScatterTip() {
    var tip = document.getElementById('upc3ScatterTip');
    if (tip) tip.style.display = 'none';
  }

  function openImpactModal(kind) {
    var old = document.getElementById('upc3ImpactModal');
    if (old) old.remove();
    var div = document.createElement('div');
    div.innerHTML = '<div id="upc3ImpactModal" class="upc3-impact-modal">' +
      '<div class="upc3-impact-modal-head"><button class="expand">↗</button><div><strong>NCRC Promo Impact - ' + _impactTitle(kind) + '</strong><span>6-week combined view · 147 NCRCs · click any dot to inspect</span></div><button onclick="Upc3Promo.closeImpactModal()" class="close">&times;</button></div>' +
      '<div class="upc3-impact-modal-body"><div class="big-chart"><div class="big-chart-head"><b>6-Week Combined</b><span>All weeks aggregated · 147 NCRCs</span><em>Combined</em></div><svg id="upc3-impact-big"></svg></div>' +
      '<h4>WEEK-BY-WEEK BREAKDOWN <span>- each chart shows promo vs base delta for that individual week</span></h4><div class="week-grid">' +
      [1, 2, 3, 4, 5, 6].map(function (w) { return '<div class="week-card"><div><b>W' + w + '</b> Week ' + w + '<span>' + (48 + w * 2) + ' win-win <em>' + (33 + w * 2) + '%</em></span></div><svg id="upc3-impact-w' + w + '"></svg></div>'; }).join('') +
      '</div></div><div class="upc3-impact-modal-foot">Per-week data derived from backend UPC and weekly category metrics. Win-Win = both X and Y axes positive in upper-right quadrant.<button onclick="Upc3Promo.closeImpactModal()">× Close</button></div></div>';
    document.body.appendChild(div.firstChild);
    setTimeout(function () {
      _drawScatter('upc3-impact-big', kind, true, 0);
      [1, 2, 3, 4, 5, 6].forEach(function (w) { _drawScatter('upc3-impact-w' + w, kind, false, w - 1); });
    }, 20);
  }

  function closeImpactModal() {
    var el = document.getElementById('upc3ImpactModal');
    if (el) el.remove();
    _hideScatterTip();
  }

  function openTacticEditor(ncrcId, weekKey) {
    if (!_state) return;
    var item = (_state.ncrcRows || []).filter(function (r) { return String(r.ncrc_id || '') === String(ncrcId || ''); })[0];
    if (!item) return;
    weekKey = weekKey || _state.expandedPlanKey || 'w1';
    closeTacticEditor();
    _state.tacticEditor = {
      ncrcId: String(ncrcId || ''),
      weekKey: String(weekKey || ''),
      optimize: _state.selectedPlan || 'revenue',
      stagedIndex: 0,
      candidates: [],
      isLoading: true,
      loadError: '',
      explanationKey: '',
      explanationText: '',
      explanationLoading: false,
      explanationError: '',
      explanationTimer: null,
      compareSelectedKeys: [],
      compareNotice: '',
      comparisonOpen: false,
      comparisonError: ''
    };
    var div = document.createElement('div');
    div.innerHTML = '<div id="upc3TacticModal" class="upc3-tactic-modal"></div>';
    document.body.appendChild(div.firstChild);
    _renderTacticEditor();
    _loadTacticCandidates(item, weekKey);
  }

  function _loadTacticCandidates(item, weekKey) {
    if (!_state || !_state.tacticEditor || !item) return;
    var ed = _state.tacticEditor;
    var catId = String(_state.catRow.CATEGORY_ID || '10').trim();
    var week = String(weekKey || ed.weekKey || '').replace(/^w/i, '');
    var qs = '?dept=' + encodeURIComponent(_state.deptId) +
      '&cat=' + encodeURIComponent(catId) +
      '&period=' + encodeURIComponent(_state.period) +
      '&ncrc=' + encodeURIComponent(ed.ncrcId) +
      '&week=' + encodeURIComponent(week);
    if (_state.selectedVendor) qs += '&vendor=' + encodeURIComponent(_state.selectedVendor);
    fetch('/api/upc3-tactic-candidates' + qs).then(function (r) { return r.json(); }).catch(function () {
      return { candidates: [], error: 'Unable to load tactic candidates' };
    }).then(function (data) {
      if (!_state || !_state.tacticEditor) return;
      var current = _state.tacticEditor;
      if (current.ncrcId !== ed.ncrcId || current.weekKey !== ed.weekKey) return;
      item.tactic_candidates = item.tactic_candidates || {};
      item._tacticCandidateWeeks = item._tacticCandidateWeeks || {};
      item._tacticCandidateWeeks[ed.weekKey] = true;
      item.tactic_candidates[ed.weekKey] = (data || {}).candidates || [];
      current.isLoading = false;
      current.loadError = (data || {}).error || '';
      current.candidates = _tacticCandidatesFor(item, current.weekKey, current.optimize);
      current.stagedIndex = 0;
      _renderTacticEditor();
    });
  }

  function _tacticCandidatesFor(item, weekKey, optimize) {
    item = item || {};
    weekKey = weekKey || 'w1';
    optimize = (optimize || 'revenue').toLowerCase();
    var candidates = ((item.tactic_candidates || {})[weekKey] || []);
    if (!candidates.length) {
      var wk = String(weekKey).replace(/^w/, '');
      candidates = ((item.tactic_candidates || {})['w' + wk] || []);
    }
    var planCandidates = candidates.filter(function (c) {
      return String(c.plan_key || '').toLowerCase() === optimize;
    });
    if (planCandidates.length) candidates = planCandidates;
    candidates = candidates.filter(function (c) {
      var raw = c && c.rank;
      if (raw === null || raw === undefined || raw === '') return true;
      var rank = _num(raw);
      return rank >= 1 && rank <= 5;
    });
    var loadedRealCandidates = item._tacticCandidateWeeks && item._tacticCandidateWeeks[weekKey];
    if (!loadedRealCandidates && !candidates.length) candidates = (item.promo_entries || []).map(function (e) {
      return {
        rank: e.rank,
        week: e.week,
        week_start: e.week_start,
        week_end: e.week_end,
        price_area: e.price_area,
        stores: e.stores,
        reg_price: e.reg_price,
        metric_plan: e.metric_plan,
        plan_key: e.plan_key,
        tactic: e.tactic,
        discount_type: e.discount_type,
        discount_value: e.discount_value,
        depth: e.depth,
        promo_price: e.promo_price,
        digital_tactic: e.digital_tactic,
        digital_discount_type: e.digital_discount_type,
        digital_discount_value: e.digital_discount_value,
        digital_depth: e.digital_depth,
        sales: item.sales,
        units: item.units,
        agp: item.agp,
        vendor_funding: e.vendor_funding,
        reliability: e.reliability || e.must_buy,
        guardrail: e.guardrail || e.limit,
        score: e.score,
        base_sales: item.base_sales,
        base_units: item.base_units,
        base_agp: item.base_agp,
        ly_sales: item.ly_sales,
        ly_units: item.ly_units,
        ly_agp: item.ly_agp,
        ly_tactic: e.ly_tactic,
        ly_discount_type: e.ly_discount_type,
        ly_depth: e.ly_depth,
        ly_digital_tactic: e.ly_digital_tactic,
        ly_digital_discount_type: e.ly_digital_discount_type,
        ly_digital_depth: e.ly_digital_depth,
        circ_ad: e.circ_ad,
        display: e.display,
        circ_ad_bool: e.circ_ad_bool,
        display_bool: e.display_bool
      };
    });
    candidates = candidates.map(_normalizeTacticCandidate);
    return candidates.slice().sort(function (a, b) {
      return (_num(a.rank) || 999) - (_num(b.rank) || 999) ||
        _candidateMetricValue(b, optimize) - _candidateMetricValue(a, optimize) ||
        _num(b.score) - _num(a.score);
    }).slice(0, 5);
  }

  function _candidateMetricValue(c, optimize) {
    c = c || {};
    return optimize === 'units' ? _num(c.units) : optimize === 'agp' ? _num(c.agp) : _num(c.sales);
  }

  function _normalizeTacticCandidate(c) {
    c = Object.assign({}, c || {});
    var tactic = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    if (/^no\s+promotion$/i.test(tactic) || /^no\s+promo$/i.test(tactic)) {
      if (!_num(c.units) && _num(c.base_units)) c.units = c.base_units;
      if (!_num(c.sales) && _num(c.base_sales)) c.sales = c.base_sales;
      if (!_num(c.agp) && _num(c.base_agp)) c.agp = c.base_agp;
    }
    return c;
  }

  function _renderTacticEditor() {
    if (!_state || !_state.tacticEditor) return;
    var modal = document.getElementById('upc3TacticModal');
    if (!modal) return;
    var ed = _state.tacticEditor;
    var item = (_state.ncrcRows || []).filter(function (r) { return String(r.ncrc_id || '') === String(ed.ncrcId || ''); })[0] || {};
    if (!ed.isLoading) ed.candidates = _tacticCandidatesFor(item, ed.weekKey, ed.optimize);
    if (ed.stagedIndex >= ed.candidates.length) ed.stagedIndex = 0;
    var candidates = ed.candidates || [];
    var selected = candidates[ed.stagedIndex] || candidates[0] || {};
    var weekLabel = selected.week || String(ed.weekKey || '').replace(/^w/, '') || '1';
    var weekDate = _dateRange(selected.week_start, selected.week_end) || _dateRangeForWeekNumber(weekLabel, selected.year);
    var base = selected || {};
    var rows = ed.isLoading
      ? '<div class="upc3-tactic-loading">Loading tactic candidates...</div>'
      : candidates.map(function (c, i) { return _tacticCandidateRow(c, i, ed); }).join('');
    if (!ed.isLoading && !rows) rows = '<div class="upc3-tactic-loading">' + _esc(ed.loadError || 'No tactic candidates found for this week.') + '</div>';
    var compareCount = _compareSelectedCandidates(ed).length;
    modal.innerHTML =
      '<div class="upc3-tactic-head">' +
        '<span>Editing tactic for</span><b>' + _esc(item.ncrc_id || ed.ncrcId) + '</b><strong>' + _esc(_detailName(item)) + '</strong>' +
        '<em>All Price Areas (bulk)</em><em>Week ' + _esc(weekLabel) + (weekDate ? ' ' + _esc(weekDate) : '') + '</em>' +
        '<button onclick="Upc3Promo.closeTacticEditor()">&times;</button>' +
      '</div>' +
      '<div class="upc3-tactic-subhead"><div><h3>Top 5 Candidates</h3><p>Select a tactic to apply - click a row to stage, then confirm</p>' + (ed.compareNotice ? '<p class="upc3-compare-notice">' + _esc(ed.compareNotice) + '</p>' : '') + '</div>' +
        '<div class="upc3-tactic-actions">' +
          '<button class="upc3-compare-open" ' + (compareCount < 2 ? 'disabled' : '') + ' onclick="Upc3Promo.openTacticComparison()">Compare Selected (' + compareCount + ')</button>' +
          '<div class="upc3-tactic-opt"><span>Optimize</span>' + ['units', 'revenue', 'agp'].map(function (k) {
            return '<button class="' + (ed.optimize === k ? 'active' : '') + '" onclick="Upc3Promo.setTacticOptimize(\'' + k + '\')">' + _esc(k === 'revenue' ? 'Sales' : k === 'agp' ? 'AGP' : 'Unit') + '</button>';
          }).join('') + '</div>' +
        '</div></div>' +
      '<div class="upc3-tactic-body">' +
        '<section><div class="upc3-candidate-head"><span></span><span>Tactic</span><span>Cost Ladder</span><span>Unit</span><span>Sales</span><span>AGP</span><span>Vendor Funding</span><span>Reliability</span><span>Guardrail</span><span>Total Score</span></div>' +
          _tacticBaseRow(base) + rows + '</section>' +
        '<aside>' + _tacticAnalysis(item, selected, ed.optimize, ed) + '</aside>' +
      '</div>' +
      '<div class="upc3-tactic-foot"><span>' + (selected.tactic ? 'Staged: ' + _esc(_promoText(selected.tactic, selected.discount_type, selected.discount_value, selected.depth) || 'No Promotion') : 'Click a candidate row to stage a change') + '</span>' +
        '<button onclick="Upc3Promo.closeTacticEditor()">Cancel</button><button class="primary" ' + (ed.isLoading || !candidates.length ? 'disabled' : '') + ' onclick="Upc3Promo.confirmTacticSelection()">Confirm Selection</button></div>';
    if (!ed.isLoading && candidates.length) _ensureTacticExplanation(item, selected, ed);
    if (ed.comparisonOpen) _renderTacticComparisonModal(item, ed);
  }

  function _tacticBaseRow(c) {
    c = c || {};
    var lyTactic = _promoText(c.ly_tactic, c.ly_discount_type, '', c.ly_depth) || 'No Promotion';
    var lyDigital = _promoText(c.ly_digital_tactic, c.ly_digital_discount_type, '', c.ly_digital_depth);
    return '<div class="upc3-candidate ref"><span></span><span class="candidate-tactic"><span class="rank ly">LY</span><b>' + _esc(lyTactic) +
      '<small>' + (lyDigital ? '<span class="four-u">4U</span> ' + _esc(lyDigital) : 'last-year reference') + '</small></b></span><span></span>' +
      '<span>' + _fmtUnitsMaybe(c.ly_units) + '<small>LY</small></span><span>' + _fmtMoney(c.ly_sales) + '<small>LY</small></span>' +
      '<span>' + _fmtMoney(c.ly_agp) + '<small>LY</small></span><span>&mdash;</span><span>&mdash;</span><span>&mdash;</span><span>&mdash;</span></div>';
  }

  function _tacticCandidateRow(c, i, ed) {
    c = c || {};
    var tactic = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    var digitalPromo = _promoText(c.digital_tactic, c.digital_discount_type, c.digital_discount_value, c.digital_depth);
    var unitsLift = _liftPct(c.units, c.ly_units);
    var salesLift = _liftPct(c.sales, c.ly_sales);
    var agpDelta = _num(c.agp) - _num(c.ly_agp);
    var active = i === ed.stagedIndex;
    var key = _candidateCompareKey(c, i);
    var checked = _compareKeySelected(ed, key);
    var locked = !checked && _compareSelectedCandidates(ed).length >= 4;
    var rankLabel = c.rank === null || c.rank === undefined || c.rank === '' ? '&mdash;' : _esc(c.rank);
    return '<button class="upc3-candidate ' + (active ? 'active' : '') + (checked ? ' compare-selected' : '') + '" onclick="Upc3Promo.stageTacticCandidate(' + i + ')">' +
      '<span class="upc3-compare-cell"><input type="checkbox" aria-label="Select tactic for comparison" ' + (checked ? 'checked' : '') + (locked ? ' disabled' : '') + ' onclick="Upc3Promo.toggleTacticCompare(event,decodeURIComponent(\'' + _urlArg(key) + '\'))"></span>' +
      '<span class="candidate-tactic"><span class="rank">' + rankLabel + '</span><b>' + _esc(tactic) + (digitalPromo ? '<small><span class="four-u">4U</span> ' + _esc(digitalPromo) + '</small>' : '') + '</b></span>' +
      '<span class="ladder">$</span>' +
      '<span>' + _fmtUnitsMaybe(c.units) + '<small class="' + (unitsLift >= 0 ? 'good' : 'bad') + '">' + _signed(unitsLift, 0) + '%</small></span>' +
      '<span>' + _fmtMoney(c.sales) + '<small class="' + (salesLift >= 0 ? 'good' : 'bad') + '">' + _signed(salesLift, 0) + '%</small></span>' +
      '<span>' + _fmtMoney(c.agp) + '<small class="' + (agpDelta >= 0 ? 'good' : 'bad') + '">' + _fmtSignedMoney(agpDelta) + '</small></span>' +
      '<span>' + _fmtMoney(c.vendor_funding) + '<small>/ unit</small></span>' +
      '<span>' + _fmtPctValueMaybe(c.reliability) + '</span><span>' + _fmtScore(c.guardrail) + '</span><span>' + _fmtTotalScore(c.score) + '</span></button>';
  }

  function _candidateCompareKey(c, i) {
    c = c || {};
    return [
      c.week || '',
      c.plan_key || '',
      c.rank === null || c.rank === undefined ? '' : c.rank,
      _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion',
      c.digital_tactic || '',
      c.promo_price === null || c.promo_price === undefined ? '' : c.promo_price,
      i
    ].join('|');
  }

  function _compareKeySelected(ed, key) {
    return ((ed && ed.compareSelectedKeys) || []).indexOf(key) >= 0;
  }

  function _compareSelectedCandidates(ed) {
    if (!ed) return [];
    var selected = ed.compareSelectedKeys || [];
    return (ed.candidates || []).map(function (c, i) {
      return { candidate: c, index: i, key: _candidateCompareKey(c, i) };
    }).filter(function (row) {
      return selected.indexOf(row.key) >= 0;
    });
  }

  function toggleTacticCompare(event, key) {
    if (event && event.stopPropagation) event.stopPropagation();
    if (!_state || !_state.tacticEditor) return;
    var ed = _state.tacticEditor;
    ed.compareSelectedKeys = ed.compareSelectedKeys || [];
    ed.compareNotice = '';
    var idx = ed.compareSelectedKeys.indexOf(key);
    if (idx >= 0) {
      ed.compareSelectedKeys.splice(idx, 1);
      ed.comparisonError = '';
    } else if (_compareSelectedCandidates(ed).length >= 4) {
      ed.compareNotice = 'Select up to four tactics for comparison.';
    } else {
      ed.compareSelectedKeys.push(key);
      ed.comparisonError = '';
    }
    if (_compareSelectedCandidates(ed).length < 2) {
      ed.comparisonOpen = false;
      _removeTacticComparisonModal();
    }
    _renderTacticEditor();
  }

  function openTacticComparison() {
    if (!_state || !_state.tacticEditor) return;
    var ed = _state.tacticEditor;
    if (_compareSelectedCandidates(ed).length < 2) return;
    ed.comparisonOpen = true;
    ed.comparisonError = '';
    _renderTacticEditor();
  }

  function closeTacticComparison() {
    if (!_state || !_state.tacticEditor) return;
    _state.tacticEditor.comparisonOpen = false;
    _removeTacticComparisonModal();
  }

  function retryTacticComparison() {
    if (!_state || !_state.tacticEditor) return;
    _state.tacticEditor.comparisonError = '';
    _state.tacticEditor.comparisonOpen = true;
    _renderTacticEditor();
  }

  function _removeTacticComparisonModal() {
    var el = document.getElementById('upc3TacticCompareModal');
    if (el) el.remove();
  }

  function _renderTacticComparisonModal(item, ed) {
    var selected = _compareSelectedCandidates(ed);
    if (selected.length < 2) return;
    var old = document.getElementById('upc3TacticCompareModal');
    if (old) old.remove();
    var div = document.createElement('div');
    div.innerHTML = '<div id="upc3TacticCompareModal" class="upc3-tactic-compare-modal">' +
      '<div class="upc3-compare-card">' +
        '<div class="upc3-compare-head"><div><h3>Compare Promotion Tactics</h3><p>' + selected.length + ' selected tactics</p></div><button onclick="Upc3Promo.closeTacticComparison()">&times;</button></div>' +
        '<div class="upc3-compare-body">' + (ed.comparisonError ? _tacticComparisonError(ed.comparisonError) : _tacticComparisonContent(item, ed, selected)) + '</div>' +
      '</div>' +
    '</div>';
    document.body.appendChild(div.firstChild);
  }

  function _tacticComparisonError(message) {
    return '<div class="upc3-compare-error"><b>Unable to generate the comparative analysis.</b><p>' + _esc(message || 'Your tactic selections have been preserved.') + '</p><button onclick="Upc3Promo.retryTacticComparison()">Retry</button></div>';
  }

  function _tacticComparisonContent(item, ed, selected) {
    var analysis = _buildTacticComparisonAnalysis(item, ed, selected);
    return '<div class="upc3-compare-table-wrap">' +
      '<table class="upc3-compare-table">' +
        '<thead><tr><th>Decision Aspect</th>' + analysis.tactics.map(function (t) {
          return '<th class="' + (t.isRecommended ? 'recommended' : '') + '"><div>' + _esc(t.label) + '</div>' + _renderCompareBadges(t.badges) + '</th>';
        }).join('') + '</tr></thead>' +
        '<tbody>' + analysis.rows.map(function (row) {
          return '<tr><td>' + _esc(row.label) + '</td>' + analysis.tactics.map(function (t) {
            return '<td class="' + (t.isRecommended ? 'recommended' : '') + '">' + _esc(row.cells[t.key] || 'Not available') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody>' +
      '</table>' +
    '</div>' +
    '<div class="upc3-compare-summaries">' +
      _summaryCard('AI Comparative Summary', analysis.comparativeSummary) +
      _summaryCard('Recommended Choice', analysis.recommendedChoice) +
      _summaryCard('Trade-offs', analysis.tradeoffs.join(' | ')) +
    '</div>';
  }

  function _summaryCard(title, text) {
    return '<div class="upc3-compare-summary"><h4>' + _esc(title) + '</h4><p>' + _esc(text || 'Not available') + '</p></div>';
  }

  function _renderCompareBadges(badges) {
    badges = badges || [];
    return badges.length ? '<div class="upc3-compare-badges">' + badges.map(function (b) { return '<span>' + _esc(b) + '</span>'; }).join('') + '</div>' : '';
  }

  function _buildTacticComparisonAnalysis(item, ed, selectedRows) {
    var allRows = (ed.candidates || []).map(function (c, i) {
      return { candidate: c, index: i, key: _candidateCompareKey(c, i) };
    });
    var recommended = _recommendedCandidateRow(allRows);
    var selected = selectedRows.map(function (row) {
      return _comparisonTacticModel(row, selectedRows, recommended, ed);
    });
    var leaders = {
      sales: _metricLeaders(selected, 'sales'),
      units: _metricLeaders(selected, 'units'),
      agp: _metricLeaders(selected, 'agp'),
      reliability: _metricLeaders(selected, 'reliability'),
      score: _metricLeaders(selected, 'score')
    };
    selected.forEach(function (t) {
      if (t.isRecommended) t.badges.push('Recommended');
      if (leaders.sales.indexOf(t.key) >= 0) t.badges.push('Best Sales');
      if (leaders.units.indexOf(t.key) >= 0) t.badges.push('Best Units');
      if (leaders.agp.indexOf(t.key) >= 0) t.badges.push('Best AGP');
      if (leaders.reliability.indexOf(t.key) >= 0) t.badges.push('Best Reliability');
      if (leaders.score.indexOf(t.key) >= 0) t.badges.push('Best Balanced');
    });
    var rows = _comparisonDecisionRows(selected, ed);
    return {
      tactics: selected,
      rows: rows,
      comparativeSummary: _comparativeSummary(item, selected, leaders),
      recommendedChoice: _recommendedChoiceSummary(selected, leaders, ed),
      tradeoffs: _tradeoffSummary(selected, leaders)
    };
  }

  function _comparisonTacticModel(row, selectedRows, recommended, ed) {
    var c = row.candidate || {};
    var label = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    var basis = _comparisonBasis(row, selectedRows, recommended);
    return {
      key: row.key,
      label: label,
      candidate: c,
      badges: [],
      isRecommended: !!(recommended && recommended.key === row.key),
      basis: basis,
      objective: ed && ed.optimize || 'revenue',
      sales: _metricOrNull(c, 'sales'),
      units: _metricOrNull(c, 'units'),
      agp: _metricOrNull(c, 'agp'),
      reliability: _metricOrNull(c, 'reliability'),
      guardrail: _metricOrNull(c, 'guardrail'),
      score: _metricOrNull(c, 'score'),
      vendorFunding: _metricOrNull(c, 'vendor_funding')
    };
  }

  function _recommendedCandidateRow(rows) {
    rows = rows || [];
    return rows.filter(function (r) { return _num((r.candidate || {}).rank) === 1; })[0] || rows[0] || null;
  }

  function _comparisonBasis(row, selectedRows, recommended) {
    var noPromo = (selectedRows || []).filter(function (r) {
      return /^no\s+promo(tion)?$/i.test(_promoText((r.candidate || {}).tactic, (r.candidate || {}).discount_type, (r.candidate || {}).discount_value, (r.candidate || {}).depth) || 'No Promotion');
    })[0];
    if (noPromo && noPromo.key !== row.key) return noPromo;
    if (recommended && recommended.key !== row.key && (selectedRows || []).some(function (r) { return r.key === recommended.key; })) return recommended;
    return (selectedRows || []).filter(function (r) { return r.key !== row.key; }).sort(function (a, b) {
      return _num((b.candidate || {}).score) - _num((a.candidate || {}).score);
    })[0] || null;
  }

  function _comparisonDecisionRows(tactics, ed) {
    var rows = [
      ['Overall Recommendation', _overallRecommendation],
      ['Primary Business Goal', _primaryBusinessGoal],
      ['Best Use Case', _bestUseCase],
      ['Expected Business Impact', _expectedBusinessImpact],
      ['Key Strength', _keyStrength],
      ['Primary Trade-off', _primaryTradeoff],
      ['Ideal Business Scenario', _idealBusinessScenario],
      ['Final Decision', _finalDecision]
    ];
    return rows.map(function (row) {
      var cells = {};
      tactics.forEach(function (t) { cells[t.key] = row[1](t, tactics, ed); });
      return { label: row[0], cells: cells };
    });
  }

  function _overallRecommendation(t) {
    if (t.isRecommended) return 'Recommended in the current candidate ranking with Total Score ' + _fmtTotalScore(t.score) + _metricDeltaText(t, 'score', 'score') + '.';
    return 'Alternative option with Total Score ' + _fmtTotalScore(t.score) + _metricDeltaText(t, 'score', 'score') + '.';
  }

  function _primaryBusinessGoal(t) {
    var obj = t.objective === 'units' ? ['units', 'Units', 'units'] : t.objective === 'agp' ? ['agp', 'AGP', 'money'] : ['sales', 'Sales', 'money'];
    return obj[1] + ' focus: ' + _metricText(t, obj[0], obj[2]) + _metricDeltaText(t, obj[0], obj[2]) + '.';
  }

  function _bestUseCase(t) {
    var best = _bestAvailableMetric(t);
    return 'Best used when ' + best.label.toLowerCase() + ' matters most; ' + best.label + ' is ' + _formatMetricValue(best.value, best.fmt) + '.';
  }

  function _expectedBusinessImpact(t) {
    var parts = [_metricText(t, 'sales', 'money'), _metricText(t, 'units', 'units'), _metricText(t, 'agp', 'money')].filter(Boolean);
    return parts.length ? parts.join(', ') + '.' : 'Core business impact metrics are not available for this tactic.';
  }

  function _keyStrength(t) {
    var best = _bestAvailableMetric(t);
    return best.label + ' is the clearest strength at ' + _formatMetricValue(best.value, best.fmt) + _metricDeltaText(t, best.key, best.fmt) + '.';
  }

  function _primaryTradeoff(t) {
    var weakest = _weakestAvailableMetric(t);
    var guardrail = t.guardrail === null ? '' : ' Guardrail score is ' + _fmtScore(t.guardrail) + '.';
    return weakest.label + ' is the main trade-off at ' + _formatMetricValue(weakest.value, weakest.fmt) + _metricDeltaText(t, weakest.key, weakest.fmt) + '.' + guardrail;
  }

  function _idealBusinessScenario(t) {
    var reliability = _metricText(t, 'reliability', 'pct');
    if (t.sales !== null && t.sales >= Math.max(_num(t.agp), 0)) return 'Use when the planner wants revenue growth' + (reliability ? ' with ' + reliability + ' as the confidence signal' : '') + '.';
    if (t.agp !== null) return 'Use when profitability protection is more important than pure demand lift.';
    return 'Use when the available metrics fit the current objective better than the alternatives.';
  }

  function _finalDecision(t) {
    if (t.isRecommended) return 'Prefer this tactic if staying aligned to the existing recommendation and score is the priority.';
    return 'Consider this tactic only if its leading metric is more important than the recommended tactic trade-off.';
  }

  function _comparativeSummary(item, tactics, leaders) {
    var context = _detailName(item) || (item && item.ncrc_id) || 'this NCRC';
    var overall = _labelForLeader(tactics, leaders.score);
    var growth = _labelForLeader(tactics, leaders.sales);
    var profit = _labelForLeader(tactics, leaders.agp);
    var demand = _labelForLeader(tactics, leaders.units);
    return context + ': ' + overall + ' leads overall, ' + growth + ' leads Sales, ' + profit + ' leads AGP, and ' + demand + ' leads Units. The main decision is whether to prioritize growth, profitability, demand, or the existing balanced score.';
  }

  function _recommendedChoiceSummary(tactics, leaders, ed) {
    var rec = tactics.filter(function (t) { return t.isRecommended; })[0] || tactics.filter(function (t) { return leaders.score.indexOf(t.key) >= 0; })[0] || tactics[0];
    if (!rec) return 'Not available';
    var objectiveKey = ed && ed.optimize === 'units' ? 'units' : ed && ed.optimize === 'agp' ? 'agp' : 'sales';
    var fmt = objectiveKey === 'units' ? 'units' : 'money';
    return rec.label + ' is preferred because it aligns to the existing recommendation signal with Total Score ' + _fmtTotalScore(rec.score) + ' and ' + _metricText(rec, objectiveKey, fmt) + '. Reliability is ' + _formatMetricValue(rec.reliability, 'pct') + ' and guardrail score is ' + _fmtScore(rec.guardrail) + '.';
  }

  function _tradeoffSummary(tactics, leaders) {
    var out = [];
    if (leaders.sales.length) out.push('Revenue-led option: ' + _labelForLeader(tactics, leaders.sales) + ' (' + _metricText(_tacticByKey(tactics, leaders.sales[0]), 'sales', 'money') + ')');
    if (leaders.agp.length) out.push('Margin-led option: ' + _labelForLeader(tactics, leaders.agp) + ' (' + _metricText(_tacticByKey(tactics, leaders.agp[0]), 'agp', 'money') + ')');
    if (leaders.units.length) out.push('Demand-stimulation option: ' + _labelForLeader(tactics, leaders.units) + ' (' + _metricText(_tacticByKey(tactics, leaders.units[0]), 'units', 'units') + ')');
    if (leaders.score.length) out.push('Balanced option: ' + _labelForLeader(tactics, leaders.score) + ' (Total Score ' + _fmtTotalScore((_tacticByKey(tactics, leaders.score[0]) || {}).score) + ')');
    return out;
  }

  function _metricLeaders(tactics, key) {
    var valid = (tactics || []).filter(function (t) { return t[key] !== null && t[key] !== undefined && !isNaN(t[key]); });
    if (!valid.length) return [];
    var max = Math.max.apply(null, valid.map(function (t) { return t[key]; }));
    return valid.filter(function (t) { return t[key] === max; }).map(function (t) { return t.key; });
  }

  function _labelForLeader(tactics, keys) {
    return (keys || []).map(function (key) { return (_tacticByKey(tactics, key) || {}).label; }).filter(Boolean).join(' / ') || 'Not available';
  }

  function _tacticByKey(tactics, key) {
    return (tactics || []).filter(function (t) { return t.key === key; })[0] || null;
  }

  function _metricOrNull(obj, key) {
    if (!obj || obj[key] === null || obj[key] === undefined || obj[key] === '') return null;
    var n = parseFloat(obj[key]);
    return isNaN(n) ? null : n;
  }

  function _metricText(t, key, fmt) {
    if (!t || t[key] === null || t[key] === undefined || isNaN(t[key])) return '';
    var label = key === 'sales' ? 'Sales' : key === 'units' ? 'Units' : key === 'agp' ? 'AGP' : key === 'reliability' ? 'Reliability' : key === 'score' ? 'Total Score' : key;
    return label + ' ' + _formatMetricValue(t[key], fmt);
  }

  function _metricDeltaText(t, key, fmt) {
    if (!t || !t.basis || t[key] === null || t[key] === undefined || isNaN(t[key])) return '';
    var b = _comparisonTacticModel(t.basis, [t.basis], null, { optimize: t.objective });
    if (!b || b[key] === null || b[key] === undefined || isNaN(b[key])) return '';
    var delta = t[key] - b[key];
    return ', which is ' + _formatMetricDelta(delta, fmt) + ' vs ' + b.label;
  }

  function _bestAvailableMetric(t) {
    var opts = [
      { key: 'sales', label: 'Sales', value: t.sales, fmt: 'money' },
      { key: 'agp', label: 'AGP', value: t.agp, fmt: 'money' },
      { key: 'units', label: 'Units', value: t.units, fmt: 'units' },
      { key: 'score', label: 'Total Score', value: t.score, fmt: 'score' }
    ].filter(function (m) { return m.value !== null && m.value !== undefined && !isNaN(m.value); });
    return opts.sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); })[0] || { key: 'score', label: 'Total Score', value: 0, fmt: 'score' };
  }

  function _weakestAvailableMetric(t) {
    var opts = [
      { key: 'sales', label: 'Sales', value: t.sales, fmt: 'money' },
      { key: 'agp', label: 'AGP', value: t.agp, fmt: 'money' },
      { key: 'units', label: 'Units', value: t.units, fmt: 'units' }
    ].filter(function (m) { return m.value !== null && m.value !== undefined && !isNaN(m.value); });
    return opts.sort(function (a, b) { return Math.abs(a.value) - Math.abs(b.value); })[0] || { key: 'score', label: 'Total Score', value: t.score || 0, fmt: 'score' };
  }

  function _tacticAnalysis(item, c, optimize, ed) {
    c = c || {};
    var tactic = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    var deterministic = _tacticBusinessExplanation(item, c, optimize, ed);
    var generated = ed && ed.explanationText && !_isGenericTacticExplanation(ed.explanationText) ? _renderTacticExplanationText(ed.explanationText) : '';
    var loading = ed && ed.explanationLoading;
    return '<h4>Why this promotion?</h4><h3>' + _esc(tactic) + '</h3><p>System recommendation analysis</p>' +
      (loading ? '<div class="upc3-tactic-callout"><b>Analyzing recommendation</b></div>' : (generated || deterministic));
  }

  function _tacticBusinessExplanation(item, c, optimize, ed) {
    c = c || {};
    var candidates = ((ed && ed.candidates) || []).slice(0, 5);
    var objective = optimize === 'units' ? { key: 'units', label: 'Units', fmt: 'units' } :
      optimize === 'agp' ? { key: 'agp', label: 'AGP', fmt: 'money' } :
      { key: 'sales', label: 'Sales', fmt: 'money' };
    var objectiveRank = _candidateMetricRank(c, candidates, objective.key, true);
    var scoreRank = _candidateMetricRank(c, candidates, 'score', true);
    var scoreProof = _candidateMetricProof(c, candidates, 'score', 'Total Score', 'score');
    var objectiveProof = _candidateMetricProof(c, candidates, objective.key, objective.label, objective.fmt);
    var salesProof = _candidateMetricProof(c, candidates, 'sales', 'Sales', 'money');
    var agpProof = _candidateMetricProof(c, candidates, 'agp', 'AGP', 'money');
    var unitsProof = _candidateMetricProof(c, candidates, 'units', 'Units', 'units');
    var reliabilityProof = _candidateMetricProof(c, candidates, 'reliability', 'Reliability', 'pct');
    var guardrail = _hasMetric(c, 'guardrail') ? 'Guardrail ' + _fmtScore(c.guardrail) : '';
    var funding = _hasMetric(c, 'vendor_funding') ? 'vendor funding ' + _fmtMoney(c.vendor_funding) + '/unit' : '';
    var leadReason = objectiveRank === 1
      ? 'leads the selected ' + objective.label + ' objective'
      : scoreRank === 1
        ? 'has the strongest overall score'
        : 'offers a balanced trade-off for the selected objective';
    var tradeoffs = [salesProof, agpProof, unitsProof].filter(Boolean);
    var support = tradeoffs.filter(function (x) { return x.indexOf(objective.label + ' ') !== 0; }).slice(0, 2);
    var riskBits = [reliabilityProof, guardrail, funding].filter(Boolean);
    var line1 = '<b>Bottom line:</b> Recommended because it ' + _esc(leadReason) + (scoreProof ? ' with ' + _esc(scoreProof) : '') + (objectiveProof ? ' and ' + _esc(objectiveProof) : '') + '.';
    var line2 = support.length
      ? _esc(support.join(', ') + ' show the business trade-off against the visible alternatives.')
      : _esc('The available displayed metrics support this as the staged option for Week ' + (c.week || String((ed && ed.weekKey) || '').replace(/^w/i, '') || '') + '.');
    var line3 = riskBits.length
      ? _esc(riskBits.slice(0, 3).join(', ') + ' should be considered before confirming.')
      : _esc('Reliability, guardrail, or funding details are not available for this tactic.');
    return '<div class="upc3-tactic-callout">' + line1 + '</div><p>' + line2 + '</p><p>' + line3 + '</p>';
  }

  function _isGenericTacticExplanation(text) {
    text = String(text || '');
    return !/\d/.test(text) || /recommended based on displayed rank|best overall balance|higher upside|alternative for a specific kpi|best profitability outcome|lower profitability than margin-led options/i.test(text);
  }

  function _candidateMetricRank(c, candidates, key, desc) {
    if (!_hasMetric(c, key)) return null;
    var value = _num(c[key]);
    var vals = (candidates || []).filter(function (x) { return _hasMetric(x, key); }).map(function (x) { return _num(x[key]); });
    vals = vals.filter(function (v, i) { return vals.indexOf(v) === i; }).sort(function (a, b) { return desc ? b - a : a - b; });
    var idx = vals.indexOf(value);
    return idx < 0 ? null : idx + 1;
  }

  function _candidateMetricProof(c, candidates, key, label, fmt) {
    if (!_hasMetric(c, key)) return '';
    var value = _num(c[key]);
    var benchmark = _candidateBenchmark(c, candidates, key);
    var text = label + ' ' + _formatMetricValue(value, fmt);
    if (benchmark) text += ' (' + _formatMetricDelta(value - benchmark.value, fmt) + ' vs ' + benchmark.label + ')';
    return text;
  }

  function _candidateBenchmark(c, candidates, key) {
    candidates = (candidates || []).filter(function (x) { return x && x !== c && _hasMetric(x, key); });
    if (!candidates.length) return null;
    var noPromo = candidates.filter(function (x) {
      var label = _promoText(x.tactic, x.discount_type, x.discount_value, x.depth) || 'No Promotion';
      return /^no\s+promo(tion)?$/i.test(label);
    })[0];
    var b = noPromo || candidates.slice().sort(function (a, b) {
      return Math.abs(_num(a[key]) - _num(c[key])) - Math.abs(_num(b[key]) - _num(c[key]));
    })[0];
    return {
      value: _num(b[key]),
      label: noPromo ? 'No Promotion' : (_promoText(b.tactic, b.discount_type, b.discount_value, b.depth) || 'next best')
    };
  }

  function _formatMetricValue(value, fmt) {
    if (fmt === 'money') return _fmtMoney(value);
    if (fmt === 'units') return _fmtUnitsMaybe(value);
    if (fmt === 'pct') return _fmtPctValueMaybe(value);
    if (fmt === 'score') return _fmtTotalScore(value);
    return String(value);
  }

  function _formatMetricDelta(delta, fmt) {
    if (fmt === 'money') return _fmtSignedMoney(delta);
    if (fmt === 'units') return (delta >= 0 ? '+' : '') + _fmtUnitsMaybe(delta);
    if (fmt === 'pct') return (delta >= 0 ? '+' : '') + Math.round(delta) + '%';
    if (fmt === 'score') return (delta >= 0 ? '+' : '') + Math.round(delta);
    return (delta >= 0 ? '+' : '') + delta;
  }

  function _hasMetric(obj, key) {
    if (!obj || obj[key] === null || obj[key] === undefined || obj[key] === '') return false;
    return !isNaN(parseFloat(obj[key]));
  }

  function _ensureTacticExplanation(item, selected, ed) {
    if (!ed || !selected || !Object.keys(selected).length) return;
    var key = _tacticExplanationKey(item, selected, ed);
    if (ed.explanationKey === key && (ed.explanationLoading || ed.explanationText || ed.explanationError)) return;
    ed.explanationKey = key;
    ed.explanationText = '';
    ed.explanationError = '';
    ed.explanationLoading = true;
    if (ed.explanationTimer) clearTimeout(ed.explanationTimer);
    _renderTacticEditor();

    var payload = _buildTacticExplanationPayload(item, selected, ed);
    // Debounce the assistant-backed explanation so quick row changes do not fire multiple AI calls.
    ed.explanationTimer = setTimeout(function () {
      if (!_state || !_state.tacticEditor || _state.tacticEditor.explanationKey !== key) return;
      _state.tacticEditor.explanationTimer = null;
      _requestTacticExplanation(payload, key);
    }, 400);
  }

  function _requestTacticExplanation(payload, key) {
    // Trigger the assistant-backed explanation only after the staged candidate has settled briefly.
    fetch('/api/promo-explanation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (!r.ok) throw new Error('Explanation unavailable');
      return r.json();
    }).then(function (data) {
      if (!_state || !_state.tacticEditor) return;
      var current = _state.tacticEditor;
      if (current.explanationKey !== key) return;
      current.explanationLoading = false;
      current.explanationText = (data && data.explanation) || '';
      current.explanationError = current.explanationText ? '' : 'Empty explanation';
      _renderTacticEditor();
    }).catch(function (err) {
      if (!_state || !_state.tacticEditor) return;
      var current = _state.tacticEditor;
      if (current.explanationKey !== key) return;
      current.explanationLoading = false;
      current.explanationText = '';
      current.explanationError = String((err && err.message) || err || 'Explanation unavailable');
      // If AI generation fails, the panel falls back to the deterministic static explanation above.
      _renderTacticEditor();
    });
  }

  function _tacticExplanationKey(item, selected, ed) {
    return JSON.stringify({
      ncrc: item && item.ncrc_id,
      name: _detailName(item),
      week: ed && ed.weekKey,
      objective: ed && ed.optimize,
      stagedIndex: ed && ed.stagedIndex,
      selected: _candidateAiPayload(selected, ed && ed.stagedIndex),
      candidates: ((ed && ed.candidates) || []).slice(0, 5).map(_candidateAiPayload)
    });
  }

  function _buildTacticExplanationPayload(item, selected, ed) {
    var candidates = ((ed && ed.candidates) || []).slice(0, 5);
    var noPromo = candidates.filter(function (c) {
      var label = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
      return /^no\s+promo(tion)?$/i.test(label);
    })[0] || null;
    return {
      product: {
        ncrc_id: item.ncrc_id || ed.ncrcId || '',
        item_id: item.UPC_NBR || item.upc || '',
        name: _detailName(item),
        vendor: item.vendor || '',
        class_name: item.class_name || item.class_id || '',
        category: _clean((_state.catRow || {}).Category || (_state.catRow || {}).CATEGORY || ''),
        department: _state.deptName || '',
        division: _state.divisionName || ''
      },
      context: {
        week_key: ed.weekKey || '',
        week: String(ed.weekKey || '').replace(/^w/i, ''),
        market_or_price_area: selected.price_area || 'All Price Areas',
        stores: selected.stores || 'All',
        selected_objective: ed.optimize || _state.selectedPlan || 'revenue'
      },
      selected_candidate: _candidateAiPayload(selected, ed.stagedIndex),
      baseline_or_no_promotion: noPromo ? _candidateAiPayload(noPromo) : {
        tactic_label: 'No Promotion / baseline',
        units: selected.base_units,
        sales: selected.base_sales,
        agp: selected.base_agp,
        formatted: {
          units: _fmtUnitsMaybe(selected.base_units),
          sales: _fmtMoney(selected.base_sales),
          agp: _fmtMoney(selected.base_agp)
        }
      },
      visible_candidates: candidates.map(_candidateAiPayload),
      historical_promotion: (item.promo_history || []).slice(0, 6).map(function (h) {
        return {
          fiscal_year: h.fiscal_year,
          fiscal_week: h.fiscal_week,
          tactic_label: _promoText(h.promo_tactic, h.discount_type, h.discount_value, h.depth) || h.promo_tactic || '',
          units: h.actual_units,
          sales: h.actual_sales,
          agp: h.actual_agp,
          formatted: {
            units: _fmtUnitsMaybe(h.actual_units),
            sales: _fmtMoney(h.actual_sales),
            agp: _fmtMoney(h.actual_agp)
          }
        };
      })
    };
  }

  function _candidateAiPayload(c, i) {
    c = c || {};
    var tactic = _promoText(c.tactic, c.discount_type, c.discount_value, c.depth) || 'No Promotion';
    var digital = _promoText(c.digital_tactic, c.digital_discount_type, c.digital_discount_value, c.digital_depth);
    return {
      row_index: i,
      rank: c.rank,
      tactic_label: tactic,
      digital_tactic_label: digital || '',
      plan_key: c.plan_key || '',
      week: c.week,
      week_start: c.week_start,
      week_end: c.week_end,
      price_area: c.price_area,
      reg_price: c.reg_price,
      promo_price: c.promo_price,
      units: c.units,
      sales: c.sales,
      agp: c.agp,
      cost_ladder: c.cost_ladder || c.markdown || '',
      vendor_funding: c.vendor_funding,
      reliability: c.reliability,
      guardrail_score: c.guardrail,
      total_score: c.score,
      base_units: c.base_units,
      base_sales: c.base_sales,
      base_agp: c.base_agp,
      ly_units: c.ly_units,
      ly_sales: c.ly_sales,
      ly_agp: c.ly_agp,
      formatted: {
        units: _fmtUnitsMaybe(c.units),
        sales: _fmtMoney(c.sales),
        agp: _fmtMoney(c.agp),
        vendor_funding: c.vendor_funding === null || c.vendor_funding === undefined || c.vendor_funding === '' ? 'not available' : _fmtMoney(c.vendor_funding) + ' / unit',
        reliability: _fmtPctValueMaybe(c.reliability),
        guardrail_score: _fmtScore(c.guardrail),
        total_score: _fmtTotalScore(c.score),
        unit_lift_vs_base: _signed(_liftPct(c.units, c.base_units), 0) + '%',
        sales_lift_vs_base: _signed(_liftPct(c.sales, c.base_sales), 0) + '%',
        agp_delta_vs_base: _fmtSignedMoney(_num(c.agp) - _num(c.base_agp))
      }
    };
  }

  function _renderTacticExplanationText(text) {
    var parts = String(text || '').split(/\n{2,}|\r?\n/).map(function (p) { return p.trim(); }).filter(Boolean);
    return parts.map(function (p, i) {
      var html = _esc(p).replace(/^Bottom line:/i, '<b>Bottom line:</b>');
      return i === 0 ? '<div class="upc3-tactic-callout">' + html + '</div>' : '<p>' + html + '</p>';
    }).join('');
  }

  function setTacticOptimize(kind) {
    if (!_state || !_state.tacticEditor) return;
    if (_state.tacticEditor.explanationTimer) clearTimeout(_state.tacticEditor.explanationTimer);
    _state.tacticEditor.optimize = ['units', 'revenue', 'agp'].indexOf(kind) >= 0 ? kind : 'revenue';
    _state.tacticEditor.stagedIndex = 0;
    _state.tacticEditor.compareSelectedKeys = [];
    _state.tacticEditor.compareNotice = '';
    _state.tacticEditor.comparisonOpen = false;
    _state.tacticEditor.comparisonError = '';
    _state.tacticEditor.explanationText = '';
    _state.tacticEditor.explanationError = '';
    _state.tacticEditor.explanationTimer = null;
    _removeTacticComparisonModal();
    _renderTacticEditor();
  }

  function stageTacticCandidate(index) {
    if (!_state || !_state.tacticEditor) return;
    if (_state.tacticEditor.explanationTimer) clearTimeout(_state.tacticEditor.explanationTimer);
    _state.tacticEditor.stagedIndex = Math.max(0, parseInt(index, 10) || 0);
    _state.tacticEditor.explanationText = '';
    _state.tacticEditor.explanationError = '';
    _state.tacticEditor.explanationTimer = null;
    _renderTacticEditor();
  }

  function confirmTacticSelection() {
    if (!_state || !_state.tacticEditor) return;
    var ed = _state.tacticEditor;
    var item = (_state.ncrcRows || []).filter(function (r) { return String(r.ncrc_id || '') === String(ed.ncrcId || ''); })[0];
    var c = (ed.candidates || [])[ed.stagedIndex];
    if (!item || !c) return;
    var week = String(c.week || ed.weekKey || '').replace(/^w/, '') || '1';
    var weekKey = 'w' + week;
    var planKey = ed.optimize || c.plan_key || _state.selectedPlan || 'revenue';
    var entry = _candidateToEntry(c, week, planKey);
    var oldMetric = (item.weeks && item.weeks[weekKey] && item.weeks[weekKey].plans && item.weeks[weekKey].plans[planKey]) ||
      (item.plan_metrics && item.plan_metrics[planKey]) || {};
    var newMetric = _candidateToMetric(c);
    item.tactic_overrides = item.tactic_overrides || {};
    item.tactic_overrides[weekKey] = item.tactic_overrides[weekKey] || {};
    item.tactic_overrides[weekKey][planKey] = entry;
    item.promo_entries = (item.promo_entries || []).filter(function (e) {
      return !(String(e.week || '') === week && String(e.plan_key || '') === planKey);
    });
    item.promo_entries.unshift(entry);
    item.weeks = item.weeks || {};
    item.weeks[weekKey] = item.weeks[weekKey] || { week: week, plans: {} };
    item.weeks[weekKey].plans = item.weeks[weekKey].plans || {};
    item.weeks[weekKey].plans[planKey] = newMetric;
    item.plan_metrics = item.plan_metrics || {};
    item.plan_metrics[planKey] = Object.assign({}, item.plan_metrics[planKey] || {}, newMetric);
    _applyPlanMetricDelta(weekKey, planKey, oldMetric, newMetric);
    _state.selectedPlan = planKey;
    closeTacticEditor();
    _renderPromotionPlan();
  }

  function _applyPlanMetricDelta(weekKey, planKey, oldMetric, newMetric) {
    ['sales', 'units', 'agp', 'base_sales', 'base_units', 'base_agp', 'ly_sales', 'ly_units', 'ly_agp', 'allowance', 'markdown'].forEach(function (field) {
      var delta = _num((newMetric || {})[field]) - _num((oldMetric || {})[field]);
      if (!delta) return;
      var week = ((_state && _state.weeks) || []).filter(function (w) { return String(w.key || '') === String(weekKey || ''); })[0];
      if (week && week.plans && week.plans[planKey]) week.plans[planKey][field] = _num(week.plans[planKey][field]) + delta;
      var plan = ((_state && _state.plans) || []).filter(function (p) { return String(p.key || '') === String(planKey || ''); })[0];
      if (plan) plan[field] = _num(plan[field]) + delta;
    });
    function finalize(metric) {
      if (!metric) return;
      metric.aiv = _num(metric.units) ? _num(metric.sales) / Math.max(_num(metric.units), 1) : 0;
      metric.margin = _num(metric.sales) ? _num(metric.agp) / Math.max(_num(metric.sales), 1) * 100 : 0;
      metric.hh = _num(metric.units) * .46;
    }
    var week = ((_state && _state.weeks) || []).filter(function (w) { return String(w.key || '') === String(weekKey || ''); })[0];
    if (week && week.plans && week.plans[planKey]) finalize(week.plans[planKey]);
    var plan = ((_state && _state.plans) || []).filter(function (p) { return String(p.key || '') === String(planKey || ''); })[0];
    finalize(plan);
  }

  function _candidateToMetric(c) {
    c = c || {};
    var sales = _num(c.sales), units = _num(c.units), agp = _num(c.agp);
    return {
      sales: sales,
      units: units,
      agp: agp,
      aiv: units ? sales / units : 0,
      margin: sales ? agp / sales * 100 : 0,
      hh: units * .46,
      base_sales: _num(c.base_sales),
      base_units: _num(c.base_units),
      base_agp: _num(c.base_agp),
      ly_sales: _num(c.ly_sales),
      ly_units: _num(c.ly_units),
      ly_agp: _num(c.ly_agp),
      allowance: _num(c.vendor_funding),
      markdown: _num(c.markdown)
    };
  }

  function _candidateToEntry(c, week, planKey) {
    c = c || {};
    return {
      year: c.year,
      week: week,
      week_start: c.week_start,
      week_end: c.week_end,
      price_area: c.price_area || 'All',
      stores: c.stores || 'All',
      reg_price: _num(c.reg_price),
      promo_price: _num(c.promo_price),
      tactic: c.tactic,
      discount_type: c.discount_type,
      discount_value: c.discount_value,
      depth: c.depth,
      digital_tactic: c.digital_tactic,
      digital_discount_type: c.digital_discount_type,
      digital_discount_value: c.digital_discount_value,
      digital_depth: c.digital_depth,
      ly_tactic: c.ly_tactic,
      ly_digital_tactic: c.ly_digital_tactic,
      plan_key: planKey,
      metric_plan: c.metric_plan,
      rank: c.rank,
      vendor_funding: c.vendor_funding,
      reliability: c.reliability,
      guardrail: c.guardrail,
      circ_ad: c.circ_ad,
      display: c.display,
      circ_ad_bool: c.circ_ad_bool,
      display_bool: c.display_bool,
      score: c.score
    };
  }

  function _fmtScore(value) {
    var n = _num(value);
    if (Math.abs(n) <= 1 && n !== 0) n = n * 100;
    return (isNaN(n) ? 0 : Math.round(n)).toString();
  }

  function _fmtTotalScore(value) {
    var n = _num(value);
    if (Math.abs(n) <= 1 && n !== 0) n = n * 100;
    return Math.abs(isNaN(n) ? 0 : Math.round(n)).toString();
  }

  function closeTacticEditor() {
    if (_state && _state.tacticEditor && _state.tacticEditor.explanationTimer) {
      clearTimeout(_state.tacticEditor.explanationTimer);
    }
    _removeTacticComparisonModal();
    var el = document.getElementById('upc3TacticModal');
    if (el) el.remove();
    if (_state) _state.tacticEditor = null;
  }

  function _findCategoryCell(grid, row) {
    var name = String(row.Category || row.CATEGORY || '').trim();
    var id = String(row.CATEGORY_ID || '').trim();
    var cells = Array.prototype.slice.call(grid.querySelectorAll('.hm-cell'));
    return cells.find(function (c) {
      var cid = (c.querySelector('.hm-id') || {}).textContent || '';
      var cname = c.getAttribute('data-name') || '';
      return cid.trim() === id || cname === name;
    });
  }

  function _findCategoryTenCell(grid) {
    var cells = Array.prototype.slice.call(grid.querySelectorAll('.hm-cell'));
    return cells.find(function (c) {
      var id = ((c.querySelector('.hm-id') || {}).textContent || '').trim();
      var name = ((c.querySelector('.hm-name') || {}).textContent || c.getAttribute('data-name') || '').trim();
      return id === '10' || /^0*10$/.test(id) || /\b(cat|category)\s*10\b/i.test(name);
    });
  }

  function _perfRow(label, sales, units, agp, hh, allowance, sub, cls) {
    return '<tr class="' + (cls || '') + '"><td>' + _esc(label) + '</td><td>' + _fmtMoney(sales) + (sub ? '<div class="upc3-muted">(16.8%)</div>' : '') + '</td><td>' + _fmtUnits(units) + (sub ? '<div class="upc3-muted">(26.8%)</div>' : '') + '</td><td>' + _fmtMoney(agp) + (sub ? '<div class="upc3-muted">(-65.0%)</div>' : '') + '</td><td>' + _fmtUnits(hh) + (sub ? '<div class="upc3-muted">(56.6%)</div>' : '') + '</td><td>' + (allowance === null ? '&mdash;' : _fmtMoney(allowance)) + (sub ? '<div class="upc3-muted">(100.0%)</div>' : '') + '</td></tr>';
  }

  function _deltaRow(opt, base) {
    return '<tr class="delta"><td>Delta with LY</td>' + _deltaCell(opt.sales, base.sales, 'money') + _deltaCell(opt.units, base.units, 'units') + _deltaCell(opt.agp, base.agp, 'money') + _deltaCell(opt.hh, base.hh, 'units') + _deltaCell(opt.allowance, base.allowance, 'money') + '</tr>';
  }

  function _deltaCell(v, b, type) {
    var d = v - b;
    var pct = b ? d / Math.abs(b) * 100 : 0;
    return '<td><span class="' + (d >= 0 ? 'pos' : 'neg') + '">' + (d >= 0 ? '+' : '') + (type === 'money' ? _fmtMoney(d).replace('$-', '-$') : _fmtUnits(d)) + '</span><div class="upc3-muted">' + (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%</div></td>';
  }

  function _chart(title, kind, selected) {
    return '<div class="upc3-chart-card ' + (selected ? 'selected' : '') + '"><div class="upc3-chart-title">' + _esc(title) + '</div><button class="upc3-expand-btn" onclick="Upc3Promo.openImpactModal(\'' + kind + '\')">↗</button>' + (selected ? '<div class="upc3-selected-pill">Selected</div>' : '') + '<svg id="upc3-chart-' + kind + '" width="100%" height="100%"></svg></div>';
  }

  function _kpiIcon(icon, label, value, cls) {
    var path = {
      box: '<path d="M4 7l8-4 8 4-8 4-8-4z"/><path d="M4 7v10l8 4 8-4V7"/><path d="M12 11v10"/>',
      layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>',
      users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
      wallet: '<path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h13v5"/><path d="M16 12h5v5h-5a2 2 0 0 1 0-4z"/>',
      dollar: '<path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6"/>'
    }[icon];
    return '<div class="upc3-kpi ' + (cls || '') + '"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.8">' + path + '</svg><div><small>' + _esc(label) + '</small><strong>' + _esc(value) + '</strong></div></div>';
  }

  function _filteredNcrcRows() {
    if (!_state || !_state.ncrcRows) return [];
    var q = String(_state.search || '').trim().toLowerCase();
    return _state.ncrcRows.filter(function (r) {
      if (_state.selectedVendor && !_vendorMatches(r, _state.selectedVendor)) return false;
      if (_state.selectedBin && String(r.velocity_bin || '') !== String(_state.selectedBin)) return false;
      if (_state.selectedClass && String(r.class_id || '') !== String(_state.selectedClass)) return false;
      if (_state.selectedCig && String(r.cig || '') !== String(_state.selectedCig)) return false;
      if (q) {
        var hay = [r.ncrc_id, r.ncrc_name, r.vendor, r.cig, r.cic, r.class_name].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).map(_effectiveNcrcRow);
  }

  function _effectiveNcrcRow(r) {
    if (!_state || !_state.selectedVendor || !r || !r.vendor_metrics) return r;
    var key = Object.keys(r.vendor_metrics).filter(function (name) {
      return _sameVendor(name, _state.selectedVendor);
    })[0];
    if (!key) return r;
    var vm = r.vendor_metrics[key] || {};
    var copy = {};
    Object.keys(r).forEach(function (k) { copy[k] = r[k]; });
    ['sales', 'units', 'agp', 'allowance', 'aiv', 'margin', 'hh'].forEach(function (k) {
      if (vm[k] !== undefined && vm[k] !== null) copy[k] = vm[k];
    });
    copy.hh = _num(copy.hh) || _num(copy.units) * .46;
    copy.vendor = key;
    return copy;
  }

  function _ncrcCount() {
    return _num((_state.summary || {}).ncrc_count) || (_state.ncrcRows || []).length || (_state.upcRows || []).length || 0;
  }

  function _metricTotal(field) {
    var rows = _filteredNcrcRows();
    if (!rows.length && _hasActiveFilter()) return 0;
    if (!rows.length && _state && _state.summary && Object.prototype.hasOwnProperty.call(_state.summary, field)) return _num(_state.summary[field]);
    if (!rows.length) return null;
    return rows.reduce(function (sum, r) {
      var metric = _planMetricForItem(r, _state.selectedPlan || 'revenue');
      return sum + _num(metric[field] !== undefined ? metric[field] : r[field]);
    }, 0);
  }

  function _metricOrFallback(field, fallback) {
    var value = _metricTotal(field);
    return value === null ? _num(fallback) : value;
  }

  function _metricSnapshot() {
    var rows = _filteredNcrcRows();
    var metrics = rows.map(function (r) { return _planMetricForItem(r, _state.selectedPlan || 'revenue'); });
    var sales = _sum(metrics, 'sales');
    var units = _sum(metrics, 'units');
    var agp = _sum(metrics, 'agp');
    var hh = _sum(metrics, 'hh');
    return {
      sales: sales,
      units: units,
      agp: agp,
      hh: hh,
      aiv: units ? sales / units : _avg(metrics, 'aiv'),
      margin: sales ? agp / sales * 100 : _avg(metrics, 'margin'),
      allowance: _sum(metrics, 'allowance')
    };
  }

  function _filterCount(key) {
    return ((_state.filters || {})[key] || []).length;
  }

  function _binCount(bin) {
    var rows = (_state && _state.ncrcRows) || [];
    return rows.filter(function (r) {
      if (_state.selectedVendor && !_vendorMatches(r, _state.selectedVendor)) return false;
      if (_state.selectedClass && String(r.class_id || '') !== String(_state.selectedClass)) return false;
      if (_state.selectedCig && String(r.cig || '') !== String(_state.selectedCig)) return false;
      return _num(r.velocity_bin) === bin;
    }).length;
  }

  function _binRows(bin) {
    if (!_state) return [];
    var q = String(_state.search || '').trim().toLowerCase();
    return ((_state.ncrcRows || []).filter(function (r) {
      if (_state.selectedVendor && !_vendorMatches(r, _state.selectedVendor)) return false;
      if (_state.selectedClass && String(r.class_id || '') !== String(_state.selectedClass)) return false;
      if (_state.selectedCig && String(r.cig || '') !== String(_state.selectedCig)) return false;
      if (_num(r.velocity_bin) !== _num(bin)) return false;
      if (q) {
        var hay = [r.ncrc_id, r.ncrc_name, r.vendor, r.cig, r.cic, r.class_name].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).map(_effectiveNcrcRow)).sort(function (a, b) {
      return _num(b.sales) - _num(a.sales);
    });
  }

  function _hasActiveFilter() {
    return !!(_state && (_state.selectedVendor || _state.selectedBin || _state.search || _state.selectedClass || _state.selectedCig));
  }

  function _normalizeNcrcRows() {
    if (!_state) return;
    (_state.ncrcRows || []).forEach(function (r) {
      r.sales = _num(r.sales || r.SALES_P2);
      r.units = _num(r.units || r.UNITS_P2);
      r.agp = _num(r.agp || r.AGP_DOLLAR_P2 || r.AGP_AMT_P2);
      r.aiv = _num(r.aiv || r.AIV_P2) || (r.units ? r.sales / r.units : 0);
      r.margin = _num(r.margin || r.AGP_RATE_P2 || r.AGP_PCT_P2) || (r.sales ? r.agp / r.sales * 100 : 0);
      r.hh = _num(r.hh || r.HH_P2 || r.households) || r.units * .46;
    });
    if (!_state.summary) _state.summary = {};
    if (!Object.prototype.hasOwnProperty.call(_state.summary, 'hh')) {
      _state.summary.hh = _sum(_state.ncrcRows, 'hh');
    }
  }

  function _vendorKey(v) {
    return String(v || '').toLowerCase().replace(/^vendor\s*/i, '').replace(/[^a-z0-9]+/g, '').trim();
  }

  function _sameVendor(a, b) {
    var ka = _vendorKey(a), kb = _vendorKey(b);
    return !!ka && !!kb && (ka === kb || ka.indexOf(kb) >= 0 || kb.indexOf(ka) >= 0);
  }

  function _vendorMatches(row, selected) {
    if (!selected) return true;
    if (_sameVendor(row.vendor, selected)) return true;
    return (row.vendors || []).some(function (v) { return _sameVendor(v, selected); });
  }

  function _uniqueClasses() {
    var seen = {};
    return ((_state.ncrcRows || []).map(function (r) {
      return { id: String(r.class_id || '').trim(), name: String(r.class_name || r.class_id || '').trim() };
    }).filter(function (c) {
      if (!c.id || seen[c.id]) return false;
      seen[c.id] = true;
      return true;
    })).slice(0, 60);
  }

  function _placeBinPopover(pop, target) {
    if (!pop || !target) return;
    var rect = target.getBoundingClientRect();
    var width = Math.min(396, window.innerWidth - 24);
    var left = Math.min(window.innerWidth - width - 12, Math.max(12, rect.left - 26));
    var top = Math.min(window.innerHeight - 160, rect.bottom + 10);
    pop.style.width = width + 'px';
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function _bin(label, count, color, bin) { return '<button class="upc3-bin ' + (_state.selectedBin === String(bin) ? 'active' : '') + '" onclick="Upc3Promo.setBin(' + bin + ')" onmouseenter="Upc3Promo.showBinPopover(event,' + bin + ')" onfocus="Upc3Promo.showBinPopover(event,' + bin + ')" onmouseleave="Upc3Promo.hideBinPopoverSoon()" onblur="Upc3Promo.hideBinPopoverSoon()"><i style="background:' + color + '"></i>' + label + '<strong style="color:#94a3b8">' + count + '</strong></button>'; }
  function _status(label, count, pct, color) { return '<div class="upc3-status-row"><span><i style="background:' + color + '"></i>' + label + '</span><strong>' + count + ' <span style="color:#94a3b8">(' + pct + ')</span></strong></div>'; }
  function _shortVendor(name) { return String(name || 'Vendor').replace(/^vendor\s*/i, '').trim().slice(0, 18); }
  function _impactTitle(kind) {
    return kind === 'revenue' ? 'Opt. Sales' : kind === 'agp' ? 'Opt. AGP' : 'Opt. Units';
  }

  function _entryForPlanRow(item, row) {
    var entries = (item && item.promo_entries) || [];
    var key = (_state && _state.selectedPlan) || 'revenue';
    if (item && row && row.key && item.tactic_overrides && item.tactic_overrides[String(row.key)] && item.tactic_overrides[String(row.key)][key]) {
      return item.tactic_overrides[String(row.key)][key];
    }
    if (!entries.length) return {};
    if (row && row.key && /^w/.test(String(row.key))) {
      var week = String(row.key).replace(/^w/, '');
      return entries.filter(function (e) { return String(e.week || '') === week && (!e.plan_key || String(e.plan_key) === key); })[0] ||
        entries.filter(function (e) { return String(e.week || '') === week; })[0] || entries[0] || {};
    }
    return entries[0] || {};
  }

  function _promoText(tactic, discountType, discountValue, depth) {
    var t = String(tactic || '').trim();
    var type = String(discountType || '').trim();
    var value = String(discountValue || '').trim();
    var d = String(depth || '').trim();
    if (!t || /^not_promoted$/i.test(t)) return '';
    if (value && value !== '0' && value !== '0.00%') {
      if (/percent/i.test(type) && value.indexOf('%') === -1) return value + '% Off';
      if (/amount|dollar/i.test(type) && value.charAt(0) !== '$') return '$' + value + ' Off';
      return value + (type ? ' ' + type.replace(/_/g, ' ') : '');
    }
    if (d && d !== '0' && d !== '0.00%') return d + ' Off';
    return t.replace(/_/g, ' ');
  }

  function _promoPriceText(entry, fallback) {
    entry = entry || {};
    var value = String(entry.digital_discount_value || '').trim();
    var type = String(entry.digital_discount_type || '').trim();
    if (value && value !== '0' && /amount|dollar/i.test(type) && value.charAt(0) !== '$') return '$' + value;
    if (value && value !== '0') return value;
    return fallback || '';
  }

  function _yesNo(value, yes, no) {
    var s = String(value || '').trim().toLowerCase();
    var on = value === true || s === '1' || s === 'true' || s === 'y' || s === 'yes';
    return on ? (yes || 'Yes') : (no || '-');
  }

  function _confidencePct(entry) {
    var v = _num((entry || {}).must_buy);
    if (!v) v = _num((entry || {}).score);
    if (Math.abs(v) <= 1) v = Math.abs(v) * 100;
    return Math.max(0, Math.min(99, Math.round(Math.abs(v)) || 0));
  }

  function _fmtPctValue(v) {
    var n = _num(v);
    if (Math.abs(n) <= 1) n = n * 100;
    return (isNaN(n) ? 0 : n).toFixed(0) + '%';
  }

  function _fmtPctValueMaybe(v) {
    if (v === null || v === undefined || v === '') return '&mdash;';
    return _fmtPctValue(v);
  }

  function _liftPct(v, base) {
    v = _num(v);
    base = _num(base);
    return base ? (v - base) / Math.abs(base) * 100 : 0;
  }

  function _signed(v, digits) {
    v = _num(v);
    return (v >= 0 ? '+' : '') + v.toFixed(digits == null ? 1 : digits);
  }

  function _fmtSignedMoney(v) {
    v = _num(v);
    return (v >= 0 ? '+' : '-') + _fmtMoney(Math.abs(v));
  }

  function _costLadderLink(upc) {
    return '<button type="button" class="upc3-icon-link cost" title="Open cost ladder" onclick="event.stopPropagation();Upc3Promo.openNcrcDetail(decodeURIComponent(\'' + _urlArg(upc) + '\'))"><span class="cost-glyph">$</span></button>';
  }

  function _promoMixSummary(item, upc) {
    var comp = _num(item.complements || item.complement_count || item.COMPLEMENT_COUNT);
    var sub = _num(item.substitutes || item.substitute_count || item.SUBSTITUTE_COUNT);
    if (!comp && !sub) {
      return '<button type="button" class="upc3-icon-link mix-flags empty" title="Open promo mix" onclick="event.stopPropagation();Upc3Promo.openNcrcPromoMix(decodeURIComponent(\'' + _urlArg(upc) + '\'))">-</button>';
    }
    return '<button type="button" class="upc3-icon-link mix-flags" title="' + comp + ' complements and ' + sub + ' substitutes" onclick="event.stopPropagation();Upc3Promo.openNcrcPromoMix(decodeURIComponent(\'' + _urlArg(upc) + '\'))"><span class="bad">-' + sub + '</span><span class="good">+' + comp + '</span></button>';
  }

  function _num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
  function _numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = parseFloat(v);
    return isNaN(n) ? null : n;
  }
  function _firstNumber() {
    for (var i = 0; i < arguments.length; i++) {
      var n = _numOrNull(arguments[i]);
      if (n !== null) return n;
    }
    return null;
  }

  function _fmtUnitMoney(v) {
    var n = _numOrNull(v);
    if (n === null) return '&mdash;';
    var sign = n < 0 ? '-' : '';
    return sign + '$' + Math.abs(n).toFixed(2);
  }

  function _fmtAllowanceMoney(v) {
    var n = _numOrNull(v);
    if (n === null) return '&mdash;';
    if (n === 0) return '$0.00';
    return (n > 0 ? '- ' : '+ ') + '$' + Math.abs(n).toFixed(2);
  }

  function _fmtMoney(v) {
    if (v === null || v === undefined || isNaN(parseFloat(v))) return '&mdash;';
    var n = parseFloat(v), a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(1) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
    return sign + '$' + a.toFixed(0);
  }

  function _fmtUnits(v) {
    if (v === null || v === undefined || isNaN(parseFloat(v))) return '&mdash;';
    var n = parseFloat(v), a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e6) return sign + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + (a / 1e3).toFixed(1) + 'K';
    return sign + Math.round(a);
  }

  function _fmtUnitsMaybe(v) {
    if (v === null || v === undefined || v === '') return '&mdash;';
    return _fmtUnits(v);
  }

  function _pctOf(v, base) { return base ? (v / Math.abs(base) * 100).toFixed(1) + '%' : '0%'; }
  function _clean(s) { return String(s || '').replace(/^\d+\s*[-–—]\s*/, '').trim(); }
  function _esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function _escAttr(s) { return _esc(s).replace(/'/g, '&#39;'); }
  function _urlArg(s) { return encodeURIComponent(String(s || '')); }

  return {
    mountDepartmentBadge: mountDepartmentBadge,
    open: open,
    close: close,
    showPromotionPlan: showPromotionPlan,
    showStrategy: showStrategy,
    showPlanFromDetail: showPlanFromDetail,
    openNcrcDetail: openNcrcDetail,
    openNcrcPromoMix: openNcrcPromoMix,
    showNcrcPromoMix: showNcrcPromoMix,
    showNcrcOverview: showNcrcOverview,
    selectPromoEntryWeek: selectPromoEntryWeek,
    setPromoMixView: setPromoMixView,
    zoomPromoNetwork: zoomPromoNetwork,
    resetPromoNetwork: resetPromoNetwork,
    setPlanMode: setPlanMode,
    setPlanKind: setPlanKind,
    setVendor: setVendor,
    setBin: setBin,
    showBinPopover: showBinPopover,
    hideBinPopover: hideBinPopover,
    hideBinPopoverSoon: hideBinPopoverSoon,
    getAssistantContext: getAssistantContext,
    setSearch: setSearch,
    setClass: setClass,
    setCig: setCig,
    clearFilters: clearFilters,
    togglePlanRow: togglePlanRow,
    openImpactModal: openImpactModal,
    closeImpactModal: closeImpactModal,
    openTacticEditor: openTacticEditor,
    closeTacticEditor: closeTacticEditor,
    setTacticOptimize: setTacticOptimize,
    stageTacticCandidate: stageTacticCandidate,
    toggleTacticCompare: toggleTacticCompare,
    openTacticComparison: openTacticComparison,
    closeTacticComparison: closeTacticComparison,
    retryTacticComparison: retryTacticComparison,
    confirmTacticSelection: confirmTacticSelection
  };
})();

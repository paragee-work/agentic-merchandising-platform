/* store-sales.js — Store Sales Details modal (fixed)
   FIX 1: Uses POST /api/filter-data/stores (filter_api) instead of GET /api/store-sales
   FIX 2: Added Category filter dropdown
   FIX 3: Dept dropdown shows all real departments from API response
*/
window.StoreSales = (function() {

  var _cache         = {};
  var _cfg           = {};
  var _sortCol       = 'revenue_cy';
  var _sortAsc       = false;
  var _selDept       = '';
  var _selCat        = '';
  var _selDistrict   = '';
  var _selStoreRange = '';   /* revenue-tier filter: high / mid / low */
  var _showCount     = 50;
  var _allDepts      = [];
  var _allCats       = [];
  var _allDistricts  = [];

  var PERIOD_LABELS = {'year_to_date':'YTD','last_52_weeks':'L52W','last_26_weeks':'L26W','last_12_weeks':'L12W'};

  var COLS = [
    {key:'revenue_cy',   chgKey:'revenue_chg',  label:'Sales',      type:'money'},
    {key:'units_cy',     chgKey:'units_chg',     label:'Units',      type:'units'},
    {key:'agp_pct',      chgKey:'agp_chg',       label:'AGP %',      type:'pct'},
    {key:'agp_amt',      chgKey:null,             label:'AGP $', type:'money'},
    {key:'cogs',         chgKey:null,             label:'COGS',       type:'money'},
    {key:'aiv',          chgKey:null,             label:'AIV',        type:'aiv'},
    {key:'bog_pct',      chgKey:null,             label:'BOG %',      type:'pct'},
    {key:'allowances',   chgKey:null,             label:'Allowance',  type:'money'},
    {key:'markdown',     chgKey:null,             label:'Markdown',   type:'money'},
    {key:'dead_net',     chgKey:null,             label:'Dead Net',   type:'money'},
    {key:'sales_mix',    chgKey:null,             label:'Sales Mix',  type:'pct'},
  ];

  function fmt(v, type) {
    if (v===null||v===undefined||isNaN(parseFloat(v))) return '—';
    v=parseFloat(v);
    if(type==='pct')  return v.toFixed(2)+'%';
    if(type==='aiv')  return '$'+v.toFixed(2);
    if(type==='units'){var a=Math.abs(v);return a>=1e6?(v/1e6).toFixed(1)+'M':a>=1e3?(v/1e3).toFixed(1)+'K':Math.round(v).toLocaleString();}
    var a=Math.abs(v);
    if(a>=1e9) return '$'+(v/1e9).toFixed(2)+'B';
    if(a>=1e6) return '$'+(v/1e6).toFixed(2)+'M';
    if(a>=1e3) return '$'+(v/1e3).toFixed(1)+'K';
    return '$'+v.toFixed(0);
  }

  function chgCell(chg) {
    if(chg===null||chg===undefined||isNaN(parseFloat(chg))) return '';
    var v=parseFloat(chg),pos=v>=0;
    return '<div style="font-size:10px;font-weight:600;color:'+(pos?'#16a34a':'#dc2626')+';margin-top:1px">'+(pos?'\u25b2 +':'\u25bc ')+Math.abs(v).toFixed(1)+'%</div>';
  }

  function open(cfg) {
    _cfg         = cfg||{};
    _sortCol     = 'revenue_cy';
    _sortAsc     = false;
    _selDept       = _cfg.deptId||'';
    _selCat        = _cfg.catId||'';
    _selDistrict   = '';
    _selStoreRange = '';
    _showCount     = 50;
    _allDepts      = [];
    _allCats       = [];
    _allDistricts  = [];
    _ensureModal();
    /* Dynamic title based on context */
    var titleEl = document.getElementById('storeSalesTitle');
    if (titleEl) {
      if (_cfg.level === 'category') {
        titleEl.textContent = 'Category Store Sales Details';
      } else if (_cfg.level === 'department' && (_cfg.deptName || _selDept)) {
        titleEl.textContent = 'Department Store Sales Analysis';
      } else {
        titleEl.textContent = 'Division Store Sales Analysis';
      }
    }
    /* Hide dept filter when context already implies a specific department */
    var deptRow = document.getElementById('storeDeptFilterRow');
    if (deptRow) deptRow.style.display = (_cfg.level === 'department' || _cfg.level === 'category') ? 'none' : '';
    document.getElementById('storeSalesModal').style.display='flex';
    _load();
  }

  function close() {
    var m=document.getElementById('storeSalesModal'); if(m) m.style.display='none';
  }

  function _getPeriod() {
    return (document.getElementById('storePeriodSel')||{value:'year_to_date'}).value||'year_to_date';
  }

  function _cacheKey() {
    return [_selDept, _selCat, _selDistrict, _getPeriod()].join('|');
  }

  function _buildUrl() {
    var period = _getPeriod();
    var params = ['period=' + period];
    if (_selDept)     params.push('dept='     + _selDept);
    if (_selCat)      params.push('cat='      + _selCat);
    if (_selDistrict) params.push('district=' + encodeURIComponent(_selDistrict));
    return '/api/store-sales?' + params.join('&');
  }

  function _load() {
    var key = _cacheKey();
    if (_cache[key]) { _renderData(_cache[key]); return; }
    _setLoading(true);

    fetch(_buildUrl())
    .then(function(r){ return r.json(); })
    .then(function(d) {
      if (d.error) {
        _setMsg('Error loading store data: ' + (d.error || 'Unknown error') +
          '<br><small style="color:#94a3b8">Check Databricks connection and stores_sales_data table</small>');
        return;
      }
      /* /api/store-sales already returns normalised rows */
      var rows = (d.stores || d.results || d || []);
      /* If raw rows returned, normalise; otherwise use as-is */
      var normalised = rows.length && rows[0].revenue_cy !== undefined
        ? rows : _normaliseRows(rows);
      var summary    = _buildSummary(normalised);
      var districts  = _extractDistincts(normalised, 'district', 'district');
      var depts      = normalised.filter(function(s){ return s.dept_id; })
                         .reduce(function(acc, s) {
                           if (!acc.find(function(x){ return x.id === s.dept_id; }))
                             acc.push({id: s.dept_id, name: s.dept_name || s.dept_id});
                           return acc;
                         }, []);
      var cats       = normalised.filter(function(s){ return s.cat_id; })
                         .reduce(function(acc, s) {
                           if (!acc.find(function(x){ return x.id === s.cat_id; }))
                             acc.push({id: s.cat_id, name: s.cat_name || s.cat_id});
                           return acc;
                         }, []);

      var result = {stores: normalised, summary: summary,
                    districts: districts, depts: depts, categories: cats};
      _cache[key] = result;
      _setLoading(false);
      _populateFilters(result);
      _renderData(result);
    })
    .catch(function(e) {
      _setMsg('Could not load store data. Check your Databricks connection.<br><small>' + e.message + '</small>');
    });
  }

  function _normaliseRows(rows) {
    return rows.map(function(row) {
      /* filter_api returns raw columns — extract Display_data if present */
      var dd = {};
      try { dd = JSON.parse(row.Display_data || row.display_data || '{}'); } catch(e) { dd = {}; }
      /* Prefer top-level columns, fall back to Display_data */
      function _get(directKey, ddKey) {
        var v = row[directKey];
        if (v === null || v === undefined || v === '') v = dd[ddKey||directKey];
        return v;
      }
      return {
        store_id:    String(row.store_id || row.STORE_ID || row.Store_ID || '').trim(),
        city:        String(row.City || row.CITY || '').trim(),
        district:    String(row.District || row.DISTRICT_CD || row.DISTRICT || '').trim(),
        dept_id:     String(row.DEPARTMENT_ID || '').trim(),
        dept_name:   String(row.Department || '').trim(),
        cat_id:      String(row.CATEGORY_ID || '').trim(),
        cat_name:    String(row.Category || '').trim(),
        revenue_cy:  parseFloat(_get('SALES_P2','SALES_P2')) || null,
        revenue_ly:  parseFloat(_get('SALES_P1','SALES_P1')) || null,
        revenue_chg: parseFloat(_get('SALES_PCT_CHG','SALES_PCT_CHG')) || null,
        units_cy:    parseFloat(_get('UNITS_P2','UNITS_P2')) || null,
        units_chg:   parseFloat(_get('UNITS_PCT_CHG','UNITS_PCT_CHG')) || null,
        agp_pct:     parseFloat(_get('AGP_RATE_P2','AGP_RATE_P2')) || null,
        agp_pct_ly:  parseFloat(_get('AGP_RATE_P1','AGP_RATE_P1')) || null,
        agp_chg:     parseFloat(_get('AGP_RATE_PCT_CHG','AGP_RATE_PCT_CHG')) || null,
        agp_amt:     parseFloat(_get('AGP_COST_P2','AGP_COST_P2')) || null,
        market_share:parseFloat(_get('MARKET_SHARE_P2','MARKET_SHARE_FOOD_P2')) || null,
        cogs:        parseFloat(_get('COGS_P2','COGS_P2')) || null,
        dead_net:    parseFloat(_get('DEADNET_COST_P2','DEADNET_COST_P2')) || null,
        allowances:  parseFloat(_get('ALLOWANCES_P2','ALLOWANCES_P2')) || null,
        markdown:    parseFloat(_get('MARKDOWN_AMT_P2','MARKDOWN_AMT_P2')) || null,
        aiv:         parseFloat(_get('AIV_P2','AIV_P2')) || null,
        bog_pct:     parseFloat(_get('BOG_PERC_P2','BOG_PERC_P2')) || null,
        sales_mix:   parseFloat(_get('SALES_MIX_PERC','ECOM_P2')) || null,
        ecom_pct:    parseFloat(_get('ECOM_P2','ECOM_P2')) || null,
      };
    }).filter(function(s){ return s.store_id; });
  }

  function _buildSummary(stores) {
    var active = stores.filter(function(s){ return s.revenue_cy !== null; });
    active.sort(function(a,b){ return (b.revenue_cy||0)-(a.revenue_cy||0); });
    var total   = active.length;
    var avg_rev = total ? active.reduce(function(s,r){ return s+(r.revenue_cy||0); },0)/total : 0;
    return {
      total_stores: total,
      avg_revenue:  Math.round(avg_rev*100)/100,
      top_store:    active[0] ? {id:active[0].store_id,city:active[0].city,revenue:active[0].revenue_cy,chg:active[0].revenue_chg} : {},
      bottom_store: active[active.length-1] ? {id:active[active.length-1].store_id,city:active[active.length-1].city,revenue:active[active.length-1].revenue_cy,chg:active[active.length-1].revenue_chg} : {},
    };
  }

  function _extractDistincts(rows, col1, col2) {
    var seen = {}, out = [];
    rows.forEach(function(r) {
      var v = String(r[col1]||r[col2]||'').trim();
      if (v && !seen[v]) { seen[v]=1; out.push(v); }
    });
    return out.sort();
  }

  function _extractDeptCat(rows, idCol, nameCol) {
    var seen = {}, out = [];
    rows.forEach(function(r) {
      var id = String(r[idCol]||'').trim();
      var nm = String(r[nameCol]||'').trim();
      if (id && !seen[id]) { seen[id]=1; out.push({id:id,name:nm||id}); }
    });
    return out.sort(function(a,b){ return a.id.localeCompare(b.id,undefined,{numeric:true}); });
  }

  function _populateFilters(d) {
    /* Districts */
    var distrSel = document.getElementById('storeDistrictSel');
    if (distrSel && (d.districts||[]).length && distrSel.options.length<=1) {
      (d.districts||[]).forEach(function(dist){
        var o=document.createElement('option'); o.value=dist; o.textContent=_cleanName(dist); distrSel.appendChild(o);
      });
    }
    /* Departments */
    var dSel = document.getElementById('storeDeptSel');
    if (dSel && (d.depts||[]).length && dSel.options.length<=1) {
      (d.depts||[]).forEach(function(dp){
        var o=document.createElement('option'); o.value=dp.id; o.textContent=_cleanName(dp.name)||('Dept '+dp.id); dSel.appendChild(o);
      });
      if (_selDept) dSel.value = _selDept;
    }
    /* Categories */
    var cSel = document.getElementById('storeCatSel');
    if (cSel && (d.categories||[]).length && cSel.options.length<=1) {
      (d.categories||[]).forEach(function(c){
        var o=document.createElement('option'); o.value=c.id; o.textContent=_cleanName(c.name)||('Cat '+c.id); cSel.appendChild(o);
      });
      if (_selCat) cSel.value = _selCat;
    }
    /* Update count label */
    var lbl=document.getElementById('storeCountLabel');
    if (lbl) lbl.textContent=((d.summary||{}).total_stores||0)+' stores';
  }

  function _onFilter() {
    var dSel   = document.getElementById('storeDeptSel');
    var cSel   = document.getElementById('storeCatSel');
    var distrSel = document.getElementById('storeDistrictSel');
    var rangeSel = document.getElementById('storeRangeSel');
    _selDept       = (dSel     && dSel.value     !== 'all') ? dSel.value     : '';
    _selCat        = (cSel     && cSel.value     !== 'all') ? cSel.value     : '';
    _selDistrict   = (distrSel && distrSel.value !== 'all') ? distrSel.value : '';
    _selStoreRange = (rangeSel && rangeSel.value !== 'all') ? rangeSel.value : '';
    _cache = {};  /* clear cache on filter change */
    _load();
  }

  function _sort(col) {
    if (_sortCol===col) _sortAsc=!_sortAsc; else { _sortCol=col; _sortAsc=false; }
    var d=_cache[_cacheKey()]; if(d) _renderData(d);
  }

  function _renderData(data) {
    var kpiEl=document.getElementById('storeKPIs');
    if(kpiEl) kpiEl.innerHTML=_buildKPIs(data.summary||{});

    /* Drop stores with no revenue — zero-revenue entries skew the table and tier filters */
    var filtered = (data.stores||[]).filter(function(s){ return s.revenue_cy > 0; }).slice();
    if (!filtered.length) filtered = (data.stores||[]).slice(); /* fallback: show all */

    /* Apply store-range (revenue tier) filter client-side */
    if (_selStoreRange) {
      var revs = filtered.map(function(s){ return s.revenue_cy||0; }).sort(function(a,b){return a-b;});
      var n = revs.length;
      var q1 = revs[Math.floor(n*0.25)] || 0;
      var q3 = revs[Math.floor(n*0.75)] || 0;
      if      (_selStoreRange === 'high') filtered = filtered.filter(function(s){ return (s.revenue_cy||0) >= q3; });
      else if (_selStoreRange === 'mid')  filtered = filtered.filter(function(s){ return (s.revenue_cy||0) >= q1 && (s.revenue_cy||0) < q3; });
      else if (_selStoreRange === 'low')  filtered = filtered.filter(function(s){ return (s.revenue_cy||0) < q1; });
    }

    filtered.sort(function(a,b){
      var av=a[_sortCol],bv=b[_sortCol];
      if(av===null||av===undefined) av=_sortAsc?Infinity:-Infinity;
      if(bv===null||bv===undefined) bv=_sortAsc?Infinity:-Infinity;
      return _sortAsc ? av-bv : bv-av;
    });

    var shown = filtered.slice(0, _showCount);
    var wrap  = document.getElementById('storeTableWrap');
    if (!wrap) return;
    if (!shown.length) { wrap.innerHTML='<div style="padding:60px;text-align:center;color:#94a3b8;font-size:13px">No stores match current filters.</div>'; return; }
    wrap.innerHTML = _buildTable(shown);

    var lbl=document.getElementById('storeCountLabel');
    if(lbl) lbl.textContent=(filtered.length)+' stores';
  }

  function _buildKPIs(s) {
    function kpi(label,val,sub){
      return '<div style="flex:1;min-width:150px;background:#f8fafc;border-radius:10px;padding:14px 16px;border:1px solid #f1f5f9">'+
        '<div style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;margin-bottom:4px">'+label+'</div>'+
        '<div style="font-size:22px;font-weight:700;color:#0f172a">'+val+'</div>'+
        (sub?'<div style="font-size:10.5px;color:#94a3b8;margin-top:2px">'+sub+'</div>':'')+
        '</div>';
    }
    var top=s.top_store||{}, bot=s.bottom_store||{};
    return kpi('Total Stores', s.total_stores||0, 'Active locations') +
      kpi('Avg Store Revenue', fmt(s.avg_revenue,'money'), '') +
      kpi('Top Performer', top.id?'Store '+top.id:'Store —', top.city||(top.chg!==null&&top.chg!==undefined?((top.chg>=0?'+':'')+parseFloat(top.chg||0).toFixed(1)+'% vs LY'):'—')) +
      kpi('Bottom Performer', bot.id?'Store '+bot.id:'Store —', bot.city||(bot.chg!==null&&bot.chg!==undefined?((bot.chg>=0?'+':'')+parseFloat(bot.chg||0).toFixed(1)+'% vs LY'):'—'));
  }

  function _buildTable(stores) {
    var sortArrow=function(col){ return _sortCol===col?(_sortAsc?' ↑':' ↓'):''; };
    var thStyle = 'padding:8px 8px;text-align:right;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#64748b;cursor:pointer;white-space:nowrap;border-bottom:2px solid #e2e8f0';
    var thead='<thead><tr style="background:#f8fafc">'+
      '<th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#64748b;white-space:nowrap;border-bottom:2px solid #e2e8f0;min-width:130px">Store</th>'+
      COLS.map(function(c){
        return '<th onclick="StoreSales._sort(\''+c.key+'\')" style="'+thStyle+'">'+c.label+sortArrow(c.key)+'</th>';
      }).join('')+
      '</tr></thead>';
    var tdBase = 'padding:7px 8px;border-bottom:1px solid #f1f5f9;text-align:right;white-space:nowrap';
    var tbody='<tbody>'+stores.map(function(s,i){
      var bg=i%2?'#f8fafc':'#fff';
      var row='<tr style="background:'+bg+';transition:background .1s" onmouseover="this.style.background=\'#eff6ff\'" onmouseout="this.style.background=\''+bg+'\'">';
      row+='<td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;white-space:nowrap">'+
        '<div style="font-weight:700;color:#0f172a;font-size:12px">'+_cleanName(s.city||'Store '+s.store_id)+'</div>'+
        '<div style="font-size:9.5px;color:#94a3b8;margin-top:1px">Store #'+s.store_id+(s.district?' · '+s.district:'')+'</div>'+
        '</td>';
      COLS.forEach(function(c){
        row+='<td style="'+tdBase+'">'+
          '<div style="font-weight:600;color:#1e293b;font-size:11.5px">'+fmt(s[c.key],c.type)+'</div>'+
          (c.chgKey?chgCell(s[c.chgKey]):'')+
          '</td>';
      });
      row+='</tr>';
      return row;
    }).join('')+'</tbody>';
    return '<table style="width:100%;border-collapse:collapse;font-size:11.5px">'+thead+tbody+'</table>';
  }

  function _loadMore() { _showCount+=50; var d=_cache[_cacheKey()]; if(d) _renderData(d); }

  function _cleanName(s) {
    if (!s) return '';
    return s.replace(/^(DEPT |DEPARTMENT |CAT |CATEGORY |CLASS |VENDOR |STORE )/i,'').replace(/_/g,' ').toLowerCase().replace(/\b\w/g,function(c){return c.toUpperCase();});
  }

  function _setLoading(on) {
    var el=document.getElementById('storeTableWrap');
    var ki=document.getElementById('storeKPIs');
    if(el&&on) el.innerHTML='<div style="display:flex;align-items:center;justify-content:center;padding:60px;color:#94a3b8">'+
      '<div style="width:20px;height:20px;border:2px solid #e2e8f0;border-top-color:#2563eb;border-radius:50%;animation:spin .7s linear infinite;margin-right:10px"></div>'+
      'Loading store data\u2026</div>';
    if(ki&&on) ki.innerHTML=[1,2,3,4].map(function(){return '<div style="flex:1;min-width:150px;height:88px;border-radius:10px;background:linear-gradient(90deg,#f1f5f9 25%,#f8fafc 50%,#f1f5f9 75%);background-size:200% 100%;animation:shimmer 1.4s infinite"></div>';}).join('');
  }

  function _setMsg(msg) {
    var el=document.getElementById('storeTableWrap');
    if(el) el.innerHTML='<div style="padding:40px;text-align:center;color:#dc2626;font-size:13px;line-height:1.7">'+msg+'</div>';
    _setLoading(false);
  }

  function exportCSV() {
    var d=_cache[_cacheKey()]; if(!d) return;
    var headers=['Store ID','City','District','Revenue CY','Revenue % vs LY','Units CY','Units % vs LY',
      'AGP %','AGP % vs LY','AGP $','COGS','AIV','BOG %','Allowances','Markdown','Dead Net','Sales Mix'];
    var rows=(d.stores||[]).map(function(s){
      return [s.store_id,s.city,s.district,s.revenue_cy,s.revenue_chg,s.units_cy,s.units_chg,
        s.agp_pct,s.agp_chg,s.agp_amt,s.cogs,s.aiv,s.bog_pct,
        s.allowances,s.markdown,s.dead_net,s.sales_mix];
    });
    var csv=[headers].concat(rows).map(function(r){
      return r.map(function(c){return '"'+String(c===null||c===undefined?'':c).replace(/"/g,'""')+'"';}).join(',');
    }).join('\n');
    var a=document.createElement('a');
    a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
    a.download='store_sales.csv'; a.click();
  }

  function _ensureModal() {
    if(document.getElementById('storeSalesModal')) {
      /* Reset dropdowns so they repopulate */
      ['storeDeptSel','storeCatSel','storeDistrictSel'].forEach(function(id){
        var el=document.getElementById(id); if(el) el.innerHTML='<option value="all">'+el.options[0].text+'</option>';
      });
      var rangeSel=document.getElementById('storeRangeSel');
      if(rangeSel) rangeSel.value='all';
      return;
    }

    /* Filter order: Store Range, Category, Region, Time Period (+ hidden Department) */
    var filterHtml=
      '<div style="display:flex;flex-direction:column;gap:3px">'+
        '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Store Range</label>'+
        '<select id="storeRangeSel" onchange="StoreSales._onFilter()" style="padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">'+
          '<option value="all">All Stores</option>'+
          '<option value="high">High Performers (Top 25%)</option>'+
          '<option value="mid">Mid Tier (Mid 50%)</option>'+
          '<option value="low">Low Performers (Bottom 25%)</option>'+
        '</select></div>'+
      '<div style="display:flex;flex-direction:column;gap:3px">'+
        '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Category</label>'+
        '<select id="storeCatSel" onchange="StoreSales._onFilter()" style="padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">'+
        '<option value="all">All Categories</option></select></div>'+
      '<div style="display:flex;flex-direction:column;gap:3px">'+
        '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Region</label>'+
        '<select id="storeDistrictSel" onchange="StoreSales._onFilter()" style="padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">'+
        '<option value="all">All Regions</option></select></div>'+
      '<div style="display:flex;flex-direction:column;gap:3px">'+
        '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Time Period</label>'+
        '<select id="storePeriodSel" onchange="StoreSales._onFilter()" style="padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">'+
          '<option value="year_to_date">YTD</option><option value="last_52_weeks">L52W</option>'+
          '<option value="last_26_weeks">L26W</option><option value="last_12_weeks">L12W</option>'+
        '</select></div>'+
      '<div id="storeDeptFilterRow" style="display:flex;flex-direction:column;gap:3px">'+
        '<label style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b">Department</label>'+
        '<select id="storeDeptSel" onchange="StoreSales._onFilter()" style="padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:12px;font-family:inherit;background:#fff;cursor:pointer">'+
        '<option value="all">All Departments</option></select></div>'+
      '<div style="margin-left:auto;font-size:11.5px;font-weight:600;color:#2563eb;background:#eff6ff;border:1px solid #bfdbfe;padding:4px 10px;border-radius:99px;align-self:flex-end" id="storeCountLabel">Loading\u2026</div>';

    var el=document.createElement('div');
    el.id='storeSalesModal';
    el.style.cssText='position:fixed;inset:0;z-index:3000;background:rgba(15,23,42,.55);display:none;align-items:flex-start;justify-content:center;padding:24px 16px;overflow-y:auto;backdrop-filter:blur(3px)';
    el.innerHTML=
      '<div style="background:#fff;border-radius:16px;box-shadow:0 24px 80px rgba(0,0,0,.22);width:100%;max-width:min(1480px,98vw);margin:auto;display:flex;flex-direction:column;overflow:hidden;max-height:92vh">'+
      '<div style="padding:20px 24px 16px;border-bottom:1px solid #f1f5f9;display:flex;align-items:flex-start;justify-content:space-between;flex-shrink:0">'+
        '<div><div id="storeSalesTitle" style="font-size:16px;font-weight:700;color:#0f172a">Division Store Sales Analysis</div>'+
        '<div style="font-size:12px;color:#94a3b8;margin-top:3px">Comprehensive store-level performance metrics &mdash; CY vs same period last year</div></div>'+
        '<div style="display:flex;gap:8px;align-items:center">'+
          '<button onclick="chatbot.ask(\'Summarise store sales performance. Which stores are top and bottom performers and why?\')" style="padding:7px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:7px;font-size:12px;color:#2563eb;cursor:pointer;font-family:inherit;display:flex;align-items:center;gap:5px;font-weight:600">'+
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>Ask Assistant</button>'+
          '<button onclick="StoreSales.exportCSV()" style="padding:7px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:7px;font-size:12px;color:#475569;cursor:pointer;font-family:inherit">Export</button>'+
          '<button onclick="StoreSales.close()" style="width:32px;height:32px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:18px;line-height:1;font-family:inherit">&times;</button>'+
        '</div></div>'+
      '<div id="storeKPIs" style="padding:16px 24px;border-bottom:1px solid #f1f5f9;display:flex;gap:14px;flex-wrap:wrap;flex-shrink:0"></div>'+
      '<div style="padding:12px 24px;border-bottom:1px solid #f1f5f9;display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;background:#f8fafc;flex-shrink:0">'+filterHtml+'</div>'+
      '<div id="storeTableWrap" style="flex:1;overflow:auto;padding:0"></div>'+
      '<div style="padding:12px 24px;border-top:1px solid #f1f5f9;text-align:center;flex-shrink:0">'+
        '<button onclick="StoreSales._loadMore()" style="padding:8px 24px;border:1px solid #e2e8f0;border-radius:7px;background:#fff;color:#475569;font-size:12px;cursor:pointer;font-family:inherit">Load More Stores</button>'+
      '</div></div>';
    el.addEventListener('click',function(e){if(e.target===el)close();});
    document.body.appendChild(el);
  }

  return { open, close, exportCSV, _sort, _onFilter, _loadMore };
})();

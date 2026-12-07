/* dashboard.js — Central controller */
window.Dashboard = (function() {

  var _state = {
    level:'division', rows:[], metric:'SALES_P2',
    period:'year_to_date', view:'heatmap',
    sortCol:1, sortAsc:false,
    colFilters:{},   /* {colIdx: {type:'gt'|'lt'|'eq'|'contains', val}} */
    nameFilter:'',   /* text filter on name column */
    deptId:null, catId:null, nameField:'Department', idField:'DEPARTMENT_ID', navUrl:null,
    clickFn:null,    /* custom per-row click handler — overrides navUrl when provided */
  };

  var TABLE_COLS = {
    'category-overview':[
      {key:'CLASS',                label:'Class',            type:'text',  isSum:false,isPct:false},
      {key:'SALES_P2',             label:'Revenue',          type:'money', isSum:true, isPct:false},
      {key:'UNITS_P2',             label:'Units Sold',       type:'units', isSum:true, isPct:false},
      {key:'AGP_PCT_P2',           label:'Margin %',         type:'pct',   isSum:false,isPct:true},
      {key:'MARKET_SHARE_FOOD_P2', label:'Mkt Share %',      type:'pct',   isSum:false,isPct:true},
      {key:'AGP_DOLLAR_P2',        label:'Margin $',         type:'money', isSum:true, isPct:false},
      {key:'DEADNET_COST_P2',      label:'Cost',             type:'money', isSum:true, isPct:false},
      {key:'TOTAL_ALLOWANCES_P2',  label:'Vendor Support',   type:'money', isSum:true, isPct:false},
      {key:'AIV_P2',               label:'Avg Item Value',   type:'aiv',   isSum:false,isPct:false},
    ],
    division:[
      {key:'Department',           label:'Department',       type:'text',  isSum:false,isPct:false},
      {key:'SALES_P2',             label:'Revenue',          type:'money', isSum:true, isPct:false},
      {key:'UNITS_P2',             label:'Units Sold',       type:'units', isSum:true, isPct:false},
      {key:'AGP_PCT_P2',           label:'Margin %',         type:'pct',   isSum:false,isPct:true},
      {key:'MARKET_SHARE_FOOD_P2', label:'Mkt Share %',      type:'pct',   isSum:false,isPct:true},
      {key:'AGP_DOLLAR_P2',        label:'Margin $',         type:'money', isSum:true, isPct:false},
      {key:'DEADNET_COST_P2',      label:'Cost',             type:'money', isSum:true, isPct:false},
      {key:'TOTAL_ALLOWANCES_P2',  label:'Vendor Support',   type:'money', isSum:true, isPct:false},
      {key:'AIV_P2',               label:'Avg Item Value',   type:'aiv',   isSum:false,isPct:false},
    ],
    department:[
      {key:'Category',             label:'Category',         type:'text',  isSum:false,isPct:false},
      {key:'SALES_P2',             label:'Revenue',          type:'money', isSum:true, isPct:false},
      {key:'UNITS_P2',             label:'Units Sold',       type:'units', isSum:true, isPct:false},
      {key:'AGP_PCT_P2',           label:'Margin %',         type:'pct',   isSum:false,isPct:true},
      {key:'MARKET_SHARE_FOOD_P2', label:'Mkt Share %',      type:'pct',   isSum:false,isPct:true},
      {key:'AGP_DOLLAR_P2',        label:'Margin $',         type:'money', isSum:true, isPct:false},
      {key:'DEADNET_COST_P2',      label:'Cost',             type:'money', isSum:true, isPct:false},
      {key:'TOTAL_ALLOWANCES_P2',  label:'Vendor Support',   type:'money', isSum:true, isPct:false},
      {key:'AIV_P2',               label:'Avg Item Value',   type:'aiv',   isSum:false,isPct:false},
    ],
  };

  var CHG_MAP = {
    SALES_P2:'SALES_PCT_CHG', UNITS_P2:'UNITS_PCT_CHG',
    AGP_PCT_P2:'AGP_PCT_CHG', AGP_DOLLAR_P2:'AGP_DOLLAR_PCT_CHG',
    MARKET_SHARE_FOOD_P2:'MARKET_SHARE_FOOD_CHG',
    DEADNET_COST_P2:'DEADNET_COST_PCT_CHG', AIV_P2:'AIV_PCT_CHG',
  };

  /* ── INIT ── */
  function init(cfg) {
    _state.level     = cfg.level     || 'division';
    _state.rows      = cfg.rows      || [];
    _state.metric    = cfg.metric    || 'SALES_P2';
    _state.period    = cfg.period    || 'year_to_date';
    _state.deptId    = cfg.deptId    || null;
    _state.catId     = cfg.catId     || null;
    _state.deptName  = cfg.deptName  || '';
    _state.catName   = cfg.catName   || '';
    _state.nameField = cfg.nameField || 'Department';
    _state.idField   = cfg.idField   || 'DEPARTMENT_ID';
    _state.navUrl    = cfg.navUrl    || null;
    _state.clickFn   = cfg.clickFn  || null;
    _state.colFilters = {};
    _state.nameFilter = '';
    if (window.chatbot && cfg.chatContext) chatbot.setContext(cfg.chatContext);
    buildMetricTabs();
    renderHeatmap();
    buildTable();
    var sel = document.getElementById('periodSelect');
    if (sel) { sel.value = _state.period; sel.addEventListener('change', function(){ switchPeriod(sel.value); }); }
    /* Right-click handling on KPI cards is delegated to contextual_agent.js,
       which catches arbitrary text selections and section containers and
       routes through the [HIDDEN_PAYLOAD] protocol. We do not register a
       duplicate listener here to avoid double-firing. */
    if (window.PageLoader) PageLoader.done();
    /* Warm the weekly-trends cache in the background so the modal opens instantly */
    setTimeout(function() { fetch('/api/weekly-trends').catch(function(){}); }, 800);
  }

  /* ── METRIC TABS ── */
  var METRICS = [
    {key:'SALES_P2',             label:'Sales (Curr)'},
    {key:'UNITS_P2',             label:'Units (Curr)'},
    {key:'AGP_PCT_P2',           label:'Margin %'},
    {key:'AGP_DOLLAR_P2',        label:'Margin $ (Curr)'},
    {key:'MARKET_SHARE_FOOD_P2', label:'Mkt Share %'},
    {key:'DEADNET_COST_P2',      label:'Cost'},
    {key:'TOTAL_ALLOWANCES_P2',  label:'Vendor Support'},
    {key:'AIV_P2',               label:'Avg Item Value'},
    {key:'MARKDOWN_PCT_P2',      label:'Markdown %'},
  ];

  /* Expose for contextual_agent.js — lets right-click capture ALL metrics
     for a heatmap tile (the full "row"), not just the currently-displayed one. */
  window.HEATMAP_METRICS = METRICS;

  function buildMetricTabs() {
    var container = document.getElementById('metricTabs'); if(!container) return;
    var available = METRICS.filter(function(m){
      return _state.rows.some(function(r){ return r[m.key]!==undefined&&r[m.key]!==null&&!isNaN(parseFloat(r[m.key])); });
    });
    container.innerHTML = available.map(function(m){
      return '<button class="mtab'+(m.key===_state.metric?' active':'')+'" data-metric="'+m.key+'" onclick="Dashboard.selectMetric(this)">'+m.label+'</button>';
    }).join('');
  }

  function selectMetric(btn) {
    document.querySelectorAll('#metricTabs .mtab').forEach(function(b){ b.classList.remove('active'); });
    btn.classList.add('active');
    _state.metric = btn.getAttribute('data-metric');
    renderHeatmap();
    if (_state.view==='table') buildTable();
    var sub=document.getElementById('heatmapSub');
    if(sub) sub.textContent='Showing: '+btn.textContent+' \xb7 Hover tile for AI questions \xb7 Click to drill down';
  }

  /* ── VIEW TOGGLE ── */
  function setView(v) {
    _state.view = v;
    var hg=document.getElementById('heatmapGrid'),tv=document.getElementById('tableView'),
        mt=document.getElementById('metricTabs'),leg=document.getElementById('hmLegend'),
        bh=document.getElementById('btnHeatmap'),bt=document.getElementById('btnTable');
    if(hg)  hg.style.display  = v==='heatmap'?'':'none';
    if(tv)  tv.style.display  = v==='table'  ?'':'none';
    if(mt)  mt.style.display  = v==='heatmap'?'':'none';
    if(leg) leg.style.display = v==='heatmap'?'':'none';
    if(bh)  bh.classList.toggle('active',v==='heatmap');
    if(bt)  bt.classList.toggle('active',v==='table');
    if(v==='table') buildTable();
  }

  /* ── HEATMAP ── */
  function renderHeatmap() {
    var clickFn = _state.clickFn || (_state.navUrl ? function(row,name,id){
      var target = _state.navUrl+id+'&period='+_state.period+'&dept='+(_state.deptId||'')+'&name='+encodeURIComponent(name);
      if (window.navigateOnce) window.navigateOnce(target); else window.location.href=target;
    } : null);
    Heatmap.render('heatmapGrid',_state.rows,_state.metric,_state.nameField,_state.idField,
      clickFn,'legendRange');
  }

  /* ── PERIOD SWITCH ── */
  function switchPeriod(period) {
    _state.period = period;
    /* Instant feedback — show skeleton tiles while data loads */
    Heatmap.showSkeleton('heatmapGrid', _state.rows.length || 10);
    var payload = { level: _state.level, time_period: period };
    if (_state.deptId) payload.dept_id = String(_state.deptId);
    if (_state.catId)  payload.cat_id  = String(_state.catId);
    window.ApiClient.heatmap(payload).then(function(result){
      var rows = result.rows || [];
      _state.rows=rows;
      renderHeatmap(); buildTable();
      if(window.KPI) KPI.renderFromRows('kpiGrid',rows,_state.level==='division'?'Division':_state.deptName||'Department');
    });
  }

  /* ── FORMAT — delegates to shared Fmt utility (format.js) ── */
  function fmtCell(v, col) {
    if (v === null || v === undefined || v === '') return '—';
    if (window.Fmt) return Fmt.cell(v, col.type);
    var f = parseFloat(v); if (isNaN(f)) return String(v);
    if (col.type === 'pct')   return f.toFixed(2) + '%';
    if (col.type === 'aiv')   return '$' + f.toFixed(2);
    if (col.type === 'units') { var a=Math.abs(f); return a>=1e6?(f/1e6).toFixed(1)+'M':a>=1e3?(f/1e3).toFixed(1)+'K':f.toFixed(0); }
    var a = Math.abs(f);
    return a>=1e9?'$'+(f/1e9).toFixed(2)+'B':a>=1e6?'$'+(f/1e6).toFixed(2)+'M':a>=1e3?'$'+(f/1e3).toFixed(1)+'K':'$'+f.toFixed(0);
  }

  /* ── TABLE FILTER STATE ── */
  var _activeFilterCol = null;

  function _closeAllFilters() {
    document.querySelectorAll('.col-filter-popup').forEach(function(p){ p.remove(); });
    _activeFilterCol = null;
  }

  function _toggleFilter(colIdx, anchorEl, isText) {
    _closeAllFilters();
    if (_activeFilterCol === colIdx) { _activeFilterCol = null; return; }
    _activeFilterCol = colIdx;
    var popup = document.createElement('div');
    popup.className = 'col-filter-popup';
    popup.style.cssText = 'position:absolute;z-index:500;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.12);padding:12px 14px;min-width:220px;';

    var cur = _state.colFilters[colIdx] || {};
    if (isText) {
      /* Text column — dropdown of unique values */
      var vals = [''].concat([...new Set(_state.rows.map(function(r){
        var cols=TABLE_COLS[_state.level]||TABLE_COLS.division;
        return (r[cols[colIdx].key]||'').toString().trim();
      }).filter(Boolean))].sort());
      popup.innerHTML =
        '<div style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;margin-bottom:8px">Filter: Name</div>'+
        '<select id="fpTextSel" style="width:100%;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;font-size:12px;font-family:inherit;margin-bottom:10px">'+
          vals.map(function(v){ return '<option value="'+_esc(v)+'"'+(cur.val===v?' selected':'')+'>'+_esc(v||'All')+'</option>'; }).join('')+
        '</select>'+
        '<div style="display:flex;gap:6px">'+
          '<button onclick="Dashboard._applyFilter('+colIdx+',true)" style="flex:1;padding:6px;border:none;border-radius:6px;background:#2563eb;color:#fff;font-size:12px;cursor:pointer;font-family:inherit">Apply</button>'+
          '<button onclick="Dashboard._clearFilter('+colIdx+')" style="flex:1;padding:6px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;font-size:12px;cursor:pointer;font-family:inherit">Clear</button>'+
        '</div>';
    } else {
      /* Numeric column */
      popup.innerHTML =
        '<div style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748b;margin-bottom:8px">Filter: Period</div>'+
        '<select id="fpNumOp" style="width:100%;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;font-size:12px;font-family:inherit;margin-bottom:8px">'+
          ['Greater than','≥ Greater or equal','Less than','≤ Less or equal','= Equal to','↑ Top 5','↓ Bottom 5'].map(function(o,i){
            var v=['gt','gte','lt','lte','eq','top5','bot5'][i];
            return '<option value="'+v+'"'+(cur.type===v?' selected':'')+'>'+o+'</option>';
          }).join('')+
        '</select>'+
        '<input id="fpNumVal" type="number" placeholder="enter value" value="'+(cur.val||'')+'" '+
          'style="width:100%;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;font-size:12px;font-family:inherit;margin-bottom:10px;box-sizing:border-box">'+
        '<div style="display:flex;gap:6px">'+
          '<button onclick="Dashboard._applyFilter('+colIdx+',false)" style="flex:1;padding:6px;border:none;border-radius:6px;background:#2563eb;color:#fff;font-size:12px;cursor:pointer;font-family:inherit">Apply</button>'+
          '<button onclick="Dashboard._clearFilter('+colIdx+')" style="flex:1;padding:6px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;font-size:12px;cursor:pointer;font-family:inherit">Clear</button>'+
        '</div>';
    }

    /* Position popup below the header cell */
    var rect = anchorEl.getBoundingClientRect();
    popup.style.top  = (rect.bottom + window.scrollY + 4) + 'px';
    popup.style.left = Math.min(rect.left + window.scrollX, window.innerWidth - 240) + 'px';
    document.body.appendChild(popup);

    /* Close on outside click */
    setTimeout(function(){
      document.addEventListener('click', function _out(e){
        if (!popup.contains(e.target) && !anchorEl.contains(e.target)){
          popup.remove(); _activeFilterCol = null;
          document.removeEventListener('click', _out);
        }
      });
    }, 10);
  }

  function _applyFilter(colIdx, isText) {
    if (isText) {
      var sel = document.getElementById('fpTextSel');
      if (!sel) return;
      if (sel.value) _state.colFilters[colIdx] = {type:'contains', val:sel.value};
      else delete _state.colFilters[colIdx];
    } else {
      var op  = document.getElementById('fpNumOp');
      var val = document.getElementById('fpNumVal');
      if (!op) return;
      var opV = op.value, numV = val ? parseFloat(val.value) : NaN;
      if (opV==='top5'||opV==='bot5') {
        _state.colFilters[colIdx] = {type:opV, val:null};
      } else if (!isNaN(numV)) {
        _state.colFilters[colIdx] = {type:opV, val:numV};
      } else {
        delete _state.colFilters[colIdx];
      }
    }
    _closeAllFilters();
    buildTable();
  }

  function _clearFilter(colIdx) {
    delete _state.colFilters[colIdx];
    _closeAllFilters();
    buildTable();
  }

  /* ── SORT ── */
  function sortTable(colIdx) {
    if (_state.sortCol===colIdx) _state.sortAsc=!_state.sortAsc;
    else { _state.sortCol=colIdx; _state.sortAsc=colIdx===0; }
    buildTable();
  }

  /* ── BUILD TABLE ── */
  function buildTable() {
    var cols = TABLE_COLS[_state.level] || TABLE_COLS.division;
    var rows = _state.rows.slice();
    var col  = cols[_state.sortCol];

    /* Sort */
    rows.sort(function(a,b){
      if(_state.sortCol===0){
        var na=(a[_state.nameField]||''),nb=(b[_state.nameField]||'');
        return _state.sortAsc?na.localeCompare(nb):nb.localeCompare(na);
      }
      var va=parseFloat(a[col.key])||0,vb=parseFloat(b[col.key])||0;
      return _state.sortAsc?va-vb:vb-va;
    });

    /* Apply column filters */
    Object.keys(_state.colFilters).forEach(function(cidxStr) {
      var ci = parseInt(cidxStr), f = _state.colFilters[ci];
      var fc = cols[ci]; if(!fc) return;
      if (f.type==='contains') {
        rows = rows.filter(function(r){ return (r[fc.key]||'').toString().toLowerCase().includes(f.val.toLowerCase()); });
      } else if (f.type==='top5') {
        rows = rows.slice().sort(function(a,b){ return (parseFloat(b[fc.key])||0)-(parseFloat(a[fc.key])||0); }).slice(0,5);
      } else if (f.type==='bot5') {
        rows = rows.slice().sort(function(a,b){ return (parseFloat(a[fc.key])||0)-(parseFloat(b[fc.key])||0); }).slice(0,5);
      } else {
        rows = rows.filter(function(r){
          var v=parseFloat(r[fc.key])||0;
          if(f.type==='gt')  return v>f.val;
          if(f.type==='gte') return v>=f.val;
          if(f.type==='lt')  return v<f.val;
          if(f.type==='lte') return v<=f.val;
          if(f.type==='eq')  return Math.abs(v-f.val)<0.001;
          return true;
        });
      }
    });

    /* ── THEAD ── */
    var hasFilter = Object.keys(_state.colFilters).length > 0;
    var thead = document.getElementById('tableHead'); if(!thead) return;
    thead.innerHTML = '<tr>' + cols.map(function(c, i) {
      var arrow = i===_state.sortCol?(_state.sortAsc?'\u2191':'\u2193'):'\u21c5';
      var isText = c.type==='text';
      var fActive = _state.colFilters[i]!==undefined;
      var filterBtn = '<button class="col-filter-btn'+(fActive?' active':'')+'" '+
        'onclick="event.stopPropagation();Dashboard._toggleFilter('+i+',this,'+isText+')" '+
        'style="margin-left:4px;padding:1px 4px;border-radius:4px;border:1px solid '+(fActive?'#2563eb':'#e2e8f0')+';background:'+(fActive?'#eff6ff':'#fff')+';cursor:pointer;font-size:9px;color:'+(fActive?'#2563eb':'#94a3b8')+'">&#9660;</button>';
      return '<th onclick="Dashboard.sortTable('+i+')" style="'+(i===0?'text-align:left':'')+'position:relative;white-space:nowrap">'+
        c.label+' <span class="sort-icon">'+arrow+'</span>'+filterBtn+'</th>';
    }).join('') + '</tr>';

    /* Active filters bar */
    var filterBar = document.getElementById('tableFilterBar');
    if (filterBar) {
      if (hasFilter) {
        filterBar.style.display = 'flex';
        filterBar.innerHTML = '<span style="font-size:10.5px;color:#64748b;margin-right:8px">Active filters:</span>'+
          Object.keys(_state.colFilters).map(function(ci) {
            var f=_state.colFilters[ci], c=cols[parseInt(ci)];
            var desc = f.type==='top5'?'Top 5':f.type==='bot5'?'Bottom 5':f.type.toUpperCase()+' '+f.val;
            return '<span style="font-size:10.5px;background:#eff6ff;color:#2563eb;border:1px solid #bfdbfe;border-radius:99px;padding:2px 8px;font-weight:600">'+
              c.label+': '+desc+
              ' <span onclick="Dashboard._clearFilter('+ci+')" style="cursor:pointer;margin-left:3px;color:#94a3b8">\u00d7</span></span>';
          }).join('')+
          '<button onclick="Dashboard._clearAllFilters()" style="margin-left:auto;font-size:10.5px;color:#dc2626;background:none;border:none;cursor:pointer;font-family:inherit">Clear all</button>';
      } else {
        filterBar.style.display = 'none';
      }
    }

    /* ── TBODY ── */
    var tbody = document.getElementById('tableBody'); if(!tbody) return;
    tbody.innerHTML = rows.map(function(r, rowIdx) {
      var nameVal=(r[_state.nameField]||'').toString().trim();
      var idVal=String(r[_state.idField]||'').trim();
      var navHref=_state.navUrl?_state.navUrl+idVal+'&period='+_state.period+'&dept='+(_state.deptId||'')+'&name='+encodeURIComponent(nameVal):null;
      return '<tr>'+
        '<td>'+
          '<div class="cell-val" style="'+(navHref?'cursor:pointer;color:var(--blue-600)':'')+'"'+(navHref?' onclick="location.href=\''+navHref+'\'"':'')+'>'+_esc(nameVal)+(navHref?' \u2192':'')+'</div>'+
          '<div style="font-size:10px;color:var(--gray-400)">'+_state.idField.replace('_ID','')+' '+_esc(idVal)+'</div>'+
        '</td>'+
        cols.slice(1).map(function(c){
          var v=parseFloat(r[c.key]);
          var chgKey=CHG_MAP[c.key];
          var lyKey=c.key.replace(/_P2$/,'_P1');
          var lyV=parseFloat(r[lyKey]);
          var delta=chgKey&&!isNaN(parseFloat(r[chgKey]))?parseFloat(r[chgKey]):null;
          if(delta===null&&!isNaN(v)&&!isNaN(lyV)&&lyV!==0)delta=((v-lyV)/Math.abs(lyV))*100;
          var valStr=isNaN(v)?'\u2014':fmtCell(v,c);
          var lyEl=(!isNaN(lyV)&&lyKey!==c.key)?'<div class="cell-ly">LY: '+fmtCell(lyV,c)+'</div>':'';
          var dEl=delta!==null?'<div class="cell-delta '+(delta>=0?'up':'dn')+'">'+(delta>=0?'+':'')+delta.toFixed(1)+(c.isPct?' pts':'%')+'</div>':'';
          return '<td><div class="cell-val">'+valStr+'</div>'+lyEl+dEl+'</td>';
        }).join('')+
        '</tr>';
    }).join('');

    /* ── TFOOT ── */
    var tfoot=document.getElementById('tableFoot');
    if(tfoot){
      tfoot.innerHTML='<tr class="tfoot-total">'+
        '<td>TOTAL / AVG <span style="font-size:9px;opacity:.6">('+rows.length+' rows)</span></td>'+
        cols.slice(1).map(function(c){
          var vals=rows.map(function(r){return parseFloat(r[c.key]);}).filter(function(v){return !isNaN(v);});
          if(!vals.length) return '<td>\u2014</td>';
          var agg=c.isSum?vals.reduce(function(a,b){return a+b;},0):vals.reduce(function(a,b){return a+b;},0)/vals.length;
          return '<td>'+fmtCell(agg,c)+'</td>';
        }).join('')+'</tr>';
    }
  }

  function _clearAllFilters() {
    _state.colFilters = {};
    _closeAllFilters();
    buildTable();
  }

  /* ── EXPORT ── */
  function exportCSV() {
    var cols=TABLE_COLS[_state.level]||TABLE_COLS.division;
    var rows=_state.rows;
    var csv=cols.map(function(c){return '"'+c.label+'"';}).join(',')+'\n';
    csv+=rows.map(function(r){return cols.map(function(c){var v=r[c.key];return v!==undefined?'"'+String(v).replace(/"/g,'""')+'"':'""';}).join(',');}).join('\n');
    var a=document.createElement('a');a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
    a.download=_state.level+'_data.csv';a.click();
  }

  function _esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  return { init, selectMetric, setView, sortTable, exportCSV, switchPeriod,
    _toggleFilter, _applyFilter, _clearFilter, _clearAllFilters,
    _getRows:function(){ return _state.rows; }, _getState:function(){ return _state; } };
})();

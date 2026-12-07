/* product-table.js — UPC-level product performance table */
window.ProductTable = (function() {

  var _allRows = [];
  var _filtered = [];
  var _sortCol = 1;
  var _sortAsc = false;
  var _searchVal = '';
  var _deptFilter = '';

  var COLS = [
    {key:'product',              label:'Item / UPC',          type:'text',  isSum:false},
    {key:'SALES_P2',             label:'Revenue (CY)',         type:'money', isSum:true,  chgKey:'SALES_PCT_CHG'},
    {key:'UNITS_P2',             label:'Units (CY)',           type:'units', isSum:true,  chgKey:'UNITS_PCT_CHG'},
    {key:'AGP_PCT_P2',           label:'AGP %',               type:'pct',   isSum:false, chgKey:'AGP_PCT_CHG'},
    {key:'AGP_DOLLAR_P2',        label:'AGP $',          type:'money', isSum:true,  chgKey:'AGP_DOLLAR_PCT_CHG'},
    {key:'DEADNET_COST_P2',      label:'Cost',                type:'money', isSum:true,  chgKey:'DEADNET_COST_PCT_CHG'},
    {key:'TOTAL_ALLOWANCES_P2',  label:'Allowances',          type:'money', isSum:true,  chgKey:null},
    {key:'COST_OF_GOODS_AMT_P2', label:'COGS',                type:'money', isSum:true,  chgKey:null},
    {key:'AIV_P2',               label:'AIV',                 type:'aiv',   isSum:false, chgKey:'AIV_PCT_CHG'},
    {key:'MARKDOWN_P2',          label:'Markdown $',    type:'money', isSum:true,  chgKey:'MARKDOWN_PCT_CHG'},
  ];

  function fmt(v, type) {
    if (v===null||v===undefined||isNaN(parseFloat(v))) return '\u2014';
    v = parseFloat(v);
    if (type==='pct')   return v.toFixed(2)+'%';
    if (type==='aiv')   return '$'+v.toFixed(2);
    if (type==='units') { var a=Math.abs(v); return a>=1e6?(v/1e6).toFixed(1)+'M':a>=1e3?(v/1e3).toFixed(1)+'K':Math.round(v).toLocaleString(); }
    if (type==='money') { var a=Math.abs(v); return a>=1e9?'$'+(v/1e9).toFixed(2)+'B':a>=1e6?'$'+(v/1e6).toFixed(2)+'M':a>=1e3?'$'+(v/1e3).toFixed(1)+'K':'$'+v.toFixed(0); }
    return String(v);
  }

  function _looksMaskedItem(v) {
    return /^item\s*#?\d+$/i.test(String(v || '').trim());
  }

  function _bestProductName(r) {
    var candidates = [r.ITEM_DESC, r.ITEM_NM, r.UPC_DESC, r.PRODUCT_NAME, r.PRODUCT, r.UPC_ID_NAME, r.CLASS];
    for (var i = 0; i < candidates.length; i++) {
      var v = String(candidates[i] || '').replace(/^\s*[–\-]\s*$/, '').trim();
      if (v && !_looksMaskedItem(v)) return v;
    }
    return 'Item ' + (r.UPC_NBR || r.CORPORATE_ITEM_CD || r.ITEM_NBR || r.CLASS_ID || '?');
  }

  function init(rows) {
    /* rows come from Flask — if empty show empty state */
    _allRows = (rows || []).map(function(r) {
      /* Normalise product name field */
      r.product = _bestProductName(r);
      /* Brand as subtitle fallback */
      if (!r.BRAND_DISPLAY) r.BRAND_DISPLAY = r.BRAND || r.VENDOR_NM || '';
      return r;
    });
    _filtered = _allRows.slice();
    if (!_allRows.length) {
      _showEmpty();
      return;
    }
    _render();
  }

  function search(val) {
    _searchVal = (val || '').toLowerCase();
    _applyFilters();
  }

  function filterDept(deptId) {
    _deptFilter = deptId || '';
    _applyFilters();
  }

  function _applyFilters() {
    _filtered = _allRows.filter(function(r) {
      var nameMatch = !_searchVal || (r.product||'').toLowerCase().includes(_searchVal);
      var deptMatch = !_deptFilter || String(r.DEPARTMENT_ID||'').trim() === _deptFilter;
      return nameMatch && deptMatch;
    });
    _render();
  }

  function sortCol(idx) {
    if (_sortCol === idx) _sortAsc = !_sortAsc;
    else { _sortCol = idx; _sortAsc = idx === 0; }
    _render();
  }

  function _render() {
    var rows = _filtered.slice();
    var col  = COLS[_sortCol];
    rows.sort(function(a, b) {
      if (_sortCol === 0) {
        return _sortAsc ? (a.product||'').localeCompare(b.product||'') : (b.product||'').localeCompare(a.product||'');
      }
      var va = parseFloat(a[col.key])||0, vb = parseFloat(b[col.key])||0;
      return _sortAsc ? va-vb : vb-va;
    });

    /* Thead */
    var thead = document.getElementById('productHead'); if (!thead) return;
    thead.innerHTML = '<tr>' + COLS.map(function(c, i) {
      var arrow = i===_sortCol ? (_sortAsc?'\u2191':'\u2193') : '\u21c5';
      return '<th onclick="ProductTable.sortCol('+i+')" style="'+(i===0?'text-align:left':'')+'cursor:pointer;white-space:nowrap">'+
        c.label+' <span class="sort-icon">'+arrow+'</span></th>';
    }).join('') + '</tr>';

    /* Tbody */
    var tbody = document.getElementById('productBody'); if (!tbody) return;
    var html = rows.slice(0, 200).map(function(r, ri) {
      var bg = ri%2===0?'#fff':'#f8fafc';
      return '<tr style="background:'+bg+'">'+
        '<td style="min-width:180px"><div class="cell-val" style="font-weight:600;color:#0f172a">'+_esc(_cleanName(r.product))+'</div>'+
          '<div style="font-size:10px;color:#94a3b8;margin-top:1px">'+
    (r.BRAND_DISPLAY ? _esc(r.BRAND_DISPLAY) : '')+
'</div>'+
        '</td>'+
        COLS.slice(1).map(function(c) {
          var v = parseFloat(r[c.key]);
          /* Use explicit chgKey from COLS, then fall back to _P1 calc */
          var chgKey = c.chgKey || c.key.replace(/_P2$/,'_PCT_CHG');
          var delta = (chgKey && !isNaN(parseFloat(r[chgKey]))) ? parseFloat(r[chgKey]) : null;
          if (delta===null && !isNaN(v)) {
            var lyKey = c.key.replace(/_P2$/,'_P1'), lyV = parseFloat(r[lyKey]);
            if (!isNaN(lyV) && lyV!==0) delta = ((v-lyV)/Math.abs(lyV))*100;
          }
          var valStr = isNaN(v) ? '\u2014' : fmt(v, c.type);
          var dEl = delta!==null ? '<div class="cell-delta '+(delta>=0?'up':'dn')+'">'+(delta>=0?'+':'')+delta.toFixed(1)+'%</div>' : '';
          return '<td><div class="cell-val">'+valStr+'</div>'+dEl+'</td>';
        }).join('') +
      '</tr>';
    }).join('');
    tbody.innerHTML = html || '<tr><td colspan="'+COLS.length+'" style="text-align:center;padding:32px;color:#94a3b8">No products match current filters.</td></tr>';

    /* Tfoot */
    var tfoot = document.getElementById('productFoot'); if (!tfoot) return;
    tfoot.innerHTML = '<tr class="tfoot-total">'+
      '<td>TOTAL / AVG <span style="font-size:9px;opacity:.6">('+rows.length+' products)</span></td>'+
      COLS.slice(1).map(function(c) {
        var vals = rows.map(function(r){return parseFloat(r[c.key]);}).filter(function(v){return !isNaN(v);});
        if (!vals.length) return '<td>\u2014</td>';
        var agg = c.isSum ? vals.reduce(function(a,b){return a+b;},0) : vals.reduce(function(a,b){return a+b;},0)/vals.length;
        return '<td>'+fmt(agg, c.type)+'</td>';
      }).join('')+'</tr>';
  }

  function _showEmpty() {
    var wrap = document.querySelector('.tbl-wrap');
    if (wrap) wrap.innerHTML =
      '<div style="padding:48px;text-align:center;color:#94a3b8">'+
        '<div style="font-size:13px;font-weight:600;margin-bottom:8px">No product data available</div>'+
        '<div style="font-size:12px;line-height:1.6">No product data found. Check your Databricks connection and table: upc_performance.</div>'+
      '</div>';
  }

  function exportCSV() {
    var rows = _filtered;
    var csv = COLS.map(function(c){return '"'+c.label+'"';}).join(',')+'\n';
    csv += rows.map(function(r){
      return COLS.map(function(c){
        var v = c.key==='product' ? r.product : r[c.key];
        return v!==undefined ? '"'+String(v).replace(/"/g,'""')+'"' : '""';
      }).join(',');
    }).join('\n');
    var a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = 'product_trends.csv';
    a.click();
  }

  function _esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function _cleanName(s){ return String(s||'').replace(/^\d+\s*[\u2013\u2014\-]\s*/,'').trim(); }

  return { init, search, filterDept, sortCol, exportCSV };
})();

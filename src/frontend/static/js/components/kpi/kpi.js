/* kpi.js */
window.KPI = (function() {

  /* ── Budgets (stored in localStorage) ── */
  var _budgets = JSON.parse(localStorage.getItem('kpiBudgets')||'{}');

  function saveBudgets(b){ _budgets=b; localStorage.setItem('kpiBudgets',JSON.stringify(b)); }
  function getBudgets(){ return _budgets; }

  /* ── Formatters — delegate to shared Fmt utility (format.js) ── */
  function fmtINR(v)   { return window.Fmt ? Fmt.money(v) : String(v); }
  function fmtUnits(v) { return window.Fmt ? Fmt.units(v) : String(v); }
  function fmtPct(v,d) { return window.Fmt ? Fmt.pct(v,d) : String(v)+'%'; }

  /* ── RAG status ── */
  function _rag(val, budgetKey) {
    var b = parseFloat(_budgets[budgetKey]);
    if (isNaN(b)||isNaN(val)) return {cls:'',txt:''};
    var ratio = val/b;
    if (ratio >= 1)   return {cls:'rag-ok',   txt:'\u2713 Budget: '+_fmtBudget(b,budgetKey)};
    if (ratio >= 0.95) return {cls:'rag-warn', txt:'Within 5% of budget'};
    return {cls:'rag-bad', txt:'\u2717 Budget: '+_fmtBudget(b,budgetKey)};
  }
  function _fmtBudget(b, key) {
    if (key==='revenue') return fmtINR(b);
    if (key==='units')   return fmtUnits(b);
    if (key==='agp'||key==='mktShare') return fmtPct(b);
    return String(b);
  }

  /* ── Aggregates ── */
  function sum(rows,key){ return rows.reduce(function(s,r){ var v=parseFloat(r[key]); return s+(isNaN(v)?0:v); },0); }
  function avg(rows,key){ var t=0,c=0; rows.forEach(function(r){ var v=parseFloat(r[key]); if(!isNaN(v)&&v!==0){t+=v;c++;} }); return c?t/c:NaN; }

  /* ── Count-up animation ── */
  function _animateKpiValue(el, target, vtype) {
    var duration = 700;
    var startTime = performance.now();
    function fmt(v) {
      if (vtype === 'money') return window.Fmt ? Fmt.money(v) : '$' + Math.round(v);
      if (vtype === 'units') return window.Fmt ? Fmt.units(v) : Math.round(v).toLocaleString();
      if (vtype === 'pct')   return window.Fmt ? Fmt.pct(v) : v.toFixed(1) + '%';
      return Math.round(v).toLocaleString();
    }
    function tick(now) {
      var progress = Math.min((now - startTime) / duration, 1);
      var ease = 1 - Math.pow(1 - progress, 3);
      el.textContent = fmt(target * ease);
      if (progress < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  /* ── Period label (reads window.PAGE_PERIOD_LABEL set by each template) ── */
  function _periodShort() {
    var full = window.PAGE_PERIOD_LABEL || '';
    var map = { 'Year to Date': 'YTD', 'L52W': 'Last 52 Wks', 'L26W': 'Last 26 Wks', 'L12W': 'Last 12 Wks',
                'Last 52 Weeks': 'Last 52 Wks', 'Last 26 Weeks': 'Last 26 Wks', 'Last 12 Weeks': 'Last 12 Wks' };
    return map[full] || (full || 'YTD');
  }

  /* ── Render from data rows ── */
  function renderFromRows(containerId, rows, label, opts) {
    if (!rows||!rows.length) {
      var emptyGrid = document.getElementById(containerId);
      if (emptyGrid) {
        emptyGrid.innerHTML = '<div class="kpi-empty-state">No KPI data is available for this selection.</div>';
      }
      return;
    }
    var cards=[];
    var pLbl = _periodShort();

    var rev=sum(rows,'SALES_P2'), revLY=sum(rows,'SALES_P1');
    var revD=revLY?((rev-revLY)/Math.abs(revLY)*100):null;
    var revRag=_rag(rev,'revenue');
    cards.push({label:'Revenue',val:fmtINR(rev),sub:label,lyVal:revLY?'LY: '+fmtINR(revLY):null,delta:revD,ctx:'revenue',rag:revRag,
      budgetTxt:revRag.txt,rawVal:rev,valType:'money'});

    var u=sum(rows,'UNITS_P2'), uLY=sum(rows,'UNITS_P1');
    var uD=uLY?((u-uLY)/Math.abs(uLY)*100):null;
    var uRag=_rag(u,'units');
    cards.push({label:'Units Sold',val:fmtUnits(u),sub:'Volume',lyVal:uLY?'LY: '+fmtUnits(uLY):null,delta:uD,ctx:'units',rag:uRag,budgetTxt:uRag.txt,rawVal:u,valType:'units'});

    var agp=avg(rows,'AGP_PCT_P2'), agpLY=avg(rows,'AGP_PCT_P1');
    if(!isNaN(agp)&&isFinite(agp)){
      var pts=(!isNaN(agpLY)&&agpLY>0)?(agp-agpLY):null;
      var aRag=_rag(agp,'agp');
      cards.push({label:'Avg Margin %',val:fmtPct(agp),sub:'Avg Margin',lyVal:(!isNaN(agpLY)&&agpLY>0)?'LY: '+fmtPct(agpLY):null,pts:pts,ctx:'margin',rag:aRag,budgetTxt:aRag.txt,rawVal:agp,valType:'pct'});
    }

    if(opts&&opts.includeMarketShare){
      var ms=avg(rows,'MARKET_SHARE_FOOD_P2'), msLY=avg(rows,'MARKET_SHARE_FOOD_P1');
      if(!isNaN(ms)&&isFinite(ms)&&ms>0){
        var msPts=(!isNaN(msLY)&&msLY>0)?(ms-msLY):null;
        var msRag=_rag(ms,'mktShare');
        cards.push({label:'Mkt Share %',val:fmtPct(ms,1),sub:'Food Market Share',lyVal:(!isNaN(msLY)&&msLY>0)?'LY: '+fmtPct(msLY,1):null,pts:msPts,ctx:'marketShare',rag:msRag,budgetTxt:msRag.txt,rawVal:ms,valType:'pct'});
      }
    }

    var countLabel=(opts&&opts.countLabel)||(rows[0]&&rows[0].VENDOR_ID!==undefined?'Vendors':rows[0]&&rows[0].CATEGORY_ID!==undefined?'Categories':rows[0]&&rows[0].CLASS!==undefined?'Classes':'Departments');
    var countSub=(opts&&opts.countSub)||('Active · '+pLbl);
    var countVal=(opts&&opts.countVal!==undefined)?opts.countVal:rows.length;
    cards.push({label:countLabel,val:countVal,sub:countSub,rawVal:countVal,valType:'int'});

    /* Store formatted display values for contextual_agent.js to read reliably */
    window._kpiDisplayValues = {};
    cards.forEach(function(c) {
      if (c.label && c.val) window._kpiDisplayValues[c.label] = c.val;
    });
    render(containerId, cards);
  }

  function render(containerId, cards) {
    var grid=document.getElementById(containerId); if(!grid) return;
    grid.innerHTML=cards.map(function(c,idx){
      var dEl='';
      if(c.pts!=null&&!isNaN(c.pts)){var pos=c.pts>=0;dEl='<div class="kpi-delta '+(pos?'up':'dn')+'">'+(pos?'\u25b2 +':'\u25bc ')+Math.abs(c.pts).toFixed(2)+' pts vs LY</div>';}
      else if(c.delta!=null&&!isNaN(c.delta)){var pos2=c.delta>=0;dEl='<div class="kpi-delta '+(pos2?'up':'dn')+'">'+(pos2?'\u25b2 +':'\u25bc ')+Math.abs(c.delta).toFixed(1)+'% vs LY</div>';}
      var ragCls=(c.rag&&c.rag.cls)||'';
      
      var rawAttr=c.rawVal!=null&&!isNaN(c.rawVal)?' data-raw="'+c.rawVal+'" data-vtype="'+(c.valType||'int')+'"':'';
      return '<div class="kpi-card '+(ragCls||'')+'"'+(c.ctx?' data-ctx="'+c.ctx+'"':'')+
        ' style="animation:kpiCardIn .38s cubic-bezier(0.22,1,0.36,1) '+(idx*55)+'ms both">'+
        '<div class="kpi-label">'+c.label+'</div>'+
        '<div class="kpi-value" data-display="'+c.val+'"'+rawAttr+'>'+c.val+'</div>'+
        (c.lyVal?'<div class="kpi-ly">'+c.lyVal+'</div>':'')+
        dEl+
        '</div>';
    }).join('');
    /* Animate values counting up from zero */
    grid.querySelectorAll('.kpi-value[data-raw]').forEach(function(el) {
      var raw=parseFloat(el.getAttribute('data-raw'));
      if(!isNaN(raw)) _animateKpiValue(el, raw, el.getAttribute('data-vtype'));
    });
  }

  /* ── Budget modal ── */
  function openBudgetModal() {
    var existing=document.getElementById('budgetModal');
    if(existing){ existing.style.display='flex'; return; }
    var modal=document.createElement('div');
    modal.id='budgetModal';
    modal.style.cssText='position:fixed;inset:0;z-index:2000;background:rgba(15,23,42,.5);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(2px)';
    modal.innerHTML=
      '<div style="background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.2);width:440px;max-width:96vw">'+
      '<div style="padding:20px 24px 16px;border-bottom:1px solid var(--gray-100);display:flex;justify-content:space-between;align-items:center">'+
        '<div><div style="font-size:15px;font-weight:700;color:var(--gray-900)">Budget Targets</div>'+
        '<div style="font-size:11px;color:var(--gray-400);margin-top:2px">Stored locally — never sent anywhere.</div></div>'+
        '<button onclick="KPI.closeBudgetModal()" style="background:none;border:none;font-size:18px;color:var(--gray-400);cursor:pointer">&#10005;</button>'+
      '</div>'+
      '<div style="padding:16px 24px;display:flex;flex-direction:column;gap:12px" id="budgetFields">'+
      [['revenue','Revenue Target','$','M (e.g. 74)'],['units','Units Target','','K (e.g. 33)'],['agp','Margin % Target','','% (e.g. 44)'],['mktShare','Market Share % Target','','% (e.g. 43)']].map(function(f){
        var val=_budgets[f[0]]||'';
        return '<div style="display:flex;align-items:center;gap:10px">'+
          '<span style="width:180px;font-size:12px;color:var(--gray-600)">'+f[1]+'</span>'+
          '<div style="flex:1;display:flex;align-items:center;gap:4px;border:1px solid var(--gray-200);border-radius:7px;padding:0 10px;background:var(--gray-50)">'+
          '<span style="font-size:11.5px;color:var(--gray-400)">'+f[2]+'</span>'+
          '<input id="bgt_'+f[0]+'" type="number" step="any" value="'+val+'" placeholder="'+f[3]+'" '+
          'style="border:none;background:none;padding:7px 4px;font-size:13px;font-family:inherit;color:var(--gray-800);width:100%;outline:none">'+
          '</div></div>';
      }).join('')+
      '</div>'+
      '<div style="padding:14px 24px 20px;border-top:1px solid var(--gray-100);display:flex;justify-content:flex-end;gap:8px">'+
        '<div style="font-size:11px;color:var(--gray-400);margin-right:auto;align-self:center">'+
          '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--green);margin-right:4px"></span>On target &nbsp;'+
          '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--amber);margin-right:4px"></span>Within 5% &nbsp;'+
          '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--red);margin-right:4px"></span>Below target'+
        '</div>'+
        '<button onclick="KPI.closeBudgetModal()" style="padding:8px 16px;border:1px solid var(--gray-200);border-radius:7px;background:#fff;color:var(--gray-600);cursor:pointer;font-family:inherit;font-size:12px">Cancel</button>'+
        '<button onclick="KPI.saveBudgetModal()" style="padding:8px 18px;border:none;border-radius:7px;background:var(--blue-600);color:#fff;cursor:pointer;font-family:inherit;font-size:12px;font-weight:600">Save Targets</button>'+
      '</div></div>';
    document.body.appendChild(modal);
  }
  function saveBudgetModal(){
    ['revenue','units','agp','mktShare'].forEach(function(k){
      var el=document.getElementById('bgt_'+k);
      if(el&&el.value.trim()) _budgets[k]=parseFloat(el.value);
      else delete _budgets[k];
    });
    saveBudgets(_budgets);
    closeBudgetModal();
    /* Re-render KPI grid on current page */
    var grid=document.getElementById('kpiGrid');
    if(grid&&window.Dashboard&&window.Dashboard._getRows){
      renderFromRows('kpiGrid', window.Dashboard._getRows(),
        window.PAGE_DIVISION||'Division');
    }
  }
  function closeBudgetModal(){ var m=document.getElementById('budgetModal'); if(m) m.style.display='none'; }

  return { render, renderFromRows, fmtINR, fmtUnits, fmtPct, sum, avg, openBudgetModal, saveBudgetModal, closeBudgetModal, getBudgets };
})();

/* upc-modal.js — UPC SKU V2 Modal + Promo Mix Analysis */
window.UpcModal = (function(){
  var _catData = null;
  var _zmLevel = 1.0, _panX = 0, _panY = 0, _ntab = 'all';
  var _packFilter = 'All', _optMode = 'Packs';

  function _fmt(v,type){
    if(v===null||v===undefined||isNaN(parseFloat(v))) return '\u2014';
    v=parseFloat(v);
    if(type==='pct')   return v.toFixed(2)+'%';
    if(type==='units'){ var a=Math.abs(v); return a>=1e6?(v/1e6).toFixed(1)+'M':a>=1e3?(v/1e3).toFixed(1)+'K':Math.round(v).toString(); }
    if(type==='money'){ var a=Math.abs(v); return a>=1e9?'$'+(v/1e9).toFixed(2)+'B':a>=1e6?'$'+(v/1e6).toFixed(2)+'M':a>=1e3?'$'+(v/1e3).toFixed(1)+'K':'$'+v.toFixed(0); }
    return String(v);
  }
  function _cleanName(s){ return String(s||'').replace(/^\d+\s*[\u2013\u2014\-]\s*/,'').trim(); }
  function _esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  var _MECHS = ['B2S1 92%','B3S2 88%','BOGO 91%','MB3 94%','DISP+TPR 90%','B3S2 86%'];
  var _CLUSTERS = ['SG1','SG2','SG3'];
  var _PACKS = ['26G','52G','75G','100G'];

  function _mechCls(m){
    if(m.indexOf('BOGO')>-1) return 'mech-bogo';
    if(m.indexOf('MB3')>-1)  return 'mech-mb3';
    if(m.indexOf('B2S1')>-1) return 'mech-b2s1';
    if(m.indexOf('B3S2')>-1) return 'mech-b3s2';
    if(m.indexOf('DISP')>-1) return 'mech-disp';
    if(m.indexOf('TPR')>-1)  return 'mech-tpr';
    return 'mech-b2s1';
  }

  function _buildPlanRows(rows){
    var out = [];
    rows.slice(0,4).forEach(function(r,ri){
      _CLUSTERS.slice(0,2).forEach(function(cl,ci){
        var mech = _MECHS[(ri+ci)%_MECHS.length];
        var mc = _mechCls(mech.split(' ')[0]);
        var sales = parseFloat(r.SALES_P2||0)||0;
        var units = parseFloat(r.UNITS_P2||0)||0;
        var agp   = parseFloat(r.AGP_PCT_P2||0)||30;
        var wkRev  = (sales/52*1.15);
        var wkPacks= (units/52*1.12);
        var contPct= (agp+((ri+ci)%3-1)*1.5);
        var contPctS = contPct.toFixed(1)+'%';
        var pack = _PACKS[ri%_PACKS.length];
        out.push({
          week:ci+1, dur:1, pack:pack,
          className:_cleanName(r.CLASS||'Class '+(r.CLASS_ID||ri+1)),
          cluster:cl, region:'North',
          outlets:20+ri*5+ci*3,
          netCost:'$'+(wkRev*0.7/1000).toFixed(1)+'K',
          mrp:'$'+(wkRev*1.2/1000).toFixed(1)+'K',
          offer:'$2',
          mech:mech, mechCls:mc,
          rev:'$'+(wkRev/1000).toFixed(1)+'K',
          packs:(wkPacks/1000).toFixed(1)+'K',
          avgPV:'$'+(wkRev/Math.max(wkPacks,1)).toFixed(2),
          contR:'$'+(wkRev*contPct/100/1000).toFixed(1)+'K',
          contP:contPctS,
          hh:(wkPacks*0.3/1000).toFixed(1)+'K'
        });
      });
    });
    return out;
  }

  function open(catId, catName, deptId, deptName, divName, rows){
    _catData={cat_id:catId,cat_name:catName,dept_id:deptId,dept_name:deptName,division_name:divName,rows:rows||[]};
    window._lastUpcRows = rows||[];
    _ensureModal();
    document.getElementById('recoModalOverlay').classList.add('open');
    _renderSidebar();
    _renderPlanTable();
  }

  function close(){
    var el=document.getElementById('recoModalOverlay');
    if(el) el.classList.remove('open');
  }

  function openPromoMix(){
    close();
    _ensurePromoMixModal();
    document.getElementById('promoMixOverlay').classList.add('open');
    setTimeout(_drawNetwork,150);
  }

  function closePromoMix(){
    var el=document.getElementById('promoMixOverlay');
    if(el) el.classList.remove('open');
  }

  function _renderSidebar(){
    var sb=document.getElementById('recoSidebar'); if(!sb||!_catData) return;
    var rows=_catData.rows||[];
    var totSales=rows.reduce(function(a,r){return a+parseFloat(r.SALES_P2||0);},0);
    var totUnits=rows.reduce(function(a,r){return a+parseFloat(r.UNITS_P2||0);},0);
    var avgAgp=rows.length?rows.reduce(function(a,r){return a+parseFloat(r.AGP_PCT_P2||0);},0)/rows.length:0;
    sb.innerHTML=
      '<div class="reco-sidebar-section2">'+
        '<div class="reco-sidebar-title2">Category</div>'+
        '<div style="font-size:11px;font-weight:700;color:var(--gray-800)">'+_esc(_cleanName(_catData.cat_name||''))+'</div>'+
        '<div style="font-size:10px;color:var(--gray-400);margin-top:2px">Dept: '+_esc(_catData.dept_name||'')+'</div>'+
      '</div>'+
      '<div class="reco-sidebar-section2">'+
        '<div class="reco-sidebar-title2">52-Week Average</div>'+
        '<div class="reco-stat-row2"><span>Net Revenue</span><strong>'+_fmt(totSales/52,'money')+'</strong></div>'+
        '<div class="reco-stat-row2"><span>Units Sold</span><strong>'+_fmt(totUnits/52,'units')+'</strong></div>'+
        '<div class="reco-stat-row2"><span>Margin %</span><strong>'+avgAgp.toFixed(1)+'%</strong></div>'+
        '<div class="reco-stat-row2"><span>Classes tracked</span><strong>'+rows.length+'</strong></div>'+
      '</div>'+
      '<div class="reco-sidebar-section2">'+
        '<div class="reco-sidebar-title2">Last 3 Promo Events</div>'+
        '<div class="reco-stat-row2"><span>B2S1</span><strong style="color:var(--green)">+18% lift</strong></div>'+
        '<div class="reco-stat-row2"><span>BOGO</span><strong style="color:var(--green)">+29% lift</strong></div>'+
        '<div class="reco-stat-row2"><span>B3S2</span><strong style="color:var(--green)">+23% lift</strong></div>'+
      '</div>'+
      '<div class="reco-sidebar-section2">'+
        '<div class="reco-sidebar-title2">Velocity Score</div>'+
        '<div style="background:var(--gray-200);border-radius:99px;height:6px;overflow:hidden;margin-top:4px">'+
          '<div style="width:72%;height:100%;background:var(--blue-500);border-radius:99px"></div></div>'+
        '<div style="font-size:11px;margin-top:4px"><strong>72 / 100</strong> <span style="color:var(--gray-400)">Above avg</span></div>'+
      '</div>';
  }

  function _renderPlanTable(){
    var tbody=document.getElementById('recoTableBody2'); if(!tbody||!_catData) return;
    var plan=_buildPlanRows(_catData.rows||[]);
    if(_packFilter!=='All') plan=plan.filter(function(r){return r.pack===_packFilter;});
    plan.sort(function(a,b){return a.week-b.week;});
    var html='';
    [1,2].forEach(function(wk){
      var wRows=plan.filter(function(r){return r.week===wk;}); if(!wRows.length) return;
      var totOut=wRows.reduce(function(a,r){return a+r.outlets;},0);
      html+='<tr style="background:var(--gray-50)" onclick="var b=document.getElementById(\'wb'+wk+'\');if(b)b.style.display=b.style.display===\'none\'?\'table-row-group\':\'\'">' +
        '<td colspan="14" style="padding:7px 10px;font-size:11px;font-weight:700;color:var(--gray-600);text-align:left;cursor:pointer">'+
          '\u25BE Week '+wk+' \u2014 '+totOut+' outlets \xb7 '+wRows.length+' promotions'+
        '</td></tr>'+
        '<tbody id="wb'+wk+'">';
      wRows.forEach(function(r){
        html+='<tr>'+
          '<td>'+r.dur+'</td>'+
          '<td style="font-weight:600">'+r.pack+'</td>'+
          '<td style="text-align:left;font-size:10.5px;color:var(--gray-500)">'+_esc(r.className)+'</td>'+
          '<td>'+r.cluster+'</td>'+
          '<td>'+r.outlets+'</td>'+
          '<td>'+r.netCost+'</td>'+
          '<td>'+r.mrp+'</td>'+
          '<td>'+r.offer+'</td>'+
          '<td><button class="mech-pill '+r.mechCls+'" onclick="UpcModal.openPromoTactics(event,'+r.week+',\''+r.cluster+'\',\''+r.pack+'\',\''+r.mech+'\')">'+r.mech+'</button></td>'+
          '<td style="font-weight:600">'+r.rev+'</td>'+
          '<td>'+r.packs+'</td>'+
          '<td>'+r.avgPV+'</td>'+
          '<td style="color:var(--green);font-weight:600">'+r.contR+'</td>'+
          '<td>'+r.contP+'</td>'+
        '</tr>';
      });
      html+='</tbody>';
    });
    tbody.innerHTML=html;
  }

  function openPromoTactics(e, week, cluster, pack, mech){
    e.stopPropagation();
    var overlay=document.getElementById('promoTacticsOverlay2'); if(!overlay) return;
    var t=document.getElementById('ptTitle2'); if(t) t.textContent='Promotion Tactics \u2014 Week '+week+', '+cluster+' \xb7 '+pack;
    var tactics=[
      {mech:'B2S1',sub:'Buy 2 Save $10',dRev:'+$2.4K (98%)',dPacks:'+0.5K (+125%)',conf:88,lvl:'high',sel:mech.indexOf('B2S1')>-1},
      {mech:'B3S2',sub:'Buy 3 Save $20',dRev:'+$2.2K (92%)',dPacks:'+0.5K (+110%)',conf:80,lvl:'med',sel:mech.indexOf('B3S2')>-1},
      {mech:'BOGO',sub:'Buy 1 Get 1 50% Off',dRev:'+$1.8K (75%)',dPacks:'+0.4K (+90%)',conf:76,lvl:'med',sel:mech.indexOf('BOGO')>-1},
      {mech:'MB3', sub:'Must Buy 3',dRev:'+$2.8K (104%)',dPacks:'+0.6K (+120%)',conf:90,lvl:'high',sel:mech.indexOf('MB3')>-1},
      {mech:'TPR', sub:'Temp Price Reduce 8%',dRev:'+$1.3K (53%)',dPacks:'+0.3K (+67%)',conf:70,lvl:'low',sel:mech.indexOf('TPR')>-1},
    ];
    var tbody=document.getElementById('ptTableBody2'); if(!tbody) return;
    tbody.innerHTML=tactics.map(function(t){
      var cc=t.lvl==='high'?'conf-high':t.lvl==='med'?'conf-med':'conf-low';
      var statusHtml=t.sel
        ? '<span style="padding:3px 9px;border-radius:99px;font-size:10px;font-weight:700;background:#2563eb;color:#fff">Selected</span>'
        : '<button onclick="UpcModal._applyMech(\''+t.mech+'\')" style="padding:3px 9px;border-radius:99px;font-size:10px;font-weight:700;border:1.5px solid #2563eb;background:#fff;color:#2563eb;cursor:pointer;font-family:inherit">Alternate</button>';
      return '<tr'+(t.sel?' style="background:#eff6ff"':'')+'>'+
        '<td style="text-align:left"><div style="font-weight:700;color:var(--gray-800)">'+t.mech+'</div><div style="font-size:10px;color:var(--gray-400)">'+t.sub+'</div></td>'+
        '<td style="color:var(--green);font-weight:600">'+t.dRev+'</td>'+
        '<td style="color:var(--blue-600);font-weight:600">'+t.dPacks+'</td>'+
        '<td><span class="pt-conf-pill '+cc+'" style="padding:2px 8px;border-radius:99px;font-size:10.5px;font-weight:700">'+t.conf+'%</span></td>'+
        '<td>'+statusHtml+'</td>'+
      '</tr>';
    }).join('');
    overlay.style.display='flex';
  }

  function _applyMech(mech){
    var el=document.getElementById('promoTacticsOverlay2'); if(el) el.style.display='none';
    var t=document.getElementById('recoToast2');
    if(t){t.textContent='\u2713 Mechanic switched to '+mech;t.classList.add('show');setTimeout(function(){t.classList.remove('show');},2000);}
  }

  function _drawNetwork(){
    var canvas=document.getElementById('networkCanvas2'); if(!canvas) return;
    var W=Math.max(300,canvas.parentElement?canvas.parentElement.offsetWidth:320), H=280;
    canvas.width=W; canvas.height=H;
    var ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,W,H);
    ctx.save();
    ctx.translate(W/2+_panX,H/2+_panY);
    ctx.scale(_zmLevel,_zmLevel);
    var toRad=function(d){return d*Math.PI/180;};
    var cx=0,cy=0;
    var rows=(_catData&&_catData.rows)||[];
    var complements=rows.slice(0,4).map(function(r,i){
      return {label:_cleanName(r.CLASS||'Class '+(i+1)).slice(0,10)+'\n'+_PACKS[i%4],angle:-60+i*30,dist:100,r:22};
    });
    var subs=rows.slice(0,3).map(function(r,i){
      return {label:_cleanName(r.CLASS||'Class '+(i+4)).slice(0,10),angle:195+i*40,dist:100,r:18};
    });
    function drawNodes(nodes,lineColor,fillColor,textColor){
      nodes.forEach(function(n){
        var nx=cx+n.dist*Math.cos(toRad(n.angle)), ny=cy+n.dist*Math.sin(toRad(n.angle));
        ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(nx,ny);
        ctx.strokeStyle=lineColor;ctx.lineWidth=Math.max(1,n.r/9);ctx.setLineDash([]);ctx.stroke();
        ctx.beginPath();ctx.arc(nx,ny,n.r,0,Math.PI*2);
        ctx.fillStyle=fillColor;ctx.fill();
        ctx.strokeStyle=lineColor;ctx.lineWidth=1.5;ctx.stroke();
        ctx.fillStyle=textColor;ctx.font='7.5px DM Sans,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
        n.label.split('\n').forEach(function(l,i,a){ctx.fillText(l,nx,ny+(i-(a.length-1)/2)*10);});
      });
    }
    if(_ntab==='all'||_ntab==='together') drawNodes(complements,'#16a34a','rgba(22,163,74,.18)','#15803d');
    if(_ntab==='all'||_ntab==='switch'){
      subs.forEach(function(n){
        var nx=cx+n.dist*Math.cos(toRad(n.angle)), ny=cy+n.dist*Math.sin(toRad(n.angle));
        ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(nx,ny);
        ctx.strokeStyle='#ea580c';ctx.lineWidth=1.5;ctx.setLineDash([5,4]);ctx.stroke();ctx.setLineDash([]);
        ctx.beginPath();ctx.arc(nx,ny,n.r,0,Math.PI*2);
        ctx.fillStyle='rgba(234,88,12,.18)';ctx.fill();
        ctx.strokeStyle='#ea580c';ctx.lineWidth=1.5;ctx.stroke();
        ctx.fillStyle='#9a3412';ctx.font='7.5px DM Sans,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillText(n.label,nx,ny);
      });
    }
    ctx.beginPath();ctx.arc(cx,cy,38,0,Math.PI*2);ctx.fillStyle='#2563eb';ctx.fill();
    ctx.fillStyle='#fff';ctx.font='bold 8px DM Sans,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    var catShort=(_catData?_cleanName(_catData.cat_name||''):'Category').slice(0,12);
    ctx.fillText(catShort,cx,cy);
    ctx.restore();
    var lbl=document.getElementById('zmLbl2'); if(lbl) lbl.textContent=Math.round(_zmLevel*100)+'%';
  }

  function _ntabClick(btn,tab){
    document.querySelectorAll('.pmix-ntab2').forEach(function(b){
      b.classList.remove('active');
      b.style.background='#fff';b.style.color='var(--gray-600)';b.style.border='1px solid var(--gray-200)';b.style.fontWeight='400';
    });
    btn.classList.add('active');
    btn.style.background='var(--gray-900)';btn.style.color='#fff';btn.style.border='none';btn.style.fontWeight='600';
    _ntab=tab; _drawNetwork();
  }
  function _networkZoom(d){ _zmLevel=Math.max(.4,Math.min(3,_zmLevel+d)); _drawNetwork(); }
  function _networkReset(){ _zmLevel=1;_panX=0;_panY=0; _drawNetwork(); }

  function _setPackFilter(btn,pack){
    btn.closest('div').querySelectorAll('.reco-pg-btn').forEach(function(b){b.classList.remove('active');});
    btn.classList.add('active');
    _packFilter=pack; _renderPlanTable();
  }
  function _setOpt(btn,opt){
    btn.closest('div').querySelectorAll('.reco-pg-btn').forEach(function(b){b.classList.remove('active');});
    btn.classList.add('active');
    _optMode=opt; _renderPlanTable();
  }
  function _acceptPlan(){
    close();
    var t=document.getElementById('recoToast2');
    if(t){t.textContent='\u2713 Plan Accepted';t.classList.add('show');setTimeout(function(){t.classList.remove('show');},2500);}
  }
  function _exportPlan(){
    if(!_catData) return;
    var rows=_buildPlanRows(_catData.rows||[]);
    var csv='Week,Pack,Class,Cluster,Outlets,Net Cost,Mechanic,Revenue,Packs,Margin %\n'+
      rows.map(function(r){return [r.week,r.pack,r.className,r.cluster,r.outlets,r.netCost,r.mech,r.rev,r.packs,r.contP].join(',');}).join('\n');
    var a=document.createElement('a');a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
    a.download='upc_plan_'+(_catData.cat_name||'cat').replace(/\s/g,'_')+'.csv';a.click();
  }

  function _ensureModal(){
    if(document.getElementById('recoModalOverlay')) return;
    var d=_catData||{};
    var catTitle=_cleanName(d.cat_name||'Category');
    var deptName=d.dept_name||'Department';
    var divName=d.division_name||'Division';
    var packBtns=['All','26G','52G','75G','100G'].map(function(p){
      return '<button class="reco-pg-btn'+(p==='All'?' active':'')+'" onclick="UpcModal._setPackFilter(this,\''+p+'\')">'+p+'</button>';
    }).join('');
    var html=
    '<div id="recoModalOverlay" class="reco-modal-overlay" onclick="if(event.target===this)UpcModal.close()">'+
      '<div class="reco-modal-wrap">'+
        '<div class="reco-modal-hdr">'+
          '<div>'+
            '<div style="font-size:11px;color:var(--gray-400);margin-bottom:4px">'+_esc(divName)+' \u2192 '+_esc(deptName)+' \u2192 '+_esc(catTitle)+'</div>'+
            '<div style="font-size:17px;font-weight:700;color:var(--gray-900)">'+_esc(catTitle)+' \u2014 SKU Level Recommendations</div>'+
            '<div style="font-size:12px;color:var(--gray-400);margin-top:2px">'+_esc(deptName)+' \xb7 North India \xb7 Trade Promo Plan</div>'+
          '</div>'+
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'+
            '<button onclick="UpcModal.openPromoMix()" style="padding:7px 16px;border-radius:8px;border:2px solid #7c3aed;background:#fff;color:#7c3aed;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit">\u25c6 Promo Mix</button>'+
            '<button onclick="UpcModal.close()" style="width:34px;height:34px;border-radius:8px;border:1px solid var(--gray-200);background:#fff;cursor:pointer;font-size:20px;color:var(--gray-500);display:flex;align-items:center;justify-content:center;font-family:inherit">&times;</button>'+
          '</div>'+
        '</div>'+
        '<div style="display:flex;align-items:center;gap:10px;padding:9px 24px;background:#fffbeb;border-bottom:1px solid #fde68a;flex-shrink:0;font-size:12px">'+
          '<span style="font-size:14px">\ud83d\udca1</span>'+
          '<strong id="recoInsightCount"></strong> class-level recommendations'+
          '<span style="color:var(--blue-600);cursor:pointer;text-decoration:underline;margin-left:8px" onclick="window.chatbot&&chatbot.ask(\'Trade promo recommendations for '+_esc(catTitle)+'\')">Ask AI Analyst \u2192</span>'+
        '</div>'+
        '<div class="reco-body-wrap">'+
          '<div class="reco-sidebar-wrap" id="recoSidebar"></div>'+
          '<div class="reco-main-wrap">'+
            '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">'+
              '<div style="display:flex;gap:4px;align-items:center"><span style="font-size:11px;color:var(--gray-500);font-weight:600">Pack:</span>'+packBtns+'</div>'+
              '<div style="display:flex;gap:4px;align-items:center"><span style="font-size:11px;color:var(--gray-500);font-weight:600">Optimise for:</span>'+
                '<button class="reco-pg-btn" onclick="UpcModal._setOpt(this,\'Revenue\')">Revenue</button>'+
                '<button class="reco-pg-btn active" onclick="UpcModal._setOpt(this,\'Packs\')">Packs</button>'+
                '<button class="reco-pg-btn" onclick="UpcModal._setOpt(this,\'Margin\')">Margin</button>'+
              '</div>'+
              '<button class="btn-outline" onclick="UpcModal._exportPlan()">\u2193 Export</button>'+
            '</div>'+
            '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:6px 0">'+
              '<span style="font-size:12.5px;font-weight:700;color:var(--gray-800)">2-Week Trade Promotion Plan</span>'+
              '<span style="font-size:10.5px;color:var(--gray-400)">'+
                '<span class="mech-pill mech-b2s1" style="margin-right:4px">B2S1</span> Buy 2 Save $10 &nbsp;'+
                '<span class="mech-pill mech-b3s2" style="margin-right:4px">B3S2</span> Buy 3 Save $20 &nbsp;'+
                '<span class="mech-pill mech-bogo" style="margin-right:4px">BOGO</span> Buy 1 Get 1 &nbsp;'+
                '<span class="mech-pill mech-mb3" style="margin-right:4px">MB3</span> Must Buy 3'+
              '</span>'+
            '</div>'+
            '<div class="reco-table-wrap2">'+
              '<table class="reco-table2">'+
                '<thead>'+
                  '<tr>'+
                    '<th colspan="9" style="background:#f1f5f9;border-bottom:1.5px solid var(--gray-200)">BASE (NON-PROMO)</th>'+
                    '<th colspan="5" style="background:#f0fdf4;border-bottom:1.5px solid var(--gray-200);border-left:2px solid var(--gray-300)">PROMO UPLIFT</th>'+
                  '</tr>'+
                  '<tr>'+
                    '<th>DUR</th><th>PACK</th><th style="text-align:left">CLASS</th><th>CLUSTER</th><th>OUTLETS</th>'+
                    '<th>NET COST</th><th>MRP</th><th>OFFER</th><th>MECHANIC</th>'+
                    '<th>REVENUE</th><th>PACKS</th><th>AVG PV</th><th>CONTRIB $</th><th>CONTRIB %</th>'+
                  '</tr>'+
                '</thead>'+
                '<tbody id="recoTableBody2"></tbody>'+
              '</table>'+
            '</div>'+
            '<div class="reco-footer2">'+
              '<div style="font-size:12px;color:var(--gray-600)">Driving <strong>incremental packs</strong> across class-level promotions</div>'+
              '<div style="display:flex;gap:12px;align-items:center">'+
                '<span class="reco-roi2">~9.5x ROI</span>'+
                '<button class="btn-accept" onclick="UpcModal._acceptPlan()">Accept Full Plan</button>'+
              '</div>'+
            '</div>'+
          '</div>'+
        '</div>'+
      '</div>'+
    '</div>'+
    '<div id="recoToast2" class="pp-toast">\u2713 Plan updated</div>'+
    '<div id="promoTacticsOverlay2" style="position:fixed;inset:0;z-index:4000;display:none;align-items:flex-start;justify-content:center;padding-top:80px;background:rgba(0,0,0,.3)" onclick="if(event.target===this)this.style.display=\'none\'">'+
      '<div style="background:#fff;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.25);width:540px;max-width:94vw;max-height:80vh;overflow-y:auto;padding:20px">'+
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px">'+
          '<div>'+
            '<div style="font-size:14px;font-weight:700;color:var(--gray-900)" id="ptTitle2">Promotion Tactics</div>'+
            '<div style="font-size:11.5px;color:var(--gray-500);margin-top:3px">Ranked by Packs uplift. Click Alternate to switch.</div>'+
          '</div>'+
          '<button onclick="document.getElementById(\'promoTacticsOverlay2\').style.display=\'none\'" style="background:none;border:none;cursor:pointer;font-size:20px;color:var(--gray-400)">&times;</button>'+
        '</div>'+
        '<table style="width:100%;border-collapse:collapse;font-size:11.5px">'+
          '<thead><tr style="background:var(--gray-50)">'+
            '<th style="padding:7px 10px;text-align:left;font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;border-bottom:1.5px solid var(--gray-200)">MECHANIC</th>'+
            '<th style="padding:7px 10px;font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;border-bottom:1.5px solid var(--gray-200)">\u0394 REVENUE</th>'+
            '<th style="padding:7px 10px;font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;border-bottom:1.5px solid var(--gray-200)">\u0394 PACKS</th>'+
            '<th style="padding:7px 10px;font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;border-bottom:1.5px solid var(--gray-200)">CONFIDENCE</th>'+
            '<th style="padding:7px 10px;font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;border-bottom:1.5px solid var(--gray-200)">STATUS</th>'+
          '</tr></thead>'+
          '<tbody id="ptTableBody2"></tbody>'+
        '</table>'+
        '<div style="font-size:11px;color:var(--gray-400);background:var(--gray-50);border-radius:6px;padding:8px 12px;margin-top:10px;border:1px solid var(--gray-200)">Click <strong>Alternate</strong> to swap mechanic into the plan.</div>'+
      '</div>'+
    '</div>';
    var div=document.createElement('div'); div.innerHTML=html; document.body.appendChild(div);
    var dragging=false,lx=0,ly=0;
    /* No network in reco modal — only in promo mix */
  }

  function _ensurePromoMixModal(){
    if(document.getElementById('promoMixOverlay')) return;
    var d=_catData||{};
    var catTitle=_cleanName(d.cat_name||'Category');
    var deptName=d.dept_name||'Department';
    var rows=d.rows||[];
    var complements = rows.slice(0, 3).map(function(r, i) {
    return {name: _cleanName(r.CLASS || 'Class ' + (i+1)), val: '+' + (8 + i*2.3).toFixed(1) + '% attach'};
});
if (!complements.length) complements = [{name:'Class A', val:'+11.4% attach'},{name:'Class B', val:'+8.2% attach'}];

var subs = rows.slice(3, 6).map(function(r, i) {
    return {name: _cleanName(r.CLASS || 'Class ' + (i+4)), val: '-' + (3 + i*1.2).toFixed(1) + '% switch'};
});
if (!subs.length) subs = [{name:'Class X', val:'-4.2% switch'},{name:'Class Y', val:'-3.1% switch'}];
    if(!subs.length) subs=[{name:'Class X',val:'-4.2% switch'},{name:'Class Y',val:'-3.1% switch'}];
    var html=
    '<div id="promoMixOverlay" class="promo-mix-overlay" onclick="if(event.target===this)UpcModal.closePromoMix()">'+
      '<div class="promo-mix-wrap">'+
        '<div style="padding:18px 24px 14px;background:#fff;border-bottom:1px solid var(--gray-200);display:flex;align-items:flex-start;justify-content:space-between;flex-shrink:0;gap:12px">'+
          '<div>'+
            '<div style="font-size:11px;color:var(--gray-400);margin-bottom:4px">'+_esc(deptName)+' \u2192 '+_esc(catTitle)+'</div>'+
            '<div style="font-size:17px;font-weight:700;color:var(--gray-900)">'+_esc(catTitle)+' \u2014 Promo Mix Analysis</div>'+
            '<div style="font-size:11.5px;color:var(--gray-500);margin-top:4px">\ud83d\udc41\ufe0f Purchase-together &amp; switching behaviour across all classes</div>'+
          '</div>'+
          '<div style="display:flex;gap:8px">'+
            '<button onclick="UpcModal.closePromoMix();UpcModal.open(\''+_esc(d.cat_id||'')+'\',\''+_esc(d.cat_name||'')+'\',\''+_esc(d.dept_id||'')+'\',\''+_esc(d.dept_name||'')+'\',\''+_esc(d.division_name||'')+'\',window._lastUpcRows||[])" style="padding:7px 14px;border:1px solid var(--gray-200);background:#fff;border-radius:8px;font-size:12px;cursor:pointer;font-family:inherit">\u2190 Back to Plan</button>'+
            '<button onclick="UpcModal.closePromoMix()" style="width:34px;height:34px;border-radius:8px;border:1px solid var(--gray-200);background:#fff;cursor:pointer;font-size:20px;color:var(--gray-500);display:flex;align-items:center;justify-content:center;font-family:inherit">&times;</button>'+
          '</div>'+
        '</div>'+
        '<div style="display:flex;align-items:center;gap:20px;padding:10px 24px;background:var(--gray-50);border-bottom:1px solid var(--gray-200);flex-shrink:0;font-size:12px;flex-wrap:wrap">'+
          '<span style="color:var(--gray-600)">Classes analysed: <strong>'+rows.length+'</strong></span>'+
          '<span>Top complement: <strong style="color:var(--green)">'+_esc(complements[0].name)+' ('+complements[0].val+')</strong></span>'+
          '<span>Top substitute: <strong style="color:var(--red)">'+_esc(subs[0].name)+'</strong></span>'+
        '</div>'+
        '<div class="pmix2-body">'+
          '<div class="pmix2-left">'+
            '<div class="pmix2-cols">'+
              '<div>'+
                '<div class="pmix2-col-hdr" style="background:#f0fdf4;border-color:#bbf7d0">'+
                  '<div style="width:24px;height:24px;border-radius:50%;background:#16a34a;color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex-shrink:0">\u2713</div>'+
                  '<div><div style="font-size:11.5px;font-weight:700;color:var(--gray-800)">COMPLEMENT</div><div style="font-size:10px;color:var(--gray-400)">Attach together</div></div>'+
                '</div>'+
                '<div class="pmix2-col-body">'+complements.map(function(it){return '<div class="pmix2-item"><span style="color:var(--gray-700)">'+_esc(it.name)+'</span><span style="font-weight:700;color:var(--green)">'+it.val+'</span></div>';}).join('')+'</div>'+
              '</div>'+
              '<div>'+
                '<div class="pmix2-col-hdr" style="background:#fff1f2;border-color:#fecdd3">'+
                  '<div style="width:24px;height:24px;border-radius:50%;background:var(--red);color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex-shrink:0">\u2717</div>'+
                  '<div><div style="font-size:11.5px;font-weight:700;color:var(--gray-800)">CANNIBALISE</div><div style="font-size:10px;color:var(--gray-400)">Lose sales to these</div></div>'+
                '</div>'+
                '<div class="pmix2-col-body">'+subs.map(function(it){return '<div class="pmix2-item"><span style="color:var(--gray-700)">'+_esc(it.name)+'</span><span style="font-weight:700;color:var(--red)">'+it.val+'</span></div>';}).join('')+'</div>'+
              '</div>'+
            '</div>'+
            '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px">'+
              '<div style="background:var(--gray-50);border:1px solid var(--gray-200);border-radius:8px;padding:12px"><div style="font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">NET BASKET EFFECT</div><div style="font-size:13px;font-weight:700;color:var(--green)">+$0.47 / basket</div></div>'+
              '<div style="background:var(--gray-50);border:1px solid var(--gray-200);border-radius:8px;padding:12px"><div style="font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">CANNIBALIZATION RISK</div><div style="font-size:13px;font-weight:700;color:var(--orange)">Medium</div></div>'+
              '<div style="background:var(--gray-50);border:1px solid var(--gray-200);border-radius:8px;padding:12px"><div style="font-size:9.5px;font-weight:700;color:var(--gray-400);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">TOP PAIRING</div><div style="font-size:11.5px;font-weight:700;color:var(--blue-600)">'+_esc(complements[0].name)+'</div></div>'+
            '</div>'+
            '<div style="border:1px solid var(--gray-200);border-radius:8px;overflow:hidden">'+
              '<div style="font-size:9.5px;font-weight:700;color:var(--gray-500);text-transform:uppercase;padding:8px 14px;background:var(--gray-50);border-bottom:1px solid var(--gray-100);letter-spacing:.06em">RECOMMENDED ACTIONS</div>'+
              '<div style="padding:8px 14px;font-size:11.5px;background:#f0fdf4;color:#15803d;border-bottom:1px solid var(--gray-100)">\u2713 Co-promote with: '+_esc(complements[0].name)+', '+_esc((complements[1]||{name:'—'}).name)+'</div>'+
              '<div style="padding:8px 14px;font-size:11.5px;background:#fffbeb;color:#92400e;border-bottom:1px solid var(--gray-100)">\u25b3 Stagger vs: '+_esc(subs[0].name)+'</div>'+
              '<div style="padding:8px 14px;font-size:11.5px;background:#fff1f2;color:var(--red)">\u2717 Avoid same-week pairing: '+_esc(subs[0].name)+'</div>'+
            '</div>'+
          '</div>'+
          '<div class="pmix2-right">'+
            '<div style="font-size:13px;font-weight:700;color:var(--gray-800)">Relationship Network</div>'+
            '<div style="display:flex;gap:4px;flex-wrap:wrap" id="pmixNtabRow">'+
              '<button class="pmix-ntab2" onclick="UpcModal._ntabClick(this,\'together\')" style="padding:4px 12px;border-radius:5px;border:1px solid var(--gray-200);background:#fff;font-size:11.5px;color:var(--gray-600);cursor:pointer;font-family:inherit">Together</button>'+
              '<button class="pmix-ntab2" onclick="UpcModal._ntabClick(this,\'switch\')" style="padding:4px 12px;border-radius:5px;border:1px solid var(--gray-200);background:#fff;font-size:11.5px;color:var(--gray-600);cursor:pointer;font-family:inherit">Switch</button>'+
              '<button class="pmix-ntab2 active" onclick="UpcModal._ntabClick(this,\'all\')" style="padding:4px 12px;border-radius:5px;border:none;background:var(--gray-900);color:#fff;font-size:11.5px;cursor:pointer;font-family:inherit;font-weight:600">All</button>'+
            '</div>'+
            '<div class="network-canvas-wrap"><canvas id="networkCanvas2" width="320" height="280"></canvas></div>'+
            '<div class="zoom-controls2">'+
              '<button class="zoom-btn2" onclick="UpcModal._networkZoom(-0.15)">\u2212</button>'+
              '<span style="font-size:11px;color:var(--gray-500);min-width:38px;text-align:center" id="zmLbl2">100%</span>'+
              '<button class="zoom-btn2" onclick="UpcModal._networkZoom(0.15)">+</button>'+
              '<button class="zoom-btn2" onclick="UpcModal._networkReset()">\u21ba</button>'+
            '</div>'+
            '<div style="display:flex;flex-direction:column;gap:5px">'+
              '<div style="display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--gray-600)"><span style="width:24px;height:2px;background:#16a34a;display:inline-block"></span>Complement</div>'+
              '<div style="display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--gray-600)"><span style="width:24px;height:2px;background:#ea580c;display:inline-block"></span>Substitute</div>'+
              '<div style="display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--gray-600)"><span style="width:12px;height:12px;border-radius:50%;background:#2563eb;display:inline-block"></span>Hero Category</div>'+
            '</div>'+
          '</div>'+
        '</div>'+
      '</div>'+
    '</div>';
    var div=document.createElement('div'); div.innerHTML=html; document.body.appendChild(div);
    /* Network drag */
    var dragging=false,lx=0,ly=0;
    document.addEventListener('mousedown',function(e){var c=document.getElementById('networkCanvas2');if(c&&e.target===c){dragging=true;lx=e.clientX;ly=e.clientY;}});
    document.addEventListener('mousemove',function(e){if(!dragging)return;_panX+=(e.clientX-lx);_panY+=(e.clientY-ly);lx=e.clientX;ly=e.clientY;_drawNetwork();});
    document.addEventListener('mouseup',function(){dragging=false;});
  }

  return {
    open:open, close:close,
    openPromoMix:openPromoMix, closePromoMix:closePromoMix,
    openPromoTactics:openPromoTactics,
    _setPackFilter:_setPackFilter, _setOpt:_setOpt,
    _acceptPlan:_acceptPlan, _exportPlan:_exportPlan, _applyMech:_applyMech,
    _ntabClick:_ntabClick, _networkZoom:_networkZoom, _networkReset:_networkReset,
  };
})();

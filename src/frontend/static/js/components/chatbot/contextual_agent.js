/* contextual_agent v4 — page-aware entity level, agent-first architecture */
console.log('[contextual_agent] v4 loaded — page-aware entity level');
document.addEventListener("DOMContentLoaded", function () {
  const aiMenu = document.createElement('div');
  aiMenu.id = 'aiContextMenu';
  aiMenu.innerHTML = '✨ Ask AI Assistant';
  aiMenu.style.cssText = `
    position:fixed;display:none;z-index:999999!important;
    background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;
    padding:10px 16px;cursor:pointer;box-shadow:0 10px 25px rgba(0,0,0,.15);
    font-family:'DM Sans',sans-serif;font-size:13px;font-weight:700;color:#2563eb;
  `;
  aiMenu.addEventListener('mouseenter', function () { aiMenu.style.background = '#eff6ff'; });
  aiMenu.addEventListener('mouseleave', function () { aiMenu.style.background = '#ffffff'; });
  document.body.appendChild(aiMenu);
  /* ── DOM-driven context helpers (work on any page) ── */
function _getBreadcrumbTrail() {
  var bc = document.querySelector('nav.breadcrumb, .breadcrumb');
  if (!bc) return '';
  var parts = [];
  bc.querySelectorAll('.bc-link, .bc-current').forEach(function (n) {
    var t = (n.innerText || '').trim();
    if (t) parts.push(t);
  });
  return parts.join(' › ');
}

function _getPageTitle() {
  var t = document.querySelector('.page-title, .page-header-title, [data-page-name]');
  return t ? (t.innerText || '').trim().slice(0, 120) : '';
}

function _getNearestSectionTitle(el) {
  var card = el && el.closest && el.closest('.section-card, .kpi-container, #vendorDetailPanel, .fm-wrap, .ncrc-tbl-wrap');
  if (card) {
    var hdr = card.querySelector('.section-title');
    if (hdr) return (hdr.innerText || '').trim().slice(0, 120);
  }
  return '';
}

function _extractChartData() {
  var seen = {};
  var allTexts = [];

  // Collect all SVG text values per SVG
  document.querySelectorAll('svg').forEach(function(svg) {
    var svgTexts = [];
    svg.querySelectorAll('text').forEach(function(t) {
      var val = (t.textContent || '').trim();
      if (val && val.length > 0 && val.length < 40) svgTexts.push(val);
    });
    if (svgTexts.length) allTexts.push(svgTexts);
  });

  // Flatten and pair adjacent name+value patterns
  var pairs = [];
  allTexts.forEach(function(svgGroup) {
    var i = 0;
    while (i < svgGroup.length) {
      var cur = svgGroup[i];
      var next = svgGroup[i + 1] || '';
      // Skip pure dept IDs like D1, D6
      if (/^D\d+$/.test(cur)) { i++; continue; }
      // Skip CY/LY labels
      if (cur === 'CY' || cur === 'LY' || cur === 'Avg') { i++; continue; }
      // If next looks like a % value, pair them
      if (next && /^[+\-]?\d+\.?\d*%?$/.test(next.replace(/\s/g,''))) {
        if (!seen[cur + next]) {
          seen[cur + next] = true;
          pairs.push(cur + ': ' + next);
        }
        i += 2;
      } else {
        if (!seen[cur]) {
          seen[cur] = true;
          pairs.push(cur);
        }
        i++;
      }
    }
  });

  return pairs.length ? 'Chart data: ' + pairs.join(' | ') : '';
}

function _preserveSign(rawDelta) {
  var isNeg = rawDelta.includes('▼');
  var val = rawDelta.replace(/[▲▼]/g, '').trim();
  if (isNeg && val && !val.startsWith('-')) val = '-' + val;
  return val;
}

  let _displayPrompt = '';
  let _pageContext   = '';
  let _clickedText   = '';
  let _externalLabel = '';
  /* ── Read active filter state from UFilter panel ── */
  function _getActiveFilters() {
    var cfg = window.PAGE_FILTER_CONFIG || {};
    var periodEl = document.getElementById('uf_period');
    var compEl   = document.getElementById('uf_comparison') || document.getElementById('uf_vendor_comparison');

    var period     = (periodEl && periodEl.value) || cfg.time_period || 'year_to_date';
    var comparison = (compEl && compEl.value)      || cfg.comparison  || '';

    var periodLabel = periodEl
      ? periodEl.options[periodEl.selectedIndex].text
      : { 'year_to_date': 'Year to Date', 'last_52_weeks': 'Last 52 Weeks',
          'last_26_weeks': 'Last 26 Weeks', 'last_12_weeks': 'Last 12 Weeks' }[period] || period;

    var compLabel = compEl
      ? compEl.options[compEl.selectedIndex].text
      : '';

    return { period: period, periodLabel: periodLabel, comparison: comparison, compLabel: compLabel };
  }

  /* ── Detect which page and entity level we are on ── */
  function _getPageContext() {
  var path = window.location.pathname;
  var pageEntity = 'item';
  if      (path.includes('/category-overview')) pageEntity = 'category overview';
  else if (path.includes('/department'))         pageEntity = 'department';
  else if (path.includes('/category'))           pageEntity = 'category';
  else if (path.includes('/product-trends'))     pageEntity = 'product';
  else if (path.includes('/vendor'))             pageEntity = 'vendor';
  else                                            pageEntity = 'division';
  return {
    path:       path,
    pageEntity: pageEntity,
    breadcrumb: _getBreadcrumbTrail(),
    pageTitle:  _getPageTitle(),
  };
}

  /* ── Build a crisp, page-specific question from what was right-clicked ── */
  function _buildQuestion(target, clickedText, ctx, fullContext) {
  /* Universal location context — appended to every prompt so the agent
     always knows where the click happened, regardless of page type. */
  var sectionTitle = _getNearestSectionTitle(target);
  var locParts = [];
  if (ctx.breadcrumb) locParts.push('Trail: ' + ctx.breadcrumb);
  if (ctx.pageTitle && (!ctx.breadcrumb || ctx.breadcrumb.indexOf(ctx.pageTitle) === -1))
    locParts.push('Page: ' + ctx.pageTitle);
  if (sectionTitle) locParts.push('Section: ' + sectionTitle);
  var locStr = locParts.length ? (' | ' + locParts.join(' | ')) : '';
  /* Active filter context */
    var filters = _getActiveFilters();
    var filterStr = ' | Active Filter: ' + filters.periodLabel;
    if (filters.compLabel) filterStr += ', ' + filters.compLabel;
    locStr += filterStr;

  /* Best-guess entity name — pageTitle when meaningful, else last breadcrumb segment,
     else generic "this <pageEntity>". GPT-4o still gets the full trail via locStr. */
  var bcTail = ctx.breadcrumb ? ctx.breadcrumb.split('›').pop().trim() : '';
  /* Prefer pageTitle only when it's a real entity name (e.g. "DEPARTMENT 7"),
   not a generic heading (e.g. "Division Performance Overview").
   Generic headings contain words like Overview, Insights, Trends. */
var title = ctx.pageTitle || '';
var isGenericTitle = /(Overview|Insights|Trends|Performance)\s*$/i.test(title);
var entityCtx = (!isGenericTitle && title)
    ? title.split(/\s*[—\-]\s*/)[0].trim()   /* "CATEGORY 3 — Category Overview" → "CATEGORY 3" */
    : (bcTail && !/(Overview|Insights)$/i.test(bcTail))
        ? bcTail
        : ('this ' + ctx.pageEntity);

  /* ── KPI card ── */
  var kpiCard = target.closest('.kpi-card');
  if (kpiCard) {
    var rawLabel = ((kpiCard.querySelector('.kpi-label') || {}).innerText || '').trim();
    var label    = rawLabel.replace(/vs\s*LY|▲|▼|\n.*/gi, '').replace(/\s+/g, ' ').trim();
    var lLow     = label.toLowerCase();
    var valEl2   = kpiCard.querySelector('.kpi-value');
    var value    = (valEl2 && (valEl2.textContent || valEl2.innerText || '').trim()) || clickedText || 'N/A';
    var rawDelta = ((kpiCard.querySelector('.kpi-delta') || {}).innerText || '').trim();
    var delta    = _preserveSign(rawDelta);
    var d        = delta ? ' (' + delta + ')' : '';

    var kpiSummary = fullContext || (function () {
      var tiles = document.querySelectorAll('.kpi-card');
      if (!tiles.length) {
        var g = document.getElementById('kpiGrid');
        return g ? g.innerText.replace(/\n/g, ' | ').substring(0, 800) : '';
      }
      var parts = [];
      tiles.forEach(function(tile) {
        var lbl   = ((tile.querySelector('.kpi-label')  || {}).innerText || '').trim()
                        .replace(/vs\s*LY|▲|▼|\n.*/gi, '').replace(/\s+/g, ' ').trim();
        var val   = ((tile.querySelector('.kpi-value')  || {}).innerText || '').trim();
        var delta = _preserveSign(((tile.querySelector('.kpi-delta') || {}).innerText || '').trim());
        if (lbl && val) {
          parts.push(lbl + ': ' + val + (delta ? ' (' + delta + ' vs LY)' : ''));
        }
      });
      return parts.join(' | ');
    })();

    if (lLow.includes('revenue') || lLow.includes('sales'))
      return '[UI_DATA] Entity: ' + entityCtx + locStr +
        ' | KPI Summary: ' + kpiSummary +
        ' | Clicked: Revenue = ' + value + d +
        '. You have ALL KPIs above. Interpret revenue first, then cross-reference with units and AGP.' +
        ' Revenue up + units down = price-driven growth (flag this).' +
        ' Revenue down + units down = volume crisis.' +
        ' Revenue up + AGP down = margin dilution.' +
        ' State what the COMBINATION of all metrics tells us about ' + entityCtx + ' health.';

    if (lLow.includes('unit'))
      return '[UI_DATA] Entity: ' + entityCtx + locStr +
        ' | KPI Summary: ' + kpiSummary +
        ' | Clicked: Units = ' + value + d +
        '. You have ALL KPIs above. Interpret units first, then cross-reference with revenue and market share.' +
        ' Units down + revenue up = AIV/price-driven, customers buying less but paying more.' +
        ' Units down + revenue down = demand crisis, needs urgent action.' +
        ' Units down + market share down = losing to competitors.' +
        ' State what this means for ' + entityCtx + ' demand health.';

    if (lLow.includes('contribution') || lLow.includes('agp') || lLow.includes('margin'))
      return '[UI_DATA] Entity: ' + entityCtx + locStr +
        ' | KPI Summary: ' + kpiSummary +
        ' | Clicked: AGP = ' + value + d +
        '. You have ALL KPIs above. Interpret margin first, then cross-reference with revenue and units.' +
        ' AGP down + revenue up = margin dilution risk, selling more but keeping less.' +
        ' AGP up + units down = mix shift to higher-margin products.' +
        ' AGP down + revenue down = full P&L pressure.' +
        ' State what the full picture means for profitability of ' + entityCtx + '.';

    if (lLow.includes('market share'))
      return '[UI_DATA] Entity: ' + entityCtx + locStr +
        ' | KPI Summary: ' + kpiSummary +
        ' | Clicked: Market Share = ' + value + d +
        '. You have ALL KPIs above. Market share = % of total food sales held by ' + entityCtx + '.' +
        ' Share down + revenue up = market growing faster than us, we are falling behind.' +
        ' Share down + revenue down = losing on both volume and competitive position — most critical.' +
        ' Share up + revenue down = market contracting but we are holding position.' +
        ' State competitive positioning clearly. Do NOT say data is unavailable.';

    if (lLow.includes('department') || lLow.includes('categor') || lLow.includes('class') || lLow.includes('vendor'))
      return '[UI_DATA] Entity: ' + entityCtx + locStr +
        ' | KPI Summary: ' + kpiSummary +
        ' | Clicked: ' + value + ' ' + label + ' active.' +
        ' Cross-reference the count with revenue and units trends from KPI Summary.' +
        ' Are we growing with fewer or more ' + label + 's? Which are driving growth vs dragging performance?' +
        ' Rank top performers and flag any with degrowth.';

    return '[UI_DATA] Entity: ' + entityCtx + locStr +
      ' | KPI Summary: ' + kpiSummary +
      ' | Clicked: ' + label + ' = ' + value + d +
      '. You have ALL KPIs above. Interpret ' + label + ' in context of the other metrics shown.' +
      ' State what this means for ' + entityCtx + ' performance in plain retail language.';
  }

  /* ── Heatmap tile ── */
  var hmCell = target.closest('.hm-cell');
  if (hmCell) {
    var hmName = hmCell._rowName ||
      ((hmCell.querySelector('.hm-name') || {}).innerText || '').trim();

    /* Build the FULL row of data (every metric column), like a table row —
       not just the single metric currently displayed on this tile. */
    var rowData  = hmCell._rowData;
    var metrics  = window.HEATMAP_METRICS;
    var fmtVal   = (window.Heatmap || {}).fmtVal;

    if (rowData && metrics && fmtVal) {
      var parts = [];
      metrics.forEach(function (m) {
        var raw = rowData[m.key];
        if (raw === undefined || raw === null || raw === '') return;
        var formatted = fmtVal(raw, m.key);
        if (formatted === '—') return;
        parts.push(m.label + ': ' + formatted);
      });
      if (parts.length && hmName) {
        return '[UI_DATA] Entity: ' + hmName + locStr +
               ' | Row Data: ' + parts.join(', ') +
               ' | Explain the performance of ' + hmName + ' based on this full row of data.' +
               ' Stay focused on ' + hmName + ' only — do not refer to other departments or categories.';
      }
    }

    /* Fallback — only the displayed tile value was available */
    var hmVal   = ((hmCell.querySelector('.hm-val')   || {}).innerText || '').trim();
    var hmDelta = _preserveSign(((hmCell.querySelector('.hm-delta') || {}).innerText || '').trim());
    if (hmName && hmVal)
      return '[UI_DATA] Entity: ' + hmName + locStr + ' | Explain the performance of ' + hmName + ' — currently ' + hmVal +
             (hmDelta ? ' (' + hmDelta + ' vs LY)' : '') +
             '. What does this figure mean, is it healthy, and show the weekly trend vs last year.';
  }


  /* ── SV-card (Store Sales / Weekly Trends) ── */
  var svCard = target.closest('.sv-card');
  if (svCard) {
    var svTitle = ((svCard.querySelector('.sv-card-title') || {}).innerText || '').trim();
    if (svTitle) return '[UI_DATA] Entity: ' + entityCtx + locStr + ' | Summarise the key insights from: ' + svTitle;
  }

  /* ── Cost ladder row ── */
  var clRow = target.closest('tr.cl-row');
  if (clRow) {
    var clSub    = document.getElementById('clSub');
    var itemName = clSub ? clSub.textContent.trim() : entityCtx;
    var allClRows = document.querySelectorAll('tr.cl-row');
    var metrics = [];
    allClRows.forEach(function (row) {
      var lbl   = row.getAttribute('data-label') || '';
      var cy    = parseFloat(row.getAttribute('data-cy'));
      var ly    = parseFloat(row.getAttribute('data-ly'));
      var delta = parseFloat(row.getAttribute('data-delta'));
      var vcat  = parseFloat(row.getAttribute('data-vcat'));
      if (!lbl) return;
      metrics.push(lbl + ': CY=' + (!isNaN(cy) ? '$' + cy.toFixed(4) : 'N/A') +
                   ' LY=' + (!isNaN(ly) ? '$' + ly.toFixed(4) : 'N/A') +
                   ' Change=' + (!isNaN(delta) ? (delta >= 0 ? '+' : '') + '$' + delta.toFixed(4) : 'N/A') +
                   (!isNaN(vcat) && vcat !== 0 ? ' VsCatAvg=' + (vcat >= 0 ? '+' : '') + vcat.toFixed(2) + '%' : ''));
    });
    var clickedLabel = clRow.getAttribute('data-label') || '';
    return '[UI_DATA] Entity: ' + itemName + locStr + ' | Full cost breakup analysis. ' +
      'User clicked: "' + clickedLabel + '". Complete cost waterfall: ' + metrics.join(' | ') + '. ' +
      'Explain the full cost structure. Focus on "' + clickedLabel + '" — what it means in retail, ' +
      'whether its CY value is healthy, what the change vs LY implies for margin, and how the waterfall from vendor list cost to dead net gross looks overall.';
  }

  /* ── Regular table row ── */
  var tableRow = target.closest('tr');
  if (tableRow && tableRow.closest('table')) {
    var cells = tableRow.querySelectorAll('td');
    var rowData = [];
    cells.forEach(function (td) {
      var txt = td.innerText.replace(/\s+/g, ' ').trim();
      if (txt && txt !== '—') rowData.push(txt);
    });
    if (!rowData.length) return null;

    var headers = [];
    var thead = tableRow.closest('table').querySelector('thead tr');
    if (thead) thead.querySelectorAll('th').forEach(function (th) {
      headers.push(th.innerText.replace(/\s+/g, ' ').trim());
    });

    var rowPairs   = rowData.map(function (val, i) { return (headers[i] || 'Col' + (i + 1)) + ': ' + val; }).join(' | ');
    var rowEntity  = rowData[0].replace(/→.*/, '').trim();

    return '[UI_DATA] Entity: ' + rowEntity + locStr +
           ' | Row data: ' + rowPairs +
           '. Explain the performance of ' + rowEntity +
           ' based on this data. Show the weekly revenue trend and year-over-year comparison.';
  }

  /* ── Chart / SVG element ── */
  var svgEl = target.closest('svg');
  if (svgEl) {
    var chartCard = svgEl.closest('.section-card, .chart-card, .chart-wrap, .dashboard-section');
    var chartTitle = chartCard
      ? ((chartCard.querySelector('h3, h4, .section-title, .chart-title, strong') || {}).innerText || '').trim().split('\n')[0]
      : '';

    // Build full name lookup from page data rows (most reliable source)
    var fullNameMap = {};
    var nameSources = [
      window._pageRows, window._divRows, window._catRows,
      window._deptRows, window._classRows
    ];
    nameSources.forEach(function(src) {
      if (!Array.isArray(src)) return;
      src.forEach(function(r) {
        var full = r.Department || r.Category || r.CLASS || r.Division || r.DEPARTMENT || r.CATEGORY || '';
        full = full.replace(/^\d+\s*[-–]\s*/, '').trim();
        if (full.length > 3) {
          // Map all possible truncations to full name
          for (var len = 4; len < full.length; len++) {
            var key = full.slice(0, len).toLowerCase();
            if (!fullNameMap[key]) fullNameMap[key] = full;
          }
        }
      });
    });
    // Also scan visible DOM text as fallback
    document.querySelectorAll('.hm-name, .info-row .val, td:first-child, .bc-link, .bc-current, .page-title').forEach(function(el) {
      var t = (el.innerText || '').trim().replace(/^\d+\s*[-–]\s*/, '');
      if (t && t.length > 3 && t.length < 50 && !/^\$|^\d|^[+\-]\d/.test(t)) {
        for (var len = 4; len < t.length; len++) {
          var key = t.slice(0, len).toLowerCase();
          if (!fullNameMap[key]) fullNameMap[key] = t;
        }
      }
    });

    // Only extract data from the clicked SVG
    var seen = {};
    var svgPairs = [];
    var svgTexts = [];
    svgEl.querySelectorAll('text').forEach(function(t) {
      var val = (t.textContent || '').trim();
      if (val && val.length > 0 && val.length < 40) svgTexts.push(val);
    });

    // Expand truncated names using lookup map
    function _expandName(truncated) {
      var key = truncated.toLowerCase().replace(/\.*$/, '');
      // Try exact then progressively shorter prefixes
      for (var len = key.length; len >= 4; len--) {
        var match = fullNameMap[key.slice(0, len)];
        if (match) return match;
      }
      return truncated;
    }

    var i = 0;
    while (i < svgTexts.length) {
      var cur = svgTexts[i];
      var next = svgTexts[i + 1] || '';
      if (/^D\d+$/.test(cur) || cur === 'CY' || cur === 'LY' || cur === 'Avg') { i++; continue; }
      if (next && /^[+\-]?\d+\.?\d*%?$/.test(next.replace(/\s/g, ''))) {
        var expandedName = _expandName(cur);
        if (!seen[expandedName + next]) { seen[expandedName + next] = true; svgPairs.push(expandedName + ': ' + next); }
        i += 2;
      } else {
        var expandedCur = _expandName(cur);
        if (!seen[expandedCur]) { seen[expandedCur] = true; svgPairs.push(expandedCur); }
        i++;
      }
    }
    var thisChartData = svgPairs.length ? svgPairs.join(' | ') : 'no data';

    return '[UI_DATA] Entity: ' + entityCtx + locStr +
      ' | Chart clicked: "' + (chartTitle || 'Chart') + '"' +
      ' | Chart values: ' + thisChartData +
      '. Interpret what these values mean for ' + entityCtx + '.' +
      ' IMPORTANT: If the chart title mentions "Market Share" — these are % of food market held by each department (higher = bigger market presence, NOT % change).' +
      ' If it mentions "Margin" or "Ranking" — these are Sales % change vs LY (positive = growth, negative = decline).' +
      ' If it mentions "Revenue" — these are revenue values or % change vs LY.' +
      ' Use ONLY the chart values listed above — do not mix in data from other charts.' +
      ' State what the chart tells us about ' + entityCtx + ' in plain retail language.';
  }

  /* ── Fallback: clicked free text ── */
  return '[UI_DATA] Entity: ' + entityCtx + locStr +
         ' | What does "' + clickedText.slice(0, 60) + '" indicate about business performance?';
}
  /* ── Build the page context sent to the agent alongside the question ── */
  function _buildPageContext(target, ctx) {
    var header = 'Page: ' + ctx.path + window.location.search;
    if (ctx.breadcrumb) header += ' | Breadcrumb: ' + ctx.breadcrumb;
    if (ctx.pageTitle)  header += ' | Title: ' + ctx.pageTitle;
    header += ' | Level: ' + ctx.pageEntity;
    /* Inject active filter state */
    var filters = _getActiveFilters();
    header += ' | Filter Period: ' + filters.periodLabel + ' (' + filters.period + ')';
    if (filters.compLabel) header += ' | Comparison: ' + filters.compLabel + ' (' + filters.comparison + ')';

    var kpiGrid = document.getElementById('kpiGrid');
    var kpiText = kpiGrid ? kpiGrid.innerText.replace(/\n/g, ' | ').substring(0, 1000) : '';

    var parentContainer = target.closest(
      '.kpi-card, .hm-cell, .sv-card, .section-card, .dashboard-section, .kpi-container, main, table, .product-table, #vendorDetailPanel, .fm-wrap, .ncrc-tbl-wrap'
    ) || document.body;
    var containerText = parentContainer.innerText.replace(/\n/g, ' | ').substring(0, 2000);

    var parts = [header];
    if (window.Upc3Promo && typeof Upc3Promo.getAssistantContext === 'function') {
      var upc3Ctx = Upc3Promo.getAssistantContext();
      if (upc3Ctx) parts.push(upc3Ctx);
    }
    if (kpiText && kpiGrid && !kpiGrid.contains(parentContainer)) parts.push('KPI Summary: ' + kpiText);
    // Only add global chart data for non-SVG clicks — SVG clicks handle their own chart data in _buildQuestion
    var isSvgClick = !!target.closest('svg');
    if (!isSvgClick) {
      var chartData = _extractChartData();
      if (chartData) parts.push(chartData);
    }
    parts.push('Selected Context: ' + containerText);

    return parts.join(' || ');
  }

  document.addEventListener('contextmenu', function (e) {
    const chatPanel = document.getElementById('chatPanel');
    if (chatPanel && chatPanel.contains(e.target)) return;

    /* Detect element type first */
    var isCostLadderRow = !!e.target.closest('tr.cl-row');
    var isKpiCard       = !!e.target.closest('.kpi-card');
    var isHmCell        = !!e.target.closest('.hm-cell');
    var isTableRow      = !isCostLadderRow && !!e.target.closest('tr');
    var isChart         = !!e.target.closest('svg');

    /* Get clicked text */
    let text = window.getSelection().toString() || e.target.innerText || e.target.textContent || '';
    text = text.trim();

    /* For structured elements: always show menu regardless of text length */
    var isStructured = isKpiCard || isHmCell || isTableRow || isCostLadderRow || isChart;

    /* For free text: only show if meaningful length */
    if (!isStructured && (!text || text.length === 0 || text.length > 150)) return;

    /* For completely empty non-structured: skip */
    if (!isStructured && !text) return;

    var ctx = _getPageContext();

    /* Grab full container context (like old code — up to 3000 chars) */
    var parentContainer = e.target.closest(
      '.kpi-card, .hm-cell, .sv-card, .section-card, .dashboard-section, .kpi-container, main, table, .product-table, #vendorDetailPanel, .fm-wrap, .ncrc-tbl-wrap'
    ) || document.body;
    var fullContext = parentContainer.innerText.replace(/\n/g, ' | ').substring(0, 3000);

    /* Build a clean external label based on element type */
    var externalLabel;
    if (isKpiCard) {
      var kc = e.target.closest('.kpi-card');
      var kLbl = ((kc.querySelector('.kpi-label') || {}).innerText || '')
                   .replace(/vs\s*LY|▲|▼|\n.*/gi, '').replace(/\s+/g, ' ').trim();
      var kVal = ((kc.querySelector('.kpi-value') || {}).innerText || '').trim();
      externalLabel = kLbl + (kVal ? ': ' + kVal : '');
    } else if (isHmCell) {
      var hmName = ((e.target.closest('.hm-cell').querySelector('.hm-name') || {}).innerText || '').trim();
      externalLabel = hmName || 'this tile';
    } else if (isChart) {
      externalLabel = 'Chart data';
    } else {
      externalLabel = text.replace(/[\d.]+%/g, '').trim() || 'this data';
    }
    _externalLabel = externalLabel;

    _clickedText   = text;
    _displayPrompt = _buildQuestion(e.target, text, ctx, fullContext);
    _pageContext   = _buildPageContext(e.target, ctx);

    if (!_displayPrompt) return;

    e.preventDefault(); e.stopPropagation();
    aiMenu.style.display = 'flex';
    aiMenu.style.left = e.clientX + 'px';
    aiMenu.style.top  = e.clientY + 'px';
  });

  document.addEventListener('click', function (e) {
    if (e.target.id !== 'aiContextMenu') aiMenu.style.display = 'none';
  });

  aiMenu.addEventListener('click', function (e) {
    e.stopPropagation();
    aiMenu.style.display = 'none';
    if (window.chatbot && typeof window.chatbot.ask === 'function') {
      chatbot.clear(false);  /* don't save each right-click as separate session */
      const panel = document.getElementById('chatPanel');
      if (panel && panel.classList.contains('chat-hidden')) chatbot.toggle();

      /* Clean external message — avoid raw SVG text in display */
      var rawMsg = (_clickedText || '').trim();
      var externalMsg = 'Analysing: ' + (rawMsg.replace(/[\d.]+%/g, '').trim().slice(0, 60) || 'Chart data');

      /* Send full internal prompt (with all UI data) to agent */
      chatbot._sendWithDisplay(_displayPrompt, externalMsg, _pageContext);
    }
  });
});

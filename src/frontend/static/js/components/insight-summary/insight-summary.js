/* insight-summary.js — small UI summaries built from already-loaded rows */
window.InsightSummary = (function () {
  function _num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }

  function _change(row) {
    var direct = _num(row.SALES_PCT_CHG);
    if (direct !== null) return direct;
    var cy = _num(row.SALES_P2), ly = _num(row.SALES_P1);
    return cy !== null && ly ? ((cy - ly) / Math.abs(ly)) * 100 : null;
  }

  function _name(row, nameKey, fallback) {
    return String(row[nameKey] || fallback || 'Unknown').replace(/^\d+\s*[-–—]\s*/, '').trim();
  }

  function _money(v) {
    return window.Fmt ? Fmt.money(v) : '$' + Math.round(v).toLocaleString();
  }

  function _changeText(v) {
    if (v === null) return '<span class="insight-muted">No LY baseline</span>';
    var positive = v >= 0;
    return '<span class="insight-change ' + (positive ? 'up' : 'down') + '">' +
      (positive ? '+' : '') + v.toFixed(1) + '% vs LY</span>';
  }

  function render(containerId, rows, options) {
    var el = document.getElementById(containerId);
    if (!el) return;
    options = options || {};
    rows = (rows || []).filter(function (r) { return _num(r.SALES_P2) !== null; });
    if (!rows.length) {
      el.innerHTML = '<div class="insight-empty">No performance data is available for this selection.</div>';
      return;
    }

    var nameKey = options.nameKey || 'Department';
    var rankedRevenue = rows.slice().sort(function (a, b) {
      return (_num(b.SALES_P2) || 0) - (_num(a.SALES_P2) || 0);
    });
    var rankedChange = rows.map(function (r) {
      return { row: r, change: _change(r) };
    }).filter(function (x) { return x.change !== null; }).sort(function (a, b) {
      return b.change - a.change;
    });

    function item(row, change) {
      var sales = _num(row.SALES_P2) || 0;
      return '<div class="insight-item">' +
        '<div class="insight-item-name" title="' + _name(row, nameKey).replace(/"/g, '&quot;') + '">' +
          _name(row, nameKey) + '</div>' +
        '<div class="insight-item-value">' + _money(sales) + '</div>' +
        '<div class="insight-item-change">' + _changeText(change) + '</div>' +
      '</div>';
    }

    var best = rankedChange.length ? rankedChange[0] : null;
    var worst = rankedChange.length ? rankedChange[rankedChange.length - 1] : null;
    el.innerHTML =
      '<div class="insight-block"><div class="insight-block-label">Largest by revenue</div>' +
        item(rankedRevenue[0], _change(rankedRevenue[0])) + '</div>' +
      '<div class="insight-block"><div class="insight-block-label">Fastest growth</div>' +
        (best ? item(best.row, best.change) : '<div class="insight-empty">No prior-period comparison</div>') + '</div>' +
      '<div class="insight-block"><div class="insight-block-label">Largest decline</div>' +
        (worst ? item(worst.row, worst.change) : '<div class="insight-empty">No prior-period comparison</div>') + '</div>';
  }

  return { render: render };
})();

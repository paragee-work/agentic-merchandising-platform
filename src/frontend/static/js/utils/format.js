/* format.js — Single source of truth for all number/currency/unit formatting.
 * Exposes window.Fmt. Loaded before all component scripts in base.html.
 * Eliminates the 5 duplicate formatters scattered across kpi.js, heatmap.js,
 * dashboard.js, chatbot.js, and product-trends.html. */
window.Fmt = (function () {

  function _null(v) {
    return v === null || v === undefined || v === '' || v === 'N/A';
  }

  /* ── Currency ($) ── */
  function units(v) {
    if (v == null || isNaN(parseFloat(v))) return '—';
    v = parseFloat(v);
    var a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return Math.round(v).toLocaleString();
  }

  function money(v) {
    if (v == null || isNaN(parseFloat(v))) return '—';
    v = parseFloat(v);
    var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v.toFixed(0);
  }

  /* ── Percentage ── */
  function pct(v, decimals) {
    if (_null(v)) return '—';
    var n = parseFloat(v);
    if (isNaN(n) || !isFinite(n)) return '—';
    return n.toFixed(decimals !== undefined ? decimals : 2) + '%';
  }

  /* ── Delta / Change (always shows sign) ── */
  function delta(v, decimals) {
    if (_null(v)) return '—';
    var n = parseFloat(v);
    if (isNaN(n) || !isFinite(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(decimals !== undefined ? decimals : 1) + '%';
  }

  /* ── AIV (price per unit, 2 dp) ── */
  function aiv(v) {
    if (_null(v)) return '—';
    var n = parseFloat(v);
    if (isNaN(n) || !isFinite(n)) return '—';
    return '$' + n.toFixed(2);
  }

  /* ── Generic cell formatter — picks type from column definition ── */
  function cell(v, colType) {
    if (_null(v)) return '—';
    var n = parseFloat(v);
    if (isNaN(n) || !isFinite(n)) return String(v);
    switch (colType) {
      case 'pct':   return pct(v, 2);
      case 'units': return units(v);
      case 'aiv':   return aiv(v);
      case 'money': return money(v);
      default:      return money(v);
    }
  }

  /* ── Key-based formatter — uses column name heuristics ── */
  function byKey(v, colKey) {
    var k = String(colKey || '').toLowerCase();
    if (k.includes('pct') || k.includes('share') || k.includes('rate') || k.includes('%')) return pct(v, 2);
    if (k.includes('unit') || k.includes('qty')) return units(v);
    if (k.includes('aiv')) return aiv(v);
    return money(v);
  }

  return { money, units, pct, delta, aiv, cell, byKey };
})();

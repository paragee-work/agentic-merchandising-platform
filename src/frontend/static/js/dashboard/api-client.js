/**
 * api-client.js — Centralised payload-first API client
 * =====================================================
 * Every data request goes through this file.
 * Frontend sends structured payloads → backend returns ONLY filtered rows.
 *
 * All payloads support:
 *   time_period:  "year_to_date" | "last_52_weeks" | "last_26_weeks" | "last_12_weeks"
 *   comparison:   "same_period_ly" | "previous_period" etc. (optional)
 *
 * Usage examples:
 *
 *   // Division overview — all depts, dept 3 highlighted
 *   ApiClient.division({ dept_id: '3', time_period: 'year_to_date' })
 *
 *   // Department overview — categories for dept 1, cat 8 highlighted
 *   ApiClient.department({ dept_id: '1', cat_id: '8', time_period: 'year_to_date' })
 *
 *   // Category overview — classes for cat 8, class 3 highlighted
 *   ApiClient.category({ dept_id: '1', cat_id: '8', class_id: '3', time_period: 'year_to_date' })
 *
 *   // Class/Product overview — products in class 3, specific UPC highlighted
 *   ApiClient.class({ dept_id:'1', cat_id:'8', class_id:'3',
 *                     upc_nbr:'001234', year:2025, week:15,
 *                     metrics:['NET_AMT','ITEM_QTY'] })
 *
 *   // Vendor overview — vendor 879 highlighted
 *   ApiClient.vendor({ vendor_nm: 'VENDOR 879', dept_id: '1',
 *                      time_period: 'last_52_weeks', comparison: 'same_period_ly' })
 *
 *   // Store sales
 *   ApiClient.stores({ dept_id: '1', time_period: 'last_26_weeks', limit: 200 })
 *
 *   // Genie natural language
 *   ApiClient.genie('Which dept had best margin last 26 weeks?')
 *     .then(r => console.log(r.answer, r.sql, r.rows))
 */

window.ApiClient = (function () {

  /* ── Core POST helper ───────────────────────────────────────────────── */
  function _post(endpoint, payload) {
    return fetch(endpoint, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + endpoint);
      return r.json();
    })
    .catch(function (err) {
      console.error('[ApiClient]', endpoint, err.message, 'payload:', payload);
      return { rows: [], row_count: 0, error: err.message, selected: {} };
    });
  }

  /* ── Division overview ───────────────────────────────────────────────
   * Payload: { dept_id, time_period, comparison }
   * Response.selected.dept_id = the highlighted department
   * Response rows: each row has _selected=true if it matches dept_id
   */
  function division(payload) {
    return _post('/api/filter-data/division', payload);
  }

  /* ── Department overview ─────────────────────────────────────────────
   * Payload: { dept_id, cat_id, time_period, comparison }
   * Response.selected = { dept_id, cat_id, time_period, comparison }
   * Response rows: each row has _selected=true if it matches cat_id
   */
  function department(payload) {
    return _post('/api/filter-data/department', payload);
  }

  /* ── Category overview ───────────────────────────────────────────────
   * Payload: { dept_id, cat_id, class_id, time_period, comparison }
   * Response rows: each row has _selected=true if it matches class_id
   */
  function category(payload) {
    return _post('/api/filter-data/category', payload);
  }

  /* ── Class / Product overview ────────────────────────────────────────
   * Payload: { dept_id, cat_id, class_id, upc_nbr, year, week,
   *            time_period, comparison, metrics, limit }
   * Response rows: UPC-level data, _selected=true if matches upc_nbr
   */
  function classLevel(payload) {
    return _post('/api/filter-data/class', payload);
  }

  /* ── Vendor overview ─────────────────────────────────────────────────
   * Payload: { vendor_id, vendor_nm, dept_id, cat_id,
   *            time_period, comparison, limit }
   * Response rows: _selected=true if matches vendor_nm
   */
  function vendor(payload) {
    return _post('/api/filter-data/vendor', payload);
  }

  /* ── Store sales ─────────────────────────────────────────────────────
   * Payload: { dept_id, cat_id, time_period, comparison, district, limit }
   */
  function stores(payload) {
    return _post('/api/filter-data/stores', payload);
  }

  /* ── UPC / product data ──────────────────────────────────────────────
   * Payload: { division, department, category, year, week,
   *            time_period, metrics, limit }
   */
  function upc(payload) {
    return _post('/api/filter-data/upc', payload);
  }

  /* ── Trends ──────────────────────────────────────────────────────────
   * Payload: { dept_id, limit }
   */
  function trends(payload) {
    return _post('/api/filter-data/trends', payload);
  }

  /* ── Genie natural language query ────────────────────────────────────
   * Returns: { conversation_id, answer, sql, rows, row_count, error }
   */
  function genie(question, conversationId) {
    return _post('/api/genie', {
      question:        question,
      conversation_id: conversationId || null,
    });
  }

  /* ── Generic heatmap (backward compat) ───────────────────────────────*/
  function heatmap(payload) {
    return _post('/api/filter-data/heatmap', payload);
  }

  /* ── Period switch helper ────────────────────────────────────────────
   * Switches period and reloads heatmap. Replaces old GET /api/dept-rows.
   */
  function switchPeriod(period, level, deptId, catId, callback) {
    var payload = { time_period: period };
    if (deptId) payload.dept_id = String(deptId);
    if (catId)  payload.cat_id  = String(catId);

    var fn = level === 'division' ? division
           : level === 'department' ? department
           : level === 'category' ? category
           : heatmap;

    fn(payload).then(function (result) {
      if (result.error) { console.error('[ApiClient] switchPeriod:', result.error); return; }
      if (typeof callback === 'function') callback(result.rows, period);
    });
  }

  /* ── Public API ──────────────────────────────────────────────────────*/
  return {
    division, department, category,
    class: classLevel,   // 'class' is reserved in older JS engines — alias
    classLevel,
    vendor, stores, upc, trends, genie,
    heatmap, switchPeriod,
  };

})();

"""
Data API routes — JSON endpoints that serve KPI rows to the frontend.
"""
import json
import math

from flask import request, jsonify

from . import bp
from services.data_service import (
    get_dept_rows, get_cat_rows, get_class_rows,
    get_upc_perf_rows, get_store_rows, get_trend_rows,
    get_upc_weekly_chart_rows,
)
from services.databricks_client import execute, is_configured
from services.filter_api import (
    get_heatmap_data, get_division_data, get_department_data,
    get_category_data, get_class_data, get_vendor_data,
    get_store_data, get_upc_data, get_trend_data,
)
from services.upc3_service import (
    get_upc3_category_availability,
    get_upc3_ncrcs,
    get_upc3_tactic_candidates,
    get_upc3_vendors,
)
from utils.helpers import PERIODS, PERIOD_LABELS
from utils.display_data import parse_display_data, nid, clean_name, safe_json, pick_item_name

_CATALOG = 'box_ai_databrick_merch.default'

_MKEYS = [
    ('SALES_P2',           'SALES_P1'),
    ('UNITS_P2',           'UNITS_P1'),
    ('AGP_PCT_P2',         'AGP_PCT_P1'),
    ('MARKET_SHARE_FOOD_P2', 'MARKET_SHARE_FOOD_P1'),
    ('AGP_DOLLAR_P2',      'AGP_DOLLAR_P1'),
    ('DEADNET_COST_P2',    'DEADNET_COST_P1'),
    ('TOTAL_ALLOWANCES_P2','TOTAL_ALLOWANCES_P1'),
    ('MARKDOWN_PCT_P2',    'MARKDOWN_PCT_P1'),
]

_AGG_NAMES   = {'all classes', 'all departments', 'all items', 'total', 'all – all', 'all-all'}
_SKIP_KEYS   = {'display_data', 'drivers_explanation'}


# ── BASIC ROW ENDPOINTS ───────────────────────────────────────────────────────

def _nonzero(r):
    s2, u2 = r.get('SALES_P2'), r.get('UNITS_P2')
    if s2 is None and u2 is None:
        return True
    try:
        s = float(s2) if s2 is not None else 0.0
    except (TypeError, ValueError):
        s = 0.0
    try:
        u = float(u2) if u2 is not None else 0.0
    except (TypeError, ValueError):
        u = 0.0
    return s != 0.0 or u != 0.0


@bp.route('/api/dept-rows')
def api_dept_rows():
    period = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'
    rows = get_dept_rows(period=period)
    seen, out = set(), []
    for r in rows:
        if not _nonzero(r):
            continue
        k = str(r.get('DEPARTMENT_ID', '')).strip()
        if k and k not in seen:
            seen.add(k)
            out.append(r)
    return jsonify(out)


@bp.route('/api/cat-rows')
def api_cat_rows():
    dept_id = request.args.get('dept', '')
    period  = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'

    rows = [
        r for r in get_cat_rows(period=period, dept_id=dept_id)
        if _nonzero(r)
    ]

    seen, out = set(), []
    for r in rows:
        k = str(r.get('CATEGORY_ID', '')).strip()
        if k not in seen:
            seen.add(k)
            out.append(r)
    return jsonify(out)


@bp.route('/api/class-rows')
def api_class_rows():
    dept_id = request.args.get('dept', '')
    cat_id  = request.args.get('cat', '')
    period  = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'

    rows = [
        r for r in get_class_rows(period=period, dept_id=dept_id, cat_id=cat_id)
        if _nonzero(r)
    ]

    seen, out = set(), []
    for r in rows:
        k = (
            str(r.get('DEPARTMENT_ID', '')).strip(),
            str(r.get('CATEGORY_ID', '')).strip(),
            str(r.get('CLASS_ID', '')).strip(),
        )
        if k not in seen:
            seen.add(k)
            out.append(r)
    return jsonify(out)


# ── TREND DATA ────────────────────────────────────────────────────────────────

@bp.route('/api/trend-data')
def api_trend_data():
    # Use period-specific cached rows (already in prewarm cache) instead of
    # get_dept_rows() which hits the heavy dept_all full-table query every call.
    depts_seen: dict = {}
    for p in PERIODS:
        for r in get_dept_rows(period=p):
            did   = str(r.get('DEPARTMENT_ID', '')).strip()
            dname = str(r.get('Department', 'Dept ' + did)).strip()
            if not did or did == 'All Departments ID':
                continue
            if did not in depts_seen:
                depts_seen[did] = {'id': did, 'name': dname, 'periods': {}}
            pdata = {}
            for cy_k, ly_k in _MKEYS:
                cy = r.get(cy_k)
                ly = r.get(ly_k)
                try:
                    cy = float(cy)
                except (TypeError, ValueError):
                    cy = None
                try:
                    ly = float(ly)
                except (TypeError, ValueError):
                    ly = None
                chg = round((cy - ly) / abs(ly) * 100, 2) if cy is not None and ly else None
                pdata[cy_k] = {'cy': cy, 'ly': ly, 'chg': chg}
            depts_seen[did]['periods'][p] = pdata
    result = sorted(depts_seen.values(), key=lambda d: int(d['id']) if d['id'].isdigit() else 99)
    return jsonify(result)


# ── UPC WEEKLY ────────────────────────────────────────────────────────────────

@bp.route('/api/upc-weekly')
def api_upc_weekly():
    dept_id  = request.args.get('dept', '')
    cat_id   = request.args.get('cat', '')
    class_id = request.args.get('class', '')
    period   = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'

    if not is_configured():
        return jsonify({'weeks': [], 'cy': [], 'ly': [], 'error': 'Databricks not configured'})

    def _f(v):
        try:
            return round(float(v), 4) if v is not None else None
        except (TypeError, ValueError):
            return None

    try:
        rows = get_upc_weekly_chart_rows(
            dept_id=dept_id,
            cat_id=cat_id,
            class_id=class_id
        )
    except Exception as e:
        return jsonify({'weeks': [], 'cy': [], 'ly': [], 'error': str(e)})

    if not rows:
        return jsonify({'weeks': [], 'cy': [], 'ly': []})

    # Group all rows by fiscal year, then by week number
    by_year: dict = {}
    for r in rows:
        yr = int(r.get('FISCAL_YEAR_NBR', 0))
        wk = int(r.get('FISCAL_WEEK_NBR', 0))
        by_year.setdefault(yr, {})[wk] = r

    years = sorted(by_year.keys(), reverse=True)
    cy_year = years[0]
    ly_year = years[1] if len(years) > 1 else cy_year - 1
    cy_data = dict(by_year[cy_year])
    ly_data = by_year.get(ly_year, {})

    # If CY is sparse (<6 weeks), pad earlier weeks from LY as placeholder
    if len(cy_data) < 6 and ly_data:
        merged = dict(ly_data)
        merged.update(cy_data)
        cy_data = merged

    weeks = sorted(cy_data.keys())

    # Apply period trimming
    n = {'last_52_weeks': 52, 'last_26_weeks': 26, 'last_12_weeks': 12}.get(period, len(weeks))
    weeks = weeks[-n:] if len(weeks) > n else weeks

    def _s(field, data_by_week):
        return [_f((data_by_week.get(w) or {}).get(field)) for w in weeks]

    return jsonify({
        'weeks':       weeks,
        'sales_cy':    _s('sales',    cy_data), 'sales_ly':    _s('sales',    ly_data),
        'units_cy':    _s('units',    cy_data), 'units_ly':    _s('units',    ly_data),
        'agp_pct_cy':  _s('agp_pct', cy_data), 'agp_pct_ly':  _s('agp_pct', ly_data),
        'agp_cy':      _s('agp',     cy_data),  'agp_ly':      _s('agp',     ly_data),
        'cogs_cy':     _s('cogs',    cy_data),  'cogs_ly':     _s('cogs',    ly_data),
        'markdown_cy': _s('markdown',cy_data),  'markdown_ly': _s('markdown', ly_data),
        'aiv_cy':      _s('aiv',     cy_data),  'aiv_ly':      _s('aiv',     ly_data),
        'cy':          _s('sales',   cy_data),  'ly':          _s('sales',    ly_data),
    })


# ── PT-ROWS (UPC PERFORMANCE) ─────────────────────────────────────────────────

@bp.route('/api/pt-rows')
def api_pt_rows():
    """Return processed UPC-performance rows as JSON for client-side period switching."""
    period  = request.args.get('period', 'year_to_date')
    dept_id = request.args.get('dept', '')
    cat_id  = request.args.get('cat', '')
    class_id = request.args.get('class', '')
    if period not in PERIODS:
        period = 'year_to_date'

    dept_norm = nid(dept_id)
    _cat_label_by_id = {}
    _class_label_by_id = {}
    try:
        for r in get_cat_rows(period=period, dept_id=dept_norm):
            did = nid(r.get('DEPARTMENT_ID', ''))
            cid = nid(r.get('CATEGORY_ID', ''))
            name = str(r.get('Category') or r.get('CATEGORY') or '').strip()
            if did and cid and name and _nonzero(r):
                _cat_label_by_id[(did, cid)] = name
        for r in get_class_rows(period=period, dept_id=dept_norm):
            did = nid(r.get('DEPARTMENT_ID', ''))
            cid = nid(r.get('CATEGORY_ID', ''))
            clid = nid(r.get('CLASS_ID', ''))
            name = str(r.get('Class') or r.get('CLASS') or '').strip()
            if did and cid and clid and name and _nonzero(r):
                _class_label_by_id[(did, cid, clid)] = name
    except Exception:
        _cat_label_by_id = {}
        _class_label_by_id = {}

    rows = []
    try:
        for row in get_upc_perf_rows(
            period=period,
            dept_id=dept_norm,
            cat_id=nid(cat_id),
            class_id=nid(class_id)
        ):
            if dept_id and nid(row.get('DEPARTMENT_ID', '')) != nid(dept_id):
                continue
            prod_raw = pick_item_name(row)
            if clean_name(prod_raw).lower() in _AGG_NAMES:
                continue
            row.update(parse_display_data(row.get('Display_data', '')))
            if not _nonzero(row):
                continue
            row['product']       = clean_name(prod_raw)
            row['DEPARTMENT'] = clean_name(row.get('DEPARTMENT_ID_NAME') or row.get('DEPARTMENT') or '')
            row['DEPARTMENT_ID'] = nid(row.get('DEPARTMENT_ID', ''))
            row['CATEGORY_ID']   = nid(row.get('CATEGORY_ID', ''))
            row['CLASS_ID']      = nid(row.get('CLASS_ID', ''))
            cat_label = _cat_label_by_id.get((row['DEPARTMENT_ID'], row['CATEGORY_ID']))
            if cat_label:
                row['CATEGORY'] = cat_label
                row['Category'] = cat_label
            class_label = _class_label_by_id.get((row['DEPARTMENT_ID'], row['CATEGORY_ID'], row['CLASS_ID']))
            if class_label:
                row['CLASS'] = class_label
                row['Class'] = class_label
            rows.append({k: safe_json(v) for k, v in row.items() if k.lower() not in _SKIP_KEYS})
    except Exception as e:
        return jsonify({'rows': [], 'error': str(e), 'period': period})

    def _agg_row(row, level):
        out = {k: safe_json(v) for k, v in dict(row).items() if k.lower() not in _SKIP_KEYS}
        out['__agg_level'] = level
        out['DEPARTMENT_ID'] = nid(out.get('DEPARTMENT_ID', ''))
        out['CATEGORY_ID'] = nid(out.get('CATEGORY_ID', ''))
        out['CLASS_ID'] = nid(out.get('CLASS_ID', ''))
        out['product'] = clean_name(
            out.get('CLASS') or out.get('Class') or out.get('Category') or
            out.get('CATEGORY') or out.get('Department') or out.get('DEPARTMENT') or level
        )
        return out

    kpi_agg_rows = []
    try:
        dept_norm = nid(dept_id)
        if dept_norm:
            for r in get_dept_rows(period=period):
                if nid(r.get('DEPARTMENT_ID', '')) == dept_norm:
                    kpi_agg_rows.append(_agg_row(r, 'department'))
                    break
            for r in get_cat_rows(period=period, dept_id=dept_norm):
                if nid(r.get('DEPARTMENT_ID', '')) == dept_norm and _nonzero(r):
                    kpi_agg_rows.append(_agg_row(r, 'category'))
            for r in get_class_rows(period=period, dept_id=dept_norm):
                if nid(r.get('DEPARTMENT_ID', '')) == dept_norm and _nonzero(r):
                    kpi_agg_rows.append(_agg_row(r, 'class'))
    except Exception:
        kpi_agg_rows = []

    return jsonify({'rows': rows, 'kpi_agg_rows': kpi_agg_rows, 'period': period})


# -- UPC3 --------------------------------------------------------------------

@bp.route('/api/upc3-vendors')
def api_upc3_vendors():
    """Return top vendors for the UPC3 modal."""
    dept_id = request.args.get('dept', '')
    cat_id = request.args.get('cat', '')
    period = request.args.get('period', 'year_to_date')
    try:
        return jsonify(get_upc3_vendors(dept_id=dept_id, cat_id=cat_id, period=period))
    except Exception as e:
        return jsonify({'vendors': [], 'count': 0, 'error': str(e)})


@bp.route('/api/upc3-availability')
def api_upc3_availability():
    """Return categories that have UPC3 promo-plan rows."""
    dept_id = request.args.get('dept', '').strip()
    try:
        return jsonify(get_upc3_category_availability(dept_id=dept_id))
    except Exception as e:
        return jsonify({'categories': [], 'counts': {}, 'error': str(e)})


@bp.route('/api/upc3-ncrcs')
def api_upc3_ncrcs():
    """Return UPC3 promotion rows from the service layer."""
    dept_id = request.args.get('dept', '').strip()
    cat_id = request.args.get('cat', '').strip()
    period = request.args.get('period', 'year_to_date').strip()
    vendor = request.args.get('vendor', '').strip()
    try:
        return jsonify(get_upc3_ncrcs(dept_id=dept_id, cat_id=cat_id, period=period, vendor=vendor))
    except Exception as e:
        return jsonify({'ncrcs': [], 'vendors': [], 'summary': {'ncrc_count': 0}, 'error': str(e)})


@bp.route('/api/upc3-tactic-candidates')
def api_upc3_tactic_candidates():
    """Return tactic candidates lazily for a selected NCRC/week."""
    dept_id = request.args.get('dept', '').strip()
    cat_id = request.args.get('cat', '').strip()
    period = request.args.get('period', 'year_to_date').strip()
    vendor = request.args.get('vendor', '').strip()
    ncrc_id = request.args.get('ncrc', '').strip()
    week = request.args.get('week', '').strip()
    try:
        return jsonify(get_upc3_tactic_candidates(
            dept_id=dept_id,
            cat_id=cat_id,
            period=period,
            vendor=vendor,
            ncrc_id=ncrc_id,
            week=week,
        ))
    except Exception as e:
        return jsonify({'ncrc_id': ncrc_id, 'week': week, 'candidates': [], 'count': 0, 'error': str(e)})

# -- STORE SALES --------------------------------------------------------------

@bp.route('/api/store-sales')
def api_store_sales():
    dept_id  = request.args.get('dept', '')
    cat_id   = request.args.get('cat', '')
    period   = request.args.get('period', 'year_to_date')
    district = request.args.get('district', '')

    try:
        import pandas as pd
        _df_store = pd.DataFrame(get_store_rows(
            dept_id=dept_id, cat_id=cat_id, period=period, district=district))
        if len(_df_store) == 0:
            for fallback in ['last_52_weeks', 'last_26_weeks', 'last_12_weeks', 'year_to_date']:
                if fallback == period:
                    continue
                _df_store = pd.DataFrame(get_store_rows(
                    dept_id=dept_id, cat_id=cat_id, period=fallback, district=district))
                if len(_df_store) > 0:
                    period = fallback
                    break
    except Exception as e:
        return jsonify({'error': 'LOAD_ERROR', 'message': str(e)}), 500

    def _clean_val(v):
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return None
        return v

    results = []
    try:
        for row in _df_store.to_dict(orient='records'):
            sid = str(row.get('STORE_ID') or '').strip()
            if not sid or sid.lower() in ('null', ''):
                continue
            flag = str(row.get('ACTIVE_STORE_FLAG') or '').strip().upper()
            if flag and flag not in ('Y', '1', 'TRUE', 'YES', ''):
                continue
            rp = str(row.get('time_period') or '').strip().lower()
            if rp and rp != period:
                continue
            if dept_id:
                rd = str(row.get('DEPARTMENT_ID') or '').strip()
                if rd not in (dept_id, 'All', ''):
                    continue
            if cat_id:
                rc = str(row.get('CATEGORY_ID') or '').strip()
                if rc not in (cat_id, 'All', ''):
                    continue
            if district:
                rdistr = str(row.get('District') or row.get('DISTRICT_CD') or '').strip()
                if rdistr != district:
                    continue
            results.append({
                'store_id':    sid,
                'city':        str(row.get('City') or '').strip(),
                'district':    str(row.get('District') or row.get('DISTRICT_CD') or '').strip(),
                'dept_id':     str(row.get('DEPARTMENT_ID') or '').strip(),
                'dept_name':   str(row.get('DEPARTMENT_ID_NAME') or row.get('Department') or '').strip(),
                'cat_id':      str(row.get('CATEGORY_ID') or '').strip(),
                'cat_name':    str(row.get('CATEGORY_ID_NAME') or row.get('Category') or '').strip(),
                'revenue_cy':  _clean_val(row.get('SALES_P2')),
                'revenue_ly':  _clean_val(row.get('SALES_P1')),
                'revenue_chg': _clean_val(row.get('SALES_PCT_CHG')),
                'units_cy':    _clean_val(row.get('UNITS_P2')),
                'units_chg':   _clean_val(row.get('UNITS_PCT_CHG')),
                'agp_pct':     _clean_val(row.get('AGP_RATE_P2')),
                'agp_pct_ly':  _clean_val(row.get('AGP_RATE_P1')),
                'agp_chg':     _clean_val(row.get('AGP_RATE_PCT_CHG')),
                'agp_amt':     _clean_val(row.get('AGP_COST_P2')),
                'market_share':_clean_val(row.get('MARKET_SHARE_P2') or row.get('MARKET_SHARE_FOOD_P2')),
                'cogs':        _clean_val(row.get('COGS_P2')),
                'dead_net':    _clean_val(row.get('DEADNET_COST_P2')),
                'allowances':  _clean_val(row.get('ALLOWANCES_P2')),
                'markdown':    _clean_val(row.get('MARKDOWN_AMT_P2')),
                'aiv':         _clean_val(row.get('AIV_P2')),
                'bog_pct':     _clean_val(row.get('BOG_PERC_P2')),
                'sales_mix':   _clean_val(row.get('SALES_MIX_PERC') or row.get('ECOM_P2')),
                'ownbrand':    _clean_val(row.get('OWNBRAND_P2')),
                'ecom_pct':    _clean_val(row.get('ECOM_P2')),
                'ecom_chg':    _clean_val(row.get('ECOM_PCT_CHG')),
            })
    except Exception as e:
        return jsonify({'error': 'READ_ERROR', 'message': str(e)}), 500

    try:
        results.sort(key=lambda r: float(r.get('revenue_cy') or 0), reverse=True)
        active   = [r for r in results if r.get('revenue_cy') is not None]
        total    = len(active)
        avg_rev  = sum(float(r.get('revenue_cy') or 0) for r in active) / total if total else 0
        top      = active[0] if active else {}
        bottom   = active[-1] if active else {}
        districts = sorted({r['district'] for r in results if r.get('district')})
        depts = sorted({(r['dept_id'], r['dept_name']) for r in results
                        if r.get('dept_id') and r.get('dept_name')}, key=lambda x: x[0])
        cats  = sorted({(r['cat_id'], r['cat_name']) for r in results
                        if r.get('cat_id') and r.get('cat_name')},  key=lambda x: x[0])
        return jsonify({
            'stores':     results,
            'districts':  districts,
            'depts':      [{'id': d[0], 'name': d[1]} for d in depts],
            'categories': [{'id': c[0], 'name': c[1]} for c in cats],
            'summary': {
                'total_stores': total,
                'avg_revenue':  round(avg_rev, 2),
                'top_store':    {'id': top.get('store_id'), 'city': top.get('city'),
                                 'revenue': top.get('revenue_cy'), 'chg': top.get('revenue_chg')},
                'bottom_store': {'id': bottom.get('store_id'), 'city': bottom.get('city'),
                                 'revenue': bottom.get('revenue_cy'), 'chg': bottom.get('revenue_chg')},
            }
        })
    except Exception as e:
        return jsonify({'error': 'PROCESS_ERROR', 'message': str(e)}), 500


# ── WEEKLY TRENDS ─────────────────────────────────────────────────────────────

@bp.route('/api/weekly-trends')
def api_weekly_trends():
    dept_id = request.args.get('dept', '')
    cat_id  = request.args.get('cat', '')

    try:
        import pandas as pd
        _df_trends = pd.DataFrame(get_trend_rows(dept_id=dept_id))
    except Exception as e:
        return jsonify({'error': str(e), 'series': [], 'weeks': [], 'depts': []}), 200

    weeks_cy: dict = {}
    depts_seen: dict = {}
    cats_seen: dict  = {}

    try:
        for row in _df_trends.to_dict(orient='records'):
            rdept = str(row.get('DEPARTMENT_ID') or '').strip()
            rcat  = str(row.get('CATEGORY_ID') or '').strip()
            inc   = str(row.get('INCOMPLETE_WEEK_FLAG') or '0').strip()
            if inc in ('1', 'True', 'true'):
                continue
            dname = str(row.get('DEPARTMENT_ID_NAME') or row.get('DEPARTMENT') or '').strip()
            cname = str(row.get('CATEGORY_ID_NAME') or row.get('CATEGORY') or '').strip()
            if rdept and rdept not in depts_seen:
                depts_seen[rdept] = dname
            if rcat and rcat not in cats_seen:
                cats_seen[rcat] = cname
            if dept_id and rdept != dept_id:
                continue
            if cat_id and rcat != cat_id:
                continue
            wk = row.get('FISCAL_WEEK_NBR')
            try:
                wk = int(float(wk))
            except (TypeError, ValueError):
                continue
            try:
                dd = json.loads(row.get('timeseries_json') or '{}')
            except Exception:
                dd = {}
            if not dd:
                continue
            if wk not in weeks_cy:
                weeks_cy[wk] = {}
            for k, v in dd.items():
                try:
                    fv = float(v)
                    weeks_cy[wk][k] = weeks_cy[wk].get(k, 0) + fv
                except (TypeError, ValueError):
                    pass
    except Exception as e:
        return jsonify({'error': 'READ_ERROR', 'message': str(e)}), 500

    all_weeks = sorted(weeks_cy.keys())
    series = []
    for wk in all_weeks:
        entry = {'week': wk}
        entry.update(weeks_cy[wk])
        series.append(entry)

    return jsonify({
        'series':     series,
        'weeks':      all_weeks,
        'depts':      [{'id': k, 'name': v} for k, v in sorted(depts_seen.items())],
        'categories': [{'id': k, 'name': v} for k, v in sorted(cats_seen.items())],
    })


# ── FILTER-DATA ENDPOINTS (POST) ─────────────────────────────────────────────

@bp.route('/api/filter-data/heatmap', methods=['POST'])
def api_filter_heatmap():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_heatmap_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/division', methods=['POST'])
def api_filter_division():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_division_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/department', methods=['POST'])
def api_filter_department():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_department_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/category', methods=['POST'])
def api_filter_category():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_category_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/class', methods=['POST'])
def api_filter_class():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_class_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/vendor', methods=['POST'])
def api_filter_vendor():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_vendor_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/stores', methods=['POST'])
def api_filter_stores():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_store_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/upc', methods=['POST'])
def api_filter_upc():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_upc_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500


@bp.route('/api/filter-data/trends', methods=['POST'])
def api_filter_trends():
    try:
        payload = request.get_json(force=True, silent=True) or {}
        return jsonify(get_trend_data(payload))
    except Exception as e:
        return jsonify({'rows': [], 'row_count': 0, 'error': str(e)}), 500

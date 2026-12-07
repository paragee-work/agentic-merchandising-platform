"""
Vendor API routes — categories, detail panel, AI takeaway, NCRC weekly trend.
All routes registered on the shared `bp` blueprint from routes/__init__.py.
"""
import json
import re
from collections import defaultdict

from flask import request, jsonify

from . import bp
from services.ai_service import chat as ai_chat
from services.data_service import (
    _fetch,
    get_vendor_rows,
    get_vendor_perf_rows,
    COMPARISON_MAP,
    TABLE_VENDOR,
    TABLE_VENDOR_PERF,
    TABLE_VENDOR_NCRC,
    TABLE_VENDOR_FLAG,
    TABLE_VENDOR_TREND,
)
from services.databricks_client import execute


# ── Shared constants ──────────────────────────────────────────────────────────

FLAG_KEY_MAP = {
    'COST_INFLATION_FLAG':                     'cost_inflation',
    'UNDERFUNDED_FLAG':                        'underfunded',
    'OVERFUNDED_FLAG':                         'overfunded',
    'DECLINING_VENDOR_FLAG':                   'declining_support',
    'DISTRIBUTION_EXPANSION_OPPORTUNITY_FLAG': 'distribution_expansion',
}

VENDOR_COMPARISON_DEFAULTS = {
    'last_12_weeks': 'same_12_weeks_ly',
    'last_26_weeks': 'same_26_weeks_ly',
    'last_52_weeks': 'previous_52weeks',
    'year_to_date':  'previous_year_to_date',
}

PERIOD_WEEKS = {
    'last_12_weeks': 12,
    'last_26_weeks': 26,
    'last_52_weeks': 52,
    'year_to_date':  None,
}

# KPI fields shown in driver tiles from NCRC_KPI column in flag_wise
# Order matters — tiles render in this sequence
KPI_FIELD_CONFIG = [
    ('Funding_Change',                       'Funding Change',           'pct_frac'),
    ('Cost_Inflation',                       'Cost Inflation',           'pct_frac'),
    ('P2_TOTAL_ALLOWANCES',                  'CY Allowances',            '$'),
    ('P1_TOTAL_ALLOWANCES',                  'LY Allowances',            '$'),
    ('P2_NET_AMT',                           'CY Sales',                 '$'),
    ('P1_NET_AMT',                           'LY Sales',                 '$'),
    ('P2_DISTINCT_UPC',                      'CY UPCs',                  'n'),
    ('P1_DISTINCT_UPC',                      'LY UPCs',                  'n'),
    ('Category_Median_P2_TOTAL_ALLOWANCES',  'Cat Median Allow.',        '$'),
    ('P2_UNIT_VENDOR_LIST_COST',             'CY Unit Cost',             '$'),
    ('P1_UNIT_VENDOR_LIST_COST',             'LY Unit Cost',             '$'),
    ('P2_UNIT_DEAD_NET_COST',                'CY Dead Net / Unit',       '$'),
    ('P1_UNIT_DEAD_NET_COST',                'LY Dead Net / Unit',       '$'),
]


# ── Shared helpers ────────────────────────────────────────────────────────────

def _pchg(p2, p1):
    if p2 is not None and p1 is not None and p1 != 0:
        return round((p2 - p1) / abs(p1) * 100, 2)
    return None

def _ppchg(p2, p1):
    if p2 is not None and p1 is not None:
        return round(p2 - p1, 4)
    return None

def _fv(v):
    """Safe float or None."""
    if v is None or v == '':
        return None
    try:
        f = float(v)
        return None if (f != f) else f   # NaN check
    except (TypeError, ValueError):
        return None

def _clean(s):
    return re.sub(r'^\d+\s*[–—\-]\s*', '', str(s or '')).strip()

def _safe_str(s):
    raw = str(s or '').strip()
    return '' if raw in ('{}', 'null', 'None', 'nan', '[]') else raw


def _parse_ncrc_display(raw):
    """Parse Level/Values array from vendor_ncrc_performance Display_data."""
    vals = {}
    if not raw:
        return vals
    try:
        dd = json.loads(raw) if isinstance(raw, str) else raw
        if isinstance(dd, list) and dd:
            entry = next(
                (x for x in dd if isinstance(x, dict)
                 and str(x.get('Level', '')).lower() == 'total'),
                dd[0],
            )
            if entry:
                for v in entry.get('Values', []):
                    fn = v.get('Field_Name', '')
                    vals[fn + '_P2']      = v.get('Period2_Value')
                    vals[fn + '_P1']      = v.get('Period1_Value')
                    vals[fn + '_PCT_CHG'] = v.get('%Change')
    except Exception:
        pass
    return vals


def _parse_ncrc_kpi(raw_kpi):
    """
    Parse NCRC_KPI column from vendor_insights_flag_wise.
    Structure: [{"NCRC": "id", "flag_json": "{...kpi fields...}"}]
    Returns dict: {ncrc_id_str: [{"label", "value", "fmt"}]}
    """
    result = {}
    if not raw_kpi or str(raw_kpi).strip() in ('{}', 'null', 'None', '[]', ''):
        return result
    try:
        entries = json.loads(raw_kpi) if isinstance(raw_kpi, str) else raw_kpi
        if not isinstance(entries, list):
            return result
        for entry in entries:
            ncrc_id = str(entry.get('NCRC', '')).strip()
            flag_json_raw = entry.get('flag_json', '{}')
            try:
                kpi = json.loads(flag_json_raw) if isinstance(flag_json_raw, str) else flag_json_raw
            except Exception:
                kpi = {}
            tiles = []
            for key, label, fmt in KPI_FIELD_CONFIG:
                if key in kpi and kpi[key] is not None:
                    try:
                        val = float(kpi[key])
                        tiles.append({'label': label, 'value': round(val, 4), 'fmt': fmt})
                    except (TypeError, ValueError):
                        pass
            if ncrc_id:
                if ncrc_id not in result:
                    result[ncrc_id] = []
                result[ncrc_id].extend(tiles)
    except Exception:
        pass
    return result


def _parse_drivers(raw):
    """Return list of driver KPI tile dicts from drivers_data column in vendor_ncrc_performance."""
    try:
        dd = json.loads(raw) if isinstance(raw, str) and raw.strip() not in ('{}', 'null', 'None', '') else {}
        if not dd:
            return []
        def _g(k):
            v = dd.get(k)
            return round(float(v), 4) if v not in (None, '', 'None') else None
        return [
            {'label': 'Dead Net Cost / Unit',
             'cy': _g('P2_DEAD_NET_COST_PER_UNIT'), 'ly': _g('P1_DEAD_NET_COST_PER_UNIT'),
             'chg_pct': _g('DEAD_NET_COST_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_DEAD_NET_COST_VS_CAT_PCT'), 'fmt': '$'},
            {'label': 'Net Cost / Unit',
             'cy': _g('P2_NET_COST_PER_UNIT'), 'ly': _g('P1_NET_COST_PER_UNIT'),
             'chg_pct': _g('NET_COST_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_NET_COST_VS_CAT_PCT'), 'fmt': '$'},
            {'label': 'Allowance Rate / Unit',
             'cy': _g('P2_ALLOWANCE_RATE_PER_UNIT'), 'ly': _g('P1_ALLOWANCE_RATE_PER_UNIT'),
             'chg_pct': _g('ALLOWANCE_RATE_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_ALLOWANCE_RATE_VS_CAT_PCT'), 'fmt': '$'},
            {'label': 'Total Allowance / Unit',
             'cy': _g('P2_TOTAL_ALLOWANCE_PER_UNIT'), 'ly': _g('P1_TOTAL_ALLOWANCE_PER_UNIT'),
             'chg_pct': _g('TOTAL_ALLOWANCE_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_TOTAL_ALLOWANCE_VS_CAT_PCT'), 'fmt': '$'},
            {'label': 'Regular Price / Unit',
             'cy': _g('P2_REGULAR_PRICE_PER_UNIT'), 'ly': _g('P1_REGULAR_PRICE_PER_UNIT'),
             'chg_pct': _g('REGULAR_PRICE_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_REGULAR_PRICE_VS_CAT_PCT'), 'fmt': '$'},
            {'label': 'AIV',
             'cy': _g('P2_AIV'), 'ly': _g('P1_AIV'),
             'chg_pct': _g('AIV_P2_MINUS_P1_PCT'), 'vs_cat': _g('P2_AIV_VS_CAT_PCT'), 'fmt': '$'},
        ]
    except Exception:
        return []


# ── /api/vendor/categories ─────────────────────────────────────────────────

@bp.route('/api/vendor/categories')
def vendor_categories():
    """Category-level metrics — called when a vendor row is clicked."""
    vendor_name = request.args.get('vendor', '').strip()
    period      = request.args.get('period', 'last_52_weeks').strip().lower()
    comparison  = request.args.get('comparison', '').strip().lower()
    dept_id     = request.args.get('dept_id', '').strip()

    if not vendor_name:
        return jsonify({'error': 'vendor param required'}), 400
    if not comparison:
        comparison = VENDOR_COMPARISON_DEFAULTS.get(period, 'previous_year_to_date')

    try:
        # 1. vendor_performance rows for this vendor
        vp_rows = get_vendor_perf_rows(
            dept_id=dept_id, period=period, comparison=comparison,
            vendor=vendor_name, limit=500,
        )

        # 2. NCRC count per category — count unique NCRCs (deduplicated)
        ncrc_conds = [
            "type = 'ncrc'",
            "TRIM(CAST(VENDOR_NM AS STRING)) = :vendor",
            "time_period = :period",
            "comparison  = :comparison",
        ]
        ncrc_params = {'vendor': vendor_name, 'period': period, 'comparison': comparison}
        if dept_id:
            ncrc_conds.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            ncrc_params['dept_id'] = dept_id

        ncrc_count_rows = execute(
            f"""SELECT CAST(CATEGORY_ID AS STRING) AS CATEGORY_ID,
                       COUNT(DISTINCT CAST(NATIONAL_COMMON_RETAIL_CD AS STRING)) AS ncrc_count
                FROM   {TABLE_VENDOR_NCRC}
                WHERE  {' AND '.join(ncrc_conds)}
                GROUP BY CATEGORY_ID""",
            ncrc_params,
        )
        ncrc_by_cat = {str(r['CATEGORY_ID']).strip(): int(r.get('ncrc_count') or 0)
                       for r in ncrc_count_rows}

        # 3. Aggregate vendor_performance rows by category
        grouped = defaultdict(list)
        for row in vp_rows:
            key = (str(row.get('DEPARTMENT_ID', '')).strip(),
                   str(row.get('CATEGORY_ID', '')).strip())
            grouped[key].append(row)

        DOLLAR_KEYS = ['NET_AMT_P2', 'NET_AMT_P1', 'ITEM_QTY_P2', 'ITEM_QTY_P1',
                       'AGP_AMT_P2', 'AGP_AMT_P1', 'COST_OF_GOODS_AMT_P2',
                       'COST_OF_GOODS_AMT_P1', 'TOTAL_ALLOWANCES_P2',
                       'TOTAL_ALLOWANCES_P1', 'DEADNET_COST_P2', 'DEADNET_COST_P1']

        categories = []
        for (dept_id_val, cat_id_val), grp in grouped.items():
            if not cat_id_val:
                continue
            totals = {k: 0.0 for k in DOLLAR_KEYS}
            healthy_all = True
            for row in grp:
                h = row.get('isHealthy')
                if h not in (1, '1', True):
                    healthy_all = False
                for k in DOLLAR_KEYS:
                    v = _fv(row.get(k))
                    if v is not None:
                        totals[k] += v

            # Weighted-avg AIV and AGP%
            aiv_n  = sum((_fv(r.get('AIV_P2')) or 0) * (_fv(r.get('NET_AMT_P2')) or 0) for r in grp)
            aiv_p2 = round(aiv_n / totals['NET_AMT_P2'], 4) if totals['NET_AMT_P2'] else None
            aiv_p1n= sum((_fv(r.get('AIV_P1')) or 0) * (_fv(r.get('NET_AMT_P1')) or 0) for r in grp)
            aiv_p1 = round(aiv_p1n / totals['NET_AMT_P1'], 4) if totals['NET_AMT_P1'] else None

            agp_n  = sum((_fv(r.get('AGP_PCT_P2')) or 0) * (_fv(r.get('NET_AMT_P2')) or 0) for r in grp)
            agp_p2 = round(agp_n / totals['NET_AMT_P2'], 4) if totals['NET_AMT_P2'] else None
            agp_p1n= sum((_fv(r.get('AGP_PCT_P1')) or 0) * (_fv(r.get('NET_AMT_P1')) or 0) for r in grp)
            agp_p1 = round(agp_p1n / totals['NET_AMT_P1'], 4) if totals['NET_AMT_P1'] else None

            first     = grp[0]
            cat_name  = _clean(first.get('CATEGORY',   cat_id_val))
            dept_name = _clean(first.get('DEPARTMENT', dept_id_val))

            categories.append({
                'category_id':    cat_id_val,
                'dept_id':        dept_id_val,
                'category_name':  cat_name,
                'dept_name':      dept_name,
                'is_healthy':     healthy_all,
                'ncrc_count':     ncrc_by_cat.get(cat_id_val, 0),
                'SALES_P2':       round(totals['NET_AMT_P2'], 2),
                'SALES_P1':       round(totals['NET_AMT_P1'], 2),
                'SALES_PCT_CHG':  _pchg(totals['NET_AMT_P2'], totals['NET_AMT_P1']),
                'UNITS_P2':       round(totals['ITEM_QTY_P2'], 0),
                'UNITS_P1':       round(totals['ITEM_QTY_P1'], 0),
                'UNITS_PCT_CHG':  _pchg(totals['ITEM_QTY_P2'], totals['ITEM_QTY_P1']),
                'AIV_P2':         aiv_p2,
                'AIV_P1':         aiv_p1,
                'AIV_PCT_CHG':    _pchg(aiv_p2, aiv_p1),
                'AGP_PCT_P2':     agp_p2,
                'AGP_PCT_P1':     agp_p1,
                'AGP_PCT_CHG':    _ppchg(agp_p2, agp_p1),
                'AGP_AMT_P2':     round(totals['AGP_AMT_P2'], 2),
                'AGP_AMT_P1':     round(totals['AGP_AMT_P1'], 2),
                'AGP_AMT_PCT_CHG':_pchg(totals['AGP_AMT_P2'], totals['AGP_AMT_P1']),
                'COGS_P2':        round(totals['COST_OF_GOODS_AMT_P2'], 2),
                'COGS_P1':        round(totals['COST_OF_GOODS_AMT_P1'], 2),
                'COGS_PCT_CHG':   _pchg(totals['COST_OF_GOODS_AMT_P2'], totals['COST_OF_GOODS_AMT_P1']),
                'ALLOW_P2':       round(totals['TOTAL_ALLOWANCES_P2'], 2),
                'ALLOW_P1':       round(totals['TOTAL_ALLOWANCES_P1'], 2),
                'ALLOW_PCT_CHG':  _pchg(totals['TOTAL_ALLOWANCES_P2'], totals['TOTAL_ALLOWANCES_P1']),
                'DEADNET_P2':     round(totals['DEADNET_COST_P2'], 2),
                'DEADNET_P1':     round(totals['DEADNET_COST_P1'], 2),
                'DEADNET_PCT_CHG':_pchg(totals['DEADNET_COST_P2'], totals['DEADNET_COST_P1']),
            })

        categories.sort(key=lambda c: c['SALES_P2'] or 0, reverse=True)
        return jsonify({'vendor_name': vendor_name, 'categories': categories})

    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── /api/vendor/detail ─────────────────────────────────────────────────────

@bp.route('/api/vendor/detail')
def vendor_detail():
    vendor_name = request.args.get('vendor', '').strip()
    period      = request.args.get('period', 'last_52_weeks').strip().lower()
    comparison  = request.args.get('comparison', '').strip().lower()
    category_id = request.args.get('category_id', '').strip()
    dept_id     = request.args.get('dept_id', '').strip()

    if not vendor_name:
        return jsonify({'error': 'vendor param required'}), 400
    if not comparison:
        comparison = VENDOR_COMPARISON_DEFAULTS.get(period, COMPARISON_MAP.get(period, 'previous_year_to_date'))

    # ── 1. vendor_fiscal_data — P2 metrics + period dates ──────────────────
    try:
        vfd_rows = get_vendor_rows(dept_id=dept_id, period=period,
                                   comparison=comparison, limit=2000)
        vfd_vendor = [r for r in vfd_rows
                      if str(r.get('VENDOR_NM') or '').strip() == vendor_name]

        SUM_FIELDS_VFD = [
            'NET_AMT_P2', 'ITEM_QTY_P2', 'AGP_AMT_P2', 'AIV_P2',
            'DEADNET_COST_P2', 'TOTAL_ALLOWANCES_P2', 'COST_OF_GOODS_AMT_P2',
            'TOTAL_MARKDOWN_AMT_P2', 'BOG_P2', 'GROSS_AMT_P2',
            'AGP_AMT_P1', 'COST_OF_GOODS_AMT_P1',
            'TOTAL_ALLOWANCES_P1', 'DEADNET_COST_P1',
        ]
        period_dates = {'p1_start': '', 'p1_end': '', 'p2_start': '', 'p2_end': ''}
        vfd_totals   = {k: 0.0 for k in SUM_FIELDS_VFD}
        agp_num, agp_den = 0.0, 0.0
        aiv_num, aiv_den = 0.0, 0.0

        for row in vfd_vendor:
            if not period_dates['p2_start']:
                period_dates = {
                    'p1_start': str(row.get('period1_start', '') or ''),
                    'p1_end':   str(row.get('period1_end',   '') or ''),
                    'p2_start': str(row.get('period2_start', '') or ''),
                    'p2_end':   str(row.get('period2_end',   '') or ''),
                }
            for k in SUM_FIELDS_VFD:
                v = _fv(row.get(k))
                if v is not None:
                    vfd_totals[k] += v
            agp = _fv(row.get('AGP_PCT_P2'))
            sal = _fv(row.get('NET_AMT_P2'))
            if agp is not None and sal:
                agp_num += agp * sal; agp_den += sal
            aiv = _fv(row.get('AIV_P2'))
            if aiv is not None and sal:
                aiv_num += aiv * sal; aiv_den += sal

    except Exception as e:
        return jsonify({'error': f'vendor_fiscal_data: {e}'}), 500

    # ── 2. vendor_performance — P1 metrics + isHealthy + period date fallback ─
    try:
        vp_rows = get_vendor_perf_rows(dept_id=dept_id, period=period,
                                       comparison=comparison, vendor=vendor_name, limit=500)
        p1_totals = {'NET_AMT_P1': 0.0, 'ITEM_QTY_P1': 0.0, 'ITEM_QTY_P2': 0.0}
        agp_p1_n, agp_p1_d = 0.0, 0.0
        aiv_p1_n, aiv_p1_d = 0.0, 0.0
        is_healthy = True

        for row in vp_rows:
            if row.get('isHealthy') not in (1, '1', True):
                is_healthy = False
            for k in ('NET_AMT_P1', 'ITEM_QTY_P1', 'ITEM_QTY_P2'):
                v = _fv(row.get(k))
                if v is not None:
                    p1_totals[k] += v
            agp1 = _fv(row.get('AGP_PCT_P1'))
            s1   = _fv(row.get('NET_AMT_P1'))
            if agp1 is not None and s1:
                agp_p1_n += agp1 * s1; agp_p1_d += s1
            a1 = _fv(row.get('AIV_P1'))
            if a1 is not None and s1:
                aiv_p1_n += a1 * s1; aiv_p1_d += s1
            # Period date fallback from vendor_performance
            if not period_dates['p2_start']:
                period_dates = {
                    'p1_start': str(row.get('period1_start', '') or ''),
                    'p1_end':   str(row.get('period1_end',   '') or ''),
                    'p2_start': str(row.get('period2_start', '') or ''),
                    'p2_end':   str(row.get('period2_end',   '') or ''),
                }

        s2 = vfd_totals['NET_AMT_P2'] or None
        s1 = p1_totals['NET_AMT_P1']  or None
        u2 = vfd_totals['ITEM_QTY_P2'] or p1_totals.get('ITEM_QTY_P2') or None
        u1 = p1_totals['ITEM_QTY_P1'] or None
        agp_pct_p2 = round(agp_num / agp_den, 4)     if agp_den > 0 else None
        agp_pct_p1 = round(agp_p1_n / agp_p1_d, 4)  if agp_p1_d > 0 else None
        aiv_p2_val = round(aiv_num / aiv_den, 4)     if aiv_den > 0 else None
        aiv_p1_val = round(aiv_p1_n / aiv_p1_d, 4)  if aiv_p1_d > 0 else None

    except Exception as e:
        return jsonify({'error': f'vendor_performance: {e}'}), 500

    # ── Build FM metrics dict ───────────────────────────────────────────────
    mdp2  = vfd_totals.get('TOTAL_MARKDOWN_AMT_P2') or None
    alp2  = vfd_totals.get('TOTAL_ALLOWANCES_P2')   or None
    alp1  = vfd_totals.get('TOTAL_ALLOWANCES_P1')   or None
    bog_p2= vfd_totals.get('BOG_P2')                or None
    mdpct_p2 = round(abs(mdp2) / s2 * 100, 2)  if (s2 and mdp2) else None
    mdcov_p2 = round(alp2 / abs(mdp2) * 100, 2) if (alp2 and mdp2) else None

    vendor_metrics = {
        'SALES_P2':        s2,    'SALES_P1':    s1,    'SALES_PCT_CHG':   _pchg(s2, s1),
        'UNITS_P2':        u2,    'UNITS_P1':    u1,    'UNITS_PCT_CHG':   _pchg(u2, u1),
        'AIV_P2':          aiv_p2_val, 'AIV_P1': aiv_p1_val, 'AIV_PCT_CHG': _pchg(aiv_p2_val, aiv_p1_val),
        'AGP_PCT_P2':      agp_pct_p2, 'AGP_PCT_P1': agp_pct_p1, 'AGP_PCT_CHG': _ppchg(agp_pct_p2, agp_pct_p1),
        'AGP_AMT_P2':      vfd_totals['AGP_AMT_P2'] or None,
        'AGP_AMT_P1':      vfd_totals['AGP_AMT_P1'] or None,
        'AGP_AMT_PCT_CHG': _pchg(vfd_totals['AGP_AMT_P2'], vfd_totals['AGP_AMT_P1']),
        'COGS_P2':         vfd_totals['COST_OF_GOODS_AMT_P2'] or None,
        'COGS_P1':         vfd_totals['COST_OF_GOODS_AMT_P1'] or None,
        'COGS_PCT_CHG':    _pchg(vfd_totals['COST_OF_GOODS_AMT_P2'], vfd_totals['COST_OF_GOODS_AMT_P1']),
        'ALLOW_P2':        alp2, 'ALLOW_P1': alp1, 'ALLOW_PCT_CHG': _pchg(alp2, alp1),
        'DEADNET_P2':      vfd_totals['DEADNET_COST_P2'] or None,
        'DEADNET_P1':      vfd_totals['DEADNET_COST_P1'] or None,
        'DEADNET_PCT_CHG': _pchg(vfd_totals['DEADNET_COST_P2'], vfd_totals['DEADNET_COST_P1']),
        # BOG_P2 is a dollar amount (Bill Out Gross); compute % from NET_AMT_P2
        'BOG_P2':          round(bog_p2 / s2 * 100, 2) if (bog_p2 and s2 and s2 > 0) else None,
        'MARKDOWN_P2':     mdp2,
        'MARKDOWN_PCT_P2': mdpct_p2, 'MARKDOWN_PCT_P1': None,
        'MD_COVERAGE_P2':  mdcov_p2, 'MD_COVERAGE_P1':  None,
    }

    # ── 3. vendor_ncrc_performance — NCRC rows ─────────────────────────────
    ncrc_rows = []
    try:
        ncrc_conds = [
            "type = 'ncrc'",
            "TRIM(CAST(VENDOR_NM AS STRING)) = :vendor",
            "time_period = :period",
            "comparison  = :comparison",
        ]
        ncrc_params = {'vendor': vendor_name, 'period': period, 'comparison': comparison}
        if dept_id:
            ncrc_conds.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            ncrc_params['dept_id'] = dept_id
        if category_id:
            ncrc_conds.append("CAST(CATEGORY_ID AS STRING) = :category_id")
            ncrc_params['category_id'] = category_id

        raw_ncrc = execute(
            f"SELECT * FROM {TABLE_VENDOR_NCRC} WHERE {' AND '.join(ncrc_conds)}",
            ncrc_params,
        )

        # Group by (CATEGORY_ID, NATIONAL_COMMON_RETAIL_CD) to deduplicate
        grouped_ncrc = defaultdict(list)
        meta_ncrc    = {}
        for row in raw_ncrc:
            cat  = str(row.get('CATEGORY_ID', '')).strip()
            ncrc = str(row.get('NATIONAL_COMMON_RETAIL_CD', '')).strip()
            key  = (cat, ncrc)
            grouped_ncrc[key].append(_parse_ncrc_display(row.get('Display_data', '')))
            if key not in meta_ncrc:
                meta_ncrc[key] = row

        def _agg_sum(metrics_list, k):
            vals = [float(m[k]) for m in metrics_list if m.get(k) not in (None, '')]
            return round(sum(vals), 4) if vals else None

        def _agg_avg(metrics_list, k):
            vals = [float(m[k]) for m in metrics_list if m.get(k) not in (None, '')]
            return round(sum(vals) / len(vals), 4) if vals else None

        for key, ml in grouped_ncrc.items():
            row = meta_ncrc[key]
            cat, ncrc = key
            s2n = _agg_sum(ml, 'NET_AMT_P2'); s1n = _agg_sum(ml, 'NET_AMT_P1')
            ncrc_rows.append({
                'ncrc_id':       ncrc,
                'ncrc_name':     str(row.get('NATIONAL_COMMON_RETAIL_CD_DSC', '') or ncrc).strip(),
                'category_id':   cat,
                'dept_id':       str(row.get('DEPARTMENT_ID', '')).strip(),
                'SALES_P2':      s2n, 'SALES_P1': s1n, 'SALES_PCT_CHG': _pchg(s2n, s1n),
                'UNITS_P2':      _agg_sum(ml,'ITEM_QTY_P2'), 'UNITS_P1': _agg_sum(ml,'ITEM_QTY_P1'),
                'UNITS_PCT_CHG': _pchg(_agg_sum(ml,'ITEM_QTY_P2'), _agg_sum(ml,'ITEM_QTY_P1')),
                'AGP_PCT_P2':    _agg_avg(ml,'AGP_RATE_P2'),  'AGP_PCT_P1': _agg_avg(ml,'AGP_RATE_P1'),
                'AGP_PCT_CHG':   _ppchg(_agg_avg(ml,'AGP_RATE_P2'), _agg_avg(ml,'AGP_RATE_P1')),
                'AGP_AMT_P2':    _agg_sum(ml,'AGP_AMT_P2'),   'AGP_AMT_P1': _agg_sum(ml,'AGP_AMT_P1'),
                'AGP_AMT_PCT_CHG':_pchg(_agg_sum(ml,'AGP_AMT_P2'), _agg_sum(ml,'AGP_AMT_P1')),
                'COGS_P2':       _agg_sum(ml,'COST_OF_GOODS_AMT_P2'), 'COGS_P1': _agg_sum(ml,'COST_OF_GOODS_AMT_P1'),
                'COGS_PCT_CHG':  _pchg(_agg_sum(ml,'COST_OF_GOODS_AMT_P2'), _agg_sum(ml,'COST_OF_GOODS_AMT_P1')),
                'ALLOW_P2':      _agg_sum(ml,'TOTAL_ALLOWANCES_P2'), 'ALLOW_P1': _agg_sum(ml,'TOTAL_ALLOWANCES_P1'),
                'ALLOW_PCT_CHG': _pchg(_agg_sum(ml,'TOTAL_ALLOWANCES_P2'), _agg_sum(ml,'TOTAL_ALLOWANCES_P1')),
                'DEADNET_P2':    _agg_sum(ml,'DEADNET_COST_P2'),  'DEADNET_P1': _agg_sum(ml,'DEADNET_COST_P1'),
                'DEADNET_PCT_CHG':_pchg(_agg_sum(ml,'DEADNET_COST_P2'), _agg_sum(ml,'DEADNET_COST_P1')),
                'BOG_PCT_P2':    _agg_avg(ml,'BOG_PERC_P2'), 'BOG_PCT_P1': _agg_avg(ml,'BOG_PERC_P1'),
                'BOG_PCT_CHG':   _ppchg(_agg_avg(ml,'BOG_PERC_P2'), _agg_avg(ml,'BOG_PERC_P1')),
                # Filled after flag processing:
                'diagnostics': [], 'insights': {}, 'kpi_tiles': [],
                'drivers': _parse_drivers(row.get('drivers_data', '{}')),
                'drivers_explanation': str(row.get('drivers_explanation') or '').strip(),
            })

    except Exception as e:
        return jsonify({'error': f'vendor_ncrc_performance: {e}'}), 500

    # ── 4. vendor_insights_flag_wise — flags, recs, KPI tiles, insights ────
    rec_by_flag       = {}
    vendor_level_rec  = {}
    diag_counts       = {k: 0 for k in FLAG_KEY_MAP.values()}
    # Keyed by (cat_id, ncrc_id) — NCRC table status is category-scoped.
    # An NCRC is only flagged in categories whose flag rows list it.
    # Header counts derive unique ncrc_ids by collapsing keys across all categories.
    ncrc_flag_lookup  = defaultdict(list)   # (cat_id, ncrc_id) → [flag_keys]
    ncrc_kpi_lookup   = defaultdict(list)   # ncrc_id → [kpi_tiles]  (flag-agnostic)
    ncrc_insight_lookup = defaultdict(dict) # ncrc_id → {flag_key: insight_text}

    try:
        fw_conds  = [
            "TRIM(CAST(VENDOR_NM AS STRING)) = :vendor",
            "LOWER(TRIM(CAST(TIME_PERIOD AS STRING))) = :fw_period",
            "LOWER(TRIM(CAST(COMPARISON  AS STRING))) = :fw_comp",
        ]
        fw_params = {'vendor': vendor_name, 'fw_period': period, 'fw_comp': comparison}
        if dept_id:
            fw_conds.append("CAST(DEPARTMENT_ID AS STRING) = :fw_dept")
            fw_params['fw_dept'] = str(dept_id).strip()

        fw_rows = execute(
            f"SELECT * FROM {TABLE_VENDOR_FLAG} WHERE {' AND '.join(fw_conds)}",
            fw_params,
        )
        fw_filtered = fw_rows

        # If category is selected, prefer category-scoped rows but fall back to all
        if category_id:
            fw_cat = [r for r in fw_filtered
                      if str(r.get('CATEGORY_ID', '')).strip() == category_id]
            if fw_cat:
                fw_filtered = fw_cat

        # Period dates from flag_wise if not yet found from vfd/vp
        if fw_filtered and not period_dates['p2_start']:
            r0 = fw_filtered[0]
            period_dates = {
                'p1_start': str(r0.get('period1_start', '') or ''),
                'p1_end':   str(r0.get('period1_end',   '') or ''),
                'p2_start': str(r0.get('period2_start', '') or ''),
                'p2_end':   str(r0.get('period2_end',   '') or ''),
            }

        # VENDOR_LEVEL rows → recommended action "All" tab
        for row in fw_filtered:
            if str(row.get('level', '')).strip().upper() != 'VENDOR_LEVEL':
                continue
            headline = str(row.get('SUMMARY_HEADLINE', '') or '')
            actions  = str(row.get('ACTION_SUMMARY',   '') or '')
            if headline and not vendor_level_rec.get('headline'):
                vendor_level_rec = {'headline': headline, 'actions': actions}

        # VENDOR_FLAG rows → per-flag recs + NCRC_FLAG_MAP + NCRC_KPI + NCRC_INSIGHTS
        _flag_best = {}   # flag_key → ncrc count of best row (for picking best rec text)

        for row in fw_filtered:
            if str(row.get('level', '')).strip().upper() != 'VENDOR_FLAG':
                continue
            insight_type = str(row.get('INSIGHT_TYPE', '')).strip()
            flag_key     = FLAG_KEY_MAP.get(insight_type, insight_type.lower())

            # ── NCRC_FLAG_MAP: build ncrc_id → [flag_keys] (deduplicated) ──
            try:
                fm = json.loads(row.get('NCRC_FLAG_MAP') or '[]')
                n_ncrc = len(fm)
            except Exception:
                fm, n_ncrc = [], 0

            # Best recommendation per flag type (row with most impacted NCRCs)
            if n_ncrc > _flag_best.get(flag_key, -1):
                _flag_best[flag_key] = n_ncrc
                rec_by_flag[flag_key] = {
                    'headline': str(row.get('SUMMARY_HEADLINE', '') or ''),
                    'actions':  str(row.get('ACTION_SUMMARY',   '') or ''),
                }

            # cat_id of this flag row — used to scope the lookup key
            fw_cat_id = str(row.get('CATEGORY_ID', '')).strip()

            for entry in fm:
                for nid in entry.keys():
                    nid_str  = str(nid).strip()
                    flag_val = entry[nid]
                    mapped   = [FLAG_KEY_MAP.get(f, f.lower())
                                 for f in (flag_val if isinstance(flag_val, list) else [flag_val])]
                    lk = (fw_cat_id, nid_str)
                    for mk in mapped:
                        if mk not in ncrc_flag_lookup[lk]:
                            ncrc_flag_lookup[lk].append(mk)

            # ── NCRC_KPI: build ncrc_id → [kpi_tiles] ──────────────────────
            raw_kpi = row.get('NCRC_KPI', '')
            if _safe_str(raw_kpi):
                kpi_by_ncrc = _parse_ncrc_kpi(raw_kpi)
                for nid, tiles in kpi_by_ncrc.items():
                    for tile in tiles:
                        t = dict(tile, flag=flag_key)
                        if t not in ncrc_kpi_lookup[nid]:
                            ncrc_kpi_lookup[nid].append(t)

            # ── NCRC_INSIGHTS: build ncrc_id → {flag_key: insight_text} ───
            try:
                ins_list = json.loads(row.get('NCRC_INSIGHTS') or '[]')
                if isinstance(ins_list, list):
                    for item in ins_list:
                        nid = str(item.get('NATIONAL_COMMON_RETAIL_CD', '') or '').strip()
                        txt = _safe_str(item.get('INSIGHTS', ''))
                        if nid and txt:
                            ncrc_insight_lookup[nid][flag_key] = txt
            except Exception:
                pass

    except Exception:
        pass   # flags are supplementary — continue without them

    # ── 5. Attach flags + KPI tiles + insights to NCRC rows ────────────────
    # Header counts: unique ncrc_ids that are flagged in ANY category
    impacted_ncrc_ids = {nid for (cat, nid), flags in ncrc_flag_lookup.items() if flags}
    impacted_cat_ids  = {cat for (cat, nid), flags in ncrc_flag_lookup.items() if flags}

    for r in ncrc_rows:
        nid  = r['ncrc_id']
        cat  = r.get('category_id', '')
        # Status scoped to this NCRC's own category
        flags = ncrc_flag_lookup.get((cat, nid), [])
        r['diagnostics'] = flags
        r['insights']    = ncrc_insight_lookup.get(nid, {})
        r['kpi_tiles']   = ncrc_kpi_lookup.get(nid, [])
        # diag_counts counts flagged NCRCs per flag type (category-scoped)
        for f in flags:
            if f in diag_counts:
                diag_counts[f] += 1

    # Unique NCRC total (deduplicated across categories)
    ncrc_total    = len(set(r['ncrc_id'] for r in ncrc_rows))
    ncrc_impacted = len(impacted_ncrc_ids)
    cat_total     = len(set(r.get('category_id', '') for r in ncrc_rows if r.get('category_id')))
    cat_impacted  = len(impacted_cat_ids)
    v_status      = 'On Track' if is_healthy else 'Needs Review'

    return jsonify({
        'vendor_name':    vendor_name,
        'status':         v_status,
        'ncrc_total':     ncrc_total,
        'ncrc_impacted':  ncrc_impacted,
        'cat_total':      cat_total,
        'cat_impacted':   cat_impacted,
        'metrics':        vendor_metrics,
        'ncrc_counts':    diag_counts,
        'ncrc_rows':      ncrc_rows,
        'recommendations': rec_by_flag,
        'vendor_rec':     vendor_level_rec,
        'period_dates':   period_dates,
        'period':         period,
        'comparison':     comparison,
    })


# ── /api/vendor/takeaway ───────────────────────────────────────────────────

@bp.route('/api/vendor/takeaway')
def vendor_takeaway():
    vendor_name  = request.args.get('vendor', '').strip()
    period       = request.args.get('period', 'last_52_weeks')
    metrics_json = request.args.get('metrics', '{}')
    counts_json  = request.args.get('counts', '{}')
    if not vendor_name:
        return jsonify({'error': 'vendor param required'}), 400
    try:
        m = json.loads(metrics_json)
        c = json.loads(counts_json)
    except Exception:
        m, c = {}, {}

    def _fv2(v, fmt='$'):
        if v is None:
            return 'N/A'
        try:
            v = float(v)
        except (TypeError, ValueError):
            return 'N/A'
        if fmt == '$':
            a = abs(v)
            if a >= 1e6: return f'${v/1e6:.1f}M'
            if a >= 1e3: return f'${v/1e3:.1f}K'
            return f'${v:.0f}'
        if fmt == '%': return f'{v:.1f}%'
        if fmt == 'n':
            a = abs(v)
            if a >= 1e3: return f'{v/1e3:.1f}K'
            return f'{v:.0f}'
        return str(round(v, 2))

    prompt = (
        f"Vendor: {vendor_name}. Period: {period}.\n"
        f"Sales CY={_fv2(m.get('SALES_P2'))} ({_fv2(m.get('SALES_PCT_CHG'),'%')} YoY), "
        f"Units={_fv2(m.get('UNITS_P2'),'n')} ({_fv2(m.get('UNITS_PCT_CHG'),'%')}), "
        f"AGP%={_fv2(m.get('AGP_PCT_P2'),'%')}, COGS={_fv2(m.get('COGS_P2'))}, "
        f"Allowances={_fv2(m.get('ALLOW_P2'))} ({_fv2(m.get('ALLOW_PCT_CHG'),'%')}), "
        f"Deadnet={_fv2(m.get('DEADNET_P2'))}, Markdown={_fv2(m.get('MARKDOWN_P2'))}, "
        f"MD Coverage={_fv2(m.get('MD_COVERAGE_P2'),'%')}.\n"
        f"NCRC flags: Cost Inflation={c.get('cost_inflation',0)}, "
        f"Underfunded={c.get('underfunded',0)}, Overfunded={c.get('overfunded',0)}, "
        f"Declining Support={c.get('declining_support',0)}, "
        f"Distribution Expansion={c.get('distribution_expansion',0)}.\n"
        "Write a 3-sentence Key Takeaway for a buyer reviewing this vendor. "
        "Lead with the most critical issue, cite exact numbers, end with one action recommendation."
    )
    reply = ai_chat(prompt, page_context=f'Vendor Insights — {vendor_name}')
    return jsonify({'takeaway': reply})


# ── /api/vendor/ncrc-trend ─────────────────────────────────────────────────

@bp.route('/api/vendor/ncrc-trend')
def vendor_ncrc_trend():
    vendor_name = request.args.get('vendor', '').strip()
    ncrc_id     = request.args.get('ncrc_id', '').strip()
    period      = request.args.get('period', 'last_26_weeks').strip().lower()
    comparison  = request.args.get('comparison', '').strip().lower()
    dept_id     = request.args.get('dept_id', '').strip()
    category_id = request.args.get('category_id', '').strip()
    p2_start    = request.args.get('p2_start', '').strip()
    p2_end      = request.args.get('p2_end',   '').strip()
    p1_start    = request.args.get('p1_start', '').strip()
    p1_end      = request.args.get('p1_end',   '').strip()

    if not vendor_name or not ncrc_id:
        return jsonify({'error': 'vendor and ncrc_id params required'}), 400
    if not comparison:
        comparison = VENDOR_COMPARISON_DEFAULTS.get(period, 'previous_year_to_date')

    try:
        import pandas as pd

        conds  = ["TRIM(CAST(VENDOR_NM AS STRING)) = :vendor",
                  "CAST(NATIONAL_COMMON_RETAIL_CD AS STRING) = :ncrc_id"]
        params = {'vendor': vendor_name, 'ncrc_id': str(ncrc_id)}
        if dept_id:
            conds.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            params['dept_id'] = dept_id
        if category_id:
            conds.append("CAST(CATEGORY_ID AS STRING) = :category_id")
            params['category_id'] = category_id

        raw = execute(
            f"SELECT * FROM {TABLE_VENDOR_TREND} WHERE {' AND '.join(conds)}",
            params,
        )
        sub = pd.DataFrame(raw)
        if sub.empty:
            return jsonify({'cy': {}, 'ly': {}, 'labels': [], 'n_weeks': 0,
                            'cy_year': None, 'ly_year': None})

        sub['_yr']  = sub['FISCAL_YEAR_NBR'].astype(int)
        sub['_wk']  = sub['FISCAL_WEEK_NBR'].astype(int)
        sub['_key'] = sub['_yr'] * 100 + sub['_wk']

        METRICS   = ['NET_AMT', 'ITEM_QTY', 'AGP_AMT', 'AGP_RATE',
                     'COST_OF_GOODS_AMT', 'TOTAL_ALLOWANCES', 'DEAD_NET_COST',
                     'TOTAL_MARKDOWN_AMT', 'BOG_PERC', 'AIV']
        RATE_METR = {'AGP_RATE', 'BOG_PERC'}

        def _agg_weeks(df_rows):
            weekly, present = {}, set()
            for _, row in df_rows.iterrows():
                k = int(row['_key']); present.add(k)
                try:
                    ts = json.loads(row.get('timeseries_json') or '{}')
                except Exception:
                    ts = {}
                if k not in weekly:
                    weekly[k] = {m: [] for m in METRICS}
                for m in METRICS:
                    v = ts.get(m)
                    if v not in (None, '', 'None'):
                        try: weekly[k][m].append(float(v))
                        except (TypeError, ValueError): pass
            result = {}
            for k, mv in weekly.items():
                result[k] = {}
                for m in METRICS:
                    vals = mv[m]
                    if not vals: result[k][m] = None
                    elif m in RATE_METR: result[k][m] = round(sum(vals)/len(vals), 4)
                    else: result[k][m] = round(sum(vals), 4)
            return result, present

        # Check for date-based period columns
        sample_cols = set(sub.columns.str.lower().tolist())
        has_date_cols = 'period2_start' in sample_cols and 'period1_start' in sample_cols

        if has_date_cols and p2_start and p2_end and p1_start and p1_end:
            p2_rows = sub[(sub['period2_start'].astype(str) >= p2_start) &
                          (sub['period2_end'].astype(str) <= p2_end)]
            p1_rows = sub[(sub['period1_start'].astype(str) >= p1_start) &
                          (sub['period1_end'].astype(str) <= p1_end)]
            p2_wk, p2_pres = _agg_weeks(p2_rows)
            p1_wk, p1_pres = _agg_weeks(p1_rows)
            all_keys  = sorted(set(list(p2_wk.keys()) + list(p1_wk.keys())))
            n         = len(all_keys)
            labels    = ['W'+str(i+1).zfill(2) for i in range(n)]
            cy_year   = str(sub['_yr'].max())
            def _build_dated(wk, pres, keys):
                return {m: [round(wk[k][m],4) if k in pres and wk.get(k,{}).get(m) is not None else None
                             for k in keys] for m in METRICS}
            return jsonify({'cy_year': cy_year, 'ly_year': 'Prev Period',
                            'labels': labels, 'cy': _build_dated(p2_wk, p2_pres, all_keys),
                            'ly': _build_dated(p1_wk, p1_pres, all_keys),
                            'metrics': METRICS, 'n_weeks': n,
                            'period': period, 'comparison': comparison})

        # Fiscal year/week fallback
        all_yw   = sub[['_yr','_wk','_key']].drop_duplicates().sort_values('_key')
        n_weeks  = PERIOD_WEEKS.get(period)
        is_same  = 'same' in comparison
        if n_weeks:
            p2_keys = list(all_yw.tail(n_weeks)['_key'].values)
            if is_same:
                ly_map = {}
                for _, r in sub.iterrows():
                    k = int(r['_key'])
                    if k in set(p2_keys):
                        try: ly_map[k] = int(r['FISCAL_YEAR_NBR_LY'])*100 + int(r['FISCAL_WEEK_NBR_LY'])
                        except Exception: pass
                p1_keys = [ly_map.get(k) for k in p2_keys]
            else:
                prev = all_yw.iloc[-(n_weeks*2):-n_weeks]
                p1_keys = list(prev['_key'].values)
                while len(p1_keys) < len(p2_keys): p1_keys.insert(0, None)
        else:
            cy_int  = int(all_yw['_yr'].max())
            p2_keys = list(all_yw[all_yw['_yr']==cy_int]['_key'].values)
            ly_map  = {}
            for _, r in sub.iterrows():
                k = int(r['_key'])
                if k in set(p2_keys):
                    try: ly_map[k] = int(r['FISCAL_YEAR_NBR_LY'])*100 + int(r['FISCAL_WEEK_NBR_LY'])
                    except Exception: pass
            p1_keys = [ly_map.get(k) for k in p2_keys]

        needed  = {k for k in p2_keys + p1_keys if k is not None}
        wk_data, _ = _agg_weeks(sub[sub['_key'].isin(needed)])
        n       = len(p2_keys)
        labels  = ['W'+str(i+1).zfill(2) for i in range(n)]
        cy_int_val = int(all_yw['_yr'].max())

        def _fw_lbl(keys):
            return ['' if k is None else f'FY{k//100} W{k%100}' for k in keys]

        def _build_ser(keys):
            return {m: [round(wk_data[k][m],4) if k is not None and k in wk_data
                        and wk_data[k][m] is not None else None for k in keys]
                    for m in METRICS}

        return jsonify({
            'cy_year':   str(cy_int_val),
            'ly_year':   str(cy_int_val-1) if is_same else 'Prev Period',
            'labels':    labels,
            'cy_labels': _fw_lbl(p2_keys),
            'ly_labels': _fw_lbl(p1_keys),
            'cy':        _build_ser(p2_keys),
            'ly':        _build_ser(p1_keys),
            'metrics':   METRICS, 'n_weeks': n,
            'period': period, 'comparison': comparison,
        })

    except Exception as e:
        return jsonify({'error': str(e)}), 500
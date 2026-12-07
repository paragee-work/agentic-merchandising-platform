"""
UPC3 promotion data service.

This module owns the Databricks reads and response shaping for the UPC3 modal.
Routes should pass request parameters in and return the payload unchanged.
"""

from __future__ import annotations

import json
import math

from services.data_service import (
    _fetch,
    get_vendor_rows,
    COMPARISON_MAP,
    TABLE_LOOK_FORWARD,
    TABLE_NCRC_WEEKLY,
    TABLE_NEW_UPC_PERF,
    TABLE_UPC_PERF,
)
from utils.helpers import PERIODS


def _as_float(v):
    try:
        if v is None:
            return 0.0
        f = float(v)
        return 0.0 if math.isnan(f) or math.isinf(f) else f
    except (TypeError, ValueError):
        return 0.0


def _plan_key(value):
    value = str(value or '').strip().lower()
    if 'unit' in value:
        return 'units'
    if 'agp' in value or 'profit' in value:
        return 'agp'
    if 'hh' in value or 'house' in value:
        return 'hh'
    return 'revenue'


def _norm_key(key):
    return ''.join(ch for ch in str(key or '').lower() if ch.isalnum())


def _value(row, *keys):
    if not row:
        return None
    for key in keys:
        if key in row:
            return row.get(key)
    normalized = {_norm_key(k): v for k, v in row.items()}
    for key in keys:
        val = normalized.get(_norm_key(key))
        if val is not None:
            return val
    return None


def _text(row, *keys):
    for key in keys:
        val = _value(row, key)
        if val is not None and str(val).strip() and str(val).strip().lower() != 'null':
            return str(val).strip()
    return ''


def _first_text(*values):
    for val in values:
        if val is not None and str(val).strip() and str(val).strip().lower() != 'null':
            return str(val).strip()
    return ''


def _boolish(value):
    return str(value or '').strip().lower() in ('1', 'true', 'y', 'yes')


def _json_dict(raw):
    try:
        obj = json.loads(raw) if isinstance(raw, str) else raw
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _driver_float(drivers, key):
    if key not in drivers or drivers.get(key) in (None, ''):
        return None
    return round(_as_float(drivers.get(key)), 4)


def _is_no_promotion(row):
    tactic = _text(row, 'STORE_TACTIC')
    discount_type = _text(row, 'STORE_DISCOUNT_TYPE')
    discount_value = _text(row, 'STORE_DISCOUNT_VALUE')
    depth = _text(row, 'STORE_DEPTH')
    label = ' '.join([tactic, discount_type, discount_value, depth]).strip().lower()
    return not label or 'no promo' in label or 'no promotion' in label


def _metric_bucket():
    return {
        'sales': 0.0, 'units': 0.0, 'agp': 0.0,
        'base_sales': 0.0, 'base_units': 0.0, 'base_agp': 0.0,
        'ly_sales': 0.0, 'ly_units': 0.0, 'ly_agp': 0.0,
        'actual_sales': 0.0, 'actual_units': 0.0, 'actual_agp': 0.0,
        'allowance': 0.0, 'ly_allowance': 0.0, 'markdown': 0.0,
    }


def _add_metric(bucket, row):
    bucket['sales'] += _as_float(_value(row, 'RECOMMENDED_PROMO_REVENUE', 'RECOMMENDED_REVENUE'))
    bucket['units'] += _as_float(_value(row, 'RECOMMENDED_PROMO_UNITS', 'RECOMMENDED_UNITS'))
    bucket['agp'] += _as_float(_value(row, 'RECOMMENDED_AGP'))
    bucket['base_sales'] += _as_float(_value(row, 'BASE_REVENUE'))
    bucket['base_units'] += _as_float(_value(row, 'BASE_UNITS'))
    bucket['base_agp'] += _as_float(_value(row, 'BASE_AGP'))
    bucket['ly_sales'] += _as_float(_value(row, 'LY_REVENUE'))
    bucket['ly_units'] += _as_float(_value(row, 'LY_UNITS'))
    bucket['ly_agp'] += _as_float(_value(row, 'LY_AGP'))
    bucket['actual_sales'] += _as_float(_value(row, 'ACTUAL_REVENUE'))
    bucket['actual_units'] += _as_float(_value(row, 'ACTUAL_UNITS'))
    bucket['actual_agp'] += _as_float(_value(row, 'ACTUAL_AGP'))
    bucket['allowance'] += _as_float(_value(row, 'ALLOWANCES_AMT', 'ACTUAL_ALLOWANCES'))
    bucket['ly_allowance'] += _as_float(_value(row, 'LY_ALLOWANCE'))
    bucket['markdown'] += _as_float(_value(row, 'MARKDOWN_AMT', 'ACTUAL_MARKDOWN_AMT'))
    return bucket


def _final_metric(bucket):
    sales = bucket.get('sales') or bucket.get('actual_sales') or bucket.get('base_sales') or 0.0
    units = bucket.get('units') or bucket.get('actual_units') or bucket.get('base_units') or 0.0
    agp = bucket.get('agp') or bucket.get('actual_agp') or bucket.get('base_agp') or 0.0
    out = dict(bucket)
    out.update({
        'sales': round(sales, 2),
        'units': round(units, 2),
        'agp': round(agp, 2),
        'aiv': round(sales / units, 4) if units else 0,
        'margin': round(agp / sales * 100, 4) if sales else 0,
        'hh': round(units * .46, 2),
        'allowance': round(bucket.get('allowance') or 0, 2),
        'ly_allowance': round(bucket.get('ly_allowance') or 0, 2),
        'markdown': round(bucket.get('markdown') or 0, 2),
        'base_sales': round(bucket.get('base_sales') or 0, 2),
        'base_units': round(bucket.get('base_units') or 0, 2),
        'base_agp': round(bucket.get('base_agp') or 0, 2),
        'ly_sales': round(bucket.get('ly_sales') or 0, 2),
        'ly_units': round(bucket.get('ly_units') or 0, 2),
        'ly_agp': round(bucket.get('ly_agp') or 0, 2),
        'actual_sales': round(bucket.get('actual_sales') or 0, 2),
        'actual_units': round(bucket.get('actual_units') or 0, 2),
        'actual_agp': round(bucket.get('actual_agp') or 0, 2),
    })
    return out


def _filter_conditions(dept_id='', cat_id='', vendor='', include_vendor=True):
    conditions = []
    params = {}
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params['dept_id'] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params['cat_id'] = cat_id
    if include_vendor and vendor:
        conditions.append("TRIM(CAST(VENDOR_NM AS STRING)) = :vendor")
        params['vendor'] = vendor
    return conditions, params


def get_upc3_vendors(dept_id='', cat_id='', period='year_to_date'):
    if period not in PERIODS:
        period = 'year_to_date'
    comparison = COMPARISON_MAP.get(period, '')
    rows = get_vendor_rows(
        dept_id=dept_id,
        cat_id=cat_id,
        period=period,
        comparison=comparison,
        limit=5000,
    )

    vendors = {}
    for row in rows:
        name = str(row.get('VENDOR_NM') or row.get('VENDOR_NAME') or '').strip()
        if not name:
            continue
        sales = _as_float(row.get('SALES_P2') or row.get('NET_AMT_P2') or row.get('REVENUE_P2'))
        vendors[name] = vendors.get(name, 0.0) + sales

    ranked = sorted(vendors.items(), key=lambda kv: kv[1], reverse=True)
    total = sum(v for _, v in ranked) or 1.0
    return {
        'vendors': [
            {'name': n, 'sales': round(v, 2), 'share': round(v / total * 100, 1)}
            for n, v in ranked[:8]
        ],
        'count': len(ranked),
        'period': period,
    }


def _get_look_forward_rows(dept_id='', cat_id='', vendor=''):
    conditions, params = _filter_conditions(dept_id=dept_id, cat_id=cat_id, vendor=vendor)
    where = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    cache_vendor = vendor or 'all'
    return _fetch(
        cache_key=f"upc3_look_forward_dummy_strict|{dept_id}|{cat_id}|{cache_vendor}",
        sql=f"""
            SELECT *
            FROM {TABLE_LOOK_FORWARD}
            {where}
            ORDER BY PROMOTION_WEEK_NBR, RANK
            LIMIT 20000
        """,
        params=params,
    )


def get_upc3_category_availability(dept_id=''):
    conditions, params = _filter_conditions(dept_id=dept_id, include_vendor=False)
    where = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    rows = _fetch(
        cache_key=f"upc3_category_availability|{dept_id}",
        sql=f"""
            SELECT
                CAST(CATEGORY_ID AS STRING) AS category_id,
                COUNT(DISTINCT CAST(NATIONAL_COMMON_RETAIL_CD AS STRING)) AS ncrc_count
            FROM {TABLE_LOOK_FORWARD}
            {where}
            GROUP BY CAST(CATEGORY_ID AS STRING)
        """,
        params=params,
    )
    categories = []
    counts = {}
    for row in rows:
        cat_id = _text(row, 'category_id', 'CATEGORY_ID')
        count = int(_as_float(_value(row, 'ncrc_count', 'NCRC_COUNT')))
        if not cat_id or count <= 0:
            continue
        categories.append(cat_id)
        counts[cat_id] = count
    return {'categories': categories, 'counts': counts}


def get_upc3_ncrcs(dept_id='', cat_id='', period='year_to_date', vendor='', include_tactic_candidates=False):
    if period not in PERIODS:
        period = 'year_to_date'

    cache_vendor = vendor or 'all'
    raw_rows = _get_look_forward_rows(dept_id=dept_id, cat_id=cat_id, vendor=vendor)

    history_lookup = _get_history_lookup(dept_id, cat_id, vendor, cache_vendor) if raw_rows else {}
    cig_lookup = _get_cig_lookup(dept_id, cat_id, period)
    cost_lookup = _get_cost_lookup(dept_id, cat_id, vendor, cache_vendor)

    grouped = {}
    vendor_rollup = {}
    week_rollup = {}
    plan_rollup = {}
    tactic_history_lookup = {}

    for row in raw_rows:
        ncrc_id = _text(row, 'NATIONAL_COMMON_RETAIL_CD')
        if not ncrc_id:
            continue

        plan_key = _plan_key(_value(row, 'METRIC_PLAN', 'Final_Plan'))
        week = _text(row, 'PROMOTION_WEEK_NBR') or '1'
        week_key = f"w{week}"
        vendor_name = _text(row, 'VENDOR_NM')
        item = grouped.setdefault(ncrc_id, {
            'ncrc_id': ncrc_id,
            'ncrc_name': _text(row, 'NATIONAL_COMMON_RETAIL_CD_DSC') or ncrc_id,
            'vendor': vendor_name,
            'vendors': set(),
            'dept_id': _text(row, 'DEPARTMENT_ID'),
            'category_id': _text(row, 'CATEGORY_ID'),
            'class_id': _text(row, 'CLASS_ID'),
            'class_name': _text(row, 'CLASS'),
            'cig': _first_text(
                _text(row, 'COMMON_ITEM_GROUP_CD'),
                (cig_lookup.get(ncrc_id) or {}).get('code'),
                (cig_lookup.get(ncrc_id) or {}).get('label'),
            ),
            'cig_name': _first_text(
                _text(row, 'COMMON_ITEM_GROUP_DSC'),
                (cig_lookup.get(ncrc_id) or {}).get('label'),
            ),
            'cic': '',
            'upc': _text(row, 'UPC_NBR'),
            'item_role': _text(row, 'ITEM_ROLE'),
            'status': _text(row, 'status'),
            'final_plan': _text(row, 'Final_Plan'),
            'plans': {},
            'weeks': {},
            'promo_entries': [],
            '_promo_entry_keys': set(),
            '_promo_entry_week_counts': {},
            'tactic_candidates': {},
            'promo_history': [],
            'vendor_metrics': {},
            'net_cost': _as_float(_value(row, 'UNIT_COST')),
            'reg_price': _as_float(_value(row, 'REGULAR_PRICE')),
            'promo_price': _as_float(_value(row, 'RECOMMENDED_PROMO_PRICE')),
            'cost_ladder': dict(cost_lookup.get(ncrc_id) or {}),
            'velocity_bin': int(_as_float(_value(row, 'BIN')) or 0),
        })

        _update_cost_ladder(item, row, cig_lookup.get(ncrc_id) or {})
        _add_metric(item['plans'].setdefault(plan_key, _metric_bucket()), row)
        week_bucket = item['weeks'].setdefault(
            week_key,
            {'week': week, 'start': _text(row, 'WEEK_START_DATE'), 'end': _text(row, 'WEEK_END_DATE'), 'plans': {}},
        )
        _add_metric(week_bucket['plans'].setdefault(plan_key, _metric_bucket()), row)
        _add_metric(plan_rollup.setdefault(plan_key, _metric_bucket()), row)
        week_rollup_row = week_rollup.setdefault(
            week_key,
            {'key': week_key, 'week': week, 'start': _text(row, 'WEEK_START_DATE'), 'end': _text(row, 'WEEK_END_DATE'), 'plans': {}},
        )
        _add_metric(week_rollup_row['plans'].setdefault(plan_key, _metric_bucket()), row)

        _track_tactic_history(tactic_history_lookup, ncrc_id, week, row)
        _track_vendor(item, vendor_rollup, vendor_name, ncrc_id, row)
        _add_promo_entry(item, row, week, plan_key)
        if include_tactic_candidates:
            _add_tactic_candidate(item, row, week, week_key, plan_key)

    ncrcs = _finalize_ncrcs(grouped, history_lookup, tactic_history_lookup)
    vendors_out = _finalize_vendors(vendor_rollup, len(ncrcs))
    plans_out = _finalize_plans(plan_rollup)
    weeks_out = _finalize_weeks(week_rollup)
    summary_plan = next(
        (p for p in plans_out if p['key'] == 'revenue'),
        plans_out[0] if plans_out else _final_metric(_metric_bucket()),
    )

    return {
        'ncrcs': ncrcs,
        'vendors': vendors_out,
        'plans': plans_out,
        'weeks': weeks_out,
        'filters': {
            'classes': [
                {'id': r.get('class_id'), 'name': r.get('class_name') or r.get('class_id')}
                for r in ncrcs if r.get('class_id')
            ][:50],
        },
        'summary': {
            'ncrc_count': len(ncrcs),
            'vendor_count': len(vendors_out),
            'sales': summary_plan.get('sales', 0),
            'units': summary_plan.get('units', 0),
            'agp': summary_plan.get('agp', 0),
            'hh': summary_plan.get('hh', 0),
            'allowance': summary_plan.get('allowance', 0),
        },
        'period': period,
        'data_source': f'databricks:{TABLE_LOOK_FORWARD}',
    }


def get_upc3_tactic_candidates(dept_id='', cat_id='', period='year_to_date', vendor='', ncrc_id='', week=''):
    if period not in PERIODS:
        period = 'year_to_date'

    ncrc_id = str(ncrc_id or '').strip()
    week = str(week or '').strip().lstrip('wW')
    item = {'tactic_candidates': {}}
    for row in _get_look_forward_rows(dept_id=dept_id, cat_id=cat_id, vendor=vendor):
        row_ncrc = _text(row, 'NATIONAL_COMMON_RETAIL_CD')
        row_week = _text(row, 'PROMOTION_WEEK_NBR') or '1'
        if ncrc_id and str(row_ncrc) != ncrc_id:
            continue
        if week and str(row_week) != week:
            continue
        plan_key = _plan_key(_value(row, 'METRIC_PLAN', 'Final_Plan'))
        _add_tactic_candidate(item, row, row_week, f"w{row_week}", plan_key)

    week_key = f"w{week}" if week else next(iter(item['tactic_candidates']), '')
    candidates = _top_candidates_by_plan(item.get('tactic_candidates', {}).get(week_key, []))
    return {
        'ncrc_id': ncrc_id,
        'week': week,
        'week_key': week_key,
        'candidates': candidates,
        'count': len(candidates),
    }


def _get_history_lookup(dept_id, cat_id, vendor, cache_vendor):
    try:
        hist_conditions, hist_params = _filter_conditions(dept_id=dept_id, cat_id=cat_id, vendor=vendor)
        hist_conditions.insert(0, "NATIONAL_COMMON_RETAIL_CD IS NOT NULL")
        hist_rows = _fetch(
            cache_key=f"upc3_ncrc_history|{dept_id}|{cat_id}|{cache_vendor}",
            sql=f"""
                SELECT *
                FROM {TABLE_NCRC_WEEKLY}
                WHERE {' AND '.join(hist_conditions)}
                ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC
                LIMIT 20000
            """,
            params=hist_params,
        )
    except Exception:
        return {}

    history_lookup = {}
    for row in hist_rows:
        ncrc = _text(row, 'NATIONAL_COMMON_RETAIL_CD')
        if not ncrc:
            continue
        ts = _json_dict(_value(row, 'timeseries_json'))
        sales = _as_float(ts.get('NET_AMT'))
        units = _as_float(ts.get('ITEM_QTY'))
        agp = _as_float(ts.get('AGP_AMT'))
        history_lookup.setdefault(ncrc, []).append({
            'fiscal_year': _text(row, 'FISCAL_YEAR_NBR'),
            'fiscal_week': _text(row, 'FISCAL_WEEK_NBR'),
            'actual_sales': round(sales, 2),
            'actual_units': round(units, 2),
            'actual_agp': round(agp, 2),
            'aiv': round(_as_float(ts.get('AIV')) or (sales / units if units else 0), 4),
            'markdown': round(_as_float(ts.get('TOTAL_MARKDOWN_AMT')), 2),
            'allowances': round(_as_float(ts.get('TOTAL_ALLOWANCES')), 2),
        })
    return history_lookup


def _get_cig_lookup(dept_id, cat_id, period):
    try:
        cig_conditions = [
            "type = 'ncrc'",
            "kpi_card_name = 'UPC_performance_data'",
            "NATIONAL_COMMON_RETAIL_CD IS NOT NULL",
        ]
        cig_params = {}
        if dept_id:
            cig_conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            cig_params['dept_id'] = dept_id
        if cat_id:
            cig_conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
            cig_params['cat_id'] = cat_id
        cig_rows = _fetch(
            cache_key=f"upc3_cig_lookup|{dept_id}|{cat_id}|{period}",
            sql=f"""
                SELECT NATIONAL_COMMON_RETAIL_CD, COMMON_ITEM_GROUP_CD,
                       COMMON_ITEM_GROUP_DSC, CIG_ID_NAME
                FROM {TABLE_UPC_PERF}
                WHERE {' AND '.join(cig_conditions)}
                LIMIT 5000
            """,
            params=cig_params,
        )
    except Exception:
        return {}

    cig_lookup = {}
    for row in cig_rows:
        ncrc = _text(row, 'NATIONAL_COMMON_RETAIL_CD')
        if not ncrc:
            continue
        code = _text(row, 'COMMON_ITEM_GROUP_CD')
        desc = _text(row, 'COMMON_ITEM_GROUP_DSC')
        label = _first_text(desc, code, _text(row, 'CIG_ID_NAME'))
        cig_lookup[ncrc] = {'code': code, 'label': label}
    return cig_lookup


def _get_cost_lookup(dept_id, cat_id, vendor, cache_vendor):
    try:
        cost_conditions, cost_params = _filter_conditions(dept_id=dept_id, cat_id=cat_id, vendor=vendor)
        cost_conditions.insert(0, "NATIONAL_COMMON_RETAIL_CD IS NOT NULL")
        cost_rows = _fetch(
            cache_key=f"upc3_cost_ladder_new_upc_perf|{dept_id}|{cat_id}|{cache_vendor}",
            sql=f"""
                SELECT NATIONAL_COMMON_RETAIL_CD, drivers_data
                FROM {TABLE_NEW_UPC_PERF}
                WHERE {' AND '.join(cost_conditions)}
                LIMIT 10000
            """,
            params=cost_params,
        )
    except Exception:
        return {}

    cost_lookup = {}
    for row in cost_rows:
        ncrc = _text(row, 'NATIONAL_COMMON_RETAIL_CD')
        if not ncrc or ncrc in cost_lookup:
            continue
        drivers = _json_dict(_value(row, 'drivers_data'))
        cost_lookup[ncrc] = {
            'off_invoice_allowance': _driver_float(drivers, 'P2_OFF_INVOICE_ALLOWANCES_PER_UNIT'),
            'bill_back_allowance': _driver_float(drivers, 'P2_BILLBACK_ALLOWANCES_PER_UNIT'),
            'price_break_allowance': _driver_float(drivers, 'P2_PRICE_BREAK_ALLOWANCES_PER_UNIT'),
            'freight_allowance': _driver_float(drivers, 'P2_FREIGHT_ALLOWANCES_PER_UNIT'),
            'other_allowance': _driver_float(drivers, 'P2_OTHER_ALLOWANCES_PER_UNIT'),
            'net_cost': _driver_float(drivers, 'P2_NET_COST_PER_UNIT'),
            'dead_net_cost': _driver_float(drivers, 'P2_DEAD_NET_COST_PER_UNIT'),
            'regular_retail': _driver_float(drivers, 'P2_REGULAR_PRICE_PER_UNIT'),
            'ship_to_store_allowance': _driver_float(drivers, 'P2_SHIP_TO_STORE_ALLOWANCES_PER_UNIT'),
            'total_allowance': _driver_float(drivers, 'P2_TOTAL_ALLOWANCE_PER_UNIT'),
            'bill_out_gross': _driver_float(drivers, 'P2_BILL_OUT_GROSS_PER_UNIT'),
            'dead_net_gross': _driver_float(drivers, 'P2_DEAD_NET_GROSS_PER_UNIT'),
        }
    return cost_lookup


def _update_cost_ladder(item, row, cig_match):
    ladder = item.setdefault('cost_ladder', {})
    unit_cost = _as_float(_value(row, 'UNIT_COST'))
    reg_price = _as_float(_value(row, 'REGULAR_PRICE'))
    promo_price = _as_float(_value(row, 'RECOMMENDED_PROMO_PRICE'))
    if unit_cost and not ladder.get('base_cost'):
        ladder['base_cost'] = round(unit_cost, 4)
    if reg_price:
        ladder['regular_retail'] = round(reg_price, 4)
    if promo_price:
        ladder['promotional_retail'] = round(promo_price, 4)
    if not item.get('cig') and (cig_match.get('code') or cig_match.get('label')):
        item['cig'] = cig_match.get('code') or cig_match.get('label')
    if not item.get('cig_name') and cig_match.get('label'):
        item['cig_name'] = cig_match['label']


def _track_tactic_history(tactic_history_lookup, ncrc_id, week, row):
    tactic_rank = int(_as_float(_value(row, 'RANK')) or 999)
    tactic_hist_key = (ncrc_id, week)
    tactic_hist = tactic_history_lookup.get(tactic_hist_key)
    if tactic_hist is not None and tactic_rank >= tactic_hist.get('rank', 999):
        return
    tactic_history_lookup[tactic_hist_key] = {
        'rank': tactic_rank,
        'promo_tactic': _text(row, 'STORE_TACTIC'),
        'discount_type': _text(row, 'STORE_DISCOUNT_TYPE'),
        'discount_value': _text(row, 'STORE_DISCOUNT_VALUE'),
        'depth': _text(row, 'STORE_DEPTH'),
        'digital_tactic': _text(row, 'DIGITAL_TACTIC'),
        'digital_discount_type': _text(row, 'DIGITAL_DISCOUNT_TYPE'),
        'digital_discount_value': _text(row, 'DIGITAL_DISCOUNT_VALUE'),
        'digital_depth': _text(row, 'DIGITAL_DEPTH'),
    }


def _track_vendor(item, vendor_rollup, vendor_name, ncrc_id, row):
    sales = _as_float(_value(row, 'RECOMMENDED_PROMO_REVENUE', 'RECOMMENDED_REVENUE'))
    if vendor_name:
        item['vendors'].add(vendor_name)
    if sales > _as_float(item.get('_vendor_sales')):
        item['vendor'] = vendor_name
        item['_vendor_sales'] = sales
    if vendor_name:
        vendor = vendor_rollup.setdefault(vendor_name, {'name': vendor_name, 'sales': 0.0, 'ncrcs': set()})
        vendor['sales'] += sales
        vendor['ncrcs'].add(ncrc_id)
        _add_metric(item['vendor_metrics'].setdefault(vendor_name, _metric_bucket()), row)


def _add_promo_entry(item, row, week, plan_key):
    promo_entry_key = (
        week,
        plan_key,
        _text(row, 'RANK'),
        _text(row, 'PRICE_AREA'),
        _text(row, 'STORE_ID') or _text(row, 'FACILITY_INTEGRATION_ID'),
        _text(row, 'STORE_TACTIC'),
        _text(row, 'STORE_DISCOUNT_TYPE'),
        _text(row, 'STORE_DISCOUNT_VALUE'),
        _text(row, 'STORE_DEPTH'),
        _text(row, 'DIGITAL_TACTIC'),
        _text(row, 'DIGITAL_DISCOUNT_TYPE'),
        _text(row, 'DIGITAL_DISCOUNT_VALUE'),
        _text(row, 'DIGITAL_DEPTH'),
        _text(row, 'RECOMMENDED_PROMO_PRICE'),
    )
    week_entry_count = item['_promo_entry_week_counts'].get(week, 0)
    if promo_entry_key in item['_promo_entry_keys'] or week_entry_count >= 25:
        return

    item['_promo_entry_keys'].add(promo_entry_key)
    item['_promo_entry_week_counts'][week] = week_entry_count + 1
    item['promo_entries'].append({
        'year': _text(row, 'PROMOTION_YEAR'),
        'week': week,
        'week_start': _text(row, 'WEEK_START_DATE'),
        'week_end': _text(row, 'WEEK_END_DATE'),
        'price_area': _text(row, 'PRICE_AREA'),
        'stores': _text(row, 'STORE_ID') or _text(row, 'FACILITY_INTEGRATION_ID'),
        'reg_price': _as_float(_value(row, 'REGULAR_PRICE')),
        'promo_price': _as_float(_value(row, 'RECOMMENDED_PROMO_PRICE')),
        'tactic': _text(row, 'STORE_TACTIC'),
        'discount_type': _text(row, 'STORE_DISCOUNT_TYPE'),
        'discount_value': _text(row, 'STORE_DISCOUNT_VALUE'),
        'depth': _text(row, 'STORE_DEPTH'),
        'digital_tactic': _text(row, 'DIGITAL_TACTIC'),
        'digital_discount_type': _text(row, 'DIGITAL_DISCOUNT_TYPE'),
        'digital_discount_value': _text(row, 'DIGITAL_DISCOUNT_VALUE'),
        'digital_depth': _text(row, 'DIGITAL_DEPTH'),
        'ly_tactic': _text(row, 'STORE_TACTIC_LY'),
        'ly_discount_type': _text(row, 'STORE_DISCOUNT_TYPE_LY'),
        'ly_depth': _text(row, 'STORE_PROMO_DEPTH_LY'),
        'ly_digital_tactic': _text(row, 'DIGITAL_TACTIC_LY'),
        'ly_digital_discount_type': _text(row, 'DIGITAL_DISCOUNT_TYPE_LY'),
        'ly_digital_depth': _text(row, 'DIGITAL_PROMO_DEPTH_LY'),
        'must_buy': _text(row, 'RELIABILITY_OPTION'),
        'limit': _as_float(_value(row, 'TOTAL_GUARDRAIL_PENALTY')) or _as_float(_value(row, 'RELIABILITY_OPTION')),
        'metric_plan': _text(row, 'METRIC_PLAN', 'Final_Plan'),
        'plan_key': plan_key,
        'vendor_funding': round(_as_float(_value(row, 'ALLOWANCES_AMT')), 4),
        'reliability': round(_as_float(_value(row, 'RELIABILITY_OPTION')), 6),
        'guardrail': round(_as_float(_value(row, 'TOTAL_GUARDRAIL_PENALTY')), 6),
        'circ_ad': _text(row, 'IN_CIRCULAR'),
        'display': _text(row, 'ON_DISPLAY'),
        'circ_ad_bool': _boolish(_value(row, 'IN_CIRCULAR')),
        'display_bool': _boolish(_value(row, 'ON_DISPLAY')),
        'score': _as_float(_value(row, 'SCORE')),
        'rank': int(_as_float(_value(row, 'RANK')) or 0) or None,
    })


def _add_tactic_candidate(item, row, week, week_key, plan_key):
    raw_rank = _value(row, 'RANK')
    rank = int(_as_float(raw_rank) or 0)
    if raw_rank not in (None, '') and rank not in (1, 2, 3, 4, 5):
        return

    candidates = item['tactic_candidates'].setdefault(week_key, [])
    if len(candidates) >= 25:
        return
    base_sales = _as_float(_value(row, 'BASE_REVENUE'))
    base_units = _as_float(_value(row, 'BASE_UNITS'))
    base_agp = _as_float(_value(row, 'BASE_AGP'))
    cand_sales = _as_float(_value(row, 'RECOMMENDED_PROMO_REVENUE', 'RECOMMENDED_REVENUE'))
    cand_units = _as_float(_value(row, 'RECOMMENDED_PROMO_UNITS', 'RECOMMENDED_UNITS'))
    cand_agp = _as_float(_value(row, 'RECOMMENDED_AGP'))
    if _is_no_promotion(row):
        cand_sales = cand_sales or base_sales
        cand_units = cand_units or base_units
        cand_agp = cand_agp or base_agp
    candidates.append({
        'week': week,
        'week_start': _text(row, 'WEEK_START_DATE'),
        'week_end': _text(row, 'WEEK_END_DATE'),
        'rank': rank or None,
        'metric_plan': _text(row, 'METRIC_PLAN', 'Final_Plan'),
        'plan_key': plan_key,
        'price_area': _text(row, 'PRICE_AREA'),
        'stores': _text(row, 'STORE_ID') or _text(row, 'FACILITY_INTEGRATION_ID'),
        'reg_price': _as_float(_value(row, 'REGULAR_PRICE')),
        'tactic': _text(row, 'STORE_TACTIC'),
        'discount_type': _text(row, 'STORE_DISCOUNT_TYPE'),
        'discount_value': _text(row, 'STORE_DISCOUNT_VALUE'),
        'depth': _text(row, 'STORE_DEPTH'),
        'promo_price': _as_float(_value(row, 'RECOMMENDED_PROMO_PRICE')),
        'digital_tactic': _text(row, 'DIGITAL_TACTIC'),
        'digital_discount_type': _text(row, 'DIGITAL_DISCOUNT_TYPE'),
        'digital_discount_value': _text(row, 'DIGITAL_DISCOUNT_VALUE'),
        'digital_depth': _text(row, 'DIGITAL_DEPTH'),
        'sales': round(cand_sales, 2),
        'units': round(cand_units, 2),
        'agp': round(cand_agp, 2),
        'vendor_funding': round(_as_float(_value(row, 'ALLOWANCES_AMT')), 4),
        'reliability': round(_as_float(_value(row, 'RELIABILITY_OPTION')), 6),
        'guardrail': round(_as_float(_value(row, 'TOTAL_GUARDRAIL_PENALTY')), 6),
        'score': round(_as_float(_value(row, 'SCORE')), 6),
        'base_sales': round(base_sales, 2),
        'base_units': round(base_units, 2),
        'base_agp': round(base_agp, 2),
        'ly_sales': round(_as_float(_value(row, 'LY_REVENUE')), 2),
        'ly_units': round(_as_float(_value(row, 'LY_UNITS')), 2),
        'ly_agp': round(_as_float(_value(row, 'LY_AGP')), 2),
        'ly_tactic': _text(row, 'STORE_TACTIC_LY'),
        'ly_discount_type': _text(row, 'STORE_DISCOUNT_TYPE_LY'),
        'ly_depth': _text(row, 'STORE_PROMO_DEPTH_LY'),
        'ly_digital_tactic': _text(row, 'DIGITAL_TACTIC_LY'),
        'ly_digital_discount_type': _text(row, 'DIGITAL_DISCOUNT_TYPE_LY'),
        'ly_digital_depth': _text(row, 'DIGITAL_PROMO_DEPTH_LY'),
        'circ_ad': _text(row, 'IN_CIRCULAR'),
        'display': _text(row, 'ON_DISPLAY'),
        'circ_ad_bool': _boolish(_value(row, 'IN_CIRCULAR')),
        'display_bool': _boolish(_value(row, 'ON_DISPLAY')),
    })


def _finalize_ncrcs(grouped, history_lookup, tactic_history_lookup):
    ncrcs = []
    for item in grouped.values():
        item['plan_metrics'] = {key: _final_metric(bucket) for key, bucket in item.pop('plans', {}).items()}
        primary = item['plan_metrics'].get('revenue') or next(
            iter(item['plan_metrics'].values()),
            _final_metric(_metric_bucket()),
        )
        item.update(primary)
        item['weeks'] = {
            key: {
                'week': val.get('week'),
                'start': val.get('start'),
                'end': val.get('end'),
                'plans': {p: _final_metric(b) for p, b in val.get('plans', {}).items()},
            }
            for key, val in item.get('weeks', {}).items()
        }
        item['vendor_metrics'] = {
            key: _final_metric(bucket)
            for key, bucket in item.get('vendor_metrics', {}).items()
        }
        item['promo_history'] = history_lookup.get(item.get('ncrc_id'), [])[:12]
        for hist in item['promo_history']:
            tactic_hist = tactic_history_lookup.get((item.get('ncrc_id'), str(hist.get('fiscal_week') or '')))
            if tactic_hist:
                hist.update(tactic_hist)
        item['promo_entries'] = sorted(
            item.get('promo_entries', []),
            key=lambda e: (
                int(_as_float(e.get('week')) or 999),
                int(_as_float(e.get('rank')) or 999),
                str(e.get('price_area') or ''),
            ),
        )
        item['tactic_candidates'] = {
            key: _top_candidates_by_plan(vals)
            for key, vals in item.get('tactic_candidates', {}).items()
        }
        item['vendors'] = sorted(item['vendors'])
        item.pop('_vendor_sales', None)
        item.pop('_promo_entry_keys', None)
        item.pop('_promo_entry_week_counts', None)
        ncrcs.append(item)

    ncrcs.sort(key=lambda r: r.get('sales') or 0, reverse=True)
    ncrc_count = len(ncrcs)
    for idx, item in enumerate(ncrcs):
        if not item.get('velocity_bin'):
            item['velocity_bin'] = min(5, int(idx * 5 / max(ncrc_count, 1)) + 1)
    return ncrcs


def _top_candidates_by_plan(candidates):
    by_plan = {}
    for candidate in candidates or []:
        plan_key = candidate.get('plan_key') or _plan_key(candidate.get('metric_plan'))
        by_plan.setdefault(plan_key, []).append(candidate)

    out = []
    for plan_key in ('revenue', 'units', 'agp', 'hh'):
        out.extend(sorted(by_plan.pop(plan_key, []), key=lambda c: c.get('rank') or 999)[:5])
    for vals in by_plan.values():
        out.extend(sorted(vals, key=lambda c: c.get('rank') or 999)[:5])
    return out


def _finalize_vendors(vendor_rollup, ncrc_count):
    total_vendor_sales = sum(v['sales'] for v in vendor_rollup.values()) or 1.0
    vendors = sorted(vendor_rollup.values(), key=lambda v: v['sales'], reverse=True)
    return [{
        'name': v['name'],
        'sales': round(v['sales'], 2),
        'ncrc_count': len(v['ncrcs']),
        'share': round(v['sales'] / total_vendor_sales * 100, 1),
        'ncrc_share': round(len(v['ncrcs']) / max(ncrc_count, 1) * 100, 1),
    } for v in vendors]


def _finalize_plans(plan_rollup):
    plans_out = []
    fallback_plan_bucket = plan_rollup.get('revenue') or next(iter(plan_rollup.values()), _metric_bucket())
    for key in ['revenue', 'units', 'agp']:
        metric = _final_metric(plan_rollup.get(key) or fallback_plan_bucket)
        metric.update({'key': key, 'label': key.upper() if key in ('agp', 'hh') else key.title()})
        plans_out.append(metric)
    return plans_out


def _week_sort_key(kv):
    try:
        return int(kv[1].get('week') or str(kv[0]).lstrip('w') or 0)
    except Exception:
        return 999


def _finalize_weeks(week_rollup):
    weeks_out = []
    for key, val in sorted(week_rollup.items(), key=_week_sort_key):
        plans = {p: _final_metric(b) for p, b in val.get('plans', {}).items()}
        primary = dict(plans.get('revenue') or next(iter(plans.values()), _final_metric(_metric_bucket())))
        primary.update({
            'key': key,
            'week': val.get('week'),
            'start': val.get('start'),
            'end': val.get('end'),
            'plans': plans,
        })
        weeks_out.append(primary)
    return weeks_out

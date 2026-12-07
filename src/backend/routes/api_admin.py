"""
Admin/diagnostic API routes — connection test, sanity check, UPC count.
"""
import math

from flask import request, jsonify

from . import bp
from services.data_service import (
    get_dept_rows, get_cat_rows,
    COMPARISON_MAP, TABLE_UPC_PERF,
)
from services.databricks_client import execute, is_configured, test_connection


@bp.route('/api/connection-test')
def api_connection_test():
    result = test_connection()
    status = 200 if result['ok'] else 503
    return jsonify(result), status


@bp.route('/api/sanity-check')
def api_sanity_check():
    period     = request.args.get('period', 'year_to_date')
    comparison = COMPARISON_MAP.get(period, 'previous_year_to_date')
    results    = []

    try:
        dept_rows = get_dept_rows(period=period)
        cat_rows  = get_cat_rows(period=period)

        dept_ids     = {str(r.get('DEPARTMENT_ID', '')).strip() for r in dept_rows}
        cat_dept_ids = {str(r.get('DEPARTMENT_ID', '')).strip() for r in cat_rows}

        missing = dept_ids - cat_dept_ids
        results.append({
            'check':  'dept_category_coverage',
            'status': 'fail' if missing else 'ok',
            'detail': (f'Missing category data for depts: {", ".join(sorted(missing))}'
                       if missing
                       else f'All {len(dept_ids)} departments have matching category rows'),
        })

        rollup_details = []
        all_ok = True
        for dept_id in sorted(dept_ids):
            dept_rev = sum(float(r.get('SALES_P2') or 0)
                           for r in dept_rows if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id)
            cat_rev  = sum(float(r.get('SALES_P2') or 0)
                           for r in cat_rows  if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id)
            diff_pct = abs(dept_rev - cat_rev) / dept_rev * 100 if dept_rev else 0
            flag     = '✓' if diff_pct < 2 else '⚠'
            if diff_pct >= 2:
                all_ok = False
            rollup_details.append(
                f'Dept {dept_id}: dept={dept_rev:,.0f} cat_sum={cat_rev:,.0f} ({diff_pct:.1f}%) {flag}'
            )
        results.append({
            'check':  'revenue_rollup',
            'status': 'ok' if all_ok else 'warn',
            'detail': '; '.join(rollup_details),
        })

        null_cols   = ('SALES_P2', 'AGP_PCT_P2', 'UNITS_P2')
        null_issues = []
        for col in null_cols:
            n = sum(
                1 for r in dept_rows
                if r.get(col) is None or r.get(col) == ''
                or (isinstance(r.get(col), float) and math.isnan(r.get(col)))
            )
            if n:
                null_issues.append(f'{col}: {n} null(s)')
        results.append({
            'check':  'null_values',
            'status': 'fail' if null_issues else 'ok',
            'detail': ('; '.join(null_issues)
                       if null_issues
                       else f'No nulls in {", ".join(null_cols)}'),
        })

    except Exception as e:
        results.append({'check': 'error', 'status': 'error', 'detail': str(e)})

    overall = (
        'fail' if any(r['status'] == 'fail' for r in results) else
        'warn' if any(r['status'] == 'warn' for r in results) else
        'ok'
    )
    return jsonify({'period': period, 'comparison': comparison, 'overall': overall, 'checks': results})


@bp.route('/api/upc-count')
def api_upc_count():
    if not is_configured():
        return jsonify({'error': 'Databricks not configured'}), 500
    try:
        results = {}
        r = execute(f"SELECT COUNT(*) as n FROM {TABLE_UPC_PERF}", {})
        results['total_rows'] = int(r[0]['n']) if r else 0

        r2 = execute(f"""
            SELECT kpi_card_name, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc'
            GROUP BY kpi_card_name
            ORDER BY n DESC
        """, {})
        results['by_kpi_card_name'] = [
            {'name': str(x.get('kpi_card_name', '')), 'count': int(x['n'])} for x in r2
        ]

        r3 = execute(f"""
            SELECT time_period, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc' AND kpi_card_name = 'UPC_performance_data'
            GROUP BY time_period ORDER BY time_period
        """, {})
        results['filtered_by_period'] = [
            {'period': str(x.get('time_period', '')), 'count': int(x['n'])} for x in r3
        ]

        r4 = execute(f"""
            SELECT time_period, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc'
            GROUP BY time_period ORDER BY time_period
        """, {})
        results['unfiltered_by_period'] = [
            {'period': str(x.get('time_period', '')), 'count': int(x['n'])} for x in r4
        ]

        return jsonify(results)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

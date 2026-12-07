from flask import Blueprint, render_template, request, jsonify
import sys, os, csv, json, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from services.data_service import get_dept_rows, get_cat_rows, get_class_rows, filter_rows
from services.ai_service import chat as ai_chat
from utils.display_data import pick_item_name

bp = Blueprint('dashboard', __name__)

PERIODS = ['last_52_weeks', 'last_26_weeks', 'last_12_weeks', 'year_to_date']
PERIOD_LABELS = {
    'last_52_weeks': 'L52W',
    'last_26_weeks': 'L26W',
    'last_12_weeks': 'L12W',
    'year_to_date':  'YTD',
}
DATA_DIR = os.path.join(os.path.dirname(__file__), '..', '..', '..', 'data')

def _csv_path(*names):
    for n in names:
        p = os.path.join(DATA_DIR, n)
        if os.path.exists(p): return p
    return None

def _best_period(rows, id_field):
    """Pick the best available period, excluding summary rows."""
    def _is_valid(r):
        dept = str(r.get('DEPARTMENT_ID', '')).strip()
        level = str(r.get('level', '')).strip()
        if dept in ('', 'All Departments ID'): return False
        if level == 'Division': return False
        return True

    for p in PERIODS:
        subset = [r for r in rows
                  if (r.get('time_period') or '').strip().lower() == p.lower()
                  and _is_valid(r)]
        if subset:
            seen, out = set(), []
            for r in subset:
                k = str(r.get(id_field, '')).strip()
                if k and k not in seen:
                    seen.add(k)
                    out.append(r)
            if out:
                return out, p
    # fallback — return any unique valid rows
    seen, out = set(), []
    for r in rows:
        if _is_valid(r):
            k = str(r.get(id_field, '')).strip()
            if k and k not in seen:
                seen.add(k)
                out.append(r)
    return out[:20], ''


@bp.route('/')
@bp.route('/division')
def division():
    rows, period = _best_period(get_dept_rows(), 'DEPARTMENT_ID')
    division_name = (rows[0].get('Division') or 'Division 1') if rows else 'Division 1'
    # Build dept list for filter panel
    all_depts, seen_d = [], {}
    for r in rows:
        did = str(r.get('DEPARTMENT_ID','')).strip()
        dnm = str(r.get('Department','')).strip()
        if did and did not in ('','All Departments ID') and did not in seen_d:
            seen_d[did] = True
            all_depts.append({'id': did, 'name': dnm})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)
    return render_template('pages/division.html',
        rows=rows, period=period, period_label=PERIOD_LABELS.get(period,'YTD'),
        division_name=division_name, periods=PERIOD_LABELS, all_depts=all_depts)

# ── DEPARTMENT ────────────────────────────────────────────────────────────────
@bp.route('/department')
def department():
    import math as _math
    dept_id = request.args.get('id', '1')
    period  = request.args.get('period', 'year_to_date')

    # Use period-specific queries — fetches ~4x less data than loading all periods
    dept_rows = get_dept_rows(period=period)
    dept_row = next((r for r in dept_rows
        if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id), None)
    if not dept_row:
        # Fallback: try YTD which always has all depts
        dept_rows_ytd = get_dept_rows(period='year_to_date')
        dept_row = next((r for r in dept_rows_ytd
            if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id), None)

    # Category rows — period-specific (avoids loading all 4 periods)
    cat_rows_period = get_cat_rows(period=period)
    cat_rows = [r for r in cat_rows_period
                if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id]
    actual_period = period
    if not cat_rows:
        # Fallback: try YTD
        cat_rows_ytd = get_cat_rows(period='year_to_date')
        cat_rows = [r for r in cat_rows_ytd
                    if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id]
        actual_period = 'year_to_date'
    # Deduplicate by CATEGORY_ID
    seen, deduped = set(), []
    for r in cat_rows:
        k = str(r.get('CATEGORY_ID', '')).strip()
        if k and k not in seen:
            seen.add(k)
            deduped.append(r)
    cat_rows = deduped

    # Remove aggregate "All Categories" rows and sanitize NaN values
    _SKIP_CAT = {'', 'all categories id', 'all categories', 'all'}
    cat_rows = [
        {k: (None if isinstance(v, float) and _math.isnan(v) else v) for k, v in r.items()}
        for r in cat_rows
        if str(r.get('CATEGORY_ID', '') or '').strip().lower() not in _SKIP_CAT
        and str(r.get('Category', '') or '').strip().lower() not in _SKIP_CAT
    ]

    dept_name = dept_row.get('Department', f'Department {dept_id}') if dept_row else f'Department {dept_id}'
    division_name = dept_row.get('Division', 'Division 1') if dept_row else 'Division 1'

    # All depts for Jump To dropdown — YTD always has all depts
    all_dept_rows = get_dept_rows(period='year_to_date') if period != 'year_to_date' else dept_rows
    all_depts, seen_depts = [], {}
    for r in all_dept_rows:
        did = str(r.get('DEPARTMENT_ID', '')).strip()
        dname = str(r.get('Department', '')).strip()
        if did and did not in ('', 'All Departments ID') and did not in seen_depts:
            seen_depts[did] = dname
            all_depts.append({'id': did, 'name': dname})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Class rows — period-specific, filtered to dept+top-cat only
    top_cat_id = cat_rows[0].get('CATEGORY_ID', '') if cat_rows else ''
    class_rows_period = get_class_rows(period=actual_period)
    top_cat_classes = [r for r in class_rows_period
        if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id
        and str(r.get('CATEGORY_ID', '')).strip() == str(top_cat_id).strip()]

    # Category list for filter sidebar
    dept_cats, seen_cats = [], {}
    for r in cat_rows:
        cid = str(r.get('CATEGORY_ID', '')).strip()
        cnm = str(r.get('Category', '')).strip()
        if cid and cid not in ('', 'All Categories ID') and cid not in seen_cats:
            seen_cats[cid] = True
            dept_cats.append({'id': cid, 'name': cnm})
    dept_cats.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    return render_template('pages/department.html',
        dept_id=dept_id, dept_name=dept_name, division_name=division_name,
        dept_row=dept_row, cat_rows=cat_rows, dept_cats=dept_cats,
        top_cat_classes=top_cat_classes, top_cat_id=str(top_cat_id),
        period=actual_period, period_label=PERIOD_LABELS.get(actual_period, 'YTD'),
        periods=PERIOD_LABELS, all_depts=all_depts)

# ── CATEGORY OVERVIEW ────────────────────────────────────────────────────────
@bp.route('/category-overview')
def category_overview():
    import math as _math
    period      = request.args.get('period', 'year_to_date')
    dept_filter = request.args.get('dept', '')
    cat_filter  = request.args.get('cat', '')

    _SKIP_CAT = {'', 'all categories id', 'all categories', 'all'}

    # Fetch period-specific category rows; sanitize NaN
    all_cat_rows = [
        {k: (None if isinstance(v, float) and _math.isnan(v) else v) for k, v in r.items()}
        for r in get_cat_rows(period=period)
        if str(r.get('CATEGORY_ID', '') or '').strip().lower() not in _SKIP_CAT
        and str(r.get('Category', '') or '').strip().lower() not in _SKIP_CAT
    ]

    # Build dept list — only depts that actually have category data (mapping concept)
    all_depts, seen_d = [], {}
    for r in all_cat_rows:
        did = str(r.get('DEPARTMENT_ID', '')).strip()
        dnm = str(r.get('Department', '')).strip()
        if did and did not in ('', 'All Departments ID') and did not in seen_d:
            seen_d[did] = True
            all_depts.append({'id': did, 'name': dnm})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Build dept → categories mapping (only valid data combos — mapping concept)
    dept_cats_map = {}
    for r in all_cat_rows:
        did = str(r.get('DEPARTMENT_ID', '')).strip()
        cid = str(r.get('CATEGORY_ID', '')).strip()
        cnm = str(r.get('Category', '')).strip()
        if did and cid:
            if did not in dept_cats_map:
                dept_cats_map[did] = []
            if not any(c['id'] == cid for c in dept_cats_map[did]):
                dept_cats_map[did].append({'id': cid, 'name': cnm})
    for did in dept_cats_map:
        dept_cats_map[did].sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Display rows: filter by dept then cat
    display_rows = all_cat_rows
    if dept_filter:
        display_rows = [r for r in display_rows
                        if str(r.get('DEPARTMENT_ID', '')).strip() == dept_filter]

    # Categories available for selected dept (for sidebar dropdown)
    all_cats, seen_c = [], {}
    for r in display_rows:
        cid = str(r.get('CATEGORY_ID', '')).strip()
        cnm = str(r.get('Category', '')).strip()
        if cid and cid not in seen_c:
            seen_c[cid] = True
            all_cats.append({'id': cid, 'name': cnm})
    all_cats.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Load class rows when both dept and category are selected (mapping concept)
    class_rows = []
    if dept_filter and cat_filter:
        _SKIP_CLS = {'', 'all classes id', 'all classes', 'all'}
        raw_class = get_class_rows(period=period)
        seen_cls, deduped_cls = set(), []
        for r in raw_class:
            if (str(r.get('DEPARTMENT_ID', '')).strip() != dept_filter
                    or str(r.get('CATEGORY_ID', '')).strip() != cat_filter):
                continue
            if str(r.get('CLASS_ID', '') or '').strip().lower() in _SKIP_CLS:
                continue
            k = str(r.get('CLASS_ID', '')).strip()
            if k and k not in seen_cls:
                seen_cls.add(k)
                deduped_cls.append(
                    {kk: (None if isinstance(vv, float) and _math.isnan(vv) else vv)
                     for kk, vv in r.items()}
                )
        class_rows = deduped_cls

    # If cat filter set, further filter display_rows to that category
    if cat_filter:
        display_rows = [r for r in display_rows
                        if str(r.get('CATEGORY_ID', '')).strip() == cat_filter]

    division_name = (all_cat_rows[0].get('Division', 'Division 1')
                     if all_cat_rows else 'Division 1')
    max_week = all_cat_rows[0].get('max_week_dt', '') if all_cat_rows else ''

    dept_name_co = next((d['name'] for d in all_depts
                         if str(d['id']) == str(dept_filter)), '') if dept_filter else ''
    cat_name_co  = next((c['name'] for c in all_cats
                         if str(c['id']) == str(cat_filter)), '') if cat_filter else ''

    return render_template('pages/category-overview.html',
        rows=display_rows, class_rows=class_rows,
        period=period, period_label=PERIOD_LABELS.get(period, 'YTD'),
        periods=PERIOD_LABELS, all_depts=all_depts, all_cats=all_cats,
        dept_cats_map=dept_cats_map,
        division_name=division_name, max_week=max_week,
        dept_filter=dept_filter, dept_id=dept_filter, dept_name=dept_name_co,
        cat_filter=cat_filter, cat_id=cat_filter, cat_name=cat_name_co)

# ── CATEGORY ──────────────────────────────────────────────────────────────────
@bp.route('/category')
def category():
    dept_id = request.args.get('dept','1')
    cat_id  = request.args.get('id','')
    period  = request.args.get('period','year_to_date')
    cat_rows_all = get_cat_rows()
    cat_row = next((r for r in cat_rows_all
        if str(r.get('DEPARTMENT_ID','')).strip()==dept_id
        and str(r.get('CATEGORY_ID','')).strip()==cat_id
        and (r.get('time_period') or '').strip().lower()==period), None)
    class_rows_all = get_class_rows()
    class_rows, actual_period = _best_period(
        [r for r in class_rows_all
         if str(r.get('DEPARTMENT_ID','')).strip()==dept_id
         and str(r.get('CATEGORY_ID','')).strip()==cat_id], 'CLASS')
    dept_name = cat_row.get('Department',f'Dept {dept_id}') if cat_row else f'Dept {dept_id}'
    cat_name  = cat_row.get('Category',f'Category {cat_id}') if cat_row else f'Category {cat_id}'
    division_name = cat_row.get('Division','Division 1') if cat_row else 'Division 1'
    # Build class list for filter sidebar
    all_classes = []
    seen_cls = {}
    for r in class_rows:
        clid = str(r.get('CLASS_ID','')).strip()
        clnm = str(r.get('CLASS','')).strip()
        if clid and clid not in ('','All Classes ID') and clid not in seen_cls:
            seen_cls[clid] = True
            all_classes.append({'id':clid,'name':clnm})
    all_classes.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    return render_template('pages/category.html',
        dept_id=dept_id, cat_id=cat_id, cat_name=cat_name,
        dept_name=dept_name, division_name=division_name,
        cat_row=cat_row, class_rows=class_rows, all_classes=all_classes,
        period=actual_period, period_label=PERIOD_LABELS.get(actual_period,'YTD'),
        periods=PERIOD_LABELS)

@bp.route('/api/dept-rows')
def api_dept_rows():
    period = request.args.get('period','year_to_date')
    rows = [
        r for r in get_dept_rows()
        if (r.get('time_period') or '').strip().lower() == period
        and str(r.get('DEPARTMENT_ID','')).strip() not in ('', 'All Departments ID')
        and str(r.get('level','')).strip() == 'Division_Department'
    ]
    seen, out = set(), []
    for r in rows:
        k = str(r.get('DEPARTMENT_ID','')).strip()
        if k and k not in seen:
            seen.add(k)
            out.append(r)
    return jsonify(out)

@bp.route('/api/cat-rows')
def api_cat_rows():
    dept_id = request.args.get('dept','')
    period  = request.args.get('period','year_to_date')
    rows = [r for r in get_cat_rows()
        if str(r.get('DEPARTMENT_ID','')).strip()==dept_id
        and (r.get('time_period') or '').strip().lower()==period]
    seen, out = set(), []
    for r in rows:
        k = str(r.get('CATEGORY_ID','')).strip()
        if k not in seen: seen.add(k); out.append(r)
    return jsonify(out)

@bp.route('/api/class-rows')
def api_class_rows():
    dept_id = request.args.get('dept','')
    cat_id  = request.args.get('cat','')
    period  = request.args.get('period','year_to_date')
    rows = [r for r in get_class_rows()
        if str(r.get('DEPARTMENT_ID','')).strip()==dept_id
        and str(r.get('CATEGORY_ID','')).strip()==cat_id
        and (r.get('time_period') or '').strip().lower()==period]
    seen, out = set(), []
    for r in rows:
        k = str(r.get('CLASS','')).strip()
        if k not in seen: seen.add(k); out.append(r)
    return jsonify(out)

# ── API: MULTI-PERIOD TREND DATA ──────────────────────────────────────────────
@bp.route('/api/trend-data')
def api_trend_data():
    MKEYS = [('SALES_P2','SALES_P1'),('UNITS_P2','UNITS_P1'),
             ('AGP_PCT_P2','AGP_PCT_P1'),('MARKET_SHARE_FOOD_P2','MARKET_SHARE_FOOD_P1'),
             ('AGP_DOLLAR_P2','AGP_DOLLAR_P1'),('DEADNET_COST_P2','DEADNET_COST_P1'),
             ('TOTAL_ALLOWANCES_P2','TOTAL_ALLOWANCES_P1'),('MARKDOWN_PCT_P2','MARKDOWN_PCT_P1')]
    depts_seen = {}
    for r in get_dept_rows():
        did   = str(r.get('DEPARTMENT_ID','')).strip()
        dname = str(r.get('Department','Dept '+did)).strip()
        period= str(r.get('time_period','')).strip().lower()
        if not did or did=='All Departments ID' or period not in PERIODS: continue
        if did not in depts_seen: depts_seen[did]={'id':did,'name':dname,'periods':{}}
        pdata={}
        for cy_k,ly_k in MKEYS:
            cy=r.get(cy_k); ly=r.get(ly_k)
            try: cy=float(cy)
            except: cy=None
            try: ly=float(ly)
            except: ly=None
            chg=round((cy-ly)/abs(ly)*100,2) if cy is not None and ly else None
            pdata[cy_k]={'cy':cy,'ly':ly,'chg':chg}
        depts_seen[did]['periods'][period]=pdata
    result=sorted(depts_seen.values(), key=lambda d: int(d['id']) if d['id'].isdigit() else 99)
    return jsonify(result)


@bp.route('/api/upc-weekly')
def api_upc_weekly():
    dept_id = request.args.get('dept', '')
    cat_id  = request.args.get('cat', '')
    class_id = request.args.get('class', '')
    period  = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'

    from services.databricks_client import execute, is_configured
    from services.data_service import TABLE_UPC

    if not is_configured():
        return jsonify({'weeks': [], 'cy': [], 'ly': [], 'error': 'Databricks not configured'})

    extra_conds = []
    if dept_id:
        extra_conds.append(f"CAST(DEPARTMENT_ID AS STRING) = '{dept_id.replace(chr(39), '')}'")
    if cat_id:
        extra_conds.append(f"CAST(CATEGORY_ID AS STRING) = '{cat_id.replace(chr(39), '')}'")
    if class_id:
        extra_conds.append(f"CAST(CLASS_ID AS STRING) = '{class_id.replace(chr(39), '')}'")
    extra = (' AND ' + ' AND '.join(extra_conds)) if extra_conds else ''

    base_where = f"""WHERE type = 'timeseries'
              AND kpi_card_name = 'weekly_analysis_data'
              AND level = 'upc'
              AND COALESCE(INCOMPLETE_WEEK_FLAG, 0) = 0{extra}"""

    agg_cols = """
            SUM(COALESCE(CAST(get_json_object(timeseries_json, '$.NET_AMT') AS DOUBLE), 0))                 AS sales,
            SUM(COALESCE(CAST(get_json_object(timeseries_json, '$.ITEM_QTY') AS DOUBLE), 0))                AS units,
            AVG(NULLIF(CAST(get_json_object(timeseries_json, '$.AGP_RATE') AS DOUBLE), 0))                  AS agp_pct,
            SUM(COALESCE(CAST(get_json_object(timeseries_json, '$.AGP_AMT') AS DOUBLE), 0))                 AS agp,
            SUM(COALESCE(CAST(get_json_object(timeseries_json, '$.COST_OF_GOODS_AMT') AS DOUBLE), 0))       AS cogs,
            SUM(ABS(COALESCE(CAST(get_json_object(timeseries_json, '$.TOTAL_MARKDOWN_AMT') AS DOUBLE), 0))) AS markdown,
            AVG(NULLIF(CAST(get_json_object(timeseries_json, '$.AIV') AS DOUBLE), 0))                       AS aiv"""

    def _f(v):
        try: return round(float(v), 4) if v is not None else None
        except: return None

    try:
        # Step 1: get the two most-recent fiscal years available
        yr_rows = execute(f"""
            SELECT DISTINCT FISCAL_YEAR_NBR
            FROM {TABLE_UPC}
            {base_where}
            ORDER BY FISCAL_YEAR_NBR DESC
            LIMIT 2
        """)
        if not yr_rows:
            return jsonify({'weeks': [], 'cy': [], 'ly': [], 'error': 'no data'})

        years    = sorted([int(r['FISCAL_YEAR_NBR']) for r in yr_rows], reverse=True)
        cy_year  = years[0]
        ly_year  = years[1] if len(years) > 1 else cy_year - 1

        # Step 2: fetch CY rows (current fiscal year, all complete weeks)
        cy_rows = execute(f"""
            SELECT FISCAL_WEEK_NBR, {agg_cols}
            FROM {TABLE_UPC}
            {base_where} AND FISCAL_YEAR_NBR = {cy_year}
            GROUP BY FISCAL_WEEK_NBR
            ORDER BY FISCAL_WEEK_NBR
        """)

        # Step 3: if CY is very short (early in fiscal year), fill in with LY weeks
        # so the chart always has enough points to draw a meaningful line
        if len(cy_rows) < 6:
            ly_fill_rows = execute(f"""
                SELECT FISCAL_WEEK_NBR, {agg_cols}
                FROM {TABLE_UPC}
                {base_where} AND FISCAL_YEAR_NBR = {ly_year}
                GROUP BY FISCAL_WEEK_NBR
                ORDER BY FISCAL_WEEK_NBR
            """)
            # Prepend LY weeks (as historical context), then CY weeks
            cy_rows = list(ly_fill_rows) + list(cy_rows)

        # Step 4: fetch LY comparison data (prior fiscal year)
        ly_rows = execute(f"""
            SELECT FISCAL_WEEK_NBR, {agg_cols}
            FROM {TABLE_UPC}
            {base_where} AND FISCAL_YEAR_NBR = {ly_year}
            GROUP BY FISCAL_WEEK_NBR
            ORDER BY FISCAL_WEEK_NBR
        """)
        ly_by_week = {int(r['FISCAL_WEEK_NBR']): r for r in ly_rows}

    except Exception as e:
        return jsonify({'weeks': [], 'cy': [], 'ly': [], 'error': str(e)})

    # Apply period slice in Python (keeps most-recent N weeks)
    n = {'last_52_weeks': 52, 'last_26_weeks': 26, 'last_12_weeks': 12}.get(period, len(cy_rows))
    cy_rows = cy_rows[-n:] if len(cy_rows) > n else cy_rows

    weeks       = [int(r.get('FISCAL_WEEK_NBR', 0)) for r in cy_rows]
    sales_cy    = [_f(r.get('sales'))    for r in cy_rows]
    units_cy    = [_f(r.get('units'))    for r in cy_rows]
    agp_pct_cy  = [_f(r.get('agp_pct')) for r in cy_rows]
    agp_cy      = [_f(r.get('agp'))      for r in cy_rows]
    cogs_cy     = [_f(r.get('cogs'))     for r in cy_rows]
    markdown_cy = [_f(r.get('markdown')) for r in cy_rows]
    aiv_cy      = [_f(r.get('aiv'))      for r in cy_rows]

    sales_ly    = [_f((ly_by_week.get(w) or {}).get('sales'))    for w in weeks]
    units_ly    = [_f((ly_by_week.get(w) or {}).get('units'))    for w in weeks]
    agp_pct_ly  = [_f((ly_by_week.get(w) or {}).get('agp_pct')) for w in weeks]
    agp_ly      = [_f((ly_by_week.get(w) or {}).get('agp'))      for w in weeks]
    cogs_ly     = [_f((ly_by_week.get(w) or {}).get('cogs'))     for w in weeks]
    markdown_ly = [_f((ly_by_week.get(w) or {}).get('markdown')) for w in weeks]
    aiv_ly      = [_f((ly_by_week.get(w) or {}).get('aiv'))      for w in weeks]

    return jsonify({
        'weeks':       weeks,
        'sales_cy':    sales_cy,    'sales_ly':    sales_ly,
        'units_cy':    units_cy,    'units_ly':    units_ly,
        'agp_pct_cy':  agp_pct_cy,  'agp_pct_ly':  agp_pct_ly,
        'agp_cy':      agp_cy,      'agp_ly':      agp_ly,
        'cogs_cy':     cogs_cy,     'cogs_ly':     cogs_ly,
        'markdown_cy': markdown_cy, 'markdown_ly': markdown_ly,
        'aiv_cy':      aiv_cy,      'aiv_ly':      aiv_ly,
        'cy': sales_cy, 'ly': sales_ly,
    })

@bp.route('/api/pt-rows')
def api_pt_rows():
    """Return processed UPC-performance rows as JSON for client-side period switching."""
    import re as _re, json as _json, decimal as _decimal, datetime as _dt, math as _math

    period  = request.args.get('period', 'year_to_date')
    dept_id = request.args.get('dept', '')
    cat_id  = request.args.get('cat', '')
    class_id = request.args.get('class', '')
    if period not in PERIODS:
        period = 'year_to_date'

    FIELD_MAP = {
        'NET_AMT':           ('SALES_P2',          'SALES_P1',          'SALES_PCT_CHG'),
        'ITEM_QTY':          ('UNITS_P2',           'UNITS_P1',          'UNITS_PCT_CHG'),
        'AGP_AMT':           ('AGP_DOLLAR_P2',      'AGP_DOLLAR_P1',     'AGP_DOLLAR_PCT_CHG'),
        'AGP_RATE':          ('AGP_PCT_P2',         'AGP_PCT_P1',        'AGP_PCT_CHG'),
        'DEADNET_COST':      ('DEADNET_COST_P2',    'DEADNET_COST_P1',   'DEADNET_COST_PCT_CHG'),
        'TOTAL_ALLOWANCES':  ('TOTAL_ALLOWANCES_P2','TOTAL_ALLOWANCES_P1', None),
        'COST_OF_GOODS_AMT': ('COST_OF_GOODS_AMT_P2','COST_OF_GOODS_AMT_P1', None),
        'TOTAL_MARKDOWN_AMT':('MARKDOWN_P2',        'MARKDOWN_P1',       'MARKDOWN_PCT_CHG'),
        'AIV':               ('AIV_P2',             'AIV_P1',            'AIV_PCT_CHG'),
    }

    def _parse_dd(raw):
        if not raw: return {}
        raw = raw.strip()
        if not raw.startswith('['): return {}
        try:
            arr = _json.loads(raw)
            entry = next((x for x in arr if x.get('Level','').lower()=='total'), arr[0] if arr else None)
            out = {}
            if entry:
                for v in entry.get('Values', []):
                    fn = v.get('Field_Name','')
                    if fn in FIELD_MAP:
                        p2k, p1k, chgk = FIELD_MAP[fn]
                        out[p2k] = v.get('Period2_Value')
                        out[p1k] = v.get('Period1_Value')
                        if chgk: out[chgk] = v.get('%Change')
            return out
        except Exception:
            return {}

    def _clean(s): return _re.sub(r'^\d+\s*[–—\-]\s*', '', str(s or '').strip())
    _AGG_NAMES = {'all classes','all departments','all items','total','all – all','all-all'}

    def _safe(v):
        if v is None: return None
        if isinstance(v, bool): return v
        if isinstance(v, _decimal.Decimal):
            f = float(v); return None if (_math.isnan(f) or _math.isinf(f)) else f
        if isinstance(v, (int, float)):
            return None if (_math.isnan(v) or _math.isinf(v)) else v
        if isinstance(v, (_dt.date, _dt.datetime)): return str(v)
        return v if isinstance(v, str) else str(v)

    _SKIP_KEYS = {'display_data','drivers_explanation'}

    def _nid(v):
        try:
            return str(int(float(str(v).strip()))) if str(v).strip() else ''
        except (ValueError, TypeError):
            return str(v or '').strip()

    rows = []
    try:
        from services.data_service import get_upc_perf_rows
        for row in get_upc_perf_rows(period=period, dept_id=_nid(dept_id)):
            if dept_id and _nid(row.get('DEPARTMENT_ID', '')) != _nid(dept_id): continue
            prod_raw = pick_item_name(row)
            if _clean(prod_raw).lower() in _AGG_NAMES: continue
            row.update(_parse_dd(row.get('Display_data', '')))
            row['product'] = _clean(prod_raw)
            row['DEPARTMENT'] = _clean(row.get('DEPARTMENT') or row.get('DEPARTMENT_ID_NAME') or '')
            row['DEPARTMENT_ID'] = _nid(row.get('DEPARTMENT_ID', ''))
            row['CATEGORY_ID']   = _nid(row.get('CATEGORY_ID', ''))
            row['CLASS_ID']      = _nid(row.get('CLASS_ID', ''))
            rows.append({k: _safe(v) for k, v in row.items() if k.lower() not in _SKIP_KEYS})
    except Exception as e:
        return jsonify({'rows': [], 'error': str(e), 'period': period})

    def _agg_row(row, level):
        out = {k: _safe(v) for k, v in dict(row).items() if k.lower() not in _SKIP_KEYS}
        out['__agg_level'] = level
        out['DEPARTMENT_ID'] = _nid(out.get('DEPARTMENT_ID', ''))
        out['CATEGORY_ID'] = _nid(out.get('CATEGORY_ID', ''))
        out['CLASS_ID'] = _nid(out.get('CLASS_ID', ''))
        out['product'] = _clean(
            out.get('CLASS') or out.get('Class') or out.get('Category') or
            out.get('CATEGORY') or out.get('Department') or out.get('DEPARTMENT') or level
        )
        return out

    kpi_agg_rows = []
    try:
        dept_norm = _nid(dept_id)
        if dept_norm:
            for r in get_dept_rows(period=period):
                if _nid(r.get('DEPARTMENT_ID', '')) == dept_norm:
                    kpi_agg_rows.append(_agg_row(r, 'department'))
                    break
            for r in get_cat_rows(period=period, dept_id=dept_norm):
                if _nid(r.get('DEPARTMENT_ID', '')) == dept_norm:
                    kpi_agg_rows.append(_agg_row(r, 'category'))
            for r in get_class_rows(period=period, dept_id=dept_norm):
                if _nid(r.get('DEPARTMENT_ID', '')) == dept_norm:
                    kpi_agg_rows.append(_agg_row(r, 'class'))
    except Exception:
        kpi_agg_rows = []

    return jsonify({'rows': rows, 'kpi_agg_rows': kpi_agg_rows, 'period': period})


@bp.route('/api/store-sales')
def api_store_sales():
    dept_id  = request.args.get('dept','')
    cat_id   = request.args.get('cat','')
    period   = request.args.get('period','year_to_date')
    district = request.args.get('district','')

    try:
        from services.data_service import get_store_rows
        import pandas as _pd, math as _math
        _df_store = _pd.DataFrame(get_store_rows(
            dept_id=dept_id, cat_id=cat_id, period=period, district=district))
        # If no rows for requested period, try other periods as fallback
        if len(_df_store) == 0:
            for fallback in ['last_52_weeks','last_26_weeks','last_12_weeks','year_to_date']:
                if fallback == period: continue
                _df_store = _pd.DataFrame(get_store_rows(
                    dept_id=dept_id, cat_id=cat_id, period=fallback, district=district))
                if len(_df_store) > 0:
                    period = fallback
                    break
    except Exception as _e:
        return jsonify({'error': 'LOAD_ERROR', 'message': str(_e)}), 500

    def _clean(v):
        if isinstance(v, float) and (_math.isnan(v) or _math.isinf(v)):
            return None
        return v

    results=[]
    try:
        for row in _df_store.to_dict(orient='records'):
                sid = str(row.get('store_id') or '').strip()
                if not sid or sid.lower() in ('null',''):  continue
                flag = str(row.get('ACTIVE_STORE_FLAG') or '').strip().upper()
                if flag and flag not in ('Y','1','TRUE','YES',''): continue
                rp = str(row.get('time_period') or '').strip().lower()
                if rp and rp != period: continue
                if dept_id:
                    rd = str(row.get('DEPARTMENT_ID') or '').strip()
                    if rd not in (dept_id, 'All', ''): continue
                if cat_id:
                    rc = str(row.get('CATEGORY_ID') or '').strip()
                    if rc not in (cat_id, 'All', ''): continue
                if district:
                    rdistr = str(row.get('District') or row.get('DISTRICT_CD') or '').strip()
                    if rdistr != district: continue
                # Display_data was already flattened by _fetch() → read KPIs directly from row
                results.append({
                    'store_id':    sid,
                    'city':        str(row.get('City') or '').strip(),
                    'district':    str(row.get('District') or row.get('DISTRICT_CD') or '').strip(),
                    'dept_id':     str(row.get('DEPARTMENT_ID') or '').strip(),
                    'dept_name':   str(row.get('Department') or '').strip(),
                    'cat_id':      str(row.get('CATEGORY_ID') or '').strip(),
                    'cat_name':    str(row.get('Category') or '').strip(),
                    'revenue_cy':  _clean(row.get('REVENUE_P2')),
                    'revenue_ly':  _clean(row.get('REVENUE_P1')),
                    'revenue_chg': _clean(row.get('REVENUE_PCT_CHG')),
                    'units_cy':    _clean(row.get('UNITS_P2')),
                    'units_chg':   _clean(row.get('UNITS_PCT_CHG')),
                    'agp_pct':     _clean(row.get('AGP_RATE_P2')),
                    'agp_pct_ly':  _clean(row.get('AGP_RATE_P1')),
                    'agp_chg':     _clean(row.get('AGP_RATE_PCT_CHG')),
                    'agp_amt':     _clean(row.get('AGP_COST_P2')),
                    'market_share':_clean(row.get('MARKET_SHARE_P2') or row.get('MARKET_SHARE_FOOD_P2')),
                    'cogs':        _clean(row.get('COGS_P2')),
                    'dead_net':    _clean(row.get('DEADNET_COST_P2')),
                    'allowances':  _clean(row.get('ALLOWANCES_P2')),
                    'markdown':    _clean(row.get('MARKDOWN_AMT_P2')),
                    'aiv':         _clean(row.get('AIV_P2')),
                    'bog_pct':     _clean(row.get('BOG_PERC_P2')),
                    'sales_mix':   _clean(row.get('SALES_MIX_PERC') or row.get('ECOM_P2')),
                    'ownbrand':    _clean(row.get('OWNBRAND_P2')),
                    'ecom_pct':    _clean(row.get('ECOM_P2')),
                    'ecom_chg':    _clean(row.get('ECOM_PCT_CHG')),
                })
    except Exception as e:
        return jsonify({'error':'READ_ERROR','message':str(e)}), 500

    try:
        results.sort(key=lambda r: float(r.get('revenue_cy') or 0), reverse=True)
        active   = [r for r in results if r.get('revenue_cy') is not None]
        total    = len(active)
        avg_rev  = sum(float(r.get('revenue_cy') or 0) for r in active)/total if total else 0
        top      = active[0]  if active else {}
        bottom   = active[-1] if active else {}
        districts = sorted(set(r['district'] for r in results if r.get('district')))
        depts     = sorted(set((r['dept_id'],r['dept_name']) for r in results if r.get('dept_id') and r.get('dept_name')), key=lambda x:x[0])
        cats      = sorted(set((r['cat_id'],r['cat_name']) for r in results if r.get('cat_id') and r.get('cat_name')), key=lambda x:x[0])
        return jsonify({
        'stores':     results,
        'districts':  districts,
        'depts':      [{'id':d[0],'name':d[1]} for d in depts],
        'categories': [{'id':c[0],'name':c[1]} for c in cats],
        'summary': {
            'total_stores': total,
            'avg_revenue':  round(avg_rev,2),
            'top_store':    {'id':top.get('store_id'),'city':top.get('city'),'revenue':top.get('revenue_cy'),'chg':top.get('revenue_chg')},
            'bottom_store': {'id':bottom.get('store_id'),'city':bottom.get('city'),'revenue':bottom.get('revenue_cy'),'chg':bottom.get('revenue_chg')},
            }
        })
    except Exception as _fe:
        return jsonify({'error': 'PROCESS_ERROR', 'message': str(_fe)}), 500

@bp.route('/api/weekly-trends')
def api_weekly_trends():
    dept_id = request.args.get('dept','')
    cat_id  = request.args.get('cat','')

    try:
        from services.data_service import get_trend_rows
        import pandas as _pd
        _df_trends = _pd.DataFrame(get_trend_rows(dept_id=dept_id))
    except Exception as _e:
        # Return 200 with empty series so JS falls back to synthetic TRENDS_DATA
        return jsonify({'error': str(_e), 'series': [], 'weeks': [], 'depts': []}), 200

    weeks_cy = {}
    weeks_ly = {}
    depts_seen = {}
    cats_seen  = {}

    try:
        for row in _df_trends.to_dict(orient='records'):
                rdept = str(row.get('DEPARTMENT_ID') or '').strip()
                rcat  = str(row.get('CATEGORY_ID')  or '').strip()
                inc   = str(row.get('INCOMPLETE_WEEK_FLAG') or '0').strip()
                if inc in ('1','True','true'): continue
                # Collect filter options
                dname = str(row.get('DEPARTMENT_ID_NAME') or row.get('DEPARTMENT') or '').strip()
                cname = str(row.get('CATEGORY_ID_NAME')   or row.get('CATEGORY')  or '').strip()
                if rdept and rdept not in depts_seen: depts_seen[rdept]=dname
                if rcat  and rcat  not in cats_seen:  cats_seen[rcat]=cname
                # Apply filters
                if dept_id and rdept != dept_id: continue
                if cat_id  and rcat  != cat_id:  continue
                wk   = row.get('FISCAL_WEEK_NBR')
                wkly = row.get('FISCAL_WEEK_NBR_LY')
                try: wk = int(float(wk))
                except: continue
                try: wkly = int(float(wkly))
                except: wkly = None
                try: dd = json.loads(row.get('timeseries_json') or '{}')
                except: dd = {}
                if not dd: continue
                # Accumulate CY week
                if wk not in weeks_cy: weeks_cy[wk] = {}
                for k,v in dd.items():
                    try:
                        fv = float(v)
                        weeks_cy[wk][k] = weeks_cy[wk].get(k,0) + fv
                    except: pass
    except Exception as e:
        return jsonify({'error':'READ_ERROR','message':str(e)}), 500

    # Build sorted week series
    all_weeks = sorted(weeks_cy.keys())
    series = []
    for wk in all_weeks:
        entry = {'week': wk}
        entry.update(weeks_cy[wk])
        series.append(entry)

    depts_list = [{'id':k,'name':v} for k,v in sorted(depts_seen.items())]
    cats_list  = [{'id':k,'name':v} for k,v in sorted(cats_seen.items())]

    return jsonify({
        'series':     series,
        'weeks':      all_weeks,
        'depts':      depts_list,
        'categories': cats_list,
    })

@bp.route('/api/chat', methods=['POST'])
def api_chat():
    body    = request.get_json(force=True)
    message = body.get('message','')
    if not message:
        msgs = body.get('messages',[])
        message = msgs[-1]['content'] if msgs else ''
    context = body.get('context','')
    try:    reply = ai_chat(message, context)
    except Exception as e: reply = f"Error: {e}"
    return jsonify({'reply': reply})

@bp.route('/api/clear', methods=['POST'])
def api_clear():
    from services.ai_service import clear_history
    clear_history()
    # Also clear the agent session if the frontend passes conversation_id
    try:
        data = request.get_json(force=True, silent=True) or {}
        sid  = data.get('conversation_id')
        if sid:
            from services.agent_service import clear_session
            clear_session(sid)
    except Exception:
        pass
    return jsonify({'status': 'cleared'})


# ── PRODUCT TRENDS ────────────────────────────────────────────────────────────



@bp.route('/api/debug/tables')
def api_debug_tables():
    """
    Diagnostic endpoint — shows column names for each Unity Catalog table.
    Hit this first to verify table structure: http://localhost:5000/api/debug/tables
    """
    from services.databricks_client import execute, is_configured
    if not is_configured():
        return jsonify({'error': 'Databricks not configured'})
    
    tables = {
        'dept_heatmap':      'box_ai_databrick_merch.default.dept_heatmap',
        'category_heatmap':  'box_ai_databrick_merch.default.category_heatmap',
        'class_heatmap':     'box_ai_databrick_merch.default.class_heatmap',
        'upc_weekly_clean':  'box_ai_databrick_merch.default.upc_weekly_clean',
        'stores_sales_data': 'box_ai_databrick_merch.default.stores_sales_data',
        'vendor_fiscal_data':'box_ai_databrick_merch.default.vendor_fiscal_data',
        'trends_data':       'box_ai_databrick_merch.default.trends_data',
        'new_upc_performance_unmasked': 'box_ai_databrick_merch.default.new_upc_performance_unmasked',
    }
    
    result = {}
    for name, full_table in tables.items():
        try:
            # Get one sample row to see actual column names + values
            rows = execute(f"SELECT * FROM {full_table} LIMIT 1")
            result[name] = {
                'columns': list(rows[0].keys()) if rows else [],
                'sample_row': rows[0] if rows else {},
                'status': 'ok'
            }
        except Exception as e:
            result[name] = {'columns': [], 'sample_row': {}, 'status': f'ERROR: {e}'}
    
    return jsonify(result)


@bp.route('/api/debug/sample/<table_name>')
def api_debug_sample(table_name):
    """
    Get 3 sample rows from any table.
    Usage: http://localhost:5000/api/debug/sample/dept_heatmap
    """
    # Whitelist — only allow our known tables
    allowed = {
        'dept_heatmap', 'dept_overview', 'div_overview',
        'category_heatmap', 'category_overview', 'class_heatmap',
        'upc_weekly_clean', 'new_upc_performance_unmasked', 'stores_sales_data',
        'vendor_fiscal_data', 'trends_data'
    }
    if table_name not in allowed:
        return jsonify({'error': f"Table '{table_name}' not in allowed list"}), 400
    
    from services.databricks_client import execute
    try:
        rows = execute(f"SELECT * FROM box_ai_databrick_merch.default.{table_name} LIMIT 3")
        columns = list(rows[0].keys()) if rows else []
        return jsonify({
            'table': table_name,
            'columns': columns,
            'row_count_sample': len(rows),
            'rows': rows
        })
    except Exception as e:
        return jsonify({'error': str(e)})


@bp.route('/api/debug/dept')
def api_debug_dept():
    """
    Debug endpoint — shows exactly what comes back from Databricks.
    Visit: http://localhost:5000/api/debug/dept
    Remove this route before going to production.
    """
    try:
        from services.databricks_client import execute, is_configured
        if not is_configured():
            return jsonify({"error": "Databricks not configured"})

        # Step 1: raw row count
        count_sql = "SELECT COUNT(*) as cnt FROM box_ai_databrick_merch.default.dept_heatmap"
        count_rows = execute(count_sql)

        # Step 2: distinct time_periods
        period_sql = "SELECT DISTINCT time_period FROM box_ai_databrick_merch.default.dept_heatmap ORDER BY time_period"
        periods = execute(period_sql)

        # Step 3: first 2 raw rows
        sample_sql = "SELECT * FROM box_ai_databrick_merch.default.dept_heatmap LIMIT 2"
        sample = execute(sample_sql)
        # Truncate Display_data for readability
        for row in sample:
            for k in list(row.keys()):
                if k.lower() == 'display_data' and row[k]:
                    row[k] = str(row[k])[:200] + '...'

        # Step 4: what data_service returns after flattening
        from services.data_service import get_dept_rows, clear_cache
        clear_cache()  # force fresh fetch
        dept_rows = get_dept_rows()

        return jsonify({
            "total_raw_rows":    count_rows,
            "distinct_periods":  periods,
            "sample_raw_rows":   sample,
            "flattened_row_count": len(dept_rows),
            "flattened_sample_keys": list(dept_rows[0].keys())[:15] if dept_rows else [],
            "flattened_sample":  dept_rows[0] if dept_rows else None,
        })
    except Exception as e:
        import traceback
        return jsonify({"error": str(e), "traceback": traceback.format_exc()})


@bp.route('/api/debug/vendor')
def api_debug_vendor():
    try:
        from services.databricks_client import execute
        count = execute("SELECT COUNT(*) as cnt FROM box_ai_databrick_merch.default.vendor_fiscal_data")
        sample = execute("SELECT * FROM box_ai_databrick_merch.default.vendor_fiscal_data LIMIT 2")
        cols = list(sample[0].keys()) if sample else []
        s = {k: (str(v)[:120]+'...' if len(str(v or ''))>120 else v) for k,v in (sample[0] if sample else {}).items()}
        return jsonify({"total_rows": count, "columns": cols, "sample": s})
    except Exception as e:
        import traceback
        return jsonify({"error": str(e), "trace": traceback.format_exc()})

@bp.route('/api/debug/store')
def api_debug_store():
    """Debug: show raw store and vendor data from Databricks."""
    try:
        from services.databricks_client import execute
        store_sample = execute(
            "SELECT * FROM box_ai_databrick_merch.default.stores_sales_data LIMIT 2"
        )
        # Truncate long fields
        for row in store_sample:
            for k in list(row.keys()):
                if row[k] and len(str(row[k])) > 100:
                    row[k] = str(row[k])[:100] + '...'
        vendor_sample = execute(
            "SELECT * FROM box_ai_databrick_merch.default.vendor_fiscal_data LIMIT 2"
        )
        for row in vendor_sample:
            for k in list(row.keys()):
                if row[k] and len(str(row[k])) > 100:
                    row[k] = str(row[k])[:100] + '...'
        return jsonify({
            "store_columns":  list(store_sample[0].keys()) if store_sample else [],
            "store_sample":   store_sample,
            "vendor_columns": list(vendor_sample[0].keys()) if vendor_sample else [],
            "vendor_sample":  vendor_sample,
        })
    except Exception as e:
        import traceback
        return jsonify({"error": str(e), "traceback": traceback.format_exc()})


# ══════════════════════════════════════════════════════════════════════════════
# PAYLOAD-FIRST FILTER APIs
# Frontend sends filters → backend queries only what's needed → returns JSON
# This replaces the old GET /api/dept-rows etc. with POST endpoints
# ══════════════════════════════════════════════════════════════════════════════

@bp.route('/api/filter-data/heatmap', methods=['POST'])
def api_filter_heatmap():
    """Generic heatmap — routes internally based on level field."""
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_heatmap_data
        return jsonify(get_heatmap_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/division', methods=['POST'])
def api_filter_division():
    """
    POST /api/filter-data/division
    Payload: { dept_id, time_period, comparison }
    Returns all dept_heatmap rows. Selected dept flagged with _selected=True.
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_division_data
        return jsonify(get_division_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/department', methods=['POST'])
def api_filter_department():
    """
    POST /api/filter-data/department
    Payload: { dept_id, cat_id, time_period, comparison }
    Returns category_heatmap rows for the dept. Selected cat flagged.
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_department_data
        return jsonify(get_department_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/category', methods=['POST'])
def api_filter_category():
    """
    POST /api/filter-data/category
    Payload: { dept_id, cat_id, class_id, time_period, comparison }
    Returns class_heatmap rows for the category. Selected class flagged.
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_category_data
        return jsonify(get_category_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/class', methods=['POST'])
def api_filter_class():
    """
    POST /api/filter-data/class
    Payload: { dept_id, cat_id, class_id, upc_nbr, year, week,
               time_period, comparison, metrics, limit }
    Returns upc_weekly_clean rows for the class. Selected UPC flagged.
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_class_data
        return jsonify(get_class_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/vendor', methods=['POST'])
def api_filter_vendor():
    """
    POST /api/filter-data/vendor
    Body: { "dept_id": "1", "cat_id": "8", "time_period": "last_52_weeks", "limit": 500 }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_vendor_data
        return jsonify(get_vendor_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/stores', methods=['POST'])
def api_filter_stores():
    """
    POST /api/filter-data/stores
    Body: { "dept_id": "1", "time_period": "last_26_weeks", "district": "", "limit": 200 }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_store_data
        return jsonify(get_store_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/upc', methods=['POST'])
def api_filter_upc():
    """
    POST /api/filter-data/upc
    Body: { "division": "DIVISION 1", "department": "DEPARTMENT 9",
            "year": 2025, "week": 15, "metrics": ["NET_AMT"], "limit": 500 }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_upc_data
        return jsonify(get_upc_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500


@bp.route('/api/filter-data/trends', methods=['POST'])
def api_filter_trends():
    """
    POST /api/filter-data/trends
    Body: { "dept_id": "1", "limit": 500 }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.filter_api import get_trend_data
        return jsonify(get_trend_data(payload))
    except Exception as e:
        return jsonify({"rows": [], "row_count": 0, "error": str(e)}), 500



@bp.route('/api/debug/weekly-columns')
def api_debug_weekly_cols():
    try:
        from services.databricks_client import query as _dbq
        from services.data_service import TABLE_UPC
        cols_rows = _dbq(f"DESCRIBE {TABLE_UPC}")
        cols = [r.get('col_name') or r.get('column_name') or list(r.values())[0]
                for r in (cols_rows or [])]
        sample = _dbq(f"SELECT * FROM {TABLE_UPC} LIMIT 1")
        # Test the exact weekly query
        test_sql = (f"SELECT FISCAL_WEEK_NBR, NET_AMT, ITEM_QTY, AGP_RATE "
                    f"FROM {TABLE_UPC} "
                    f"WHERE COALESCE(INCOMPLETE_WEEK_FLAG,0)=0 "
                    f"LIMIT 5")
        test_rows = _dbq(test_sql)
        return jsonify({
            'columns': cols,
            'sample': sample[0] if sample else {},
            'test_weekly_rows': test_rows,
            'table': TABLE_UPC,
            'row_count': len(sample) if sample else 0
        })
    except Exception as e:
        import traceback
        return jsonify({'error': str(e), 'traceback': traceback.format_exc()})

@bp.route('/api/debug/weekly-test')
def api_debug_weekly_test():
    """Full weekly trends test — http://localhost:5000/api/debug/weekly-test"""
    try:
        from services.databricks_client import query as _dbq
        from services.data_service import TABLE_UPC
        sql = (f"SELECT FISCAL_WEEK_NBR, FISCAL_WEEK_NBR_LY, "
               f"CAST(DEPARTMENT_ID AS STRING) AS DEPARTMENT_ID, "
               f"SUM(COALESCE(NET_AMT,0)) AS NET_AMT, "
               f"SUM(COALESCE(ITEM_QTY,0)) AS ITEM_QTY, "
               f"AVG(COALESCE(AGP_RATE,0)) AS AGP_RATE "
               f"FROM {TABLE_UPC} "
               f"WHERE COALESCE(INCOMPLETE_WEEK_FLAG,0)=0 "
               f"GROUP BY FISCAL_WEEK_NBR, FISCAL_WEEK_NBR_LY, DEPARTMENT_ID "
               f"ORDER BY FISCAL_WEEK_NBR DESC LIMIT 20")
        rows = _dbq(sql)
        return jsonify({'rows': rows, 'count': len(rows) if rows else 0, 'sql': sql})
    except Exception as e:
        import traceback
        return jsonify({'error': str(e), 'traceback': traceback.format_exc()})


@bp.route('/api/genie', methods=['POST'])
def api_genie():
    """
    POST /api/genie — calls Genie (Databricks) directly.
    Body: { "question": "...", "conversation_id": null }
    Returns: { conversation_id, answer, sql, rows, row_count, error }

    Genie already returns a natural-language answer, so the OpenAI agent
    wrapper is skipped — it added ~10 s of extra latency for no gain.
    """
    try:
        data            = request.get_json(force=True, silent=True) or {}
        question        = (data.get('question') or '').strip()
        conversation_id = data.get('conversation_id')
        if not question:
            return jsonify({"error": "No question provided"}), 400

        from services.genie_service import ask as genie_ask
        result = genie_ask(question, conversation_id)

        # Rewrite the raw Genie answer in business language (fast gpt-4o-mini call)
        if result.get('answer') and not result.get('error'):
            try:
                from services.ai_service import enrich_genie_response
                enrich_started = time.perf_counter()
                result['answer'] = enrich_genie_response(
                    question, result['answer'], result.get('rows', [])
                )
                enrich_elapsed = round(time.perf_counter() - enrich_started, 3)
                result.setdefault('timings', {})['answer_enrichment_s'] = enrich_elapsed
            except Exception:
                pass  # always fall back to raw answer

        return jsonify(result)

    except Exception as e:
        return jsonify({"answer": "", "sql": "", "rows": [], "error": str(e)})

@bp.route('/api/query', methods=['POST'])
def api_query():
    """
    POST /api/query — Dynamic SQL query against Unity Catalog.

    Frontend sends JSON payload:
        {
          "division":          "DIVISION 1",       // optional
          "department":        "DEPARTMENT 9",      // optional
          "category":          "CATEGORY 8",        // optional
          "class":             "CLASS 3",           // optional
          "brand":             "BRAND X",           // optional
          "upc_nbr":           "0001234567890",     // optional
          "year":              2025,
          "week":              15,
          "comparison":        "last_year",         // "none" | "last_year"
          "aggregation_level": "week",              // "week" | "period" | "year"
          "metrics":           ["NET_AMT", "ITEM_QTY"],
          "limit":             1000
        }

    Response:
        {
          "sql":       "SELECT ...",   // generated SQL (visible in DevTools)
          "params":    {...},          // bound params (safe — no injection)
          "payload":   {...},          // validated payload echoed back
          "rows":      [...],          // result rows from Databricks
          "row_count": 42,
          "error":     null
        }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.tools import run_query
        result = run_query(payload)
        return jsonify(result)
    except Exception as e:
        return jsonify({
            'sql': '', 'params': {}, 'payload': {},
            'rows': [], 'row_count': 0, 'error': f'Unexpected error: {e}'
        }), 500


@bp.route('/api/connection-test')
def api_connection_test():
    """
    GET /api/connection-test — verify Databricks connectivity.
    Safe to call from browser or curl to diagnose config issues.
    """
    from services.databricks_client import test_connection
    result = test_connection()
    status = 200 if result['ok'] else 503
    return jsonify(result), status

@bp.route('/api/sanity-check')
def api_sanity_check():
    """
    GET /api/sanity-check?period=year_to_date — 3 data quality checks.
    Uses the period-specific fetch functions which already filter by comparison.
    """
    from services.data_service import COMPARISON_MAP
    period     = request.args.get('period', 'year_to_date')
    comparison = COMPARISON_MAP.get(period, 'previous_year_to_date')
    results    = []

    try:
        dept_rows = get_dept_rows(period=period)
        cat_rows  = get_cat_rows(period=period)

        dept_ids     = {str(r.get('DEPARTMENT_ID', '')).strip() for r in dept_rows}
        cat_dept_ids = {str(r.get('DEPARTMENT_ID', '')).strip() for r in cat_rows}

        # ── Check 1: dept → category coverage ──────────────────────
        missing = dept_ids - cat_dept_ids
        results.append({
            'check':  'dept_category_coverage',
            'status': 'fail' if missing else 'ok',
            'detail': f'Missing category data for depts: {", ".join(sorted(missing))}' if missing
                      else f'All {len(dept_ids)} departments have matching category rows'
        })

        # ── Check 2: revenue rollup (cat sum vs dept total) ─────────
        rollup_details = []
        all_ok = True
        for dept_id in sorted(dept_ids):
            dept_rev = sum(
                float(r.get('SALES_P2') or 0)
                for r in dept_rows if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id
            )
            cat_rev = sum(
                float(r.get('SALES_P2') or 0)
                for r in cat_rows if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id
            )
            diff_pct = abs(dept_rev - cat_rev) / dept_rev * 100 if dept_rev else 0
            flag = '✓' if diff_pct < 2 else '⚠'
            if diff_pct >= 2:
                all_ok = False
            rollup_details.append(
                f'Dept {dept_id}: dept={dept_rev:,.0f} cat_sum={cat_rev:,.0f} ({diff_pct:.1f}%) {flag}'
            )
        results.append({
            'check':  'revenue_rollup',
            'status': 'ok' if all_ok else 'warn',
            'detail': '; '.join(rollup_details)
        })

        # ── Check 3: null values on key metrics ─────────────────────
        import math as _math
        null_cols   = ('SALES_P2', 'AGP_PCT_P2', 'UNITS_P2')
        null_issues = []
        for col in null_cols:
            n = sum(
                1 for r in dept_rows
                if r.get(col) is None or r.get(col) == ''
                or (isinstance(r.get(col), float) and _math.isnan(r.get(col)))
            )
            if n:
                null_issues.append(f'{col}: {n} null(s)')
        results.append({
            'check':  'null_values',
            'status': 'fail' if null_issues else 'ok',
            'detail': '; '.join(null_issues) if null_issues
                      else f'No nulls in {", ".join(null_cols)}'
        })

    except Exception as e:
        results.append({'check': 'error', 'status': 'error', 'detail': str(e)})

    overall = (
        'fail' if any(r['status'] == 'fail'  for r in results) else
        'warn' if any(r['status'] == 'warn'  for r in results) else
        'ok'
    )
    return jsonify({'period': period, 'comparison': comparison, 'overall': overall, 'checks': results})


@bp.route('/api/upc-count')
def api_upc_count():
    """
    GET /api/upc-count — Shows row counts in new_upc_performance_unmasked at different filter levels.
    Helps diagnose whether the 'kpi_card_name' filter is hiding UPC items.
    """
    from services.databricks_client import execute, is_configured
    from services.data_service import TABLE_UPC_PERF
    if not is_configured():
        return jsonify({'error': 'Databricks not configured'}), 500
    try:
        results = {}
        # Total rows in table
        r = execute(f"SELECT COUNT(*) as n FROM {TABLE_UPC_PERF}", {})
        results['total_rows'] = int(r[0]['n']) if r else 0

        # Rows per kpi_card_name
        r2 = execute(f"""
            SELECT kpi_card_name, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc'
            GROUP BY kpi_card_name
            ORDER BY n DESC
        """, {})
        results['by_kpi_card_name'] = [{'name': str(x.get('kpi_card_name','')), 'count': int(x['n'])} for x in r2]

        # Rows with current production filter (type+kpi_card_name) per period
        r3 = execute(f"""
            SELECT time_period, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc' AND kpi_card_name = 'UPC_performance_data'
            GROUP BY time_period
            ORDER BY time_period
        """, {})
        results['filtered_by_period'] = [{'period': str(x.get('time_period','')), 'count': int(x['n'])} for x in r3]

        # Rows without kpi_card_name filter, per period
        r4 = execute(f"""
            SELECT time_period, COUNT(*) as n
            FROM {TABLE_UPC_PERF}
            WHERE type = 'upc'
            GROUP BY time_period
            ORDER BY time_period
        """, {})
        results['unfiltered_by_period'] = [{'period': str(x.get('time_period','')), 'count': int(x['n'])} for x in r4]

        return jsonify(results)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@bp.route('/product-trends')
def product_trends():
    import json as _json, re as _re

    period  = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'
    dept_id = request.args.get('dept', '1')
    cat_id  = request.args.get('cat', '')
    class_id = request.args.get('class', '')

    FIELD_MAP = {
        'NET_AMT':           ('SALES_P2','SALES_P1','SALES_PCT_CHG'),
        'ITEM_QTY':          ('UNITS_P2','UNITS_P1','UNITS_PCT_CHG'),
        'AGP_AMT':           ('AGP_DOLLAR_P2','AGP_DOLLAR_P1','AGP_DOLLAR_PCT_CHG'),
        'AGP_RATE':          ('AGP_PCT_P2','AGP_PCT_P1','AGP_PCT_CHG'),
        'DEADNET_COST':      ('DEADNET_COST_P2','DEADNET_COST_P1','DEADNET_COST_PCT_CHG'),
        'TOTAL_ALLOWANCES':  ('TOTAL_ALLOWANCES_P2','TOTAL_ALLOWANCES_P1',None),
        'COST_OF_GOODS_AMT': ('COST_OF_GOODS_AMT_P2','COST_OF_GOODS_AMT_P1',None),
        'TOTAL_MARKDOWN_AMT':('MARKDOWN_P2','MARKDOWN_P1','MARKDOWN_PCT_CHG'),
        'AIV':               ('AIV_P2','AIV_P1','AIV_PCT_CHG'),
    }

    def parse_display_data(raw):
        out = {}
        if raw is None:
            return out
        if isinstance(raw, (dict, list)):
            arr = raw if isinstance(raw, list) else [raw]
            try:
                entry = next((x for x in arr if isinstance(x, dict) and str(x.get('Level', '')).lower() == 'total'), arr[0] if arr and isinstance(arr[0], dict) else None)
                if entry:
                    for v in entry.get('Values', []):
                        fn = v.get('Field_Name', '')
                        if fn in FIELD_MAP:
                            p2k, p1k, chgk = FIELD_MAP[fn]
                            out[p2k] = v.get('Period2_Value')
                            out[p1k] = v.get('Period1_Value')
                            if chgk: out[chgk] = v.get('%Change')
                return out
            except Exception:
                pass
        raw_text = raw.strip() if isinstance(raw, str) else ''
        if raw_text.startswith('['):
            try:
                arr = _json.loads(raw_text)
                entry = next((x for x in arr if isinstance(x, dict) and x.get('Level', '').lower() == 'total'), arr[0] if arr else None)
                if entry:
                    for v in entry.get('Values', []):
                        fn = v.get('Field_Name', '')
                        if fn in FIELD_MAP:
                            p2k, p1k, chgk = FIELD_MAP[fn]
                            out[p2k] = v.get('Period2_Value')
                            out[p1k] = v.get('Period1_Value')
                            if chgk: out[chgk] = v.get('%Change')
            except Exception:
                pass
        elif raw_text.startswith('{'):
            try:
                d = _json.loads(raw_text)
                for fn, (p2k, p1k, _) in FIELD_MAP.items():
                    p2_key = fn + '_P2'
                    p1_key = fn + '_P1'
                    if p2_key in d: out[p2k] = d[p2_key]
                    if p1_key in d: out[p1k] = d[p1_key]
            except Exception:
                pass
        return out

    def _nid(v):
        """Normalize any numeric ID to a clean integer string: 5.0→'5', '05'→'5'."""
        try:
            return str(int(float(str(v).strip()))) if str(v).strip() else ''
        except (ValueError, TypeError):
            return str(v or '').strip()

    _AGG_NAMES = {'all classes', 'all departments', 'all items', 'total',
                  'all \u2013 all', 'all-all'}

    def _clean(s): return _re.sub(r'^\d+\s*[\u2013\u2014\-]\s*', '', str(s or '').strip())

    rows = []
    # \u2500\u2500 Source 1: upc_weekly_clean \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
    # upc_weekly_clean has no time_period column — skip it here.
    # Weekly chart data is served by /api/upc-weekly with a proper aggregated query.

    # \u2500\u2500 Source 2: new_upc_performance_unmasked (has ITEM_ROLE + Display_data) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
    # Single source of truth: new_upc_performance_unmasked filtered by dept.
    # Fetch the selected department directly so repeated category/class IDs from
    # other departments cannot leak into breadcrumb/dropdown labels.
    # Dropdowns built from the same rows as the table; every option has data.
    from services.data_service import get_upc_perf_rows
    _all_dept = []
    try:
        for row in get_upc_perf_rows(dept_id=_nid(dept_id), period=period):
            if dept_id and _nid(row.get('DEPARTMENT_ID', '')) != _nid(dept_id): continue
            prod_raw = pick_item_name(row)
            if _clean(prod_raw).lower() in _AGG_NAMES: continue
            row.update(parse_display_data(row.get('Display_data', '')))
            row['product'] = _clean(prod_raw)
            row['DEPARTMENT'] = _clean(row.get('DEPARTMENT') or row.get('DEPARTMENT_ID_NAME') or '')
            row['DEPARTMENT_ID'] = _nid(row.get('DEPARTMENT_ID', ''))
            row['CATEGORY_ID']   = _nid(row.get('CATEGORY_ID', ''))
            row['CLASS_ID']      = _nid(row.get('CLASS_ID', ''))
            _all_dept.append(row)
    except Exception:
        pass

    # Pass ALL dept items to JS — client-side filtering handles cat/class/brand/role.
    # Server-side pre-filtering caused items past the 500-row cut to vanish from
    # dropdowns that were built from the full _all_dept list.
    _cat_norm = _nid(cat_id)
    _class_norm = _nid(class_id)
    rows = _all_dept

    # Dept list for UFilter
    all_depts, seen = [], {}
    for r in get_dept_rows():
        did = _nid(r.get('DEPARTMENT_ID', ''))
        dn  = str(r.get('Department', '') or '').strip()
        if did and did not in ('', 'All Departments ID') and did not in seen:
            seen[did] = True
            all_depts.append({'id': did, 'name': dn})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Dropdowns use the same active heatmap hierarchy as the Category page.
    seen_c, all_cats_pt = {}, []
    seen_cl, all_cls_pt = {}, []
    seen_b = {}

    for row in get_cat_rows(period=period, dept_id=_nid(dept_id)):
        did_r = _nid(row.get('DEPARTMENT_ID', ''))
        cid = _nid(row.get('CATEGORY_ID', ''))
        cat = str(row.get('Category', '') or row.get('CATEGORY', '') or '').strip()
        cat_key = (did_r, cid)
        if cid and cat_key not in seen_c and cat and _nonzero(row):
            seen_c[cat_key] = True
            all_cats_pt.append({'id': cid, 'name': cat, 'dept_id': did_r})

    for row in get_class_rows(period=period, dept_id=_nid(dept_id)):
        did_r = _nid(row.get('DEPARTMENT_ID', ''))
        cid = _nid(row.get('CATEGORY_ID', ''))
        clid = _nid(row.get('CLASS_ID', ''))
        cls = str(row.get('Class', '') or row.get('CLASS', '') or '').strip()
        cl_key = (did_r, cid, clid)
        if clid and cl_key not in seen_cl and cls and _nonzero(row):
            seen_cl[cl_key] = True
            all_cls_pt.append({'id': clid, 'name': cls, 'cat_id': cid, 'dept_id': did_r})

    for row in rows:
        br = str(row.get('BRAND','') or '').strip()
        if br: seen_b[br] = True

    all_cats_pt.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 9999)
    all_cls_pt.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 9999)
    all_brands_pt = sorted(seen_b.keys())
    all_roles_pt = []

    def _pt_agg_row(row, level):
        out = dict(row)
        out['__agg_level'] = level
        out['DEPARTMENT_ID'] = _nid(out.get('DEPARTMENT_ID', ''))
        out['CATEGORY_ID'] = _nid(out.get('CATEGORY_ID', ''))
        out['CLASS_ID'] = _nid(out.get('CLASS_ID', ''))
        out['product'] = (
            _clean(out.get('CLASS') or out.get('Class') or out.get('Category') or
                   out.get('CATEGORY') or out.get('Department') or out.get('DEPARTMENT') or level)
        )
        return out

    kpi_agg_rows = []
    try:
        _dept_norm = _nid(dept_id)
        for r in get_dept_rows(period=period):
            if _nid(r.get('DEPARTMENT_ID', '')) == _dept_norm:
                kpi_agg_rows.append(_pt_agg_row(r, 'department'))
                break
        for r in get_cat_rows(period=period, dept_id=_dept_norm):
            if _nid(r.get('DEPARTMENT_ID', '')) == _dept_norm and _nonzero(r):
                kpi_agg_rows.append(_pt_agg_row(r, 'category'))
        for r in get_class_rows(period=period, dept_id=_dept_norm):
            if _nid(r.get('DEPARTMENT_ID', '')) == _dept_norm and _nonzero(r):
                kpi_agg_rows.append(_pt_agg_row(r, 'class'))
    except Exception:
        kpi_agg_rows = []

    dept_name = next((d['name'] for d in all_depts if d['id'] == _nid(dept_id)), '') if dept_id else ''
    cat_name  = next(
        (c['name'] for c in all_cats_pt
         if c['id'] == _cat_norm and (not dept_id or c.get('dept_id') == _nid(dept_id))),
        ''
    ) if _cat_norm else ''
    class_name = next(
        (c['name'] for c in all_cls_pt
         if c['id'] == _class_norm
         and (not _cat_norm or c.get('cat_id') == _cat_norm)
         and (not dept_id or c.get('dept_id') == _nid(dept_id))),
        ''
    ) if _class_norm else ''

    return render_template('pages/product-trends.html',
        rows=rows, kpi_agg_rows=kpi_agg_rows,
        period=period, period_label=PERIOD_LABELS.get(period,'YTD'),
        periods=PERIOD_LABELS, all_depts=all_depts,
        all_cats=all_cats_pt, all_classes=all_cls_pt,
        all_brands=all_brands_pt, all_roles=all_roles_pt,
        division_name='Division 1', dept_id=dept_id, dept_name=dept_name,
        cat_id=cat_id, cat_name=cat_name,
        class_id=_class_norm, class_name=class_name)

# ── VENDOR INSIGHTS ───────────────────────────────────────────────────────────
@bp.route('/vendor')
def vendor():
    import json as _json, re as _re

    period    = request.args.get('period', 'year_to_date')
    dept_id   = request.args.get('dept', '')
    cat_id    = request.args.get('cat', '')
    # Vendor table may not have year_to_date — try all periods
    _vendor_periods_to_try = [period] + [p for p in ['last_52_weeks','last_26_weeks','last_12_weeks','year_to_date'] if p != period]

    def parse_dd(raw):
        """Flat JSON: keys are already FIELD_P2 / FIELD_P1 / FIELD_PCT_CHG"""
        out = {}
        if not raw: return out
        raw = raw.strip()
        # Vendor file uses flat {KEY_P2: val} format directly
        if raw.startswith('{'):
            try:
                d = _json.loads(raw)
                # Direct mappings
                KEY_MAP = {
                    'NET_AMT_P2':               'SALES_P2',
                    'NET_AMT_P1':               'SALES_P1',
                    'NET_AMT_PCT_CHG':          'SALES_PCT_CHG',
                    'ITEM_QTY_P2':              'UNITS_P2',
                    'ITEM_QTY_P1':              'UNITS_P1',
                    'ITEM_QTY_PCT_CHG':         'UNITS_PCT_CHG',
                    'AGP_AMT_P2':               'AGP_DOLLAR_P2',
                    'AGP_AMT_P1':               'AGP_DOLLAR_P1',
                    'AGP_AMT_PCT_CHG':          'AGP_DOLLAR_PCT_CHG',
                    'AGP_PCT_P2':               '_AGP_PCT_RAW',  # ratio 0-1, multiply *100
                    'AIV_P2':                   'AIV_P2',
                    'TOTAL_ALLOWANCES_P2':      'TOTAL_ALLOWANCES_P2',
                    'TOTAL_ALLOWANCES_P1':      'TOTAL_ALLOWANCES_P1',
                    'TOTAL_ALLOWANCES_PCT_CHG': 'TOTAL_ALLOWANCES_PCT_CHG',
                    'DEADNET_COST_P2':          'DEADNET_COST_P2',
                    'DEADNET_COST_P1':          'DEADNET_COST_P1',
                    'DEADNET_COST_PCT_CHG':     'DEADNET_COST_PCT_CHG',
                    'COST_OF_GOODS_AMT_P2':     'COST_OF_GOODS_AMT_P2',
                    'TOTAL_MARKDOWN_AMT_P2':    'MARKDOWN_P2',
                    'ECOM_MIX_P2':              'ECOM_MIX_P2',
                    'VENDOR_LIST_COST_P2':      'VENDOR_LIST_COST_P2',
                    'CNT_UPC_NBR':              'UPC_COUNT',
                    'GROSS_AMT_P2':             'GROSS_AMT_P2',
                    'AVG_REGULAR_PRICE_P2':     'AVG_REGULAR_PRICE_P2',
                    'AVG_REGULAR_PRICE_PCT_CHG':'AVG_REGULAR_PRICE_PCT_CHG',
                }
                for src, dst in KEY_MAP.items():
                    if src in d and d[src] is not None:
                        try: out[dst] = float(d[src])
                        except: out[dst] = d[src]
                # AGP_PCT is a 0-1 ratio, convert to percentage
                if '_AGP_PCT_RAW' in out:
                    out['AGP_PCT_P2'] = round(out.pop('_AGP_PCT_RAW') * 100, 4)
            except Exception:
                pass
        return out

    rows = []
    cats_seen = {}  # for category filter dropdown
    try:
        from services.data_service import get_vendor_rows
        import pandas as _pd
        _df_vendor = _pd.DataFrame(get_vendor_rows(
            dept_id=dept_id, cat_id=cat_id, period=period))
        # Fallback: if no rows for requested period, try others
        if len(_df_vendor) == 0:
            for _fp in _vendor_periods_to_try[1:]:
                _df_vendor = _pd.DataFrame(get_vendor_rows(
                    dept_id=dept_id, cat_id=cat_id, period=_fp))
                if len(_df_vendor) > 0:
                    period = _fp
                    break
        for row in _df_vendor.to_dict(orient='records'):
            row_period = (row.get('time_period') or '').strip().lower()
            if row_period and row_period != period:
                continue
            row_dept = str(row.get('DEPARTMENT_ID','') or '').strip()
            row_cat  = str(row.get('CATEGORY_ID','') or '').strip()
            if dept_id and row_dept != dept_id: continue
            if cat_id  and row_cat  != cat_id:  continue
            # data_service._flatten_display_data already consumed Display_data.
            # Map the already-flattened Display_data keys to dashboard column names.
            KEY_MAP_FLAT = {
                'NET_AMT_P2':               'SALES_P2',
                'NET_AMT_P1':               'SALES_P1',
                'NET_AMT_PCT_CHG':          'SALES_PCT_CHG',
                'ITEM_QTY_P2':              'UNITS_P2',
                'ITEM_QTY_P1':              'UNITS_P1',
                'ITEM_QTY_PCT_CHG':         'UNITS_PCT_CHG',
                'AGP_AMT_P2':               'AGP_DOLLAR_P2',
                'AGP_AMT_P1':               'AGP_DOLLAR_P1',
                'AGP_AMT_PCT_CHG':          'AGP_DOLLAR_PCT_CHG',
                'TOTAL_ALLOWANCES_P2':      'TOTAL_ALLOWANCES_P2',
                'TOTAL_ALLOWANCES_P1':      'TOTAL_ALLOWANCES_P1',
                'TOTAL_ALLOWANCES_PCT_CHG': 'TOTAL_ALLOWANCES_PCT_CHG',
                'DEADNET_COST_P2':          'DEADNET_COST_P2',
                'DEADNET_COST_P1':          'DEADNET_COST_P1',
                'DEADNET_COST_PCT_CHG':     'DEADNET_COST_PCT_CHG',
                'CNT_UPC_NBR':              'UPC_COUNT',
                'GROSS_AMT_P2':             'GROSS_AMT_P2',
            }
            for src, dst in KEY_MAP_FLAT.items():
                if src in row and row[src] is not None and dst not in row:
                    row[dst] = row[src]
            # Also try re-parsing Display_data if it still exists (not yet flattened)
            dd = parse_dd(row.get('Display_data') or row.get('display_data') or '')
            if dd:
                row.update(dd)
            # AGP_PCT: if it came as 0-1 fraction, convert
            if 'AGP_PCT_P2' in row:
                try:
                    v = float(row['AGP_PCT_P2'])
                    if v != 0 and abs(v) <= 1.5:
                        row['AGP_PCT_P2'] = round(v * 100, 4)
                except (TypeError, ValueError):
                    pass
            row['vendor_name'] = str(row.get('VENDOR_NM') or row.get('VENDOR_NAME') or
                                    row.get('VENDOR') or '').strip()
            row['DEPARTMENT'] = _re.sub(r'^\d+\s*[\u2013\u2014\-]\s*', '',
                                       str(row.get('DEPARTMENT','') or '')).strip()
            row['CATEGORY']   = _re.sub(r'^\d+\s*[\u2013\u2014\-]\s*', '',
                                       str(row.get('CATEGORY','') or '')).strip()
            if row_cat and row_cat not in cats_seen:
                cats_seen[row_cat] = row['CATEGORY']
            rows.append(row)
            if len(rows) >= 500: break
    except Exception:
        pass

    # Build category list sorted numerically
    all_cats = [{'id':k,'name':v} for k,v in cats_seen.items()]
    all_cats.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Attention scoring
    def attention_score(r):
        score = 0
        chg = float(r.get('SALES_PCT_CHG') or 0) if r.get('SALES_PCT_CHG') not in (None,'') else 0
        agp = float(r.get('AGP_PCT_P2') or 0) if r.get('AGP_PCT_P2') not in (None,'') else 0
        if chg < -10: score += 3
        elif chg < 0: score += 1
        if agp > 0 and agp < 20: score += 2
        elif agp > 0 and agp < 30: score += 1
        return score

    for r in rows:
        sc = attention_score(r)
        r['attention_score'] = sc
        r['status'] = 'Monitor' if sc >= 3 else 'Attention Required' if sc >= 1 else 'On Track'

    rows.sort(key=lambda r: r['attention_score'], reverse=True)

    monitor  = sum(1 for r in rows if r['status']=='Monitor')
    attn     = sum(1 for r in rows if r['status']=='Attention Required')
    on_track = sum(1 for r in rows if r['status']=='On Track')

    dept_rows_all = get_dept_rows()
    all_depts, seen = [], {}
    for r in dept_rows_all:
        did = str(r.get('DEPARTMENT_ID','') or '').strip()
        dn  = str(r.get('Department','') or '').strip()
        if did and did not in ('','All Departments ID') and did not in seen:
            seen[did] = True
            all_depts.append({'id':did,'name':dn})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    return render_template('pages/vendor.html',
        rows=rows, period=period, period_label=PERIOD_LABELS.get(period,'YTD'),
        periods=PERIOD_LABELS, all_depts=all_depts, all_cats=all_cats,
        division_name='Division 1', dept_id=dept_id, cat_id=cat_id,
        monitor=monitor, attn=attn, on_track=on_track,
        total_vendors=len(rows))

# ── VENDOR DETAIL API ─────────────────────────────────────────────────────────
# Powers the Vendor Detail Panel on /vendor (financial metrics, NCRC list,
# diagnostics, expandable Chart.js panels).
# Adapted from older codebase to use Databricks via data_service.get_vendor_rows
# instead of the legacy CSV loader.
@bp.route('/api/vendor/detail')
def vendor_detail():
    import json as _json, re as _re

    vendor_name = request.args.get('vendor', '').strip()
    period      = request.args.get('period', 'year_to_date')
    if not vendor_name:
        return jsonify({'error': 'vendor param required'}), 400

    # ── Helpers ──────────────────────────────────────────────────────────────
    # The vendor table rows already have Display_data flattened by data_service.
    # We just need to map the raw column names to the internal SALES_*/UNITS_*
    # naming convention the front-end expects.
    def _f(d, k):
        v = d.get(k)
        if v is None or v == '':
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    def _pct(d, k):
        v = _f(d, k)
        if v is None:
            return None
        # AGP fractions arrive as 0-1 — multiply to %
        return round(v * 100, 4) if 0 < abs(v) < 1.5 else round(v, 4)

    def _parse_row(row):
        """Map raw vendor-row keys to internal naming used by the UI."""
        # If Display_data is still a JSON string (not yet flattened), parse it
        dd_raw = row.get('Display_data') or row.get('display_data')
        if isinstance(dd_raw, str) and dd_raw.strip().startswith('{'):
            try:
                d = _json.loads(dd_raw)
                for k, v in d.items():
                    if k not in row or row.get(k) is None:
                        row[k] = v
            except Exception:
                pass
        return {
            'UPC_COUNT':             _f(row, 'CNT_UPC_NBR'),
            # Sales
            'SALES_P2':              _f(row, 'NET_AMT_P2'),
            'SALES_P1':              _f(row, 'NET_AMT_P1'),
            'SALES_PCT_CHG':         _f(row, 'NET_AMT_PCT_CHG'),
            # Units
            'UNITS_P2':              _f(row, 'ITEM_QTY_P2'),
            'UNITS_P1':              _f(row, 'ITEM_QTY_P1'),
            'UNITS_PCT_CHG':         _f(row, 'ITEM_QTY_PCT_CHG'),
            # AIV
            'AIV_P2':                _f(row, 'AIV_P2'),
            'AIV_P1':                _f(row, 'AIV_P1'),
            'AIV_PCT_CHG':           _f(row, 'AIV_PCT_CHG'),
            # AGP %
            'AGP_PCT_P2':            _pct(row, 'AGP_PCT_P2'),
            'AGP_PCT_P1':            _pct(row, 'AGP_PCT_P1'),
            'AGP_PCT_CHG':           _f(row, 'AGP_PCT_CHG'),
            # AGP $
            'AGP_AMT_P2':            _f(row, 'AGP_AMT_P2'),
            'AGP_AMT_P1':            _f(row, 'AGP_AMT_P1'),
            'AGP_AMT_PCT_CHG':       _f(row, 'AGP_AMT_PCT_CHG'),
            # COGS
            'COGS_P2':               _f(row, 'COST_OF_GOODS_AMT_P2'),
            'COGS_P1':               _f(row, 'COST_OF_GOODS_AMT_P1'),
            'COGS_PCT_CHG':          _f(row, 'COST_OF_GOODS_AMT_PCT_CHG'),
            # Allowances
            'ALLOW_P2':              _f(row, 'TOTAL_ALLOWANCES_P2'),
            'ALLOW_P1':              _f(row, 'TOTAL_ALLOWANCES_P1'),
            'ALLOW_PCT_CHG':         _f(row, 'TOTAL_ALLOWANCES_PCT_CHG'),
            # Deadnet
            'DEADNET_P2':            _f(row, 'DEADNET_COST_P2'),
            'DEADNET_P1':            _f(row, 'DEADNET_COST_P1'),
            'DEADNET_PCT_CHG':       _f(row, 'DEADNET_COST_PCT_CHG'),
            # Markdown
            'MARKDOWN_P2':           _f(row, 'TOTAL_MARKDOWN_AMT_P2'),
            'MARKDOWN_P1':           _f(row, 'TOTAL_MARKDOWN_AMT_P1'),
            'MARKDOWN_PCT_CHG':      _f(row, 'TOTAL_MARKDOWN_AMT_PCT_CHG'),
            # BOG %
            'BOG_PCT_P2':            _f(row, 'BOG_PCT_P2'),
            'BOG_PCT_P1':            _f(row, 'BOG_PCT_P1'),
            'BOG_PCT_CHG':           _f(row, 'BOG_PCT_CHG'),
            # BOG $
            'BOG_P2':                _f(row, 'BOG_P2'),
            'BOG_P1':                _f(row, 'BOG_P1'),
            # Gross
            'GROSS_P2':              _f(row, 'GROSS_AMT_P2'),
            'GROSS_P1':              _f(row, 'GROSS_AMT_P1'),
            # Ecom
            'ECOM_MIX_P2':           _f(row, 'ECOM_MIX_P2'),
            # Vendor cost
            'VENDOR_LIST_COST_P2':   _f(row, 'VENDOR_LIST_COST_P2'),
            'VENDOR_LIST_COST_P1':   _f(row, 'VENDOR_LIST_COST_P1'),
            # Cost inflation proxy
            'COST_TY_P2':            _f(row, 'COST_TY_P2'),
            'COST_TY_P1':            _f(row, 'COST_TY_P1'),
            'COST_TY_PCT_CHG':       _f(row, 'COST_TY_PCT_CHG'),
        }

    def _diagnose(r):
        """Return list of diagnostic tags: cost_inflation | underfunded | overfunded | declining_support"""
        tags = []
        sales_p2   = r.get('SALES_P2') or 0
        cogs_chg   = r.get('COGS_PCT_CHG') or 0
        cost_chg   = r.get('COST_TY_PCT_CHG') or 0
        allow_p2   = r.get('ALLOW_P2') or 0
        allow_p1   = r.get('ALLOW_P1') or 0
        allow_chg  = r.get('ALLOW_PCT_CHG') or 0
        deadnet_p2 = r.get('DEADNET_P2') or 0
        bog_pct_p2 = r.get('BOG_PCT_P2') or 0
        bog_chg    = r.get('BOG_PCT_CHG') or 0

        # Cost Inflation: COGS > 5% OR (cost up AND funding pulled back)
        if cogs_chg > 5 or (cost_chg > 5 and allow_chg < 0):
            tags.append('cost_inflation')

        # Underfunded: allowance spend rate < 25% of sales
        if sales_p2 > 0:
            allow_rate = (allow_p2 / sales_p2) * 100
            if allow_rate < 25:
                tags.append('underfunded')

        # Overfunded: allow > 1.2x deadnet OR bog% > 60
        if (deadnet_p2 > 0 and allow_p2 > 0 and allow_p2 / deadnet_p2 > 1.2) or bog_pct_p2 > 60:
            tags.append('overfunded')

        # Declining Support: allowance fell > 10% YoY or BOG % down > 5pp
        if allow_chg < -10 or bog_chg < -5:
            tags.append('declining_support')

        return tags

    # ── Load vendor rows from Databricks and filter to this vendor ───────────
    ncrc_rows = []
    try:
        from services.data_service import get_vendor_rows
        all_rows = get_vendor_rows(period=period)
        # Period fallback (vendor table may not have year_to_date)
        if not all_rows:
            for fp in ['last_52_weeks', 'last_26_weeks', 'last_12_weeks', 'year_to_date']:
                if fp == period:
                    continue
                all_rows = get_vendor_rows(period=fp)
                if all_rows:
                    period = fp
                    break

        for row in all_rows:
            row_period = (row.get('time_period') or '').strip().lower()
            if row_period and row_period != period:
                continue
            vname = str(row.get('VENDOR_NM') or row.get('VENDOR_NAME')
                        or row.get('VENDOR') or '').strip()
            if vname != vendor_name:
                continue

            m = _parse_row(row)
            cat_raw   = str(row.get('CATEGORY', '') or '').strip()
            cat_clean = _re.sub(r'^\d+\s*[\u2013\u2014\-]\s*', '', cat_raw)
            dept_raw   = str(row.get('DEPARTMENT', '') or '').strip()
            dept_clean = _re.sub(r'^\d+\s*[\u2013\u2014\-]\s*', '', dept_raw)
            ncrc = {
                'ncrc_id':   str(row.get('CATEGORY_ID', '') or '').strip(),
                'ncrc_name': cat_clean,
                'dept':      dept_clean,
                **m,
            }
            ncrc['diagnostics'] = _diagnose(ncrc)
            # MD Funding Coverage = (allowances / |markdown|) * 100
            if ncrc.get('MARKDOWN_P2') and ncrc['MARKDOWN_P2'] != 0 and ncrc.get('ALLOW_P2'):
                ncrc['MD_COVERAGE_P2'] = round((ncrc['ALLOW_P2'] / abs(ncrc['MARKDOWN_P2'])) * 100, 2)
            else:
                ncrc['MD_COVERAGE_P2'] = None
            # Sales Mix % proxy
            if ncrc.get('GROSS_P2') and ncrc['GROSS_P2'] > 0 and ncrc.get('SALES_P2'):
                ncrc['SALES_MIX_P2'] = round((ncrc['SALES_P2'] / ncrc['GROSS_P2']) * 100, 2)
            else:
                ncrc['SALES_MIX_P2'] = None
            ncrc_rows.append(ncrc)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

    if not ncrc_rows:
        return jsonify({'error': 'Vendor not found'}), 404

    # ── Aggregate to vendor-level metrics ────────────────────────────────────
    def _sum(field):
        vals = [r[field] for r in ncrc_rows if r.get(field) is not None]
        return sum(vals) if vals else None

    def _wavg(pct_field, weight_field):
        num, den = 0.0, 0.0
        for r in ncrc_rows:
            p = r.get(pct_field); w = r.get(weight_field)
            if p is not None and w is not None and w > 0:
                num += p * w; den += w
        return round(num / den, 4) if den > 0 else None

    def _pct_chg(p2_field, p1_field):
        p2 = _sum(p2_field); p1 = _sum(p1_field)
        if p2 is not None and p1 is not None and p1 != 0:
            return round((p2 - p1) / abs(p1) * 100, 2)
        return None

    sales_p2 = _sum('SALES_P2'); sales_p1 = _sum('SALES_P1')
    vendor_metrics = {
        'UPC_COUNT':       _sum('UPC_COUNT'),
        'SALES_P2':        sales_p2,
        'SALES_P1':        sales_p1,
        'SALES_PCT_CHG':   _pct_chg('SALES_P2', 'SALES_P1'),
        'UNITS_P2':        _sum('UNITS_P2'),
        'UNITS_P1':        _sum('UNITS_P1'),
        'UNITS_PCT_CHG':   _pct_chg('UNITS_P2', 'UNITS_P1'),
        'AIV_P2':          _wavg('AIV_P2', 'SALES_P2'),
        'AIV_P1':          _wavg('AIV_P1', 'SALES_P1'),
        'AGP_PCT_P2':      _wavg('AGP_PCT_P2', 'SALES_P2'),
        'AGP_PCT_P1':      _wavg('AGP_PCT_P1', 'SALES_P1'),
        'AGP_AMT_P2':      _sum('AGP_AMT_P2'),
        'AGP_AMT_P1':      _sum('AGP_AMT_P1'),
        'AGP_AMT_PCT_CHG': _pct_chg('AGP_AMT_P2', 'AGP_AMT_P1'),
        'COGS_P2':         _sum('COGS_P2'),
        'COGS_P1':         _sum('COGS_P1'),
        'COGS_PCT_CHG':    _pct_chg('COGS_P2', 'COGS_P1'),
        'ALLOW_P2':        _sum('ALLOW_P2'),
        'ALLOW_P1':        _sum('ALLOW_P1'),
        'ALLOW_PCT_CHG':   _pct_chg('ALLOW_P2', 'ALLOW_P1'),
        'DEADNET_P2':      _sum('DEADNET_P2'),
        'DEADNET_P1':      _sum('DEADNET_P1'),
        'DEADNET_PCT_CHG': _pct_chg('DEADNET_P2', 'DEADNET_P1'),
        'MARKDOWN_P2':     _sum('MARKDOWN_P2'),
        'MARKDOWN_P1':     _sum('MARKDOWN_P1'),
        'BOG_PCT_P2':      _wavg('BOG_PCT_P2', 'SALES_P2'),
        'BOG_PCT_P1':      _wavg('BOG_PCT_P1', 'SALES_P1'),
        'BOG_P2':          _sum('BOG_P2'),
    }
    # Markdown % of sales
    if vendor_metrics['SALES_P2'] and vendor_metrics['SALES_P2'] > 0 and vendor_metrics['MARKDOWN_P2'] is not None:
        vendor_metrics['MARKDOWN_PCT_P2'] = round(abs(vendor_metrics['MARKDOWN_P2']) / vendor_metrics['SALES_P2'] * 100, 2)
        vendor_metrics['MARKDOWN_PCT_P1'] = (round(abs(vendor_metrics['MARKDOWN_P1']) / vendor_metrics['SALES_P1'] * 100, 2)
            if vendor_metrics.get('SALES_P1') and vendor_metrics['SALES_P1'] > 0 and vendor_metrics.get('MARKDOWN_P1') else None)
    # AIV chg
    if vendor_metrics['AIV_P2'] and vendor_metrics['AIV_P1'] and vendor_metrics['AIV_P1'] != 0:
        vendor_metrics['AIV_PCT_CHG'] = round((vendor_metrics['AIV_P2'] - vendor_metrics['AIV_P1']) / abs(vendor_metrics['AIV_P1']) * 100, 2)
    # AGP % chg (pp)
    if vendor_metrics['AGP_PCT_P2'] is not None and vendor_metrics['AGP_PCT_P1'] is not None:
        vendor_metrics['AGP_PCT_CHG'] = round(vendor_metrics['AGP_PCT_P2'] - vendor_metrics['AGP_PCT_P1'], 4)
    # BOG % chg (pp)
    if vendor_metrics['BOG_PCT_P2'] is not None and vendor_metrics['BOG_PCT_P1'] is not None:
        vendor_metrics['BOG_PCT_CHG'] = round(vendor_metrics['BOG_PCT_P2'] - vendor_metrics['BOG_PCT_P1'], 2)
    # MD Coverage vendor-level
    if vendor_metrics.get('MARKDOWN_P2') and vendor_metrics['MARKDOWN_P2'] != 0 and vendor_metrics.get('ALLOW_P2'):
        vendor_metrics['MD_COVERAGE_P2'] = round((vendor_metrics['ALLOW_P2'] / abs(vendor_metrics['MARKDOWN_P2'])) * 100, 2)
        vendor_metrics['MD_COVERAGE_P1'] = (round((vendor_metrics['ALLOW_P1'] / abs(vendor_metrics['MARKDOWN_P1'])) * 100, 2)
            if vendor_metrics.get('ALLOW_P1') and vendor_metrics.get('MARKDOWN_P1') and vendor_metrics['MARKDOWN_P1'] != 0 else None)

    # ── Diagnostic counts ────────────────────────────────────────────────────
    diag_counts = {'cost_inflation': 0, 'underfunded': 0, 'overfunded': 0, 'declining_support': 0}
    impacted_ncrc_ids = set()
    for r in ncrc_rows:
        for tag in r['diagnostics']:
            diag_counts[tag] += 1
            impacted_ncrc_ids.add(r['ncrc_id'])

    all_cats      = list({r['ncrc_id'] for r in ncrc_rows})
    impacted_cats = list({r['ncrc_id'] for r in ncrc_rows if r['diagnostics']})

    total_flags = sum(diag_counts.values())
    v_status = 'Needs Review' if total_flags >= 3 else 'Monitor' if total_flags >= 1 else 'On Track'

    return jsonify({
        'vendor_name':   vendor_name,
        'status':        v_status,
        'ncrc_total':    len(ncrc_rows),
        'ncrc_impacted': len(impacted_ncrc_ids),
        'cat_total':     len(all_cats),
        'cat_impacted':  len(impacted_cats),
        'metrics':       vendor_metrics,
        'ncrc_counts':   diag_counts,
        'ncrc_rows':     ncrc_rows,
    })


# ── VENDOR KEY TAKEAWAY API ───────────────────────────────────────────────────
# Asks the LLM to write a 3-sentence buyer takeaway given vendor metrics +
# diagnostic counts. Front-end calls this with rolled-up JSON in query params.
@bp.route('/api/vendor/takeaway')
def vendor_takeaway():
    vendor_name  = request.args.get('vendor', '').strip()
    period       = request.args.get('period', 'year_to_date')
    metrics_json = request.args.get('metrics', '{}')
    counts_json  = request.args.get('counts', '{}')
    if not vendor_name:
        return jsonify({'error': 'vendor param required'}), 400
    try:
        import json as _j
        m = _j.loads(metrics_json)
        c = _j.loads(counts_json)
    except Exception:
        m, c = {}, {}

    def _fv(v, fmt='$'):
        if v is None: return 'N/A'
        try: v = float(v)
        except (TypeError, ValueError): return 'N/A'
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
        f"Sales CY={_fv(m.get('SALES_P2'))} ({_fv(m.get('SALES_PCT_CHG'),'%')} YoY), "
        f"Units={_fv(m.get('UNITS_P2'),'n')} ({_fv(m.get('UNITS_PCT_CHG'),'%')}), "
        f"AGP%={_fv(m.get('AGP_PCT_P2'),'%')}, COGS={_fv(m.get('COGS_P2'))}, "
        f"Allowances={_fv(m.get('ALLOW_P2'))} ({_fv(m.get('ALLOW_PCT_CHG'),'%')}), "
        f"Deadnet={_fv(m.get('DEADNET_P2'))}, Markdown={_fv(m.get('MARKDOWN_P2'))}, "
        f"BOG%={_fv(m.get('BOG_PCT_P2'),'%')}, MD Coverage={_fv(m.get('MD_COVERAGE_P2'),'%')}.\n"
        f"NCRC flags: Cost Inflation={c.get('cost_inflation',0)}, "
        f"Underfunded={c.get('underfunded',0)}, Overfunded={c.get('overfunded',0)}, "
        f"Declining Support={c.get('declining_support',0)}.\n"
        "Write a 3-sentence Key Takeaway for a buyer reviewing this vendor. "
        "Lead with the most critical issue, cite exact numbers, end with one action recommendation."
    )
    reply = ai_chat(prompt, page_context=f'Vendor Insights page — vendor: {vendor_name}')
    return jsonify({'takeaway': reply})
# ── VENDOR NCRC WEEKLY TREND API (DATABRICKS VERSION) ─────────────────────────
@bp.route('/api/vendor/ncrc-trend')
def vendor_ncrc_trend():
    import json as _json

    vendor_name = request.args.get('vendor', '').strip()
    category_id = request.args.get('category_id', '').strip()
    if not vendor_name or not category_id:
        return jsonify({'error': 'vendor and category_id params required'}), 400

    try:
        from services.databricks_client import execute
        import pandas as pd
        
        # Fetch directly from the new Unity Catalog table
        # Note: If your table name is different, update the FROM clause below
        sql = """
            SELECT * 
            FROM box_ai_databrick_merch.default.vendor_ncrc_weekly_trend
            WHERE TRIM(CAST(VENDOR_NM AS STRING)) = :vendor 
              AND TRIM(CAST(CATEGORY_ID AS STRING)) = :cat
        """
        rows = execute(sql, {"vendor": vendor_name, "cat": str(category_id)})
        
        # Load directly into pandas so the existing charting logic still works
        sub = pd.DataFrame(rows)

        if sub.empty:
            return jsonify({'cy': [], 'ly': [], 'lly': [], 'labels': [],
                            'cy_year': None, 'ly_year': None, 'lly_year': None})

        # CY = most recent fiscal year; LY = one year prior; LLY = two years prior
        cy_int   = int(sub['FISCAL_YEAR_NBR'].astype(int).max())
        cy_year  = str(cy_int)
        ly_year  = str(cy_int - 1)
        lly_year = str(cy_int - 2)

        cy_rows  = sub[sub['FISCAL_YEAR_NBR'].astype(str) == cy_year]
        ly_rows  = sub[sub['FISCAL_YEAR_NBR'].astype(str) == ly_year]
        lly_rows = sub[sub['FISCAL_YEAR_NBR'].astype(str) == lly_year]

        METRICS = [
            'NET_AMT', 'ITEM_QTY', 'AGP_AMT', 'AGP_RATE',
            'COST_OF_GOODS_AMT', 'TOTAL_ALLOWANCES', 'DEAD_NET_COST',
            'TOTAL_MARKDOWN_AMT', 'BOG_PERC', 'AIV',
        ]

        def _aggregate_weeks(df_rows):
            """Sum all NCRC rows within a week."""
            weekly = {}
            present_weeks = set()
            for _, row in df_rows.iterrows():
                wk = int(row['FISCAL_WEEK_NBR'])
                present_weeks.add(wk)
                try:
                    ts = _json.loads(row.get('timeseries_json') or '{}')
                except Exception:
                    ts = {}
                if wk not in weekly:
                    weekly[wk] = {m: 0.0 for m in METRICS}
                    weekly[wk]['_count'] = 0
                weekly[wk]['_count'] += 1
                for m in METRICS:
                    v = ts.get(m)
                    try:
                        weekly[wk][m] += float(v) if v not in (None, '', 'None') else 0.0
                    except (ValueError, TypeError):
                        pass
            # Average rate/% fields instead of summing
            rate_fields = {'AGP_RATE', 'BOG_PERC'}
            for wk, vals in weekly.items():
                cnt = max(vals['_count'], 1)
                for m in rate_fields:
                    if m in vals:
                        vals[m] = vals[m] / cnt
            return weekly, present_weeks

        cy_weekly,  cy_present  = _aggregate_weeks(cy_rows)
        ly_weekly,  ly_present  = _aggregate_weeks(ly_rows)
        lly_weekly, lly_present = _aggregate_weeks(lly_rows)

        # Build aligned W01–W52 series across all three years
        all_weeks = sorted(
            set(list(cy_weekly.keys()) + list(ly_weekly.keys()) + list(lly_weekly.keys()))
        )
        all_weeks = [w for w in all_weeks if 1 <= w <= 52]

        labels = [f'W{str(w).zfill(2)}' for w in all_weeks]

        def _build_series(weekly, present_weeks):
            """Weeks present in data → their value. Absent weeks → None (gap)."""
            result = {}
            for m in METRICS:
                result[m] = [
                    round(weekly[w][m], 4) if w in present_weeks else None
                    for w in all_weeks
                ]
            return result

        return jsonify({
            'cy_year':   cy_year,
            'ly_year':   ly_year,
            'lly_year':  lly_year,
            'labels':    labels,
            'cy':        _build_series(cy_weekly,  cy_present),
            'ly':        _build_series(ly_weekly,  ly_present),
            'lly':       _build_series(lly_weekly, lly_present),
            'metrics':   METRICS,
        })

    except Exception as e:
        return jsonify({'error': str(e)}), 500

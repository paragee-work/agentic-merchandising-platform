"""
Page-rendering routes (HTML responses).
All JSON API routes live in the api_* sub-modules.
"""
import math
import json
import re

from flask import request, render_template

from . import bp
from services.data_service import (
    get_dept_rows, get_cat_rows, get_class_rows,
    get_upc_perf_rows, get_vendor_rows, get_vendor_perf_rows,
)
from utils.helpers import PERIODS, PERIOD_LABELS, COMPARISON_LABELS, best_period, build_dept_list
from utils.display_data import parse_display_data, nid, clean_name, FIELD_MAP, pick_item_name


def _nonzero(r):
    """Return True unless both SALES_P2 and UNITS_P2 are explicitly zero.
    Rows where neither field exists are kept (can't tell → safe to show)."""
    s2 = r.get('SALES_P2')
    u2 = r.get('UNITS_P2')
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


# ── DIVISION ──────────────────────────────────────────────────────────────────
@bp.route('/')
@bp.route('/division')
def division():
    period = request.args.get('period', 'year_to_date')
    if period not in PERIODS:
        period = 'year_to_date'
    comparison = request.args.get('comparison', '')
    rows = [r for r in get_dept_rows(period=period) if _nonzero(r)]
    division_name = (rows[0].get('Division') or 'Division 1') if rows else 'Division 1'
    all_depts = build_dept_list(rows)
    return render_template('pages/division.html',
        rows=rows, period=period, period_label=PERIOD_LABELS.get(period, 'YTD'),
        division_name=division_name, periods=PERIOD_LABELS, all_depts=all_depts,
        comparison=comparison)


# ── DEPARTMENT ────────────────────────────────────────────────────────────────
@bp.route('/department')
def department():
    dept_id = request.args.get('id', '1')
    period  = request.args.get('period', 'year_to_date')

    dept_rows = get_dept_rows(period=period)
    dept_row = next(
        (r for r in dept_rows if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id), None
    )
    if not dept_row:
        dept_rows_ytd = get_dept_rows(period='year_to_date')
        dept_row = next(
            (r for r in dept_rows_ytd if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id), None
        )

    # Targeted query: fetch only this department's categories (avoids full-table scan)
    cat_rows_period = get_cat_rows(period=period, dept_id=dept_id)
    cat_rows = [r for r in cat_rows_period if _nonzero(r)]
    actual_period = period
    if not cat_rows:
        cat_rows_ytd = get_cat_rows(period='year_to_date', dept_id=dept_id)
        cat_rows = [r for r in cat_rows_ytd if _nonzero(r)]
        actual_period = 'year_to_date'

    # Deduplicate by CATEGORY_ID
    seen, deduped = set(), []
    for r in cat_rows:
        k = str(r.get('CATEGORY_ID', '')).strip()
        if k and k not in seen:
            seen.add(k)
            deduped.append(r)
    cat_rows = deduped

    _SKIP_CAT = {'', 'all categories id', 'all categories', 'all'}
    cat_rows = [
        {k: (None if isinstance(v, float) and math.isnan(v) else v) for k, v in r.items()}
        for r in cat_rows
        if str(r.get('CATEGORY_ID', '') or '').strip().lower() not in _SKIP_CAT
        and str(r.get('Category', '') or '').strip().lower() not in _SKIP_CAT
    ]

    dept_name     = dept_row.get('Department', f'Department {dept_id}') if dept_row else f'Department {dept_id}'
    division_name = dept_row.get('Division', 'Division 1') if dept_row else 'Division 1'

    all_dept_rows = get_dept_rows(period='year_to_date') if period != 'year_to_date' else dept_rows
    all_depts = build_dept_list(all_dept_rows)

    top_cat_id = cat_rows[0].get('CATEGORY_ID', '') if cat_rows else ''
    # The department template does not render these class rows; class data is
    # loaded by the dedicated category/product views. Avoid blocking the
    # department HTML response on an unnecessary Databricks query.
    top_cat_classes = []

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


# ── CATEGORY OVERVIEW ─────────────────────────────────────────────────────────
# Like Department→Category, this page is Category→Class.
# Always shows CLASS data. Category is the context (auto-selected if not provided).
@bp.route('/category-overview')
def category_overview():
    period      = request.args.get('period', 'year_to_date')
    dept_filter = request.args.get('dept', '')
    cat_filter  = request.args.get('cat', '')

    _SKIP_CAT = {'', 'all categories id', 'all categories', 'all'}

    all_cat_rows = [
        {k: (None if isinstance(v, float) and math.isnan(v) else v) for k, v in r.items()}
        for r in get_cat_rows(period=period)
        if str(r.get('CATEGORY_ID', '') or '').strip().lower() not in _SKIP_CAT
        and str(r.get('Category', '') or '').strip().lower() not in _SKIP_CAT
        and _nonzero(r)
    ]

    all_depts_raw = build_dept_list(all_cat_rows)

    # ── Load ALL class rows once — used for both the valid-pair map and the page data ──
    _SKIP_CLS = {'', 'all classes id', 'all classes', 'all'}
    _all_class_rows = get_class_rows(period=period)

    # Build set of (dept_id, cat_id) pairs that actually have class data
    valid_pairs = set()
    for r in _all_class_rows:
        did = str(r.get('DEPARTMENT_ID', '')).strip()
        cid = str(r.get('CATEGORY_ID', '')).strip()
        cls = str(r.get('CLASS_ID', '') or '').strip().lower()
        if did and cid and cls not in _SKIP_CLS:
            valid_pairs.add((did, cid))

    # Only keep departments that have ≥1 category with class data
    valid_depts = {did for (did, _) in valid_pairs}
    all_depts   = [d for d in all_depts_raw if str(d['id']) in valid_depts]

    # Auto-select first dept if none provided
    if not dept_filter and all_depts:
        dept_filter = str(all_depts[0]['id'])

    # Build dept → categories mapping — ONLY pairs that have class data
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

    # Category rows for selected dept
    dept_rows = [r for r in all_cat_rows
                 if str(r.get('DEPARTMENT_ID', '')).strip() == dept_filter] if dept_filter else all_cat_rows

    # All categories for selected dept — only those with class data
    all_cats, seen_c = [], {}
    for r in dept_rows:
        cid = str(r.get('CATEGORY_ID', '')).strip()
        cnm = str(r.get('Category', '')).strip()
        if cid and cid not in seen_c:
            seen_c[cid] = True
            all_cats.append({'id': cid, 'name': cnm, 'dept_id': dept_filter})
    all_cats.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    # Auto-select first category (guaranteed to have class data)
    if not cat_filter and all_cats:
        cat_filter = all_cats[0]['id']

    # display_rows = single selected category row → used for KPI tile metrics
    display_rows = [r for r in dept_rows
                    if str(r.get('CATEGORY_ID', '')).strip() == cat_filter] if cat_filter else dept_rows

    # Filter the already-loaded class result instead of issuing a second
    # Databricks query for the selected department/category pair.
    class_rows = []
    if dept_filter and cat_filter:
        seen_cls, deduped_cls = set(), []
        for r in _all_class_rows:
            if str(r.get('DEPARTMENT_ID', '')).strip() != str(dept_filter):
                continue
            if str(r.get('CATEGORY_ID', '')).strip() != str(cat_filter):
                continue
            if str(r.get('CLASS_ID', '') or '').strip().lower() in _SKIP_CLS:
                continue
            if not _nonzero(r):
                continue

            k = str(r.get('CLASS_ID', '')).strip()
            if k and k not in seen_cls:
                seen_cls.add(k)
                deduped_cls.append(
                    {kk: (None if isinstance(vv, float) and math.isnan(vv) else vv)
                     for kk, vv in r.items()}
                )

        class_rows = deduped_cls

    division_name = all_cat_rows[0].get('Division', 'Division 1') if all_cat_rows else 'Division 1'
    max_week      = all_cat_rows[0].get('max_week_dt', '') if all_cat_rows else ''

    dept_name_co = next(
        (d['name'] for d in all_depts if str(d['id']) == str(dept_filter)), ''
    ) if dept_filter else ''
    cat_name_co = next(
        (c['name'] for c in all_cats if str(c['id']) == str(cat_filter)), ''
    ) if cat_filter else ''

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
    dept_id = request.args.get('dept', '1')
    cat_id  = request.args.get('id', '')
    period  = request.args.get('period', 'year_to_date')

    cat_rows_period = get_cat_rows(period=period)
    cat_row = next((r for r in cat_rows_period
        if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id
        and str(r.get('CATEGORY_ID', '')).strip() == cat_id), None)

    # Assemble from period-specific prewarmed caches so best_period can pick the best available period
    all_filtered_class = []
    for _p in PERIODS:
        all_filtered_class += [r for r in get_class_rows(period=_p)
                                if str(r.get('DEPARTMENT_ID', '')).strip() == dept_id
                                and str(r.get('CATEGORY_ID', '')).strip() == cat_id
                                and _nonzero(r)]
    class_rows, actual_period = best_period(all_filtered_class, 'CLASS')

    dept_name     = cat_row.get('Department', f'Dept {dept_id}') if cat_row else f'Dept {dept_id}'
    cat_name      = cat_row.get('Category', f'Category {cat_id}') if cat_row else f'Category {cat_id}'
    division_name = cat_row.get('Division', 'Division 1') if cat_row else 'Division 1'

    all_classes, seen_cls = [], {}
    for r in class_rows:
        clid = str(r.get('CLASS_ID', '')).strip()
        clnm = str(r.get('CLASS', '')).strip()
        if clid and clid not in ('', 'All Classes ID') and clid not in seen_cls:
            seen_cls[clid] = True
            all_classes.append({'id': clid, 'name': clnm})
    all_classes.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)

    return render_template('pages/category.html',
        dept_id=dept_id, cat_id=cat_id, cat_name=cat_name,
        dept_name=dept_name, division_name=division_name,
        cat_row=cat_row, class_rows=class_rows, all_classes=all_classes,
        period=actual_period, period_label=PERIOD_LABELS.get(actual_period, 'YTD'),
        periods=PERIOD_LABELS)


# ── PRODUCT TRENDS ────────────────────────────────────────────────────────────
@bp.route('/product-trends')
def product_trends():
    period   = request.args.get('period', 'year_to_date')
    dept_id  = request.args.get('dept', '1')
    cat_id   = request.args.get('cat', '')
    class_id = request.args.get('class', '')
    if period not in PERIODS:
        period = 'year_to_date'

    _AGG_NAMES = {'all classes', 'all departments', 'all items', 'total',
                  'all – all', 'all-all'}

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

    _all_dept = []
    try:
        for row in get_upc_perf_rows(
            period=period,
            dept_id=dept_id,
            cat_id=cat_id,
            class_id=class_id
        ):
            
            prod_raw = pick_item_name(row)
            if not prod_raw:
                continue
    
            if clean_name(prod_raw).lower() in _AGG_NAMES:
                continue
            row.update(parse_display_data(row.get('Display_data', '')))
            row['product']       = clean_name(prod_raw)
            row['DEPARTMENT']    = clean_name(row.get('DEPARTMENT') or row.get('DEPARTMENT_ID_NAME') or '')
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
            _all_dept.append(row)


    except Exception:
        pass

    # Drop rows where both CY sales and CY units are zero — inactive/empty products
    # add no analytical value and inflate page size significantly.
    rows = [
        r for r in _all_dept
        if (r.get('SALES_P2') or 0) != 0 or (r.get('UNITS_P2') or 0) != 0
    ]

    all_depts = build_dept_list(get_dept_rows(period=period))

    seen_c, all_cats_pt = {}, []
    seen_cl, all_cls_pt = {}, []
    seen_b = {}

    for row in get_cat_rows(period=period, dept_id=nid(dept_id)):
        did_r = nid(row.get('DEPARTMENT_ID', ''))
        cid = nid(row.get('CATEGORY_ID', ''))
        cat = str(row.get('Category', '') or row.get('CATEGORY', '') or '').strip()
        cat_key = (did_r, cid)
        if cid and cat_key not in seen_c and cat and _nonzero(row):
            seen_c[cat_key] = True
            all_cats_pt.append({'id': cid, 'name': cat, 'dept_id': did_r})

    for row in get_class_rows(period=period, dept_id=nid(dept_id)):
        did_r = nid(row.get('DEPARTMENT_ID', ''))
        cid = nid(row.get('CATEGORY_ID', ''))
        clid = nid(row.get('CLASS_ID', ''))
        cls = str(row.get('Class', '') or row.get('CLASS', '') or '').strip()
        cl_key = (did_r, cid, clid)
        if clid and cl_key not in seen_cl and cls and _nonzero(row):
            seen_cl[cl_key] = True
            all_cls_pt.append({'id': clid, 'name': cls, 'cat_id': cid, 'dept_id': did_r})

    for row in rows:
        br = str(row.get('BRAND', '') or '').strip()
        if br:
            seen_b[br] = True

    all_cats_pt.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 9999)
    all_cls_pt.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 9999)
    all_brands_pt = sorted(seen_b.keys())

    _cat_norm   = nid(cat_id)
    _class_norm = nid(class_id)
    dept_name  = next((d['name'] for d in all_depts if d['id'] == nid(dept_id)), '') if dept_id else ''

    cat_name = next(
        (c['name'] for c in all_cats_pt
         if c['id'] == _cat_norm and (not dept_id or c.get('dept_id') == nid(dept_id))),
        ''
    ) if _cat_norm else ''

    class_name = next(
        (c['name'] for c in all_cls_pt
         if c['id'] == _class_norm
         and (not _cat_norm or c.get('cat_id') == _cat_norm)
         and (not dept_id or c.get('dept_id') == nid(dept_id))),
        ''
    ) if _class_norm else ''

    # Look up division_name from dept rows (was hardcoded 'Division 1' before)
    _dept_rows_div = get_dept_rows(period=period)
    division_name = next(
        (str(r.get('Division', '')).strip() for r in _dept_rows_div
         if str(r.get('DEPARTMENT_ID', '')).strip() == str(nid(dept_id))),
        'Division 1'
    )

    def _pt_agg_row(row, level):
        out = dict(row)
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
        for r in _dept_rows_div:
            if nid(r.get('DEPARTMENT_ID', '')) == dept_norm:
                kpi_agg_rows.append(_pt_agg_row(r, 'department'))
                break
        for r in get_cat_rows(period=period, dept_id=dept_norm):
            if nid(r.get('DEPARTMENT_ID', '')) == dept_norm and _nonzero(r):
                kpi_agg_rows.append(_pt_agg_row(r, 'category'))
        for r in get_class_rows(period=period, dept_id=dept_norm):
            if nid(r.get('DEPARTMENT_ID', '')) == dept_norm and _nonzero(r):
                kpi_agg_rows.append(_pt_agg_row(r, 'class'))
    except Exception:
        kpi_agg_rows = []

    return render_template('pages/product-trends.html',
        rows=rows, kpi_agg_rows=kpi_agg_rows,
        period=period, period_label=PERIOD_LABELS.get(period, 'YTD'),
        periods=PERIOD_LABELS, all_depts=all_depts,
        all_cats=all_cats_pt, all_classes=all_cls_pt,
        all_brands=all_brands_pt, all_roles=[],
        division_name=division_name, dept_id=dept_id, dept_name=dept_name,
        cat_id=cat_id, cat_name=cat_name, class_id=class_id, class_name=class_name)


@bp.route('/vendor')
def vendor():
    from collections import defaultdict
    from services.data_service import get_vendor_perf_rows, TABLE_VENDOR_NCRC
    from services.databricks_client import execute
 
    # ── Local constants (never in helpers.py) ─────────────────────────────────
    VENDOR_PERIOD_LABELS = {
        'last_52_weeks': 'Last 52 Weeks',
        'last_26_weeks': 'Last 26 Weeks',
        'last_12_weeks': 'Last 12 Weeks',
        'year_to_date':  'Year to Date',
    }
    VENDOR_COMPARISON_LABELS = {
        'same_52_weeks_ly':      'vs Same 52 Weeks LY',
        'previous_52weeks':      'vs Previous 52 Weeks',
        'same_26_weeks_ly':      'vs Same 26 Weeks LY',
        'previous_26weeks':      'vs Previous 26 Weeks',
        'same_12_weeks_ly':      'vs Same 12 Weeks LY',
        'previous_12weeks':      'vs Previous 12 Weeks',
        'previous_year_to_date': 'vs Previous YTD',
    }
    VENDOR_PERIOD_COMPARISONS = {
        'last_12_weeks': ['same_12_weeks_ly', 'previous_12weeks'],
        'last_26_weeks': ['same_26_weeks_ly', 'previous_26weeks'],
        'last_52_weeks': ['previous_52weeks'],
        'year_to_date':  ['previous_year_to_date'],
    }
    VENDOR_COMPARISON_DEFAULTS = {
        'last_12_weeks': 'same_12_weeks_ly',
        'last_26_weeks': 'same_26_weeks_ly',
        'last_52_weeks': 'previous_52weeks',
        'year_to_date':  'previous_year_to_date',
    }
 
    # ── URL params ────────────────────────────────────────────────────────────
    period     = request.args.get('period',     'year_to_date')
    comparison = request.args.get('comparison', '')
    dept_id    = request.args.get('dept',       '1')
    cat_id     = request.args.get('cat',        '')

    if period not in VENDOR_PERIOD_COMPARISONS:
        period = 'year_to_date'
    valid_comps = VENDOR_PERIOD_COMPARISONS[period]
    if not comparison or comparison not in valid_comps:
        comparison = VENDOR_COMPARISON_DEFAULTS[period]
 
    # Field mapping from vendor_fiscal_data → display names used by the template
    KEY_MAP = {
        'NET_AMT_P2':            'SALES_P2',
        'ITEM_QTY_P2':           'UNITS_P2',
        'AGP_AMT_P2':            'AGP_DOLLAR_P2',
        'DEADNET_COST_P2':       'DEADNET_COST_P2',
        'TOTAL_ALLOWANCES_P2':   'TOTAL_ALLOWANCES_P2',
        'COST_OF_GOODS_AMT_P2':  'COST_OF_GOODS_AMT_P2',
    }
 
    # ── 1. vendor_fiscal_data rows (flattened + cached by _fetch) ─────────────
    vfd_rows = get_vendor_rows(
        dept_id=dept_id, cat_id=cat_id,
        period=period, comparison=comparison, limit=5000,
    )
 
    # Aggregate per vendor (one row per VENDOR × CATEGORY → collapse to per-vendor)
    vendor_data: dict = {}
    cats_seen:   dict = {}
 
    for row in vfd_rows:
        # Apply field-name mapping
        for src, dst in KEY_MAP.items():
            if src in row and row[src] is not None and dst not in row:
                row[dst] = row[src]
 
        vname = str(row.get('VENDOR_NM') or '').strip()
        if not vname:
            continue
 
        row_cat = str(row.get('CATEGORY_ID', '') or '').strip()
        cat_nm  = re.sub(r'^\d+\s*[–—\-]\s*', '', str(row.get('CATEGORY', '') or '')).strip()
        if row_cat and row_cat not in cats_seen:
            cats_seen[row_cat] = cat_nm
 
        if vname not in vendor_data:
            vendor_data[vname] = {
                'vendor_name':         vname,
                'VENDOR_ID':           vname,
                'DEPARTMENT':          re.sub(r'^\d+\s*[–—\-]\s*', '', str(row.get('DEPARTMENT', '') or '')).strip(),
                'CATEGORY':            cat_nm,
                'SALES_P2':            0.0,
                'UNITS_P2':            0.0,
                'AGP_DOLLAR_P2':       0.0,
                'DEADNET_COST_P2':     0.0,
                'TOTAL_ALLOWANCES_P2': 0.0,
                '_agp_num':            0.0,
                '_agp_den':            0.0,
            }
 
        agg = vendor_data[vname]
        for f in ('SALES_P2', 'UNITS_P2', 'AGP_DOLLAR_P2',
                  'DEADNET_COST_P2', 'TOTAL_ALLOWANCES_P2'):
            try:
                agg[f] += float(row.get(f) or 0)
            except (TypeError, ValueError):
                pass
 
        # Weighted-avg AGP% (already % after _flatten_display_data/_scale_fractions)
        agp = row.get('AGP_PCT_P2')
        sal = row.get('NET_AMT_P2') or row.get('SALES_P2')
        if agp is not None and sal:
            try:
                agg['_agp_num'] += float(agp) * float(sal)
                agg['_agp_den'] += float(sal)
            except (TypeError, ValueError):
                pass
 
    # Finalise aggregated metrics
    for agg in vendor_data.values():
        den = agg.pop('_agp_den', 0)
        num = agg.pop('_agp_num', 0)
        agg['AGP_PCT_P2'] = round(num / den, 4) if den > 0 else None
        # Round summables
        for f in ('SALES_P2', 'UNITS_P2', 'AGP_DOLLAR_P2',
                  'DEADNET_COST_P2', 'TOTAL_ALLOWANCES_P2'):
            v = agg.get(f)
            if v is not None:
                agg[f] = round(v, 2)
 
    # ── 2. isHealthy status + NCRC sub-label from vendor_performance ──────────
    vp_rows = get_vendor_perf_rows(
        dept_id=dept_id, period=period, comparison=comparison, limit=5000,
    )
 
    vendor_healthy:    dict = {}
    vendor_ncrc_count: dict = defaultdict(int)
 
    for row in vp_rows:
        vname = str(row.get('VENDOR_NM') or '').strip()
        if not vname:
            continue
        h = row.get('isHealthy')
        if vname not in vendor_healthy:
            vendor_healthy[vname] = True
        if h not in (1, '1', True):
            vendor_healthy[vname] = False
 
    # Unique NCRC count per vendor — query product_trends_upc_performance_data_dummy
    # (type='ncrc' rows) with DISTINCT so NCRCs appearing in multiple
    # categories are not double-counted
    try:
        ncrc_conds = ["type = 'ncrc'", "time_period = :period", "comparison = :comparison"]
        ncrc_params = {'period': period, 'comparison': comparison}
        if dept_id:
            ncrc_conds.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            ncrc_params['dept_id'] = dept_id
        ncrc_count_rows = execute(
            f"SELECT TRIM(CAST(VENDOR_NM AS STRING)) AS VENDOR_NM, "
            f"COUNT(DISTINCT CAST(NATIONAL_COMMON_RETAIL_CD AS STRING)) AS ncrc_count "
            f"FROM {TABLE_VENDOR_NCRC} "
            f"WHERE {' AND '.join(ncrc_conds)} "
            f"GROUP BY VENDOR_NM",
            ncrc_params,
        )
        for r in ncrc_count_rows:
            vn = str(r.get('VENDOR_NM') or '').strip()
            if vn:
                vendor_ncrc_count[vn] = int(r.get('ncrc_count') or 0)
    except Exception:
        pass  # non-critical — vendor table still renders without NCRC count
 
    # ── 3. Build rows list ────────────────────────────────────────────────────
    rows = []
    for vname, agg in vendor_data.items():
        agg['status']     = 'On Track' if vendor_healthy.get(vname, True) else 'Needs Review'
        agg['ncrc_total'] = vendor_ncrc_count.get(vname, 0)
        rows.append(agg)
 
    # Sort: Needs Review first, then by revenue descending
    rows.sort(key=lambda r: (0 if r['status'] == 'Needs Review' else 1,
                              -(r.get('SALES_P2') or 0)))
 
    attn     = sum(1 for r in rows if r['status'] == 'Needs Review')
    on_track = sum(1 for r in rows if r['status'] == 'On Track')
 
    # ── 4. Department dropdown — separate unfiltered query so ALL depts appear ─
    dept_rows = get_vendor_perf_rows(period=period, comparison=comparison, limit=5000)
    all_depts, seen_depts = [], {}
    for row in dept_rows:
        did = str(row.get('DEPARTMENT_ID', '') or '').strip()
        dnm = re.sub(r'^\d+\s*[–—\-]\s*', '', str(row.get('DEPARTMENT', '') or '')).strip()
        if did and did.lower() not in ('', 'all departments id') and did not in seen_depts:
            seen_depts[did] = True
            all_depts.append({'id': did, 'name': dnm or f'Department {did}'})
    all_depts.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)
 
    # ── 5. Category dropdown — from aggregated vendor_fiscal_data ─────────────
    all_cats = [{'id': k, 'name': v} for k, v in cats_seen.items()]
    all_cats.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)
 
    period_label     = VENDOR_PERIOD_LABELS.get(period, period)
    comparison_label = VENDOR_COMPARISON_LABELS.get(comparison, comparison)
 
    return render_template(
        'pages/vendor.html',
        rows=rows,
        period=period,
        comparison=comparison,
        period_label=period_label,
        comp_label=comparison_label,
        dept_id=dept_id,
        cat_id=cat_id,
        all_depts=all_depts,
        all_cats=all_cats,
        attn=attn,
        on_track=on_track,
        monitor=0,
        total_vendors=len(rows),
        periods=VENDOR_PERIOD_LABELS,
        vendor_period_comparisons=VENDOR_PERIOD_COMPARISONS,
        vendor_comparison_labels=VENDOR_COMPARISON_LABELS,
        vendor_comparison_defaults=VENDOR_COMPARISON_DEFAULTS,
        division_name='Division 1',
    )

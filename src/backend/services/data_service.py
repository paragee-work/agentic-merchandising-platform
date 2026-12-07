"""
data_service.py — Fetch dashboard data from Databricks Unity Catalog
=====================================================================
All data now comes from Unity Catalog tables — no CSV files loaded in memory.
Each function queries Databricks on demand and caches the result per
(table, period) combination so repeated page loads are fast.

Unity Catalog tables used:
    box_ai_databrick_merch.default.unmasked_division_overview_dummy
    box_ai_databrick_merch.default.unmasked_department_overview_dummy
    box_ai_databrick_merch.default.unmasked_cat_insight_and_act_overview_dummy
    box_ai_databrick_merch.default.unmasked_class_performance_heatmap_dummy
    box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
    box_ai_databrick_merch.default.unmasked_product_trends_upc_performance_data_dummy_new
    box_ai_databrick_merch.default.unmasked_product_trends_upc_performance_data_dummy_new_flattened
    box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy

If your table names are different, update the TABLE_* constants below.
"""

from __future__ import annotations
import json, os, logging, time, pickle, pathlib
from services.databricks_client import execute, is_configured

log = logging.getLogger(__name__)

# ── Unity Catalog table names ─────────────────────────────────────────────────
# Update these to match your actual table names in Unity Catalog
CATALOG  = "box_ai_databrick_merch"
SCHEMA   = "default"

# ── Exact table names from Unity Catalog ─────────────────────────
# These active unmasked_* tables were validated for hierarchy consistency.
# The product weekly flat table is de-jsonified and should be preferred for
# product/chatbot actuals because it exposes direct metric columns.
# fix already applied below for those issues still applies unchanged.
# See notes inline where a table's data quality is known to need follow-up.
TABLE_DEPT          = f"{CATALOG}.{SCHEMA}.unmasked_division_overview_dummy"
TABLE_DEPT_OVERVIEW = f"{CATALOG}.{SCHEMA}.unmasked_department_overview_dummy"
TABLE_DIV_OVERVIEW  = f"{CATALOG}.{SCHEMA}.unmasked_division_overview_dummy"
TABLE_CAT           = f"{CATALOG}.{SCHEMA}.unmasked_cat_insight_and_act_overview_dummy"
TABLE_CAT_OVERVIEW  = f"{CATALOG}.{SCHEMA}.unmasked_cat_insight_and_act_overview_dummy"
TABLE_CLASS         = f"{CATALOG}.{SCHEMA}.unmasked_class_performance_heatmap_dummy"
TABLE_UPC           = f"{CATALOG}.{SCHEMA}.unmasked_product_trends_weekly_data_dummy"
TABLE_UPC_WEEKLY_FLAT = os.getenv('PERFORMANCE_TABLE', f"{CATALOG}.{SCHEMA}.new_product_trends_weekly_data_dummy_unmasked_flattened")
# NOTE: product_trends_upc_performance_data_dummy has a known store-level
# coverage gap (neither 'All Stores' rows nor summed individual-store rows
# reconstruct correct class totals) — Product Trends page numbers may be
# off until this is fixed upstream. Wired in anyway per explicit instruction.
TABLE_UPC_PERF_RAW  = f"{CATALOG}.{SCHEMA}.unmasked_product_trends_upc_performance_data_dummy_new"
TABLE_UPC_PERF      = f"{CATALOG}.{SCHEMA}.unmasked_product_trends_upc_performance_data_dummy_new_flattened"
TABLE_NCRC_WEEKLY   = f"{CATALOG}.{SCHEMA}.unmasked_ncrc_vendor_weekly_trends_dummy"
TABLE_LOOK_FORWARD  = f"{CATALOG}.{SCHEMA}.unmasked_look_forward_transformed_data_dummy"
TABLE_NEW_UPC_PERF  = TABLE_UPC_PERF_RAW
TABLE_STORE         = f"{CATALOG}.{SCHEMA}.unmasked_store_sales_details_dummy"
TABLE_VENDOR        = f"{CATALOG}.{SCHEMA}.unmasked_fiscal_vendor_level_display_dummy"
TABLE_VENDOR_PERF   = f"{CATALOG}.{SCHEMA}.unmasked_fiscal_vendor_level_display_dummy"
# NCRC financial detail (NET_AMT/ITEM_QTY/AGP_AMT/Display_data per NCRC)
# lives in product_trends_upc_performance_data_dummy under type='ncrc' —
# confirmed via direct query (351,450 rows, 1,259 vendors, 11,248 NCRCs,
# exact same Display_data shape the old vendor_ncrc_performance table used).
# Callers must add "type = 'ncrc'" since this table also holds type='upc' rows.
TABLE_VENDOR_NCRC   = TABLE_UPC_PERF
TABLE_VENDOR_FLAG   = f"{CATALOG}.{SCHEMA}.unmasked_vendor_insights_v2_dummy"
# NOTE: ncrc_vendor_weekly_trends_dummy disagrees sharply with
# fiscal_vendor_level_display_dummy at the vendor+department level (not a
# rounding issue — evidence points at fiscal_vendor_level_display_dummy
# having stale/placeholder values for many individual vendor rows).
TABLE_VENDOR_TREND  = f"{CATALOG}.{SCHEMA}.unmasked_ncrc_vendor_weekly_trends_dummy"
TABLE_TRENDS        = f"{CATALOG}.{SCHEMA}.unmasked_trends_dummy"

# ── Comparison filter — one canonical comparison per period ───────────────────


def _weekly_clean_flag_expr() -> str:
    """SQL expression that fixes the known 2025 week-15 fiscal flag anomaly."""
    return """CASE
        WHEN FISCAL_YEAR_NBR = 2025
         AND FISCAL_WEEK_NBR = 15
         AND FISCAL_PERIOD_NBR = 4
         AND FISCAL_QTR = 1
         AND INCOMPLETE_WEEK_FLAG = 2024
         AND FISCAL_WEEK_NBR_LY = 1
         AND FISCAL_PERIOD_NBR_LY = 15
         AND FISCAL_QTR_LY = 4
         AND FISCAL_YEAR_NBR_LY = 1
        THEN 0
        ELSE INCOMPLETE_WEEK_FLAG
    END"""

COMPARISON_MAP = {
    'year_to_date':  'previous_year_to_date',
    'last_52_weeks': 'previous_52weeks',
    'last_26_weeks': 'previous_26weeks',
    'last_12_weeks': 'previous_12weeks',
}

# ── In-memory cache ───────────────────────────────────────────────────────────
# Each entry: (rows, fetched_at_epoch). Entries expire after CACHE_TTL_SECONDS.
CACHE_TTL_SECONDS = 14400  # 4 hours — data updates infrequently; prevents repeated re-warming
_cache: dict = {}

# Per-key locks prevent two threads from both seeing a cache miss and firing
# the same Databricks query simultaneously (double-checked locking pattern).
import threading as _threading
_fetch_locks: dict = {}
_fetch_locks_mu = _threading.Lock()

# ── Disk-persistent cache ─────────────────────────────────────────────────────
# Cache is saved to disk so server restarts don't require re-warming.
_CACHE_FILE = pathlib.Path(__file__).resolve().parents[3] / '.dashboard_cache.pkl'
_disk_save_mu = _threading.Lock()
_disk_save_running = False


def _load_cache_from_disk() -> None:
    """Disk cache disabled — in-memory cache only. No pkl file generated."""
    try:
        if _CACHE_FILE.exists():
            # _CACHE_FILE.unlink()
            log.info("[data_service] Found old .dashboard_cache.pkl; disk cache is disabled")
    except Exception:
        pass


def _save_cache_to_disk() -> None:
    """Disk cache disabled — no pkl file generated."""
    global _disk_save_running
    with _disk_save_mu:
        _disk_save_running = False


def _trigger_disk_save() -> None:
    """Schedule a background disk save (skipped if one is already running)."""
    global _disk_save_running
    with _disk_save_mu:
        if _disk_save_running:
            return
        _disk_save_running = True
    _threading.Thread(target=_save_cache_to_disk, daemon=True).start()


# Restore cache on module import — before prewarm runs.
_load_cache_from_disk()


def clear_cache():
    """Clear all cached query results, lock entries, and the disk cache file."""
    _cache.clear()
    with _fetch_locks_mu:
        _fetch_locks.clear()
    try:
        if _CACHE_FILE.exists():
            _CACHE_FILE.unlink()
    except Exception:
        pass
    log.info("[data_service] Cache cleared")


# ── Fraction fields that come back as 0-1 and need ×100 ──────────────────────
FRACTION_FIELDS = {
    'AGP_PCT_P1','AGP_PCT_P2','MARKDOWN_PCT_P1','MARKDOWN_PCT_P2',
    'ECOM_MIX_P1','ECOM_MIX_P2','OWNBRAND_MIX_P1','OWNBRAND_MIX_P2',
}

def _scale_fractions(rows: list[dict]) -> list[dict]:
    """Scale 0-1 fraction fields to percentages in place."""
    for row in rows:
        for field in FRACTION_FIELDS:
            if field in row:
                try:
                    v = float(row[field])
                    # Only scale if it looks like a 0-1 fraction
                    if v != 0 and abs(v) <= 1.5:
                        row[field] = round(v * 100, 6)
                except (TypeError, ValueError):
                    pass
    return rows


def _flatten_display_data(rows: list[dict]) -> list[dict]:
    """
    The dept_heatmap / category_heatmap / class_heatmap tables store all KPIs
    inside a JSON string column called Display_data.
    This function parses that JSON and promotes every key to a top-level field
    so the dashboard JS can access SALES_P2, AGP_PCT_P2 etc. directly.
    """
    out = []
    for row in rows:
        # Find Display_data column (exact case from Databricks)
        dd_raw = None
        for col in list(row.keys()):
            if col.lower() == 'display_data':
                dd_raw = row.pop(col)
                break

        # Preserve drivers_data as a raw JSON string for cost-ladder modal;
        # normalise the key name so the template always sees 'drivers_data'.
        _dd_raw = None
        for col in list(row.keys()):
            if col.lower() == 'drivers_data':
                _dd_raw = row.pop(col)
                break
        if _dd_raw is not None:
            row['drivers_data'] = _dd_raw
        # Drop drivers_explanation (not used anywhere)
        for col in list(row.keys()):
            if col.lower() == 'drivers_explanation':
                row.pop(col)

        # Parse the JSON and merge KPIs into the row
        if dd_raw:
            try:
                dd = json.loads(dd_raw) if isinstance(dd_raw, str) else dd_raw
                if isinstance(dd, list):
                    # Level/Values array format used by upc_performance:
                    # [{"Level":"Total","Values":[{"Field_Name":"NET_AMT","Period1_Value":X,"Period2_Value":Y,"%Change":Z},...]}]
                    _FIELD_MAP = {
                        'NET_AMT':              ('SALES_P2',             'SALES_P1',             'SALES_PCT_CHG'),
                        'ITEM_QTY':             ('UNITS_P2',             'UNITS_P1',             'UNITS_PCT_CHG'),
                        'AGP_AMT':              ('AGP_DOLLAR_P2',        'AGP_DOLLAR_P1',        'AGP_DOLLAR_PCT_CHG'),
                        'AGP_RATE':             ('AGP_PCT_P2',           'AGP_PCT_P1',           'AGP_PCT_CHG'),
                        'DEADNET_COST':         ('DEADNET_COST_P2',      'DEADNET_COST_P1',      'DEADNET_COST_PCT_CHG'),
                        'TOTAL_ALLOWANCES':     ('TOTAL_ALLOWANCES_P2',  'TOTAL_ALLOWANCES_P1',  None),
                        'COST_OF_GOODS_AMT':    ('COST_OF_GOODS_AMT_P2', 'COST_OF_GOODS_AMT_P1', None),
                        'TOTAL_MARKDOWN_AMT':   ('MARKDOWN_P2',          'MARKDOWN_P1',          'MARKDOWN_PCT_CHG'),
                        'AIV':                  ('AIV_P2',               'AIV_P1',               'AIV_PCT_CHG'),
                    }
                    entry = next(
                        (x for x in dd if isinstance(x, dict) and str(x.get('Level', '')).lower() == 'total'),
                        dd[0] if dd and isinstance(dd[0], dict) else None,
                    )
                    if entry and 'Values' in entry:
                        for v_entry in entry['Values']:
                            fn = v_entry.get('Field_Name', '')
                            if fn in _FIELD_MAP:
                                p2k, p1k, chgk = _FIELD_MAP[fn]
                                row[p2k] = v_entry.get('Period2_Value')
                                row[p1k] = v_entry.get('Period1_Value')
                                if chgk:
                                    row[chgk] = v_entry.get('%Change')
                        # Fallback: derive AGP_PCT from AGP_AMT / NET_AMT when AGP_RATE
                        # is absent (new table schema omits the rate field)
                        if row.get('AGP_PCT_P2') is None and row.get('AGP_DOLLAR_P2') is not None:
                            try:
                                s2 = float(row.get('SALES_P2') or 0)
                                s1 = float(row.get('SALES_P1') or 0)
                                a2 = float(row.get('AGP_DOLLAR_P2') or 0)
                                a1 = float(row.get('AGP_DOLLAR_P1') or 0)
                                if s2: row['AGP_PCT_P2'] = a2 / s2
                                if s1: row['AGP_PCT_P1'] = a1 / s1
                            except (TypeError, ValueError):
                                pass
                elif isinstance(dd, dict):
                    for k, v in dd.items():
                        try:
                            row[k] = float(v)
                        except (TypeError, ValueError):
                            row[k] = v
            except Exception:
                pass

        out.append(row)
    return _scale_fractions(out)


# ── Core fetch function ───────────────────────────────────────────────────────

def _fetch(cache_key: str, sql: str, params: dict | None = None) -> list[dict]:
    """
    Fetch rows using cache_key. Returns cached data if still within TTL;
    re-queries Databricks otherwise. Falls back to stale data on query error.
    Uses double-checked locking so only one thread fires a given query at a time.
    """
    # Fast path — no lock needed for a hit
    entry = _cache.get(cache_key)
    if entry is not None:
        rows, fetched_at = entry
        if time.time() - fetched_at < CACHE_TTL_SECONDS:
            return rows

    # Acquire (or create) the per-key lock, then re-check under it
    with _fetch_locks_mu:
        if cache_key not in _fetch_locks:
            _fetch_locks[cache_key] = _threading.Lock()

    # Use a timeout so web request threads never hang indefinitely waiting for
    # a prewarm thread to finish its Databricks query.  After 90 s, return
    # stale data (if any) so the page at least renders, rather than timing out.
    lock = _fetch_locks[cache_key]
    request_started = time.perf_counter()
    acquired = lock.acquire(timeout=90)
    try:
        if not acquired:
            log.warning("[data_service] Lock timeout for '%s' — returning stale/empty data", cache_key)
            stale = _cache.get(cache_key)
            return stale[0] if stale else []

        entry = _cache.get(cache_key)
        if entry is not None:
            rows, fetched_at = entry
            if time.time() - fetched_at < CACHE_TTL_SECONDS:
                return rows
        query_started = time.perf_counter()
        log.info("[data_service] Cache miss/expired for '%s' — querying Databricks", cache_key)

        if not is_configured():
            log.error(
                "[data_service] Databricks not configured — "
                "set DATABRICKS_HOST, DATABRICKS_TOKEN, DATABRICKS_HTTP_PATH in .env"
            )
            return entry[0] if entry else []

        try:
            rows = execute(sql, params or {})
            rows = _flatten_display_data(rows)
            _cache[cache_key] = (rows, time.time())
            elapsed_ms = (time.perf_counter() - query_started) * 1000
            total_ms = (time.perf_counter() - request_started) * 1000
            log.info(
                "[data_service] Cached %d rows for key '%s' (query %.0f ms, total %.0f ms)",
                len(rows), cache_key, elapsed_ms, total_ms,
            )
            _trigger_disk_save()
            return rows
        except Exception as e:
            elapsed_ms = (time.perf_counter() - query_started) * 1000
            log.error(
                "[data_service] Query failed for '%s' after %.0f ms: %s",
                cache_key, elapsed_ms, e,
            )
            return entry[0] if entry else []
    finally:
        if acquired:
            lock.release()


# ── Public API — called by Flask routes ──────────────────────────────────────
def _resolve_names(rows: list[dict]) -> list[dict]:
    """Strips numeric prefixes (e.g., '1 - ') and prevents 'None' or empty tiles."""
    import re

    CATEGORY_NAME_OVERRIDES = {
        ('3', '4'): 'Popcorn',
    }
    CLASS_NAME_OVERRIDES = {
        ('3', '4', '4'): 'Popcorn',
    }
    DEPARTMENT_NAME_OVERRIDES = {
        '1': 'Household Essentials',
        '2': 'Bakery',
        '3': 'Snacks',
        '4': 'Pantry Staples',
        '5': 'Frozen Foods',
        '6': 'Beverages',
        '7': 'Personal Care',
        '8': 'Fresh Foods',
        '9': 'Baby & Pet',
        '10': 'Dairy & Eggs',
    }
    
    def get_clean(val):
        if val is None: 
            return ""
        s = str(val).strip()
        # Prevent Python or SQL nulls from becoming literal strings
        if s.lower() in ('none', 'null', 'nan', ''): 
            return ""
        # Strip the numeric prefixes
        return re.sub(r'^\d+\s*[-–—]\s*', '', s).strip()

    for r in rows:
        if 'Division' in r:
            r['Division'] = get_clean(r['Division']) or f"Division {r.get('DIVISION_ID', '')}".strip()
            
        if 'DEPARTMENT' in r:
            r['DEPARTMENT'] = (get_clean(r['DEPARTMENT']) or
                               get_clean(r.get('DEPARTMENT_ID_NAME', '')) or
                               f"Dept {r.get('DEPARTMENT_ID', '')}".strip())
            dep_id = str(r.get('DEPARTMENT_ID', '') or '').strip()
            if re.fullmatch(r'(?i)department\s+\d+', r['DEPARTMENT']):
                r['DEPARTMENT'] = DEPARTMENT_NAME_OVERRIDES.get(dep_id, r['DEPARTMENT'])
            r['Department'] = r['DEPARTMENT']
            
        if 'CATEGORY' in r or 'Category' in r:
            r['CATEGORY'] = (get_clean(r.get('CATEGORY')) or
                             get_clean(r.get('Category')) or
                             get_clean(r.get('CATEGORY_ID_NAME', '')) or
                             f"Category {r.get('CATEGORY_ID', '')}".strip())
            dep_id = str(r.get('DEPARTMENT_ID', '') or '').strip()
            cat_id = str(r.get('CATEGORY_ID', '') or '').strip()
            if re.fullmatch(r'(?i)category\s+\d+', r['CATEGORY']):
                r['CATEGORY'] = CATEGORY_NAME_OVERRIDES.get((dep_id, cat_id), r['CATEGORY'])
            r['Category'] = r['CATEGORY']
            
        if 'CLASS' in r or 'Class' in r:
            r['CLASS'] = (get_clean(r.get('CLASS')) or
                          get_clean(r.get('Class')) or
                          f"Class {r.get('CLASS_ID', '')}".strip())
            dep_id = str(r.get('DEPARTMENT_ID', '') or '').strip()
            cat_id = str(r.get('CATEGORY_ID', '') or '').strip()
            cls_id = str(r.get('CLASS_ID', '') or '').strip()
            if re.fullmatch(r'(?i)class\s+\d+', r['CLASS']):
                r['CLASS'] = CLASS_NAME_OVERRIDES.get((dep_id, cat_id, cls_id), r['CLASS'])
            r['Class'] = r['CLASS']
        if 'DEPARTMENT_NM' in r:
            r['DEPARTMENT_NM'] = (get_clean(r['DEPARTMENT_NM']) or
                                  get_clean(r.get('DEPARTMENT_ID_NAME', '')) or
                                  f"Dept {r.get('DEPARTMENT_ID', '')}".strip())
            
    return rows

def get_dept_rows(period: str | None = None) -> list[dict]:
    if period:
        comparison = COMPARISON_MAP.get(period, 'previous_year_to_date')
        rows = _fetch(
            cache_key=f"dept_{period}",
            sql=f"""
                SELECT level, Division, max_week_dt, Department,
                       DIVISION_ID, DEPARTMENT_ID, Display_data,
                       time_period, comparison, kpi_card_name
                FROM   {TABLE_DEPT}
                WHERE  level = 'Division_Department'
                  AND  CAST(DEPARTMENT_ID AS STRING) != 'All Departments ID'
                  AND  DEPARTMENT_ID IS NOT NULL
                  AND  time_period = :period
                  AND  comparison  = :comparison
                ORDER BY CAST(DEPARTMENT_ID AS STRING)
            """,
            params={"period": period, "comparison": comparison},
        )
    else:
        rows = _fetch(
            cache_key="dept_all",
            sql=f"""
                SELECT level, Division, max_week_dt, Department,
                       DIVISION_ID, DEPARTMENT_ID, Display_data,
                       time_period, comparison, kpi_card_name
                FROM   {TABLE_DEPT}
                WHERE  level = 'Division_Department'
                  AND  CAST(DEPARTMENT_ID AS STRING) != 'All Departments ID'
                  AND  DEPARTMENT_ID IS NOT NULL
                ORDER BY CAST(DEPARTMENT_ID AS STRING), time_period
            """,
        )
    return _resolve_names(rows)


def get_division_rows(period: str | None = None) -> list[dict]:
    """Division-level row (level='Division') — same table as get_dept_rows."""
    comparison = COMPARISON_MAP.get(period or '', 'previous_year_to_date')
    cache_key = f"division_{period or 'all'}"
    conditions = ["level = 'Division'"]
    params: dict = {}
    if period:
        conditions.append("time_period = :period")
        conditions.append("comparison  = :comparison")
        params = {"period": period, "comparison": comparison}
    rows = _fetch(
        cache_key=cache_key,
        sql=f"""
            SELECT level, Division, max_week_dt, DIVISION_ID, Display_data,
                   time_period, comparison, kpi_card_name
            FROM   {TABLE_DIV_OVERVIEW}
            WHERE  {' AND '.join(conditions)}
            ORDER BY time_period
        """,
        params=params,
    )
    return _resolve_names(rows)


def get_cat_rows(period: str | None = None, dept_id: str = '') -> list[dict]:
    """Fetch category heatmap rows.

    Pass dept_id to get a fast, targeted query for one department only
    (used by the department-overview page). Without dept_id the full
    cross-department result is returned and cached for heatmap/overview pages.
    """
    comparison = COMPARISON_MAP.get(period or '', 'previous_year_to_date')
    if period:
        conditions = [
            "level = 'Division_Department_Category'",
            "time_period = :period",
            "comparison  = :comparison",
        ]
        params: dict = {"period": period, "comparison": comparison}
        if dept_id:
            conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            params["dept_id"] = dept_id
        cache_key = f"cat_{period}_d{dept_id}" if dept_id else f"cat_{period}"
        rows = _fetch(
            cache_key=cache_key,
            sql=f"""
                SELECT level, Division, Department, Category,
                       DIVISION_ID, DEPARTMENT_ID, CATEGORY_ID, Display_data,
                       time_period, comparison, kpi_card_name
                FROM   {TABLE_CAT}
                WHERE  {' AND '.join(conditions)}
                ORDER BY DEPARTMENT_ID, CATEGORY_ID
            """,
            params=params,
        )
    else:
        rows = _fetch(
            cache_key="cat_all",
            sql=f"""
                SELECT level, Division, Department, Category,
                       DIVISION_ID, DEPARTMENT_ID, CATEGORY_ID, Display_data,
                       time_period, comparison, kpi_card_name
                FROM   {TABLE_CAT}
                WHERE  level = 'Division_Department_Category'
                ORDER BY DEPARTMENT_ID, CATEGORY_ID, time_period
            """,
        )
    return _resolve_names(rows)


def get_class_rows(period: str | None = None, dept_id: str = '', cat_id: str = '') -> list[dict]:
    """Fetch class heatmap rows.

    Pass dept_id and/or cat_id to target a single dept/category (fast path
    used by department-overview and category pages). Without filters the full
    result is returned for the heatmap pages.
    """
    if period:
        comparison = COMPARISON_MAP.get(period, 'previous_year_to_date')
        conditions = [
            "level = 'Division_Department_Category_Class'",
            "CAST(CLASS_ID AS STRING) != 'All'",
            "time_period = :period",
            "comparison  = :comparison",
        ]
        params: dict = {"period": period, "comparison": comparison}
        if dept_id:
            conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
            params["dept_id"] = dept_id
        if cat_id:
            conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
            params["cat_id"] = cat_id
        cache_key = f"class_{period}_d{dept_id}_c{cat_id}"
        rows = _fetch(
            cache_key=cache_key,
            sql=f"""
                SELECT level, Division, Department, Category, CLASS,
                       DIVISION_ID, DEPARTMENT_ID, CATEGORY_ID, CLASS_ID,
                       Display_data, time_period, comparison, kpi_card_name
                FROM   {TABLE_CLASS}
                WHERE  {' AND '.join(conditions)}
                ORDER BY DEPARTMENT_ID, CATEGORY_ID, CLASS_ID
            """,
            params=params,
        )
    else:
        rows = _fetch(
            cache_key="class_all",
            sql=f"""
                SELECT level, Division, Department, Category, CLASS,
                       DIVISION_ID, DEPARTMENT_ID, CATEGORY_ID, CLASS_ID,
                       Display_data, time_period, comparison, kpi_card_name
                FROM   {TABLE_CLASS}
                WHERE  CAST(CLASS_ID AS STRING) != 'All'
                ORDER BY DEPARTMENT_ID, CATEGORY_ID, CLASS_ID, time_period
            """,
        )
    return _resolve_names(rows)


def _genie_period_weeks_sql(table: str, period: str) -> str:
    """
    Boolean SQL condition on finalized complete weeks for weekly actuals tables.
    Uses the cleaned incomplete flag rule discovered in the Genie table profile.
    """
    clean_flag = _weekly_clean_flag_expr()
    n = {'last_12_weeks': 12, 'last_26_weeks': 26, 'last_52_weeks': 52}.get(period)
    if n:
        return f"""(FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (
            SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
            FROM (SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR FROM {table}
                  WHERE {clean_flag} = 0) dw
            ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC
            LIMIT {n}
        ) AND {clean_flag} = 0"""

    return f"""FISCAL_YEAR_NBR = (SELECT MAX(FISCAL_YEAR_NBR) FROM {table} WHERE {clean_flag} = 0)
        AND FISCAL_WEEK_NBR <= (SELECT MAX(FISCAL_WEEK_NBR) FROM {table}
            WHERE FISCAL_YEAR_NBR = (SELECT MAX(FISCAL_YEAR_NBR) FROM {table} WHERE {clean_flag} = 0)
              AND {clean_flag} = 0)
        AND {clean_flag} = 0"""


def get_upc_rows(
    dept_id:  str = '',
    cat_id:   str = '',
    period:   str = 'year_to_date',
) -> list[dict]:
    """
UPC-level data aggregated from the de-jsonified weekly flat table.
The flat table has direct metric columns, so no get_json_object calls are
needed; this keeps product/chatbot queries aligned and faster.
Used by: /api/upc-weekly, /product-trends
"""

    conditions = [_genie_period_weeks_sql(TABLE_UPC_WEEKLY_FLAT, period)]
    params: dict = {}
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params["dept_id"] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params["cat_id"] = cat_id
    where = " AND ".join(conditions)
    cache_key = f"upc_flat|{dept_id}|{cat_id}|{period}"
    
    return _fetch(
    cache_key=cache_key,
    sql=f"""
        SELECT DIVISION, DEPARTMENT, CATEGORY, CLASS, BRAND, UPC_NBR, UPC_ID_NAME, ITEM_DESC,
               DEPARTMENT_ID, CATEGORY_ID, CLASS_ID, VENDOR_NM,
               SUM(NET_AMT) AS NET_AMT,
               SUM(ITEM_QTY) AS ITEM_QTY,
               SUM(AGP_AMT) AS AGP_AMT,
               SUM(NET_AMT) / NULLIF(SUM(ITEM_QTY), 0) AS AIV,
               SUM(AGP_AMT) / NULLIF(SUM(NET_AMT), 0) AS AGP_RATE
        FROM   {TABLE_UPC_WEEKLY_FLAT}
        WHERE  {where}
        GROUP BY DIVISION, DEPARTMENT, CATEGORY, CLASS, BRAND, UPC_NBR, UPC_ID_NAME, ITEM_DESC,
                 DEPARTMENT_ID, CATEGORY_ID, CLASS_ID, VENDOR_NM
        ORDER BY NET_AMT DESC
    """,
    params=params,
    )


def get_upc_weekly_chart_rows(
    dept_id: str = '',
    cat_id:  str = '',
    class_id: str = '',
) -> list[dict]:
    conditions = [
        "type = 'timeseries'",
        "kpi_card_name = 'weekly_analysis_data'",
        "level = 'upc'",
        f"{_weekly_clean_flag_expr()} = 0",
    ]
    params: dict = {}
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params['dept_id'] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params['cat_id'] = cat_id
    if class_id:
        conditions.append("CAST(CLASS_ID AS STRING) = :class_id")
        params['class_id'] = class_id

    where = "WHERE " + " AND ".join(conditions)
    cache_key = f"upc_weekly_chart_flat|{dept_id}|{cat_id}|{class_id}"
    return _fetch(
        cache_key=cache_key,
        sql=f"""
        SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR,
               SUM(COALESCE(NET_AMT, 0)) AS sales,
               SUM(COALESCE(ITEM_QTY, 0)) AS units,
               SUM(COALESCE(AGP_AMT, 0)) / NULLIF(SUM(COALESCE(NET_AMT, 0)), 0) AS agp_pct,
               SUM(COALESCE(AGP_AMT, 0)) AS agp,
               SUM(COALESCE(COST_OF_GOODS_AMT, 0)) AS cogs,
               SUM(ABS(COALESCE(TOTAL_MARKDOWN_AMT, 0))) AS markdown,
               SUM(COALESCE(NET_AMT, 0)) / NULLIF(SUM(COALESCE(ITEM_QTY, 0)), 0) AS aiv
        FROM {TABLE_UPC_WEEKLY_FLAT}
        {where}
        GROUP BY FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
        ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR
    """,
    params=params,
)


def get_dept_cat_lookup() -> list[dict]:
    """
    Live DEPARTMENT_ID/DEPARTMENT/CATEGORY_ID/CATEGORY mapping from the same
    table Genie/GPT-4o query against. Used to resolve a real entity name
    (e.g. "Surface Cleaners") to its exact IDs server-side, instead of
    relying on the LLM to write a correct live-lookup subquery itself —
    GPT-4o has been observed fabricating IDs (e.g. DEPARTMENT_ID=7,
    CATEGORY_ID=101 for "Surface Cleaners", which doesn't exist) when left
    to do this translation step on its own.
    """
    return _fetch(
        cache_key="dept_cat_lookup",
        sql=f"""
            SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS DEPARTMENT_ID, DEPARTMENT,
                   CAST(CATEGORY_ID AS INT) AS CATEGORY_ID, CATEGORY
            FROM {TABLE_UPC_WEEKLY_FLAT}
        """,
    )


# Flat P1/P2 field prefixes that _flatten_display_data() already promoted
# onto each row (Display_data itself is popped out before we ever see these
# rows — re-parsing it here, as an earlier version of this function tried,
# always finds nothing and silently zeroes every total).
_UPC_PERF_SUM_FIELDS = [
    'SALES', 'UNITS', 'AGP_DOLLAR', 'DEADNET_COST',
    'TOTAL_ALLOWANCES', 'COST_OF_GOODS_AMT', 'MARKDOWN',
]


def _sum_store_rows_for_product(rows: list[dict]) -> dict:
    """
    Given all individual-store rows for one product (none of them 'All
    Stores'), sum the already-flattened P1/P2 fields across stores.
    AIV and AGP_PCT are recomputed as proper ratios from the summed totals
    (sum(SALES)/sum(UNITS), sum(AGP_DOLLAR)/sum(SALES)) — never summed or
    averaged directly, since they're rates, not amounts.
    """
    base = dict(rows[0])   # non-metric columns (BRAND, ITEM_ROLE, names, IDs...) from the first store
    totals = {f: {'p1': 0.0, 'p2': 0.0} for f in _UPC_PERF_SUM_FIELDS}

    for r in rows:
        for f in _UPC_PERF_SUM_FIELDS:
            try:
                totals[f]['p1'] += float(r.get(f'{f}_P1') or 0)
                totals[f]['p2'] += float(r.get(f'{f}_P2') or 0)
            except (TypeError, ValueError):
                pass

    def _chg(p1, p2):
        return round((p2 - p1) / abs(p1) * 100, 2) if p1 else None

    for f in _UPC_PERF_SUM_FIELDS:
        p1, p2 = totals[f]['p1'], totals[f]['p2']
        base[f'{f}_P1'] = round(p1, 4)
        base[f'{f}_P2'] = round(p2, 4)
        base[f'{f}_PCT_CHG'] = _chg(p1, p2)

    sales_p1, sales_p2 = totals['SALES']['p1'], totals['SALES']['p2']
    units_p1, units_p2 = totals['UNITS']['p1'], totals['UNITS']['p2']
    agp_p1,   agp_p2   = totals['AGP_DOLLAR']['p1'], totals['AGP_DOLLAR']['p2']

    aiv_p1 = round(sales_p1 / units_p1, 4) if units_p1 else 0
    aiv_p2 = round(sales_p2 / units_p2, 4) if units_p2 else 0
    agp_pct_p1 = round(agp_p1 / sales_p1, 6) if sales_p1 else 0
    agp_pct_p2 = round(agp_p2 / sales_p2, 6) if sales_p2 else 0

    base['AIV_P1'] = aiv_p1
    base['AIV_P2'] = aiv_p2
    base['AIV_PCT_CHG'] = _chg(aiv_p1, aiv_p2)
    base['AGP_PCT_P1'] = agp_pct_p1
    base['AGP_PCT_P2'] = agp_pct_p2
    base['AGP_PCT_CHG'] = round(agp_pct_p2 - agp_pct_p1, 4) if (agp_pct_p1 or agp_pct_p2) else None

    base['STORE_ID'] = f"All Stores (summed from {len(rows)})"
    return base


def get_upc_perf_rows(
    dept_id: str = '',
    cat_id:  str = '',
    class_id: str = '',
    period:  str = 'year_to_date',
) -> list[dict]:
    """
    Product Trends UPC rows from the new SQL-flattened UPC performance table.
    """
    if not period:
        period = 'year_to_date'

    comparison = COMPARISON_MAP.get(period)
    conditions = [
        "type = 'upc'",
        "kpi_card_name = 'UPC_performance_data'",
        "time_period = :period",
    ]
    params: dict = {"period": period}
    if comparison:
        conditions.append("comparison = :comparison")
        params["comparison"] = comparison
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params["dept_id"] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params["cat_id"] = cat_id
    if class_id:
        conditions.append("CAST(CLASS_ID AS STRING) = :class_id")
        params["class_id"] = class_id

    where = " AND ".join(conditions)
    cache_key = f"upc_perf_new_flat|{dept_id}|{cat_id}|{class_id}|{period}|{comparison}"
    rows = _fetch(
        cache_key=cache_key,
        sql=f"""
            SELECT
                DIVISION_ID, DIVISION, DEPARTMENT_ID, DEPARTMENT,
                CATEGORY_ID, CATEGORY, CLASS_ID, CLASS, BRAND,
                CAST(UPC_NBR AS STRING) AS UPC_NBR,
                CORPORATE_ITEM_CD, ITEM_DESC, UPC_ID_NAME, ITEM_ROLE,
                COMMON_ITEM_GROUP_CD, COMMON_ITEM_GROUP_DSC,
                NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC,
                STORE_ID, DISTRICT_CD, VENDOR_NM, type, kpi_card_name,
                SALES_P2, SALES_P1, SALES_PCT_CHG,
                UNITS_P2, UNITS_P1, UNITS_PCT_CHG,
                AGP_DOLLAR_P2, AGP_DOLLAR_P1, AGP_DOLLAR_PCT_CHG,
                AGP_PCT_P2, AGP_PCT_P1, AGP_PCT_CHG,
                DEADNET_COST_P2, DEADNET_COST_P1, DEADNET_COST_PCT_CHG,
                TOTAL_ALLOWANCES_P2, TOTAL_ALLOWANCES_P1,
                COST_OF_GOODS_AMT_P2, COST_OF_GOODS_AMT_P1,
                MARKDOWN_P2, MARKDOWN_P1, MARKDOWN_PCT_CHG,
                AIV_P2, AIV_P1, AIV_PCT_CHG,
                ECOM_MIX_P2, ECOM_MIX_P1, ECOM_MIX_PCT_CHG,
                SALES_MIX_P2, SALES_MIX_P1, SALES_MIX_PCT_CHG,
                RETAIL_TY_P2, RETAIL_TY_P1, RETAIL_TY_PCT_CHG,
                DISCOUNT_DEPTH_P2, DISCOUNT_DEPTH_P1, DISCOUNT_DEPTH_PCT_CHG
            FROM   {TABLE_UPC_PERF}
            WHERE  {where}
            ORDER BY SALES_P2 DESC
            LIMIT 10000
        """,
        params=params,
    )
    return _resolve_names(rows)


def get_item_roles() -> list[str]:
    """
    Distinct ITEM_ROLE values from upc_performance — no kpi_card_name filter
    so we get all role values regardless of row type.
    Used by: /product-trends filter dropdown.
    """
    rows = _fetch(
        cache_key="item_roles",
        sql=f"""
            SELECT DISTINCT ITEM_ROLE
            FROM   {TABLE_UPC_PERF}
            WHERE  ITEM_ROLE IS NOT NULL
              AND  ITEM_ROLE != ''
            ORDER BY ITEM_ROLE
        """,
    )
    return [str(r.get('ITEM_ROLE', '')).strip() for r in rows if r.get('ITEM_ROLE')]


def get_store_rows(
    dept_id: str = '',
    cat_id:  str = '',
    period:  str = '',
    district: str = '',
) -> list[dict]:
    """
    Store-level sales data from store_sales_details_dummy — one row per store.

    The table holds multiple hierarchy levels for the same stores (department
    total, category breakdown, class breakdown) under one 'level' column —
    without filtering to a single level, a store's rows at every level would
    all be returned together, multiplying any sum/average computed downstream.
    Pick the level that matches the requested scope: category-level if cat_id
    is given, otherwise department-level.
    """
    level = 'Division_Store_Department_Category' if cat_id else 'Division_Store_Department'
    conditions = [f"level = {level!r}"]
    params: dict = {}
    if period:
        conditions.append("time_period = :period")
        params["period"] = period
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params["dept_id"] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params["cat_id"] = cat_id
    if district:
        conditions.append("CAST(District AS STRING) = :district")
        params["district"] = district
    where = "WHERE " + " AND ".join(conditions)
    cache_key = f"store|{period}|{dept_id}|{cat_id}|{district}"
    return _fetch(cache_key=cache_key, sql=f"SELECT * FROM {TABLE_STORE} {where}", params=params)


def get_vendor_rows(
    dept_id:    str = '',
    cat_id:     str = '',
    period:     str = '',
    comparison: str = '',
    limit:      int = 1000,
) -> list[dict]:
    """Vendor-level data from vendor_fiscal_data."""
    conditions = []
    params: dict = {}
    if not period:
        period = 'year_to_date'
    conditions.append("time_period = :period")
    params["period"] = period
    if comparison:
        conditions.append("comparison = :comparison")
        params["comparison"] = comparison
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params["dept_id"] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params["cat_id"] = cat_id
    where = "WHERE " + " AND ".join(conditions)
    cache_key = f"vendor|{period}|{comparison}|{dept_id}|{cat_id}"
    return _fetch(cache_key=cache_key, sql=f"SELECT * FROM {TABLE_VENDOR} {where} LIMIT {limit}", params=params)


def get_trend_rows(
    dept_id: str = '',
    period:  str = 'year_to_date',
) -> list[dict]:
    """Weekly trend data used by the trends chart.

    Always requires dept_id — the table has 800k+ rows across all depts/vendors/weeks.
    Calling without dept_id returns empty to prevent a full-table scan.
    """
    if not dept_id:
        return []

    rows = _fetch(
        cache_key = f"trends|{dept_id}",
        sql = (
            f"SELECT DEPARTMENT_ID, DEPARTMENT_ID_NAME, DEPARTMENT, "
            f"CATEGORY_ID, CATEGORY_ID_NAME, CATEGORY, "
            f"INCOMPLETE_WEEK_FLAG, FISCAL_WEEK_NBR, timeseries_json "
            f"FROM {TABLE_TRENDS} "
            f"WHERE CAST(DEPARTMENT_ID AS STRING) = :dept_id "
            f"  AND kpi_card_name = 'Category_Trends' "
            f"  AND COALESCE(INCOMPLETE_WEEK_FLAG, 0) = 0 "
            f"ORDER BY FISCAL_WEEK_NBR "
            f"LIMIT 2000"
        ),
        params = {"dept_id": dept_id},
    )
    return _resolve_names(rows)


def filter_rows(rows: list[dict], filters: dict) -> list[dict]:
    """
    In-memory filter on already-fetched rows.
    Used for secondary filtering after a Databricks fetch.
    """
    result = rows
    for k, v in filters.items():
        result = [
            r for r in result
            if str(r.get(k, '')).strip().lower() == str(v).strip().lower()
        ]
    return result

def get_vendor_perf_rows(
    dept_id:    str = '',
    cat_id:     str = '',
    period:     str = '',
    comparison: str = '',
    vendor:     str = '',
    limit:      int = 2000,
) -> list[dict]:
    """
    Vendor performance data from vendor_performance table.
    Returns flattened rows (Display_data parsed, AGP_PCT_P2 scaled to %).
    Used by: /vendor route (status + NCRC counts), /api/vendor/categories.
    """
    conditions: list[str] = []
    params: dict = {}

    if not period:
        period = 'year_to_date'
    conditions.append("time_period = :period")
    params["period"] = period
    if comparison:
        conditions.append("comparison = :comparison")
        params["comparison"] = comparison
    if dept_id:
        conditions.append("CAST(DEPARTMENT_ID AS STRING) = :dept_id")
        params["dept_id"] = dept_id
    if cat_id:
        conditions.append("CAST(CATEGORY_ID AS STRING) = :cat_id")
        params["cat_id"] = cat_id
    if vendor:
        conditions.append("TRIM(CAST(VENDOR_NM AS STRING)) = :vendor")
        params["vendor"] = vendor

    where = "WHERE " + " AND ".join(conditions)
    cache_key = f"vendor_perf|{period}|{comparison}|{dept_id}|{cat_id}|{vendor}"

    return _fetch(
        cache_key=cache_key,
        sql=f"SELECT * FROM {TABLE_VENDOR_PERF} {where} LIMIT {limit}",
        params=params,
    )

"""
filter_api.py — Pre-filtered data API (payload-first architecture)
===================================================================
Frontend sends structured payload → backend builds targeted SQL →
Databricks returns ONLY the filtered rows needed.

Performance gain:
    OLD: SELECT * → 50,000 rows → filter in Python → send 200 rows  (slow)
    NEW: SELECT * WHERE filters → 200 rows → send 200 rows           (fast)

All payloads support:
    time_period:  "year_to_date" | "last_52_weeks" | "last_26_weeks" | "last_12_weeks"
    comparison:   "same_period_ly" | "previous_period" etc. (optional)
"""

import logging
from services.databricks_client import execute, is_configured
from services.data_service import (
    TABLE_DIV_OVERVIEW,
    TABLE_CAT,
    TABLE_CLASS,
    TABLE_UPC_WEEKLY_FLAT,
    TABLE_VENDOR,
    TABLE_STORE,
    TABLE_TRENDS,
    _genie_period_weeks_sql,
)

log = logging.getLogger(__name__)

def _q(val):
    """Safely inline a value into SQL."""
    if val is None: return "NULL"
    if isinstance(val, bool): return "TRUE" if val else "FALSE"
    if isinstance(val, (int, float)): return str(val)
    return "'" + str(val).replace("'", "''") + "'"


# ── DIVISION OVERVIEW ─────────────────────────────────────────────────────────
def get_division_data(payload: dict) -> dict:
    """
    POST /api/filter-data/division

    Payload:
        {
          "dept_id":     "3",           // optional — specific dept to highlight
          "time_period": "year_to_date",
          "comparison":  "same_period_ly"  // optional
        }

    Returns dept_heatmap rows for all departments in the division.
    If dept_id is given, that department's row is flagged as selected.
    """
    dept_id     = payload.get("dept_id", "")
    time_period = payload.get("time_period", "year_to_date")
    comparison  = payload.get("comparison", "")

    conditions = [
        "level = 'Division_Department'",
        f"time_period = {_q(time_period)}",
        "CAST(DEPARTMENT_ID AS STRING) != 'All Departments ID'",
        "DEPARTMENT_ID IS NOT NULL",
    ]
    if comparison:
        conditions.append(f"comparison = {_q(comparison)}")

    where = "WHERE " + "\n  AND ".join(conditions)
    sql = f"SELECT * FROM {TABLE_DIV_OVERVIEW}\n{where}\nORDER BY CAST(DEPARTMENT_ID AS STRING)"
    result = _run(sql)
    # Flag the selected department
    if dept_id and result["rows"]:
        for row in result["rows"]:
            row["_selected"] = str(row.get("DEPARTMENT_ID","")).strip() == str(dept_id).strip()
    result["selected"] = {"dept_id": dept_id, "time_period": time_period, "comparison": comparison}
    return result


# ── DEPARTMENT OVERVIEW ───────────────────────────────────────────────────────
def get_department_data(payload: dict) -> dict:
    """
    POST /api/filter-data/department

    Payload:
        {
          "dept_id":     "1",            // required — which department
          "cat_id":      "8",            // optional — specific category to highlight
          "time_period": "year_to_date",
          "comparison":  "same_period_ly"
        }

    Returns category_heatmap rows for the selected department.
    If cat_id is given, that category's row is flagged as selected.
    """
    dept_id     = payload.get("dept_id", "")
    cat_id      = payload.get("cat_id", "")
    time_period = payload.get("time_period", "year_to_date")
    comparison  = payload.get("comparison", "")

    conditions = [
        "level = 'Division_Department_Category'",
        f"time_period = {_q(time_period)}",
    ]
    if dept_id:
        conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if comparison:
        conditions.append(f"comparison = {_q(comparison)}")

    where = "WHERE " + "\n  AND ".join(conditions)
    sql = f"SELECT * FROM {TABLE_CAT}\n{where}\nORDER BY CAST(CATEGORY_ID AS STRING)"

    result = _run(sql)
    if cat_id and result["rows"]:
        for row in result["rows"]:
            row["_selected"] = str(row.get("CATEGORY_ID","")).strip() == str(cat_id).strip()
    result["selected"] = {"dept_id": dept_id, "cat_id": cat_id,
                          "time_period": time_period, "comparison": comparison}
    return result


# ── CATEGORY OVERVIEW ─────────────────────────────────────────────────────────
def get_category_data(payload: dict) -> dict:
    """
    POST /api/filter-data/category

    Payload:
        {
          "dept_id":     "1",
          "cat_id":      "8",            // required — which category
          "class_id":    "3",            // optional — specific class to highlight
          "time_period": "year_to_date",
          "comparison":  "same_period_ly"
        }

    Returns class_heatmap rows for the selected category.
    If class_id is given, that class's row is flagged as selected.
    """
    dept_id     = payload.get("dept_id", "")
    cat_id      = payload.get("cat_id", "")
    class_id    = payload.get("class_id", "")
    time_period = payload.get("time_period", "year_to_date")
    comparison  = payload.get("comparison", "")

    conditions = [
        "level = 'Division_Department_Category_Class'",
        "CAST(CLASS_ID AS STRING) != 'All'",
        f"time_period = {_q(time_period)}",
    ]
    if dept_id:
        conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if cat_id:
        conditions.append(f"CAST(CATEGORY_ID AS STRING) = {_q(cat_id)}")
    if comparison:
        conditions.append(f"comparison = {_q(comparison)}")

    where = "WHERE " + "\n  AND ".join(conditions)
    sql = f"SELECT * FROM {TABLE_CLASS}\n{where}\nORDER BY CAST(CLASS_ID AS STRING)"
    result = _run(sql)
    if class_id and result["rows"]:
        for row in result["rows"]:
            row["_selected"] = str(row.get("CLASS_ID","")).strip() == str(class_id).strip()
    result["selected"] = {"dept_id": dept_id, "cat_id": cat_id, "class_id": class_id,
                          "time_period": time_period, "comparison": comparison}
    return result


# ── CLASS / PRODUCT OVERVIEW ──────────────────────────────────────────────────
def get_class_data(payload: dict) -> dict:
    """
    POST /api/filter-data/class

    Payload:
        {
          "dept_id":     "1",
          "cat_id":      "8",
          "class_id":    "3",            // required — which class
          "upc_nbr":     "0001234567890",// optional — specific product to highlight
          "year":        2025,
          "week":        15,
          "time_period": "year_to_date",
          "comparison":  "same_period_ly",
          "metrics":     ["NET_AMT", "ITEM_QTY"],
        }

    Returns product_trends_weekly_data_dummy rows for the selected class.
    Metrics live inside timeseries_json (no flat metric columns in this
    table), extracted via get_json_object. Filters by ID, not name —
    DEPARTMENT/CATEGORY/CLASS columns hold names, but dept_id/cat_id/class_id
    are IDs.
    If upc_nbr is given, that product's row is flagged as selected.
    """
    dept_id     = payload.get("dept_id", "")
    cat_id      = payload.get("cat_id", "")
    class_id    = payload.get("class_id", "")
    upc_nbr     = payload.get("upc_nbr", "")
    year        = payload.get("year")
    week        = payload.get("week")
    time_period = payload.get("time_period", "")
    comparison  = payload.get("comparison", "")

    ALLOWED_METRICS = {"NET_AMT", "GROSS_AMT", "ITEM_QTY", "AIV", "AGP_AMT"}
    raw_metrics = payload.get("metrics", ["NET_AMT", "ITEM_QTY", "AGP_AMT"])
    safe_metrics = [m for m in raw_metrics if m in ALLOWED_METRICS] or ["NET_AMT"]
    metric_cols = ", ".join(f"{m} AS {m}" for m in safe_metrics)
    select = (
    "DIVISION, DEPARTMENT, CATEGORY, CLASS, BRAND, UPC_NBR, "
    "FISCAL_YEAR_NBR, FISCAL_WEEK_NBR, FISCAL_PERIOD_NBR, " + metric_cols
    )
    conditions = []
    if dept_id:
        conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if cat_id:
        conditions.append(f"CAST(CATEGORY_ID AS STRING) = {_q(cat_id)}")
    if class_id:
        conditions.append(f"CAST(CLASS_ID AS STRING) = {_q(class_id)}")
    if upc_nbr:
        conditions.append(f"CAST(UPC_NBR AS STRING) = {_q(upc_nbr)}")
    if year:
        conditions.append(f"FISCAL_YEAR_NBR = {int(year)}")
    if week:
        conditions.append(f"FISCAL_WEEK_NBR = {int(week)}")
    if not year and not week and time_period:
        conditions.append(_genie_period_weeks_sql(TABLE_UPC_WEEKLY_FLAT, time_period))
    where = ("WHERE " + "\n  AND ".join(conditions)) if conditions else ""
    sql = f"SELECT {select}\nFROM {TABLE_UPC_WEEKLY_FLAT}\n{where}"

    result = _run(sql)
    if upc_nbr and result["rows"]:
        for row in result["rows"]:
            row["_selected"] = str(row.get("UPC_NBR","")).strip() == str(upc_nbr).strip()
    result["selected"] = {
        "dept_id": dept_id, "cat_id": cat_id, "class_id": class_id,
        "upc_nbr": upc_nbr, "year": year, "week": week,
        "time_period": time_period, "comparison": comparison
    }
    return result


# ── VENDOR OVERVIEW ───────────────────────────────────────────────────────────
def get_vendor_data(payload: dict) -> dict:
    """
    POST /api/filter-data/vendor

    Returns vendor rows from the canonical vendor table configured in data_service.py.
    Used by Vendor Insights filter API.
    """
    vendor_id   = payload.get("vendor_id", "")
    vendor_nm   = payload.get("vendor_nm", "")
    dept_id     = payload.get("dept_id", "")
    cat_id      = payload.get("cat_id", "")
    time_period = payload.get("time_period", "")
    comparison  = payload.get("comparison", "")

    conditions = []
    if time_period:
        conditions.append(f"time_period = {_q(time_period)}")
    if comparison:
        conditions.append(f"comparison = {_q(comparison)}")
    if dept_id:
        conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if cat_id:
        conditions.append(f"CAST(CATEGORY_ID AS STRING) = {_q(cat_id)}")
    if vendor_nm:
        conditions.append(f"TRIM(CAST(VENDOR_NM AS STRING)) = {_q(vendor_nm.strip())}")

    where = ("WHERE " + "\n  AND ".join(conditions)) if conditions else ""
    sql = f"SELECT * FROM {TABLE_VENDOR}\n{where}"

    result = _run(sql)

    if (vendor_nm or vendor_id) and result["rows"]:
        for row in result["rows"]:
            match_nm = vendor_nm and str(row.get("VENDOR_NM", "")).strip() == vendor_nm.strip()
            row["_selected"] = bool(match_nm)

    result["selected"] = {
        "vendor_id": vendor_id,
        "vendor_nm": vendor_nm,
        "dept_id": dept_id,
        "cat_id": cat_id,
        "time_period": time_period,
        "comparison": comparison,
    }
    return result


# ── STORE SALES ───────────────────────────────────────────────────────────────
def get_store_data(payload: dict) -> dict:
    """
    POST /api/filter-data/stores

    Payload:
        {
          "dept_id":     "1",
          "cat_id":      "8",
          "time_period": "last_26_weeks",
          "comparison":  "previous_26weeks",
          "district":    "DISTRICT 2",
        }
    """
    dept_id     = payload.get("dept_id", "")
    cat_id      = payload.get("cat_id", "")
    time_period = payload.get("time_period", "")
    comparison  = payload.get("comparison", "")
    district    = payload.get("district", "")

    conditions = []
    if time_period: conditions.append(f"time_period = {_q(time_period)}")
    if comparison:  conditions.append(f"comparison = {_q(comparison)}")
    if dept_id:     conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if cat_id:      conditions.append(f"CAST(CATEGORY_ID AS STRING) = {_q(cat_id)}")
    if district:    conditions.append(f"District = {_q(district)}")

    where = ("WHERE " + "\n  AND ".join(conditions)) if conditions else ""
    sql = f"SELECT * FROM {TABLE_STORE}\n{where}"

    result = _run(sql)
    result["selected"] = {
        "dept_id": dept_id, "cat_id": cat_id,
        "time_period": time_period, "comparison": comparison, "district": district
    }
    return result


# ── UPC DATA ──────────────────────────────────────────────────────────────────
def get_upc_data(payload: dict) -> dict:
    """
    POST /api/filter-data/upc

    Payload:
        {
          "dept_id":     "9",
          "cat_id":      "8",
          "year":        2025,
          "week":        15,
          "time_period": "year_to_date",
          "metrics":     ["NET_AMT", "ITEM_QTY"],
        }

    Filters by ID (dept_id/cat_id), not by name — product_trends_weekly_data_dummy's
    DIVISION/DEPARTMENT/CATEGORY columns hold names, which the old code
    incorrectly matched against ID-shaped payload values.
    """
    dept_id = payload.get("dept_id") or payload.get("department", "")
    cat_id  = payload.get("cat_id")  or payload.get("category", "")
    year    = payload.get("year")
    week    = payload.get("week")
    time_period = payload.get("time_period", "")
    ALLOWED = {"NET_AMT", "GROSS_AMT", "ITEM_QTY", "AIV", "AGP_AMT"}
    safe_metrics = [
        m for m in payload.get("metrics", ["NET_AMT", "ITEM_QTY"])
        if m in ALLOWED
    ] or ["NET_AMT"]

    metric_cols = ", ".join(f"{m} AS {m}" for m in safe_metrics)
    select = (
    "DIVISION, DEPARTMENT, CATEGORY, CLASS, BRAND, UPC_NBR, "
    "FISCAL_YEAR_NBR, FISCAL_WEEK_NBR, FISCAL_PERIOD_NBR, " + metric_cols
    )

    conditions = []
    if dept_id:
        conditions.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    if cat_id:
        conditions.append(f"CAST(CATEGORY_ID AS STRING) = {_q(cat_id)}")
    if year:
        conditions.append(f"FISCAL_YEAR_NBR = {int(year)}")
    if week:
        conditions.append(f"FISCAL_WEEK_NBR = {int(week)}")

    if not year and not week and time_period:
        conditions.append(_genie_period_weeks_sql(TABLE_UPC_WEEKLY_FLAT, time_period))

    where = ("WHERE " + "\n  AND ".join(conditions)) if conditions else ""
    sql = f"SELECT {select}\nFROM {TABLE_UPC_WEEKLY_FLAT}\n{where}"
    return _run(sql)


# ── TRENDS ────────────────────────────────────────────────────────────────────
def get_trend_data(payload: dict) -> dict:
    """
    trends_dummy is already pre-aggregated at the category level (one row per
    department/category/fiscal week) under kpi_card_name='Category_Trends' —
    no need to aggregate from UPC-level rows like the old upc_weekly_clean
    path did. Metrics extracted from timeseries_json.
    """
    dept_id     = payload.get("dept_id", "")
    time_period = payload.get("time_period", "")

    WEEK_LIMITS = {"year_to_date":52,"last_52_weeks":52,"last_26_weeks":26,"last_12_weeks":12}
    week_limit  = WEEK_LIMITS.get(time_period, 52)

    conds = [
        "kpi_card_name = 'Category_Trends'",
        "COALESCE(INCOMPLETE_WEEK_FLAG, 0) = 0",
    ]
    if dept_id: conds.append(f"CAST(DEPARTMENT_ID AS STRING) = {_q(dept_id)}")
    where = "WHERE " + " AND ".join(conds)

    sql = (f"SELECT FISCAL_WEEK_NBR, FISCAL_WEEK_NBR_LY,"
           f" CAST(DEPARTMENT_ID AS STRING) AS DEPARTMENT_ID,"
           f" CAST(CATEGORY_ID AS STRING) AS CATEGORY_ID,"
           f" DEPARTMENT, CATEGORY,"
           f" CAST(get_json_object(timeseries_json,'$.NET_AMT') AS DOUBLE) AS NET_AMT,"
           f" CAST(get_json_object(timeseries_json,'$.ITEM_QTY') AS DOUBLE) AS ITEM_QTY,"
           f" CAST(get_json_object(timeseries_json,'$.AGP_RATE') AS DOUBLE) AS AGP_RATE,"
           f" CAST(get_json_object(timeseries_json,'$.AGP_AMT') AS DOUBLE) AS AGP_AMT,"
           f" CAST(get_json_object(timeseries_json,'$.COST_OF_GOODS_AMT') AS DOUBLE) AS COGS,"
           f" CAST(get_json_object(timeseries_json,'$.TOTAL_MARKDOWN_AMT') AS DOUBLE) AS TOTAL_MARKDOWN_AMT,"
           f" CAST(get_json_object(timeseries_json,'$.AIV') AS DOUBLE) AS AIV,"
           f" CAST(get_json_object(timeseries_json,'$.SALES_MIX_PERC') AS DOUBLE) AS SALES_MIX"
           f" FROM {TABLE_TRENDS} {where}"
           f" ORDER BY FISCAL_WEEK_NBR DESC LIMIT {week_limit * 50}")

    return _run(sql)


# ── HEATMAP (generic, kept for backward compat) ───────────────────────────────
def get_heatmap_data(payload: dict) -> dict:
    """Generic heatmap — routes to division/department/category based on level."""
    level = payload.get("level", "division")
    if level == "division":
        return get_division_data(payload)
    elif level == "department":
        return get_department_data(payload)
    elif level in ("category", "category-overview"):
        return get_category_data(payload)
    return get_division_data(payload)


# ── Runner ─────────────────────────────────────────────────────────────────────
def _flatten_display_data(rows: list) -> list:
    """
    Parse Display_data JSON column and promote every KPI key to top level.
    Mirrors data_service._flatten_display_data — needed so filter_api rows
    have SALES_P2, AGP_PCT_P2 etc. accessible directly (not buried in JSON).
    """
    import json
    FRACTION_FIELDS = {
        'AGP_PCT_P1','AGP_PCT_P2','MARKDOWN_PCT_P1','MARKDOWN_PCT_P2',
        'ECOM_MIX_P1','ECOM_MIX_P2','OWNBRAND_MIX_P1','OWNBRAND_MIX_P2',
    }
    out = []
    for row in rows:
        dd_raw = None
        for col in list(row.keys()):
            if col.lower() == 'display_data':
                dd_raw = row.pop(col)
                break
        for col in list(row.keys()):
            if col.lower() == 'drivers_explanation':
                row.pop(col)
        if dd_raw:
            try:
                dd = json.loads(dd_raw) if isinstance(dd_raw, str) else {}
                for k, v in dd.items():
                    try:
                        row[k] = float(v)
                    except (TypeError, ValueError):
                        row[k] = v
            except Exception:
                pass
        # Scale 0-1 fractions to percentages
        for field in FRACTION_FIELDS:
            if field in row:
                try:
                    v = float(row[field])
                    if v != 0 and abs(v) <= 1.5:
                        row[field] = round(v * 100, 6)
                except (TypeError, ValueError):
                    pass
        out.append(row)
    return out


def _run(sql: str) -> dict:
    if not is_configured():
        return {"rows": [], "row_count": 0, "sql": sql,
                "error": "Databricks not configured — check src/.env"}
    try:
        rows = execute(sql)
        rows = _flatten_display_data(rows)   # ← extract Display_data KPIs
        return {"rows": rows, "row_count": len(rows), "sql": sql, "error": None}
    except Exception as e:
        log.error("[filter_api] Failed: %s | SQL: %s", e, sql[:200])
        return {"rows": [], "row_count": 0, "sql": sql, "error": str(e)}

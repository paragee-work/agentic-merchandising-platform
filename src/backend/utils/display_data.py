"""
Shared display_data utilities — single source of truth for field mapping
and Display_data JSON parsing used across all route modules.
"""
import json
import re
import math
import decimal
import datetime

FIELD_MAP = {
    'NET_AMT':           ('SALES_P2',              'SALES_P1',              'SALES_PCT_CHG'),
    'ITEM_QTY':          ('UNITS_P2',              'UNITS_P1',              'UNITS_PCT_CHG'),
    'AGP_AMT':           ('AGP_DOLLAR_P2',         'AGP_DOLLAR_P1',         'AGP_DOLLAR_PCT_CHG'),
    'AGP_RATE':          ('AGP_PCT_P2',            'AGP_PCT_P1',            'AGP_PCT_CHG'),
    'DEADNET_COST':      ('DEADNET_COST_P2',       'DEADNET_COST_P1',       'DEADNET_COST_PCT_CHG'),
    'TOTAL_ALLOWANCES':  ('TOTAL_ALLOWANCES_P2',   'TOTAL_ALLOWANCES_P1',   None),
    'COST_OF_GOODS_AMT': ('COST_OF_GOODS_AMT_P2',  'COST_OF_GOODS_AMT_P1',  None),
    'TOTAL_MARKDOWN_AMT':('MARKDOWN_P2',            'MARKDOWN_P1',           'MARKDOWN_PCT_CHG'),
    'AIV':               ('AIV_P2',               'AIV_P1',                'AIV_PCT_CHG'),
}


def parse_display_data(raw) -> dict:
    """
    Parse the Display_data JSON column into a flat KPI dict.

    Handles two formats:
      Level/Values array: [{"Level":"Total","Values":[{"Field_Name":"NET_AMT",...}]}]
      Flat dict:          {"NET_AMT_P2": val, "NET_AMT_P1": val, ...}
      Already-parsed Python objects from the Databricks driver.
    """
    if raw is None:
        return {}
    out: dict = {}
    if isinstance(raw, dict):
        for fn, (p2k, p1k, _) in FIELD_MAP.items():
            p2_key = fn + '_P2'
            p1_key = fn + '_P1'
            if p2_key in raw:
                out[p2k] = raw[p2_key]
            if p1_key in raw:
                out[p1k] = raw[p1_key]
        return out

    if isinstance(raw, list):
        arr = raw
    else:
        raw_text = str(raw).strip()
        if not raw_text:
            return {}
        arr = json.loads(raw_text) if raw_text.startswith('[') else None

    if isinstance(arr, list):
        try:
            entry = next(
                (x for x in arr if isinstance(x, dict) and str(x.get('Level', '')).lower() == 'total'),
                arr[0] if arr and isinstance(arr[0], dict) else None,
            )
            if entry:
                for v in entry.get('Values', []):
                    fn = v.get('Field_Name', '')
                    if fn in FIELD_MAP:
                        p2k, p1k, chgk = FIELD_MAP[fn]
                        out[p2k] = v.get('Period2_Value')
                        out[p1k] = v.get('Period1_Value')
                        if chgk:
                            out[chgk] = v.get('%Change')
        except Exception:
            pass
    elif isinstance(raw_text, str) and raw_text.startswith('{'):
        try:
            d = json.loads(raw_text)
            for fn, (p2k, p1k, _) in FIELD_MAP.items():
                p2_key = fn + '_P2'
                p1_key = fn + '_P1'
                if p2_key in d:
                    out[p2k] = d[p2_key]
                if p1_key in d:
                    out[p1k] = d[p1_key]
        except Exception:
            pass
    return out


def nid(v) -> str:
    """Normalize any numeric ID to a clean integer string: 5.0→'5', '05'→'5'."""
    try:
        return str(int(float(str(v).strip()))) if str(v).strip() else ''
    except (ValueError, TypeError):
        return str(v or '').strip()


def clean_name(s) -> str:
    """Strip leading numeric prefix from display names: '5 – Beer' → 'Beer'."""
    return re.sub(r'^\d+\s*[–—\-]\s*', '', str(s or '').strip())


def looks_like_masked_item_name(value) -> bool:
    """Detect placeholder item labels such as 'Item 8' / 'ITEM 6'."""
    text = clean_name(value).strip().lower()
    return bool(re.fullmatch(r'item\s*#?\d+', text))


def pick_item_name(row: dict) -> str:
    """Prefer real item names and avoid masked placeholders like 'Item 8'."""
    candidates = (
        'ITEM_DESC', 'ITEM_NM', 'UPC_DESC', 'PRODUCT_NAME', 'PRODUCT',
        'UPC_ID_NAME', 'ITEM_NAME',
    )
    for key in candidates:
        value = row.get(key)
        cleaned = clean_name(value)
        if cleaned and not looks_like_masked_item_name(cleaned):
            return cleaned

    fallback = clean_name(row.get('UPC_ID_NAME') or row.get('ITEM_DESC') or row.get('UPC_DESC') or row.get('ITEM_NM') or row.get('PRODUCT'))
    if fallback and not looks_like_masked_item_name(fallback):
        return fallback

    upc = row.get('UPC_NBR') or row.get('CORPORATE_ITEM_CD') or row.get('ITEM_NBR') or row.get('CLASS_ID')
    return f"Item {upc}" if str(upc).strip() not in ('', '?') else 'Item'


def safe_json(v):
    """Return a JSON-serializable value (None for NaN/Inf/Decimal/date objects)."""
    if v is None:
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, decimal.Decimal):
        f = float(v)
        return None if (math.isnan(f) or math.isinf(f)) else f
    if isinstance(v, (int, float)):
        return None if (math.isnan(v) or math.isinf(v)) else v
    if isinstance(v, (datetime.date, datetime.datetime)):
        return str(v)
    return v if isinstance(v, str) else str(v)

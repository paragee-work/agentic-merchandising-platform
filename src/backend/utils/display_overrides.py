"""Temporary UI display-name overrides.

These do not mutate source data in Databricks. They only normalize row labels
before the dashboard renders them.
"""

from __future__ import annotations


POPCORN_CLASS_NAME = "Microwave Popcorn"
POPCORN_BRAND_NAME = "Orville Redenbacher's"
POPCORN_ITEM_DESC = "Orville Redenbacher's Butter Microwave Popcorn, 3 Count"


def _text(row: dict, *keys: str) -> str:
    for key in keys:
        value = row.get(key)
        if value not in (None, ''):
            return str(value).strip()
    return ''


def _norm_id(value) -> str:
    text = str(value or '').strip()
    if not text:
        return ''
    try:
        return str(int(float(text)))
    except (TypeError, ValueError):
        return text.lower()


def _is_popcorn_category(row: dict) -> bool:
    category = _text(row, 'CATEGORY', 'Category', 'CATEGORY_ID_NAME', 'cat_name')
    dept_id = _norm_id(_text(row, 'DEPARTMENT_ID', 'dept_id'))
    cat_id = _norm_id(_text(row, 'CATEGORY_ID', 'cat_id'))
    return 'popcorn' in category.lower() or (dept_id == '3' and cat_id == '4')


def apply_display_overrides(row: dict) -> dict:
    """Apply temporary label overrides for known demo rows."""
    if not isinstance(row, dict) or not _is_popcorn_category(row):
        return row

    class_id = _norm_id(_text(row, 'CLASS_ID', 'class_id'))
    brand_id = _norm_id(_text(row, 'BRAND_ID', 'brand_id'))
    brand = _text(row, 'BRAND', 'brand', 'BRAND_DISPLAY')
    item_id = _norm_id(_text(row, 'ITEM_ID', 'item_id', 'ITEM_NBR', 'item_nbr', 'CORPORATE_ITEM_CD', 'UPC_NBR'))

    if class_id == '4':
        row['CLASS'] = POPCORN_CLASS_NAME
        row['Class'] = POPCORN_CLASS_NAME
        row['CLASS_ID_NAME'] = POPCORN_CLASS_NAME

    if brand_id == '2' or brand.lower() == 'brand 2':
        row['BRAND'] = POPCORN_BRAND_NAME
        row['brand'] = POPCORN_BRAND_NAME
        row['BRAND_DISPLAY'] = POPCORN_BRAND_NAME

    if item_id == '1':
        row['ITEM_DESC'] = POPCORN_ITEM_DESC
        row['product'] = POPCORN_ITEM_DESC
        row['PRODUCT'] = POPCORN_ITEM_DESC
        row['UPC_ID_NAME'] = POPCORN_ITEM_DESC

    return row


def apply_display_overrides_to_rows(rows: list[dict]) -> list[dict]:
    return [apply_display_overrides(row) for row in (rows or [])]

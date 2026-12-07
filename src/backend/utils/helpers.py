"""
Shared helper constants and functions used across all route modules.
"""

PERIODS = ['last_52_weeks', 'last_26_weeks', 'last_12_weeks', 'year_to_date']

PERIOD_LABELS = {
    'last_52_weeks': 'L52W',
    'last_26_weeks': 'L26W',
    'last_12_weeks': 'L12W',
    'year_to_date':  'YTD',
}

COMPARISON_LABELS = {
    'previous_52weeks':        'Prev 52W',
    'previous_26weeks':        'Prev 26W',
    'previous_12weeks':        'Prev 12W',
    'previous_year_to_date':   'Prev YTD',
}

_AGG_DEPT_IDS = {'', 'all departments id'}


def best_period(rows: list, id_field: str) -> tuple:
    """
    Return (unique_rows, period_key) for the best available period in `rows`.
    Skips Division-level summary rows and 'All Departments ID' aggregates.
    """
    def _is_valid(r):
        dept  = str(r.get('DEPARTMENT_ID', '')).strip()
        level = str(r.get('level', '')).strip()
        return dept.lower() not in _AGG_DEPT_IDS and level != 'Division'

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
    # Fallback — any unique valid rows
    seen, out = set(), []
    for r in rows:
        if _is_valid(r):
            k = str(r.get(id_field, '')).strip()
            if k and k not in seen:
                seen.add(k)
                out.append(r)
    return out[:20], ''


def build_dept_list(rows: list) -> list:
    """Build a sorted [{id, name}] list for the department filter panel."""
    seen: dict = {}
    out = []
    for r in rows:
        did = str(r.get('DEPARTMENT_ID', '')).strip()
        dn  = str(r.get('Department', '')).strip()
        if did and did.lower() not in _AGG_DEPT_IDS and did not in seen:
            seen[did] = True
            out.append({'id': did, 'name': dn})
    out.sort(key=lambda x: int(x['id']) if x['id'].isdigit() else 99)
    return out


def sort_by_id(lst: list) -> list:
    """Sort a list of {id, ...} dicts numerically by their 'id' field."""
    return sorted(lst, key=lambda x: int(str(x['id'])) if str(x.get('id', '')).isdigit() else 9999)

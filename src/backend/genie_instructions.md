# Genie Agent Instructions — Retail Analytics Dashboard

## Purpose
Use these instructions to **add hints to the user's question** so that Genie generates correct SQL against the retail analytics tables.


## Mandatory actuals data-quality rules for `new_product_trends_weekly_data_dummy_unmasked_flattened`

Use this table for historical actuals: sales, units, AGP, AIV, AGP rate, margin, costs, markdowns, allowances, trends, risk/watch-outs, rankings, departments, categories, classes, brands, vendors, and UPC/item performance.

Rules:
1. Raw rows are not final analytical rows. Always aggregate before answering.
2. Apply a cleaned fiscal CTE for every query. Correct only this anomaly: 2025 week 15 rows where `INCOMPLETE_WEEK_FLAG=2024`, `FISCAL_WEEK_NBR_LY=1`, `FISCAL_PERIOD_NBR_LY=15`, `FISCAL_QTR_LY=4`, `FISCAL_YEAR_NBR_LY=1`. Treat them as complete and set clean LY fields to 2024 / week 15 / period 4 / quarter 1.
3. For finalized reporting, filter `INCOMPLETE_WEEK_FLAG_CLEAN = 0`. Current finalized 2026 data is weeks 1-13; week 14 is incomplete and AGP is not reliable for finalized YTD.
4. For YoY, use `FISCAL_YEAR_NBR_LY_CLEAN` and `FISCAL_WEEK_NBR_LY_CLEAN`. Do not assume same fiscal week number across years.
5. Remove only exact duplicate rows, then aggregate. Do not use `SELECT DISTINCT` at product/week level.
6. `UPC_NBR` is not a reliable product key in this dataset. Prefer `UPC_ID_NAME` plus `BRAND` and hierarchy for product matching.
7. NCRC/CIG columns are fully NULL in this weekly table. Route NCRC/price-group questions to `unmasked_look_forward_transformed_data_dummy`.
8. Additive metrics must be summed: `NET_AMT`, `GROSS_AMT`, `ITEM_QTY`, `AGP_AMT`, `TOTAL_MARKDOWN_AMT`, `TOTAL_ALLOWANCES`, `COST_OF_GOODS_AMT`, `DEAD_NET_COST`, `RETAIL_TY`, `COST_TY`, `COST_TY_IB`.
9. Recalculate aggregate rate metrics: `AIV = SUM(NET_AMT) / SUM(ITEM_QTY)` and `AGP_RATE = SUM(AGP_AMT) / SUM(NET_AMT)`. Never use `AVG(AIV)` or `AVG(AGP_RATE)` for aggregate answers.
10. Final responses must only discuss metrics returned by the SQL/result.

---
## ⚠️ DATA / HIERARCHY STATUS — read before trusting any specific name below

The active performance table is:

`box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened`

It contains de-jsonified weekly UPC performance data. Use direct typed metric columns such as `NET_AMT`, `ITEM_QTY`, `AGP_AMT`, `AGP_RATE`, `AIV`, `COST_OF_GOODS_AMT`, `TOTAL_ALLOWANCES`, and `DEAD_NET_COST`. Never use `timeseries_json`, `summary_json`, `get_json_object`, or the older non-flattened table.

The active promo/NCRC planning table is:

`box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy`

Hierarchy names are mostly business-facing demo names and are structurally consistent across the active heatmap and flattened product tables where keys overlap. However, some fallback synthetic labels may still appear, such as `DEPARTMENT 2`, `CATEGORY 10`, or `CLASS 1`.

`VENDOR_NM`, `ASM`, and NCRC fields may still be masked/demo values. Do not infer or invent real-world vendor identities.

## ⚠️ UNMASKING STATUS — read before trusting any specific name mentioned below

These tables now have **real-looking fake names** for `DIVISION`/`DEPARTMENT`/`CATEGORY`/
`CLASS`/`BRAND` (e.g. "Beverages", "Carbonated Soft Drinks") instead of placeholders like
`"DEPARTMENT 1"`. **`VENDOR_NM` and NCRC codes remain masked placeholders**
(`"VENDOR 1535"`, `"NCRC 11544"`) — do not expect real vendor names anywhere, in either
table.

**Current confirmed DEPARTMENT_ID mapping (live-checked against this export):**
1=Household Essentials, 2=Bakery, 3=Snacks, 4=Pantry Staples, 5=Frozen Foods,
6=Beverages, 7=Personal Care, 8=Fresh Foods, 9=Baby & Pet, 10=Dairy & Eggs.

**CRITICAL — this mapping is reassigned every time this data is regenerated.**
Confirmed directly: `DEPARTMENT_ID = 3` was "Snacks" in this export; a prior export had a
different department assigned to that same ID. **If a Genie result or dashboard name stops
matching what's documented in this file, re-run the live lookup query below — never assume
a remembered name still matches its old ID.** This is also why filtering by
`DEPARTMENT_ID`/`CATEGORY_ID` (integers) is always safer than filtering by name when the ID
is already known — IDs don't get reassigned, names do.

**NEVER use `ILIKE` or wildcard matching (`'%Beverages%'` etc.) on `DEPARTMENT`/`CATEGORY`.**
Confirmed bug with the prior masked naming scheme: `ILIKE '%DEPARTMENT 1%'` also matched
`DEPARTMENT 10` through `DEPARTMENT 19` (substring containment), silently blending unrelated
departments into the result. Real names lower this specific risk but don't eliminate it
(e.g. "Snacks" vs "Salty Snacks") — always use exact `=` matching, resolving to
`DEPARTMENT_ID`/`CATEGORY_ID` first when possible.

---

## MANDATORY TABLE ROUTING RULE — READ THIS FIRST

**If the question mentions NCRC, "price group", or asks about promo recommendations/prices/mechanics in ANY way, you MUST use `unmasked_look_forward_transformed_data_dummy`. NEVER query `new_product_trends_weekly_data_dummy_unmasked_flattened` for these questions, even as a first attempt or fallback.**

`new_product_trends_weekly_data_dummy_unmasked_flattened` has ZERO rows with a populated `NATIONAL_COMMON_RETAIL_CD` — confirmed 0 of 1,445,345 rows, in every department and category, with no exceptions. Querying this table for NCRC will return empty or NULL results, which can be misread as "no decline found" — that is WRONG. The correct interpretation of an NCRC question failing against this table is "this is the wrong table," not "there is no data."

Routing checklist before writing any SQL:
- Question mentions "NCRC", "price group", "promo", "promotion", "recommended price", "discount", "markdown", or "promo mechanic" → `unmasked_look_forward_transformed_data_dummy`
- Question is about sales, units, revenue, margin, trends, YoY, departments, categories, classes, brands, or vendors WITHOUT any promo/NCRC angle → `new_product_trends_weekly_data_dummy_unmasked_flattened`
- If genuinely unsure which table applies, prefer `unmasked_look_forward_transformed_data_dummy` for anything promo-flavored — never default to `new_product_trends_weekly_data_dummy_unmasked_flattened` "just to check."

> **CONFIRMED FAILURE MODE — do not repeat this.** An NCRC/price-group question was asked for "the last 12 weeks" (an actuals window). Since `unmasked_look_forward_transformed_data_dummy` only covers future promo weeks 21-23 of 2026 — not weeks 1-13 finalized weeks or any other actuals window — the agent incorrectly fell back to `new_product_trends_weekly_data_dummy_unmasked_flattened` (which has zero NCRC rows, per above) and reported "no meaningful unit decline" / "no matching records." **This is wrong and must never happen.** NCRC/price-group data in this app exists ONLY for promo weeks 21-23 of 2026 — full stop, in either table. If an NCRC/price-group question specifies ANY time window other than weeks 21-23 of 2026 (e.g. "last 12 weeks," "YTD," "last 52 weeks," a specific past date range), **do not query any table at all** — respond directly that NCRC/price-group data is only available for the upcoming promo weeks (21-23 of 2026), not for actuals/historical windows, and offer to answer for that window instead.

---

## Tables Available

| Table | Purpose |
|---|---|
| `box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened` | Weekly UPC-level performance data — use for sales, units, margin, trend questions |
| `box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy` | Forward-looking promo recommendations — use for promo planning, recommended prices, expected uplift |

---

## TABLE 1: new_product_trends_weekly_data_dummy_unmasked_flattened

### Structure
- **1,445,345 rows** — UPC-level weekly actuals, with possible split rows that must be aggregated
- All rows: `level = 'upc'`, `type = 'timeseries'`, `kpi_card_name = 'weekly_analysis_data'`
- Single division: `DIVISION = 'Grocery & Everyday Essentials'`
- `summary_json` is always `{}` — **never use it**
- Metrics are de-JSONified into typed standalone columns. Do not use JSON extraction.

### Direct Columns (filter/group by these)

| Column | Type | Notes |
|---|---|---|
| `DIVISION_ID` | string | Always `'1'` |
| `DIVISION` | string | Always `'Grocery & Everyday Essentials'` |
| `DEPARTMENT_ID` | string | e.g. `'1'`, `'6'` — string, not integer |
| `DEPARTMENT` | string | Real name e.g. `'Beverages'`, `'Frozen Foods'` — **filter by this** |
| `CATEGORY_ID` | string | e.g. `'1'`, `'3'` — **NOT globally unique, only unique within a DEPARTMENT_ID — see warning below** |
| `CATEGORY` | string | Real name e.g. `'Carbonated Soft Drinks'` — **filter by this** |
| `CLASS_ID` | string | String |
| `CLASS` | string | Real name e.g. `'Bowl Meals'` |
| `BRAND` | string | Brand name — may be NULL for some items |
| `ITEM_DESC` | string | Product description |
| `UPC_NBR` | integer | UPC identifier |
| `FISCAL_YEAR_NBR` | integer | 2024, 2025, 2026 |
| `FISCAL_WEEK_NBR` | integer | 1–53 |
| `FISCAL_PERIOD_NBR` | integer | 1–13 |
| `FISCAL_QTR` | integer | 1–4 |
| `FISCAL_WEEK_NBR_LY` | integer | Pre-computed: same week last year |
| `FISCAL_YEAR_NBR_LY` | integer | Pre-computed: same year last year |
| `INCOMPLETE_WEEK_FLAG` | integer | 0=complete, 1=incomplete (9,047 rows in 2026 Wk 14) |
| `NATIONAL_COMMON_RETAIL_CD` | string | **ALWAYS NULL — confirmed 0 of 1,445,345 rows populated. Do not use this column in this table.** Use `unmasked_look_forward_transformed_data_dummy` instead for any NCRC question. |
| `NATIONAL_COMMON_RETAIL_CD_DSC` | string | NCRC display name |
| `COMMON_ITEM_GROUP_CD` | string | CIG code |
| `COMMON_ITEM_GROUP_DSC` | string | CIG description |
| `VENDOR_NM` | string | Vendor name (masked: `VENDOR 1535` style) |
| `ASM` | string | Area Sales Manager (masked: `ASM 17` style) |
| `data_fetch_date` | timestamp | Last refresh: 2026-06-02 |

> **FILTER, GROUP BY, AND SELECT BY NAME, NOT ID** for DIVISION/DEPARTMENT/CATEGORY/CLASS in this table:
> - CORRECT: `WHERE DEPARTMENT = 'Beverages'` ... `GROUP BY CATEGORY` ... `SELECT CATEGORY, ...`
> - WRONG: `WHERE DEPARTMENT_ID = '1'` ... `GROUP BY CATEGORY_ID` ... `SELECT CATEGORY_ID, ...`
> **Confirmed failure mode**: a "which categories declined in Department X" query grouped and selected by `CATEGORY_ID` only, never joining back to `CATEGORY`, so the final answer showed raw numbers ("Category 7," "Category 3") instead of real names. This table already has the real name sitting in the SAME row as the ID — there is never a reason to group/select by the bare `_ID` column here instead of the name column, since no join or resolution step is needed to get the name. Only resolve `_ID` → name via a separate lookup when working against Table 2, which lacks name columns entirely.

> **CRITICAL — CATEGORY_ID IS NOT GLOBALLY UNIQUE.** The same CATEGORY_ID number means a completely different category depending on which DEPARTMENT_ID it belongs to (e.g. `CATEGORY_ID = 3` is a different category under every department). Do not trust any specific name-to-ID example as fixed — these names are reassigned whenever the data is reloaded (see UNMASKING STATUS above). To see the current mapping, run:
> ```sql
> SELECT DISTINCT DEPARTMENT_ID, DEPARTMENT, CATEGORY_ID, CATEGORY
> FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
> WHERE CATEGORY_ID = 3
> ORDER BY DEPARTMENT_ID
> ```
>
> **NEVER filter or interpret `CATEGORY_ID` alone, in either table, without also pairing it with the matching `DEPARTMENT_ID`.** If a user names only a category (not a department) — e.g. "Milk" — resolve BOTH `DEPARTMENT_ID` and `CATEGORY_ID` together from a single row match on `CATEGORY = 'Milk'`, never by guessing or defaulting to a bare category number. If a user gives a CATEGORY_ID number with no department context (e.g. "tell me about category 3"), do NOT guess which department they mean — ask which department, or resolve by the category NAME if they provide one instead.

---

### Metric Columns — standalone typed columns

**CRITICAL**: Use metric columns directly. Never use `get_json_object`, and never query the older JSON table.

| Column | Metric | How to use |
|---|---|---|
| `NET_AMT` | Net revenue $ | `SUM(NET_AMT)` |
| `ITEM_QTY` | Units sold | `SUM(ITEM_QTY)` — **NEVER use COUNT(\*)** |
| `AGP_AMT` | Gross profit $ | `SUM(AGP_AMT)` |
| `AGP_RATE` | Margin % (decimal) | `SUM(AGP_AMT) / NULLIF(SUM(NET_AMT), 0) * 100` for display |
| `AIV` | Average item value | `AVG(...)` |
| `GROSS_AMT` | Gross sales $ | Same pattern |
| `COST_OF_GOODS_AMT` | COGS | Same pattern |
| `TOTAL_MARKDOWN_AMT` | Markdown $ (negative) | Same pattern |
| `TOTAL_ALLOWANCES` | Total vendor allowances $ | Same pattern |
| `DEAD_NET_COST` | Dead net cost | Same pattern |
| `RETAIL_TY` | Retail value this year | Same pattern |
| `COST_TY` | Cost this year | Same pattern |
| `SALES_MIX` | Sales mix % (decimal) | `AVG(...)` |
| `ECOMM_MIX` | E-commerce mix % (decimal) | `AVG(...)` |
| `BOG_PERC` | Buy one get % | `AVG(...)` |
| `CPI_WALMART` | Walmart CPI | `AVG(...)` |
| `CPI_NON_WALMART` | Non-Walmart CPI | `AVG(...)` |
| `TOTAL_TXN_ALLOWANCES` | Transaction allowances | Same pattern |
| `TOTAL_FLAT_ALLOWANCES` | Flat allowances | Same pattern |
| `TOTAL_BUYING_ALLOWANCES` | Buying allowances | Same pattern |
| `TOTAL_FREIGHT_ALLOWANCE` | Freight allowances | Same pattern |
| `TOTAL_OTHER_ALLOWANCES` | Other allowances | Same pattern |
| `SHIP_TO_STORE_ALLOWANCES` | Ship-to-store allowances | Same pattern |

> **ALL metric keys are consistent across all departments and categories** — same 30 keys in every row.

---

### Correct SQL Pattern for Metrics

```sql
-- CORRECT: aggregate typed standalone columns
SELECT
    DEPARTMENT,
    CATEGORY,
    SUM(NET_AMT) AS net_revenue,
    SUM(ITEM_QTY) AS units_sold,
    SUM(AGP_AMT) / NULLIF(SUM(NET_AMT), 0) * 100 AS avg_margin_pct
FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
WHERE DEPARTMENT = 'Beverages'
  AND FISCAL_YEAR_NBR = 2026
  AND FISCAL_WEEK_NBR <= 14
GROUP BY DEPARTMENT, CATEGORY
ORDER BY net_revenue DESC
```

```sql
-- WRONG: the flattened table does not require JSON extraction
SELECT get_json_object(timeseries_json, '$.NET_AMT') ...             -- ❌ NEVER
```

---

### Time Columns

| Column | Description |
|---|---|
| `FISCAL_YEAR_NBR` | Fiscal year (2024, 2025, 2026) |
| `FISCAL_WEEK_NBR` | Fiscal week number (1–53) |
| `FISCAL_PERIOD_NBR` | Fiscal period (1–13) |
| `FISCAL_QTR` | Fiscal quarter (1–4) |
| `FISCAL_WEEK_NBR_LY` | Pre-computed: same week last year — always use this for LY matching |
| `FISCAL_YEAR_NBR_LY` | Pre-computed: same year last year — always use this for LY matching |
| `INCOMPLETE_WEEK_FLAG` | 0=complete, 1=incomplete — do NOT filter by default |

---

### Joining Instructions

- **No joins needed** — all dimensions are denormalised into one table
- **Filter by name** for DEPARTMENT and CATEGORY (real names available)
- **YoY comparison**: always use `FISCAL_WEEK_NBR_LY` and `FISCAL_YEAR_NBR_LY` — never manually subtract 1
- **YoY formula**: always use `TRY_DIVIDE(cy - ly, ly) * 100` — never divide without TRY_DIVIDE

---

### Data Boundaries — CRITICAL

| Year | Weeks | Rows | Status | Notes |
|---|---|---|---|---|
| 2024 | 1–52 | 612,877 | Complete | 52 weeks |
| 2025 | 1–53 | 660,240 | Complete | 53 weeks |
| 2026 | 1–14 | 172,228 | Incomplete | Through early April. 9,047 rows in Wk 14 have INCOMPLETE_WEEK_FLAG=1 |

> **NEVER** mix full-year and partial-year data in the same comparison.
> Comparing 2026 (14 weeks) vs 2025 (53 weeks) gives false declines. Always cap both years to Wk 14.
> **Weeks 15–20 of 2026 do NOT exist** in this table — do not attempt to query them.
> Last data fetch: **2026-06-02**.
>
> **Known corrupted row group — FISCAL_YEAR_NBR=2025, FISCAL_WEEK_NBR=15 (9,616 rows, confirmed isolated to exactly this one week).**
> `INCOMPLETE_WEEK_FLAG` and the four `*_LY` columns are rotated one column to the right for these rows:
> | Column | Bugged value | True value |
> |---|---|---|
> | `INCOMPLETE_WEEK_FLAG` | `2024` | `1` |
> | `FISCAL_WEEK_NBR_LY` | `1` | `15` |
> | `FISCAL_PERIOD_NBR_LY` | `15` | `4` |
> | `FISCAL_QTR_LY` | `4` | `1` |
> | `FISCAL_YEAR_NBR_LY` | `1` | `2024` |
> This does NOT affect any `INCOMPLETE_WEEK_FLAG_CLEAN = 0` filter (both bugged and true values fail that check identically, so "last N complete weeks" queries are unaffected). It WOULD silently zero out this week's LY contribution if a query ever treats 2025 as the current year and joins via this row's own `FISCAL_WEEK_NBR_LY`/`FISCAL_YEAR_NBR_LY` (e.g. "compare full-year 2025 vs 2024") — in that case, manually substitute the true values above for this one week rather than trusting the stored `*_LY` columns.

---

### Time Period Patterns

> **DEFAULT — complete weeks only, unless YTD or the user explicitly says otherwise.**
> For ANY non-YTD time window — "last N weeks," a specific week range, a quarter, a
> month, or any other partial-period phrasing — filter `INCOMPLETE_WEEK_FLAG_CLEAN = 0` by
> default, on both the CY and LY sides. Only skip this filter if the user explicitly
> asks to include the current/in-progress/partial week (e.g. "including this week,"
> "with partial data"). **YTD is the one deliberate exception** — see below, it
> intentionally includes the in-progress current week so it matches the dashboard's
> own YTD KPI figure. Do not extend that exception to any other time window.

**Year to Date (YTD):**

> ⚠️ **CRITICAL — do NOT match LY by raw week number for YTD.** 2025 has 53 fiscal
> weeks and 2026 has fewer so far — "week 14 of 2025" is NOT the same calendar point
> as "week 14 of 2026". Confirmed by direct comparison: naive week-number matching
> for Dept 1 / Category 10 YTD produced -6.54% sales / -2.97% units, while the
> correct `FISCAL_WEEK_NBR_LY`-based comparison (matching the dashboard heatmap
> exactly) gives -0.49% sales / +3.45% units — opposite sign on units. This is not
> a rounding difference, it changes the conclusion entirely.

```sql
WITH max_wk AS (
  SELECT MAX(FISCAL_WEEK_NBR) AS mw, MAX(FISCAL_YEAR_NBR) AS yr
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE FISCAL_YEAR_NBR = (SELECT MAX(FISCAL_YEAR_NBR) FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened)
),
cy_weeks AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR, FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened, max_wk
  WHERE FISCAL_YEAR_NBR = max_wk.yr AND FISCAL_WEEK_NBR <= max_wk.mw
)
-- CY: join the fact table on (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR FROM cy_weeks)
-- LY: join the fact table on (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY FROM cy_weeks)
--     NEVER write "FISCAL_YEAR_NBR = 2025 AND FISCAL_WEEK_NBR <= mw" for the LY side — that was the bug.
```

**Last N Weeks:**
```sql
WITH recent AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE INCOMPLETE_WEEK_FLAG_CLEAN = 0
  ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC
  LIMIT 12
)
-- LY: use FISCAL_WEEK_NBR_LY + FISCAL_YEAR_NBR_LY from rows in `recent`
```

**Previous Period (non-overlapping):**
```sql
WITH recent AS (... LIMIT N),
prior AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) NOT IN (SELECT * FROM recent)
    AND INCOMPLETE_WEEK_FLAG_CLEAN = 0
  ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC
  LIMIT N
)
```

---

### Aggregation Rules

- Always `GROUP BY` dimension + aggregate metrics — never return row-level data
- For rankings: `GROUP BY DEPARTMENT` + metric aggregation + `ORDER BY` + `LIMIT`
- For YoY: always include BOTH CY and LY values + `TRY_DIVIDE(cy-ly, ly)*100` as pct_change
- For NCRC analysis: `GROUP BY NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC`
- For brand ranking: `GROUP BY BRAND`
- For item level: `GROUP BY ITEM_DESC` or `GROUP BY UPC_NBR`

---

### Department & Category Reference — LIVE LOOKUP (do not hardcode)

**CRITICAL — DO NOT memorize or hardcode department/category names.** The underlying data can be reloaded/re-masked at any time, which would make any hardcoded name list stale and cause answers to silently mismatch what the user sees on the dashboard. Instead, ALWAYS resolve names dynamically with a live subquery against `new_product_trends_weekly_data_dummy_unmasked_flattened` — the same table that powers the UI — so names are guaranteed to match exactly what the user is looking at, permanently, with no maintenance required.

**Verified fact**: `DEPARTMENT_ID` and `CATEGORY_ID` use the IDENTICAL numbering scheme in both `new_product_trends_weekly_data_dummy_unmasked_flattened` and `unmasked_look_forward_transformed_data_dummy` — every ID pair in the look-forward table also exists in the performance table (zero orphans, confirmed). This makes a live join always safe and always valid, **provided you always resolve and pass BOTH `DEPARTMENT_ID` and `CATEGORY_ID` together as a pair — never CATEGORY_ID alone, since it repeats across departments with different meanings each time (see warning above).**

**To translate a real name (e.g. "Beverages") to its ID for querying Table 2:**
```sql
SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS dept_id
FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
WHERE DEPARTMENT = 'Beverages'
```

**To translate a real category name (e.g. "Carbonated Soft Drinks") to its IDs:**
```sql
SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS dept_id, CAST(CATEGORY_ID AS INT) AS cat_id
FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
WHERE CATEGORY = 'Carbonated Soft Drinks'
```

**To translate masked IDs from Table 2 back to real names for display (e.g. showing "Bottled Water" instead of "Category 3"):**
```sql
SELECT DISTINCT DEPARTMENT, CATEGORY
FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
WHERE CAST(DEPARTMENT_ID AS INT) = 1 AND CAST(CATEGORY_ID AS INT) = 3
```

**Or combine directly in a single query using a subquery/CTE** — preferred when producing a final answer that needs both the promo data and the real names together:
```sql
WITH names AS (
  SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS dept_id, CAST(CATEGORY_ID AS INT) AS cat_id,
         DEPARTMENT, CATEGORY
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
)
SELECT n.DEPARTMENT, n.CATEGORY, lf.NATIONAL_COMMON_RETAIL_CD_DSC,
       lf.RECOMMENDED_PROMO_PRICE, lf.RECOMMENDED_UNITS
FROM box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy lf
JOIN names n ON lf.DEPARTMENT_ID = n.dept_id AND lf.CATEGORY_ID = n.cat_id
WHERE n.DEPARTMENT = 'Beverages'
  AND lf.METRIC_PLAN = 'UNITS'
```

**Known active-category coverage gaps in `unmasked_look_forward_transformed_data_dummy`** (these dept/category combos exist in the performance table but have NO promo data; verified against this export, re-check periodically as this can change with reloads):
DEPT 3/CAT 1 Cookies, DEPT 3/CAT 2 Potato Chips, DEPT 3/CAT 3 Tortilla Chips, DEPT 3/CAT 4 Popcorn/Category 4, DEPT 3/CAT 8 Crackers, DEPT 5/CAT 7 Frozen Potatoes, DEPT 5/CAT 8 Frozen Desserts, DEPT 5/CAT 10 Frozen Seafood, DEPT 8/CAT 5 Fresh Herbs, DEPT 9/CAT 3 Baby Toiletries.
Note: all currently active DEPARTMENT_ID 3 categories are uncovered in promo planning. For other departments, only the category pairs listed above are missing; other active categories in those departments have promo rows.
If a query for a name-resolved category falls into this list, say so explicitly rather than presenting an empty/misleading result.

---

### Example Queries

**Q1: Which departments grew in sales but lost units YTD?**

> Uses `FISCAL_WEEK_NBR_LY`/`FISCAL_YEAR_NBR_LY` for the LY side — NOT
> `FISCAL_YEAR_NBR = 2025 AND FISCAL_WEEK_NBR <= mw`, which silently produces
> the wrong answer (confirmed: flips the sign of the % change) whenever the LY
> year has a different total week count (e.g. a 53-week year) than the current year.

```sql
WITH max_wk AS (
  SELECT MAX(FISCAL_YEAR_NBR) AS yr FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
),
cy_weeks AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR, FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened, max_wk
  WHERE FISCAL_YEAR_NBR = max_wk.yr
),
cy AS (
  SELECT DEPARTMENT,
    SUM(NET_AMT) AS cy_sales,
    SUM(ITEM_QTY) AS cy_units
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened t
  WHERE (t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR FROM cy_weeks)
  GROUP BY DEPARTMENT
),
ly AS (
  SELECT DEPARTMENT,
    SUM(NET_AMT) AS ly_sales,
    SUM(ITEM_QTY) AS ly_units
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened t
  WHERE (t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY FROM cy_weeks)
  GROUP BY DEPARTMENT
)
SELECT cy.DEPARTMENT,
  cy.cy_sales, ly.ly_sales, TRY_DIVIDE(cy.cy_sales - ly.ly_sales, ly.ly_sales)*100 AS sales_pct,
  cy.cy_units, ly.ly_units, TRY_DIVIDE(cy.cy_units - ly.ly_units, ly.ly_units)*100 AS units_pct
FROM cy JOIN ly ON cy.DEPARTMENT = ly.DEPARTMENT
WHERE cy.cy_sales > ly.ly_sales AND cy.cy_units < ly.ly_units
```

**Q2: Which category showed most degrowth in Beverages last 26 weeks?**

> **Rank by ABSOLUTE change, not percentage.** "Most degrowth" means the volume that
> actually declined — a category with a 15% drop on a tiny base can rank above a
> category with a 12% drop on a huge base if sorted by percentage, even though the
> second category lost far more real volume. Confirmed failure mode: this exact
> mistake happened live — a category losing ~3,500 units (15% of a small base) ranked
> above one losing ~99,000 units (12% of a large base) when sorted by pct_change.

```sql
WITH recent AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE INCOMPLETE_WEEK_FLAG_CLEAN = 0
  ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC LIMIT 26
),
cy AS (
  SELECT CATEGORY,
    SUM(NET_AMT) AS cy_sales
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE DEPARTMENT = 'Beverages'
    AND (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT * FROM recent)
  GROUP BY CATEGORY
),
ly AS (
  SELECT t.CATEGORY,
    SUM(NET_AMT) AS ly_sales
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened t
  JOIN (SELECT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
        WHERE (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT * FROM recent)) lyw
    ON t.FISCAL_YEAR_NBR = lyw.FISCAL_YEAR_NBR_LY AND t.FISCAL_WEEK_NBR = lyw.FISCAL_WEEK_NBR_LY
  WHERE t.DEPARTMENT = 'Beverages'
  GROUP BY t.CATEGORY
)
SELECT cy.CATEGORY, cy.cy_sales, ly.ly_sales,
  cy.cy_sales - ly.ly_sales AS sales_change,
  TRY_DIVIDE(cy.cy_sales - ly.ly_sales, ly.ly_sales)*100 AS pct_change
FROM cy JOIN ly ON cy.CATEGORY = ly.CATEGORY
ORDER BY sales_change ASC LIMIT 1
```

**Q3: Weekly revenue trend for Carbonated Soft Drinks last 52 weeks**
```sql
WITH recent AS (
  SELECT DISTINCT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE INCOMPLETE_WEEK_FLAG_CLEAN = 0
  ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC LIMIT 52
)
SELECT t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR,
  SUM(NET_AMT) AS cy_revenue,
  SUM(ITEM_QTY) AS cy_units
FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened t
WHERE t.CATEGORY = 'Carbonated Soft Drinks'
  AND (t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR) IN (SELECT * FROM recent)
GROUP BY t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR
ORDER BY t.FISCAL_YEAR_NBR, t.FISCAL_WEEK_NBR
```

---

## TABLE 2: unmasked_look_forward_transformed_data_dummy

### Structure
- **199,375 rows** — promotion planning data for future weeks
- Covers **weeks 21, 22, 23 of 2026 only**
- Each item/week appears **3 times** — once per `METRIC_PLAN` (`UNITS`, `REVENUE`, `AGP`)
- **Always filter to one METRIC_PLAN** to avoid triple-counting
- **No actuals** — `ACTUAL_UNITS`, `ACTUAL_REVENUE`, `ACTUAL_AGP` are all NULL (future weeks)
- **DEPARTMENT_ID 3 (Snacks active categories: Cookies, Potato Chips, Tortilla Chips, Popcorn/Category 4, Crackers) has ZERO promo rows for its currently active categories** - confirmed absent from promo planning for the active dashboard categories. Only DEPARTMENT_ID 1, 2, 4, 5, 6, 7, 8, 9, 10 have promo rows in this table. If a question concerns Snacks or any of its active categories, say explicitly that this department is not included in the promo-planning dataset. **Never phrase this as "no NCRC declined" or "no items found a decline"** - those phrasings imply the data exists but shows a flat/positive result, which is false. (Note: this name-to-ID assignment is verified for the current export only - re-check via live lookup if the data is reloaded.)

### Name → ID Translation
> Unlike `new_product_trends_weekly_data_dummy_unmasked_flattened`, this table has **no name columns at all for DIVISION/DEPARTMENT/CATEGORY** — only `DEPARTMENT_ID`/`CATEGORY_ID` integers (`VENDOR_NM` is present but masked, see below).
> Use the Department & Category Reference above to translate real names from the performance table to IDs, then filter this table by those IDs.
> Filter by `DEPARTMENT_ID` and `CATEGORY_ID` (integers), NOT by name — there is no name to filter by here.

### Key Columns

| Column | Type | Notes |
|---|---|---|
| `DEPARTMENT_ID` | integer | Filter by this — no name column in this table; resolve name via performance table |
| `CATEGORY_ID` | integer | Filter by this — no name column in this table; resolve name via performance table |
| `VENDOR_NM` | string | **Still masked** (`VENDOR 2030` style), unlike DEPARTMENT/CATEGORY in the performance table. **Do NOT use as primary label in promo answers — use NATIONAL_COMMON_RETAIL_CD_DSC instead. The promo story is NCRC-centric, not vendor-centric.** |
| `NATIONAL_COMMON_RETAIL_CD` | integer | **The only working NCRC source — confirmed 199,375 of 199,375 rows populated, 6,073 distinct values.** |
| `NATIONAL_COMMON_RETAIL_CD_DSC` | string | Masked: `NCRC 11544` style |
| `UPC_NBR` | string | Product UPC |
| `PROMOTION_YEAR` | integer | Always 2026 |
| `PROMOTION_WEEK_NBR` | integer | 21, 22, or 23 only |
| `METRIC_PLAN` | string | `UNITS`, `REVENUE`, or `AGP` |
| `STORE_TACTIC` | string | `ITEM DISCOUNT`, `NOT_PROMOTED`, `BUY X GET X`, `MUST BUY`, `BUY X GET Y` |
| `STORE_DISCOUNT_TYPE` | string | `PRICE POINT`, `NOT_PROMOTED`, `PERCENT OFF`, `FREE`, `CENTS OFF` |
| `STORE_DISCOUNT_VALUE` | string | **CAST to double before math** |
| `STORE_DEPTH` | string | e.g. `5.01%` |
| `DIGITAL_TACTIC` | string | `NOT_PROMOTED` (majority), `ITEM DISCOUNT`, `BUY X GET Y`, `MUST BUY`, `BUY X GET X` |
| `REGULAR_PRICE` | double | Regular shelf price |
| `RECOMMENDED_PROMO_PRICE` | double | Model-recommended promo price |
| `UNIT_COST` | double | Unit cost |
| `MARKDOWN_AMT` | double | Markdown cost (negative) |
| `RECOMMENDED_UNITS` | double | Expected units at recommended price |
| `RECOMMENDED_REVENUE` | double | Expected revenue at recommended price |
| `RECOMMENDED_AGP` | double | Expected AGP at recommended price |
| `BASE_UNITS` | double | Baseline units (no promo) |
| `BASE_REVENUE` | double | Baseline revenue (no promo) |
| `BASE_AGP` | double | Baseline AGP (no promo) |
| `UNITS_LIFT_BASE` | double | Incremental units vs baseline |
| `REV_LIFT_BASE` | double | Incremental revenue vs baseline |
| `AGP_LIFT_BASE` | double | Incremental AGP vs baseline |
| `LY_UNITS` | string | Last year units — **CAST to double** |
| `LY_REVENUE` | string | Last year revenue — **CAST to double** |
| `LY_AGP` | string | Last year AGP — **CAST to double** |
| `UNITS_LIFT_LY` | string | Lift vs LY — **CAST to double** |
| `REV_LIFT_LY` | string | Lift vs LY — **CAST to double** |
| `Promo_flag_CY` | string | `'Promo'` or `'No Promo'` |
| `Promo_flag_LY` | string | `'Promo'` or `'No Promo'` |
| `Disc_Depth_CY` | double | CY combined discount depth % |
| `Disc_Depth_LY` | double | LY combined discount depth % |
| `IS_TOP5` | boolean | true = top-5 recommended item |
| `IS_BASELINE` | boolean | true = baseline (no-promo) scenario |
| `IS_PLANNED_PROMOTION` | boolean | true = formally planned |
| `RANK` | string | **CAST to int** for ordering |
| `ITEM_ROLE` | string | `BACKGROUND`, `FOREGROUND`, `KVI`, `SSKVI`, `CRITICAL` |
| `Final_Plan` | string | `'YES'` or NULL |
| `SCORE` | double | Optimization score |

### Critical Querying Rules

1. **Filter by DEPARTMENT_ID / CATEGORY_ID** — this table has no name columns for division/department/category, so there is nothing to filter by name here; resolve names to IDs via the live lookup against the performance table first
2. **Filter to one METRIC_PLAN** — `AGP` for profit, `UNITS` for volume, `REVENUE` for revenue questions
3. **ALWAYS use TRY_CAST, never plain CAST, for string-typed numeric columns**: `TRY_CAST(LY_UNITS AS DOUBLE)`, `TRY_CAST(RANK AS INT)`, `TRY_CAST(STORE_DISCOUNT_VALUE AS DOUBLE)`. These columns contain the literal string `'null'` (not actual SQL NULL) for some rows — plain `CAST` throws a fatal `CAST_INVALID_INPUT` error and fails the entire query when it hits one of these rows. `TRY_CAST` returns SQL NULL instead, letting the query complete. This applies to every string column in this table that holds numeric values: `LY_UNITS`, `LY_REVENUE`, `LY_AGP`, `UNITS_LIFT_LY`, `REV_LIFT_LY`, `RANK`, `STORE_DISCOUNT_VALUE`, `RELIABILITY_OPTION`, and any other string column being cast to a number.
4. **Do NOT query ACTUAL_*** — all NULL
5. **Week range is 21–23 only** — if user asks about other weeks, say data not available
6. **Finalized promos**: `WHERE Final_Plan = 'YES'`
7. **Actively promoted items**: `WHERE Promo_flag_CY = 'Promo'` or `WHERE STORE_TACTIC != 'NOT_PROMOTED'`
8. **Do NOT SELECT VENDOR_NM for NCRC/price-group questions** — when the question is about "price group" or "NCRC" items, only SELECT `NATIONAL_COMMON_RETAIL_CD` and `NATIONAL_COMMON_RETAIL_CD_DSC` as the row identifier. VENDOR_NM exists in this table but is irrelevant to this story and must be excluded from the SELECT list entirely so it cannot leak into the answer.

### Example Query

> **CRITICAL — `RANK` is NOT comparable across NCRCs.** Confirmed directly: `RANK` restarts at 1
> independently for EVERY NCRC's own set of 3-5 candidate promo tactics (one NCRC's candidates
> might be ranked 1-3, another's 1-4 — each NCRC's own rank=1 is just its own best tactic, not a
> signal it beats any other NCRC). `ORDER BY RANK ASC LIMIT N` across multiple NCRCs returns an
> arbitrary tie-broken mix — possibly multiple tactic rows for the same NCRC while skipping others
> entirely — never "the top N NCRCs." Always filter `TRY_CAST(RANK AS INT) = 1` to collapse each
> NCRC down to its single best tactic FIRST, then rank/limit on a real business metric
> (`RECOMMENDED_AGP`, `UNITS_LIFT_BASE`, etc.) if you need to highlight a top subset of NCRCs.

**Recommended promos for "Beverages" week 21 — using live name lookup (preferred pattern):**
```sql
WITH dept AS (
  SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS dept_id
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE DEPARTMENT = 'Beverages'
)
SELECT UPC_NBR, NATIONAL_COMMON_RETAIL_CD_DSC,
       STORE_TACTIC, STORE_DISCOUNT_TYPE, STORE_DEPTH,
       REGULAR_PRICE, RECOMMENDED_PROMO_PRICE, MARKDOWN_AMT,
       RECOMMENDED_UNITS, RECOMMENDED_REVENUE, RECOMMENDED_AGP,
       UNITS_LIFT_BASE, REV_LIFT_BASE, AGP_LIFT_BASE,
       Promo_flag_LY, Disc_Depth_LY
FROM box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy
WHERE DEPARTMENT_ID = (SELECT dept_id FROM dept)
  AND PROMOTION_WEEK_NBR = 21
  AND METRIC_PLAN = 'AGP'
  AND Promo_flag_CY = 'Promo'
  AND TRY_CAST(RANK AS INT) = 1   -- collapse each NCRC to its own single best tactic first
ORDER BY RECOMMENDED_AGP DESC      -- THEN rank the (now one-per-NCRC) candidates by a real metric
LIMIT 10
```

**Top declining NCRC/price-group items in "Frozen Meals" — using live name lookup. Note: this question CANNOT be answered from new_product_trends_weekly_data_dummy_unmasked_flattened, which has zero NCRC coverage. Use this table instead:**
```sql
WITH ids AS (
  SELECT DISTINCT CAST(DEPARTMENT_ID AS INT) AS dept_id, CAST(CATEGORY_ID AS INT) AS cat_id
  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
  WHERE CATEGORY = 'Frozen Meals'
)
SELECT NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC,
       SUM(BASE_UNITS) AS cy_base_units,
       SUM(TRY_CAST(LY_UNITS AS DOUBLE)) AS ly_units,
       SUM(BASE_UNITS) - SUM(TRY_CAST(LY_UNITS AS DOUBLE)) AS units_change,
       TRY_DIVIDE(SUM(BASE_UNITS) - SUM(TRY_CAST(LY_UNITS AS DOUBLE)), SUM(TRY_CAST(LY_UNITS AS DOUBLE))) * 100 AS pct_change
       -- NEVER select VENDOR_NM here — irrelevant to this story
FROM box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy
WHERE DEPARTMENT_ID = (SELECT dept_id FROM ids)
  AND CATEGORY_ID = (SELECT cat_id FROM ids)
  AND METRIC_PLAN = 'UNITS'
  AND TRY_CAST(RANK AS INT) = 1   -- collapse each NCRC to its own single best tactic first
GROUP BY NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC
HAVING SUM(TRY_CAST(LY_UNITS AS DOUBLE)) > 0
ORDER BY units_change ASC   -- rank by ABSOLUTE decline, never pct_change — see warning above
LIMIT 5
```

---

## General Rules (both tables)

1. **Metrics from new_product_trends_weekly_data_dummy_unmasked_flattened**: use standalone typed columns directly; never use `get_json_object`
2. **Units = `SUM(ITEM_QTY)`** — never COUNT(*)
3. **Revenue = `SUM(NET_AMT)`**
4. **Same time window** — all CY and LY numbers in one result must use identical week ranges
5. **Label partial periods** — if showing 2026 YTD, label as "YTD Wk 1-13" not just "2026"
6. **TRY_DIVIDE** — always for any division to avoid divide-by-zero
7. **Week gap**: weeks 15–20 of 2026 do not exist in either table — say so if asked
8. **TRY_CAST, never plain CAST** — any string column being cast to a number (e.g. `RANK`, `LY_UNITS`, `STORE_DISCOUNT_VALUE`) may contain the literal string `'null'`, which crashes plain `CAST` with a fatal error. Always use `TRY_CAST` so the query completes and returns NULL for those rows instead of failing entirely.

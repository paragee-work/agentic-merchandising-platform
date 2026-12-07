# Genie Space Instructions

Table 1 is `new_product_trends_weekly_data_dummy_unmasked_flattened`.
Table 2 is `unmasked_look_forward_transformed_data_dummy`.

1. NCRC, "price group", and promo questions: use Table 2 only. Never use Table 1 for these questions; its NCRC columns are NULL. An empty Table 1 result means wrong table, not no decline.
2. NCRC/price-group data exists only for promo weeks 21-23 of 2026. For any other window, do not query either table; explain the limitation and offer a plain sales/units comparison.
3. Table 1 metrics are typed standalone columns. Sum additive metrics. Recalculate AIV as `SUM(NET_AMT)/NULLIF(SUM(ITEM_QTY),0)` and AGP_RATE as `SUM(AGP_AMT)/NULLIF(SUM(NET_AMT),0)`. Never use `AVG(AIV)` or `AVG(AGP_RATE)` for aggregate answers.
4. Table 1 contains real `DIVISION`, `DEPARTMENT`, `CATEGORY`, `CLASS`, and `BRAND` names. Filter names with exact `=`, never `ILIKE` or wildcards.
5. `CATEGORY_ID` is not globally unique. Always pair it with `DEPARTMENT_ID`; resolve both together from the category name.
6. Table 1 `VENDOR_NM` is masked and `NATIONAL_COMMON_RETAIL_CD` is always NULL. Use Table 2 for NCRC.
7. For Table 1 YTD/LY comparisons, map LY through `FISCAL_YEAR_NBR_LY` and `FISCAL_WEEK_NBR_LY`; never match LY by raw week number.
8. For Table 1 last-N-weeks questions, use complete weeks (`INCOMPLETE_WEEK_FLAG_CLEAN = 0`), order year/week descending, and limit to N distinct weeks. YTD uses complete weeks by default; include partial/incomplete weeks only if the user explicitly asks for them.
9. Table 1 finalized 2026 reporting uses weeks 1-13 only. Week 14 exists but is incomplete and should be excluded unless the user explicitly asks for incomplete/partial data.
10. Table 2 covers future promo weeks 21-23 of 2026 only and has no actuals or department/category name columns. Resolve names from Table 1 using the paired IDs.
11. Table 2 has no promo rows for active Snacks categories (`DEPARTMENT_ID = 3`: Cookies, Potato Chips, Tortilla Chips, Popcorn/Category 4, Crackers). Also missing active categories: DEPT 5/CAT 7, DEPT 5/CAT 8, DEPT 5/CAT 10, DEPT 8/CAT 5, DEPT 9/CAT 3. Say these are not covered by promo planning; never say no decline was found.
12. Table 2 repeats each item/week by `METRIC_PLAN` (`UNITS`, `REVENUE`, `AGP`). Always filter to exactly one metric plan.
13. Table 2 numeric-looking columns can contain the literal string `'null'`. Always use `TRY_CAST`, never plain `CAST`.
14. Table 2 `VENDOR_NM` is masked. Label NCRC results with `NATIONAL_COMMON_RETAIL_CD_DSC`.
15. For top-declining NCRC items, group by `NATIONAL_COMMON_RETAIL_CD` only, require `SUM(TRY_CAST(LY_UNITS AS DOUBLE)) > 0`, and rank by absolute unit change rather than percentage change.
16. Always use `TRY_DIVIDE`. CY and LY in one comparison must use identical week windows. Label partial periods explicitly, such as "YTD Wk 1-13."


17. Table 1 has one known anomaly: 2025 week 15 rows have `INCOMPLETE_WEEK_FLAG=2024` and shifted LY columns. Clean only that exact pattern in a CTE: set flag clean to 0 and LY year/week/period/qtr clean to 2024/15/4/1.
18. Table 1 raw rows are not the final grain. Remove only exact duplicate rows, then aggregate. Do not use `SELECT DISTINCT` at product/week level.
19. Do not rely on `UPC_NBR` alone for product matching or joins. Prefer `UPC_ID_NAME` + brand + hierarchy.
20. Final answer must only mention metrics returned by the SQL/result.

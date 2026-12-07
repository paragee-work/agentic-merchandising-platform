"""
agent_service.py — Retail Analytics Agent (v3)
================================================
True open-ended agent: GPT-4o decides WHAT to ask Genie based on full
schema awareness + conversation history. Handles any question.

Architecture per turn:
  1. Load history + drill-state from SQLite
  2. Build messages:  system(schema) + history + state + user question
  3. GPT-4o loop:
       a. GPT-4o decides whether to call query_genie (tool) or answer directly
       b. If tool call → run Genie → feed result back to GPT-4o
       c. GPT-4o may call query_genie multiple times for complex questions
       d. When done → final answer
  4. Extract entities from answer → update drill-state
  5. Persist to SQLite
"""

from __future__ import annotations
import json, logging, os, re, time, uuid, pathlib
from typing import Optional
from services.performance_log import performance_event

log = logging.getLogger(__name__)
# ── Genie Instructions — loaded from markdown file ────────────────────────────
def _load_agent_instructions() -> str:
    paths = [
        pathlib.Path(__file__).parent.parent / 'agent_instructions.md',
        pathlib.Path(__file__).parent / 'agent_instructions.md',
    ]
    for p in paths:
        if p.exists():
            return p.read_text(encoding='utf-8')
    return ''

_AGENT_INSTRUCTIONS = _load_agent_instructions()


# ── Env ───────────────────────────────────────────────────────────────────────
try:
    from dotenv import load_dotenv
    _here = os.path.dirname(__file__)
    for _p in [_here, os.path.join(_here,'..'),
               os.path.join(_here,'..','..'),
               os.path.join(_here,'..','..','..') ]:
        if os.path.exists(os.path.join(_p, '.env')):
            load_dotenv(os.path.join(_p, '.env')); break
except ImportError:
    pass

AGENT_MODEL    = os.getenv('OPENAI_AGENT_MODEL', 'gpt-4o')
MAX_TURNS      = int(os.getenv('OPENAI_AGENT_MAX_TURNS', '6'))

_client = None
def _get_client():
    global _client
    if _client is None:
        from openai import AzureOpenAI
        _client = AzureOpenAI(
            api_key=os.getenv('AZURE_OPENAI_API_KEY', ''),
            azure_endpoint=os.getenv('AZURE_OPENAI_ENDPOINT', ''),
            api_version=os.getenv('AZURE_OPENAI_API_VERSION', '2025-01-01-preview'),
            timeout=60.0,
            max_retries=2,
        )
    return _client

def is_configured() -> bool:
    return bool(os.getenv('AZURE_OPENAI_API_KEY') and os.getenv('AZURE_OPENAI_ENDPOINT'))

_genie_conv_ids: dict = {}   # thread_id → genie conversation_id

# ══════════════════════════════════════════════════════════════════════════════
# SYSTEM PROMPT
# ══════════════════════════════════════════════════════════════════════════════

_SYSTEM_PROMPT = """{AGENT_INSTRUCTIONS}

═══════════════════════════════════════════════
DATA SCHEMA — TWO tables Genie can query
═══════════════════════════════════════════════

TABLE 1: box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened
UPC-level weekly actuals table. Raw rows may be split/duplicated, so always clean, exact-dedupe, and aggregate before answering sales/units/margin/trend questions.

DIMENSION COLUMNS:
  DIVISION_ID, DIVISION                      — e.g. "Grocery & Everyday Essentials"
  DEPARTMENT_ID, DEPARTMENT                  — real name, e.g. "Beverages" — FILTER BY NAME not ID.
                                                NOTE: names are reassigned on every data reload —
                                                never hardcode a name-to-ID mapping, resolve live.
  CATEGORY_ID, CATEGORY                      — real name, e.g. "Carbonated Soft Drinks" — FILTER BY NAME not ID
  CLASS_ID, CLASS                            — real name, e.g. "Cola"
  BRAND                                      — brand name, may be NULL for some items
  UPC_NBR, ITEM_DESC                         — item identifiers
  NATIONAL_COMMON_RETAIL_CD (NCRC)           — ALWAYS NULL in this table — use TABLE 2 for NCRC questions
  NATIONAL_COMMON_RETAIL_CD_DSC (NCRC_DSC)  — price group description
  COMMON_ITEM_GROUP_CD (CIG), COMMON_ITEM_GROUP_DSC (CIG_DSC)
  VENDOR_NM, ASM                             — still MASKED (e.g. "VENDOR 1535", "ASM 17")
  FISCAL_YEAR_NBR, FISCAL_WEEK_NBR, FISCAL_PERIOD_NBR, FISCAL_QTR
  FISCAL_WEEK_NBR_LY, FISCAL_YEAR_NBR_LY   — source LY mapping; create cleaned LY fields before YoY matching
  INCOMPLETE_WEEK_FLAG                       — create INCOMPLETE_WEEK_FLAG_CLEAN and filter clean value = 0 for finalized reporting unless partial data is explicitly requested.

METRIC COLUMNS — typed standalone columns; use them directly:
  NET_AMT (net sales $), GROSS_AMT, ITEM_QTY (units), AGP_AMT (profit $),
  AIV (avg item value), TOTAL_MARKDOWN_AMT, AGP_RATE (profit % as decimal),
  SALES_MIX, ECOMM_MIX, COST_OF_GOODS_AMT, TOTAL_ALLOWANCES, DEAD_NET_COST,
  RETAIL_TY, COST_TY
  Example: SUM(NET_AMT)
  NEVER use get_json_object or query the older JSON table.

TABLE 2: box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy
Every row = one UPC/NCRC promo scenario for a future week. Use ONLY for promo recommendations, recommended promo price, projected promo units/revenue/AGP, discount mechanics, final planned promotions, and explicit NCRC/price-group promo planning questions. Never use this table for risk, concern, watch-out, monitor, trend, performance, sales, units, margin, or revenue-driver questions.
  — Covers weeks 21, 22, 23 of 2026 ONLY (future weeks — NO actuals)
  — Each item/week appears 3x (once per METRIC_PLAN: UNITS/REVENUE/AGP) — always filter to ONE
  — No DIVISION/DEPARTMENT/CATEGORY name columns here — filter by DEPARTMENT_ID / CATEGORY_ID
    integers, resolved via a live lookup against TABLE 1. VENDOR_NM is present but still MASKED.
  — Key columns: DEPARTMENT_ID, CATEGORY_ID, NATIONAL_COMMON_RETAIL_CD, PROMOTION_WEEK_NBR,
    METRIC_PLAN, STORE_TACTIC, RECOMMENDED_PROMO_PRICE, REGULAR_PRICE, RECOMMENDED_UNITS,
    BASE_UNITS, UNITS_LIFT_BASE, LY_UNITS (string→CAST), RANK (string→CAST), Promo_flag_CY,
    Disc_Depth_CY, Disc_Depth_LY, Final_Plan ('YES' or NULL)
  — See genie_instructions.md for full column list, exact enum values, and dept/category ID mapping

Detailed SQL/schema guidance is configured inside the Genie Space. Send Genie a concise,
specific business question with the exact table name; do not reproduce the full SQL handbook.



═══════════════════════════════════════════════
MANDATORY ACTUALS DATA QUALITY RULES
═══════════════════════════════════════════════
For every query against box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened:

1. This table is weekly UPC-level actuals, but raw rows are not final analytical rows. Always aggregate before answering.
2. Use finalized reporting rows only unless the user explicitly asks for partial/incomplete data. Apply the cleaned flag rule below and filter `INCOMPLETE_WEEK_FLAG_CLEAN = 0`.
3. Correct the one known fiscal anomaly inside a CTE, not by editing the raw table:
   - if FISCAL_YEAR_NBR=2025, FISCAL_WEEK_NBR=15, FISCAL_PERIOD_NBR=4, FISCAL_QTR=1,
     INCOMPLETE_WEEK_FLAG=2024, FISCAL_WEEK_NBR_LY=1, FISCAL_PERIOD_NBR_LY=15,
     FISCAL_QTR_LY=4, and FISCAL_YEAR_NBR_LY=1:
       INCOMPLETE_WEEK_FLAG_CLEAN=0,
       FISCAL_YEAR_NBR_LY_CLEAN=2024,
       FISCAL_WEEK_NBR_LY_CLEAN=15,
       FISCAL_PERIOD_NBR_LY_CLEAN=4,
       FISCAL_QTR_LY_CLEAN=1.
   - otherwise keep the source values.
4. Current finalized 2026 data is weeks 1-13. Week 14 is incomplete and AGP_AMT is not reliable for finalized YTD.
5. For YoY, use `FISCAL_YEAR_NBR_LY_CLEAN` and `FISCAL_WEEK_NBR_LY_CLEAN`. Do NOT assume prior-year same week number; 2026 weeks intentionally map to offset LY weeks.
6. Do exact dedupe only for fully identical rows, then aggregate. Never use SELECT DISTINCT at product/week level because many repeated-looking groups are valid split rows.
7. Product matching: prefer `UPC_ID_NAME` plus BRAND and hierarchy. Do not join or filter by `UPC_NBR` alone; UPC_NBR is a small reused/generated ID in this dataset.
8. NCRC/CIG columns are fully NULL in this weekly table. Use it for actuals only; route NCRC/price-group questions to the look-forward promo table.
9. Additive metrics: SUM(NET_AMT), SUM(GROSS_AMT), SUM(ITEM_QTY), SUM(AGP_AMT), SUM(TOTAL_MARKDOWN_AMT), SUM(TOTAL_ALLOWANCES), SUM(COST_OF_GOODS_AMT), SUM(DEAD_NET_COST), SUM(RETAIL_TY), SUM(COST_TY), SUM(COST_TY_IB).
10. Recalculate rates: AIV = SUM(NET_AMT)/SUM(ITEM_QTY); AGP_RATE = SUM(AGP_AMT)/SUM(NET_AMT). Never use AVG(AIV) or AVG(AGP_RATE) for aggregate answers.
11. Final answer grounding: only mention metrics that are present in the Genie SQL/result. If AGP/AIV/AGP_RATE was not returned, do not discuss it.

CONVERSATION HISTORY & CONTEXT:
{DRILL_STATE}

Active filter: {FILTER_DEFAULTS}
"""

_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "query_genie",
            "description": (
                "Query Databricks Unity Catalog via Genie natural-language SQL engine. "
                "Use for ANY question about retail data: revenue, units, AGP, market share, "
                "departments, categories, items, vendors, stores, weekly trends, YoY changes."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "question": {
                        "type": "string",
                        "description": (
                            "Precise natural-language question for Genie. "
                            "Must specify: metric, entity level, time period, sort order, "
                            "AND the exact table name to query. "
                            "Risk, concern, watch-out, monitor, trend, performance, revenue, sales, units, "
                            "margin, driver, and KPI questions MUST name "
                            "new_product_trends_weekly_data_dummy_unmasked_flattened explicitly. "
                            "Promo recommendation, recommended promo price, projected promo units/revenue/AGP, "
                            "discount mechanics, final planned promotion, and explicit NCRC/price-group promo "
                            "planning questions MUST name unmasked_look_forward_transformed_data_dummy explicitly. "
                            "Never use the look-forward table for risk questions."
                        )
                    }
                },
                "required": ["question"]
            }
        }
    }
]


# ══════════════════════════════════════════════════════════════════════════════
# DRILL-DOWN STATE
# ══════════════════════════════════════════════════════════════════════════════

class DrillState:
    def __init__(self):
        self.level        = 'division'
        self.entity       = ''
        self.metric       = 'revenue'
        self.period       = 'year_to_date'
        self.worst_dept   = ''
        self.worst_cat    = ''
        self.worst_item   = ''
        self.entity_list  = []   # full list of target items from the last multi-row answer (e.g. NCRC codes) —
                                  # explicit and structured so a follow-up like "these items" can't silently
                                  # drop some of them the way free-text history parsing did
        self.last_answer_snippet = ''

    def to_dict(self): return self.__dict__.copy()

    @classmethod
    def from_dict(cls, d):
        s = cls()
        for k, v in d.items():
            if hasattr(s, k): setattr(s, k, v)
        return s

    def as_prompt_block(self) -> str:
        period_map = {
            'year_to_date':   'Year to Date (YTD)',
            'last_52_weeks':  'Last 52 Weeks (L52W)',
            'last_26_weeks':  'Last 26 Weeks (L26W)',
            'last_12_weeks':  'Last 12 Weeks (L12W)',
        }
        period_label = period_map.get(self.period, self.period)
        lines = [
            f"ACTIVE TIME PERIOD: {period_label} <- use this unless user specifies different",
            f"ACTIVE LEVEL: {self.level}",
            f"ACTIVE METRIC: {self.metric}",
        ]
        if self.entity:
            lines.append(
                f"ACTIVE ENTITY: {self.entity} <- filter to this ONLY if the current question names no "
                "other entity. If the current question names a different department/category, that is an "
                "explicit change — switch to it and answer immediately, do NOT ask for confirmation first."
            )
        if self.worst_dept:
            lines.append(f"Worst/focus department from last answer: {self.worst_dept}")
        if self.worst_cat:
            lines.append(f"Worst/focus category from last answer: {self.worst_cat}")
        if self.worst_item:
            lines.append(f"Worst/focus item from last answer: {self.worst_item}")
        if self.entity_list:
            lines.append(
                f"FULL target list from last answer: {', '.join(str(x) for x in self.entity_list)} "
                "<- if the user refers to 'these items'/'these NCRCs'/'them', filter to ALL of these "
                "exact values, never a subset. Confirmed failure mode: a follow-up query once silently "
                "filtered to only 2 of 5 target NCRCs from this list, dropping the other 3 with no "
                "explanation — verify your filter includes every value listed here before answering."
            )
        if self.last_answer_snippet:
            lines.append(f"Last answer context: {self.last_answer_snippet}")
        lines.append("REMINDER: Inherit period and entity above for all follow-up queries unless user explicitly changes them.")
        return '\n'.join(lines)


def _load_state(tid: str) -> DrillState:
    try:
        from services.conversation_store import get_drill_state
        d = get_drill_state(tid)
        return DrillState.from_dict(d) if d else DrillState()
    except Exception:
        return DrillState()

def _save_state(tid: str, state: DrillState):
    try:
        from services.conversation_store import save_drill_state
        save_drill_state(tid, state.to_dict())
    except Exception:
        pass


def _update_state_from_result(state: DrillState, rows: list,
                               answer: str, question: str) -> DrillState:
    if answer:
        state.last_answer_snippet = answer[:300]

    q = question.lower()
    if 'year to date' in q or ' ytd' in q:
        state.period = 'year_to_date'
    elif 'last 52' in q or 'l52' in q or '52 week' in q:
        state.period = 'last_52_weeks'
    elif 'last 26' in q or 'l26' in q or '26 week' in q:
        state.period = 'last_26_weeks'
    elif 'last 12' in q or 'l12' in q or '12 week' in q:
        state.period = 'last_12_weeks'

    if any(w in q for w in ['revenue','sales','net amt']):
        state.metric = 'revenue'
    elif any(w in q for w in ['unit','volume','qty']):
        state.metric = 'units'
    elif any(w in q for w in ['agp','margin','contribution']):
        state.metric = 'agp'
    elif 'market share' in q:
        state.metric = 'market_share'

    # Resolve dept/category named directly in THIS question, independent of
    # whether the returned rows have name columns to extract from — NCRC/
    # promo-table queries (Table 2) never return DEPARTMENT/CATEGORY columns
    # at all (only NATIONAL_COMMON_RETAIL_CD etc.), so without this, the drill
    # state silently keeps whatever department was last set by an EARLIER
    # Table-1 query, even after several turns explicitly about a different
    # category (confirmed: "Air Fresheners" NCRC questions left state stuck
    # on "Snacks" from turns ago, causing a later promo-projection question to
    # wrongly reapply the Snacks-has-no-promo-data refusal).
    match = _match_entity_in_question(question)
    if match:
        kind, r = match
        if kind == 'category':
            if r['CATEGORY'] != state.worst_cat:
                state.worst_cat = r['CATEGORY']
                state.entity = r['CATEGORY']
                state.level = 'category'
            state.worst_dept = r['DEPARTMENT']
        else:
            if r['DEPARTMENT'] != state.worst_dept:
                state.worst_dept = r['DEPARTMENT']
                state.entity = r['DEPARTMENT']
                state.level = 'department'
                state.worst_cat = ''  # new department named explicitly — old category no longer applies

    if not rows:
        return state

    CHG_COLS = ['SALES_PCT_CHG','NET_AMT_PCT_CHG','pct_change',
                'revenue_chg','change_pct','PCT_CHG']

    def _fv(row, cols):
        for c in cols:
            if c in row and row[c] is not None:
                try: return float(row[c])
                except: pass
        return None

    scored = [((_fv(r, CHG_COLS) or 0), r) for r in rows]
    scored.sort(key=lambda x: x[0])
    worst = scored[0][1] if scored else {}

    DEPT_COLS = ['DEPARTMENT','DEPARTMENT_ID','dept_name']
    CAT_COLS  = ['CATEGORY','CATEGORY_ID','cat_name','category']
    ITEM_COLS = ['ITEM_DESC','UPC_ID_NAME','product','BRAND','item_name']

    def _name(row, cols):
        for c in cols:
            v = row.get(c)
            if v and str(v).strip():
                return str(v).strip()
        return ''

    w_dept = _name(worst, DEPT_COLS)
    w_cat  = _name(worst, CAT_COLS)
    w_item = _name(worst, ITEM_COLS)

    if w_dept and 'CATEGORY_ID' not in worst:
        state.worst_dept = w_dept
        state.level = 'department'
        state.entity = w_dept
    elif w_cat:
        state.worst_cat = w_cat
        state.level = 'category'
        state.entity = w_cat
        if w_dept:
            state.worst_dept = w_dept
    elif w_item:
        state.worst_item = w_item
        state.level = 'item'
        state.entity = w_item

    # Capture the FULL set of multi-row identifiers (e.g. every NCRC code
    # returned, not just the "worst" one) as an explicit, structured list —
    # confirmed failure mode: a follow-up question relying on free-text
    # conversation history to recall "these items" silently kept only 2 of 5
    # target NCRCs from an earlier 5-row answer, dropping the other 3 with
    # no explanation, even though data existed for all 5.
    ID_LIST_COLS = ['NATIONAL_COMMON_RETAIL_CD', 'UPC_NBR']
    new_list: list = []
    for col in ID_LIST_COLS:
        values = [r[col] for r in rows if r.get(col) not in (None, '')]
        distinct = list(dict.fromkeys(values))  # de-dup, preserve order
        if len(distinct) > 1:
            new_list = distinct
            break
    state.entity_list = new_list  # explicitly cleared when this turn's rows aren't an item list,
                                   # rather than silently carrying forward a stale list from an earlier turn

    return state



# ══════════════════════════════════════════════════════════════════════════════
# SCOPE + DATA INTENT HELPERS
# ══════════════════════════════════════════════════════════════════════════════

_OUT_OF_SCOPE_RE = re.compile(
    r'\b(joke|poem|song|story|recipe|weather|sports|politic|news|movie|travel|hotel|flight|'
    r'python|javascript|java\b|code|debug|leetcode|resume|cover letter|email draft|translate|'
    r'homework|math problem|medical|legal|stock price|crypto)\b',
    re.IGNORECASE,
)

_ANALYTICS_RE = re.compile(
    r'\b(sales|revenue|net\s*amt|gross|unit|units|qty|agp|profit|margin|aiv|metric|metrics|markdowns?|allowances?|'
    r'cogs|costs?|dead\s*net|retail|cpi|mix|ecomm|trends?|trended|driver|driving|growth|grew|declin|'
    r'drop|increase|decrease|compare|comparison|vs|versus|ly|last\s+year|prior|yoy|ytd|l52|l26|l12|'
    r'risks?|concern|concerning|watch.?out|red.?flag|attention|urgent|priority|prioriti[sz]e|performance|performing|doing|rank|top|bottom|'
    r'departments?|categories|category|classes|class|brands?|products?|items?|upc|vendors?|asm|ncrc|price.?group|promo|promotion|'
    r'recommended|projections?|forecast|final\s*plan|dashboard|charts?|tables?|filters?|ui|page|export|pin|upload)\b',
    re.IGNORECASE,
)

_PROMO_OR_NCRC_RE = re.compile(
    r'\b(ncrc|price.?group|promo|promotion|recommended\s+promo|recommended\s+price|discount|mechanic|final\s*plan|projected)\b',
    re.IGNORECASE,
)

ACTUALS_TABLE = os.getenv(
    'PERFORMANCE_TABLE',
    'box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened',
)
LOOK_FORWARD_TABLE = os.getenv(
    'LOOK_FORWARD_TABLE',
    'box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy',
)


def _is_ui_question(question: str) -> bool:
    q = (question or '').lower()
    return bool(re.search(r'\b(dashboard|ui|page|screen|filter|dropdown|chart|table|export|pin|upload|clear|history|button|click|modal)\b', q))


def _is_analytics_question(question: str) -> bool:
    if not question:
        return False
    if question.strip().startswith('[UI_DATA]'):
        return False
    return bool(_ANALYTICS_RE.search(question))


def _is_promo_or_ncrc_question(question: str) -> bool:
    return bool(_PROMO_OR_NCRC_RE.search(question or ''))


def _is_out_of_scope(question: str) -> bool:
    q = (question or '').strip()
    if not q or q.startswith('[UI_DATA]'):
        return False
    ql = q.lower()
    # Explicit non-dashboard requests are blocked even when dashboard context is present.
    if _OUT_OF_SCOPE_RE.search(ql) and not _ANALYTICS_RE.search(ql):
        return True
    if _OUT_OF_SCOPE_RE.search(ql) and re.search(r'\b(write|make|create|tell|explain|help me with|fix|debug)\b', ql):
        return True
    # Greetings are allowed but answered with a dashboard-only scope message.
    if re.fullmatch(r'(hi|hello|hey|thanks|thank you|ok|okay|yo)[!. ]*', ql):
        return False
    # If it has no analytics/UI intent at all, keep the bot scoped to the app.
    return not (_is_analytics_question(q) or _is_ui_question(q))


def _scope_response(question: str, session_id: Optional[str], request_id: str | None = None) -> dict:
    answer = (
        "I can help with this retail analytics dashboard, its data, metrics, charts, filters, "
        "and app workflow. Please ask a question about sales, units, AGP, AIV, margin, trends, "
        "departments, categories, classes, brands, UPC/items, NCRC promo planning, or the dashboard UI."
    )
    return {
        'request_id': request_id,
        'conversation_id': session_id or str(uuid.uuid4()),
        'message_id': None,
        'question': question,
        'answer': answer,
        'sql': '',
        'rows': [],
        'row_count': 0,
        'followups': [
            'Which metrics are most concerning this YTD?',
            'Show top declining categories by units.',
            'How do I use the dashboard filters?'
        ],
        'timings': {},
        'error': None,
    }


def _actuals_sql_guidance() -> str:
    return f"""
[MANDATORY ACTUALS SQL RULES]
Use `{ACTUALS_TABLE}` for historical sales/units/AGP/AIV/margin/trend/risk/performance questions.
For every actuals query, first create a cleaned CTE with:
- INCOMPLETE_WEEK_FLAG_CLEAN: correct only the 2025 week-15 anomaly where INCOMPLETE_WEEK_FLAG=2024 to 0.
- FISCAL_YEAR_NBR_LY_CLEAN/FISCAL_WEEK_NBR_LY_CLEAN/FISCAL_PERIOD_NBR_LY_CLEAN/FISCAL_QTR_LY_CLEAN: correct that same anomaly to 2024/15/4/1; otherwise keep source LY values.
- Filter finalized reporting with INCOMPLETE_WEEK_FLAG_CLEAN = 0 unless the user explicitly asks for partial/incomplete data.
- Current finalized 2026 data is week 1 through week 13 only. Do not include 2026 week 14 in finalized YTD.
- For YoY, map LY using the cleaned LY columns. Never assume prior-year same week number.
- Exact dedupe only fully identical rows, then aggregate. Do not SELECT DISTINCT at product/week level.
- Prefer UPC_ID_NAME + BRAND + DIVISION/DEPARTMENT/CATEGORY/CLASS for product matching. Never rely on UPC_NBR alone.
- Additive metrics are SUM-based. Recalculate AIV as SUM(NET_AMT)/SUM(ITEM_QTY), and AGP_RATE as SUM(AGP_AMT)/SUM(NET_AMT).
- NCRC/CIG columns are fully NULL in this table; do not use it for NCRC/price-group actuals.
- Final answer must only discuss metrics present in the SQL/result rows.
""".strip()


# ══════════════════════════════════════════════════════════════════════════════
# PUBLIC ENTRY POINT
# ══════════════════════════════════════════════════════════════════════════════

def _should_force_genie_first_turn(
    question: str,
    page_context: str,
    history: list[dict],
    is_ui_data: bool,
) -> bool:
    """Force all analytics/data questions to call Genie for fresh evidence."""
    if is_ui_data:
        return False
    if _is_promo_or_ncrc_question(question):
        return True
    return _is_analytics_question(question) and not _is_ui_question(question)


def run(user_question: str, session_id: Optional[str] = None,
        page_context: str = '') -> dict:

    request_started = time.perf_counter()
    request_id = str(uuid.uuid4())
    model_call_timings: list[float] = []
    genie_call_timings: list[dict] = []
    performance_event('agent_request_started', request_id=request_id,
                      session_id=session_id, question=user_question)

    if _is_out_of_scope(user_question):
        return _scope_response(user_question, session_id, request_id)

    if not is_configured():
        return _err(user_question, session_id,
                    'Azure OpenAI not configured — check .env')

    try:
        from services.conversation_store import init_db
        init_db()
    except Exception as e:
        log.warning('[Agent] DB init: %s', e)

    thread_id = session_id
    if not thread_id:
        try:
            from services.conversation_store import create_thread
            thread_id = create_thread(page_context=page_context)
        except Exception:
            thread_id = str(uuid.uuid4())
    else:
        try:
            from services.conversation_store import get_thread, create_thread
            if not get_thread(thread_id):
                thread_id = create_thread(page_context=page_context)
        except Exception:
            pass

    history = []
    try:
        from services.conversation_store import get_thread_history
        history = get_thread_history(thread_id, max_messages=10)
    except Exception:
        pass

    state = _load_state(thread_id)

    filter_defaults = ''
    if page_context:
        fp = re.search(r'Filter Period:\s*([^|]+)', page_context)
        fc = re.search(r'Comparison:\s*([^|]+)', page_context)
        if fp:
            filter_defaults = f"Active Time Period: {fp.group(1).strip()}"
            if fc:
                filter_defaults += f"\n    Active Comparison: {fc.group(1).strip()}"

    system_prompt = (_SYSTEM_PROMPT
        .replace('{DRILL_STATE}', state.as_prompt_block())
        .replace('{AGENT_INSTRUCTIONS}', _AGENT_INSTRUCTIONS)
        .replace('{FILTER_DEFAULTS}', filter_defaults))

    messages = [{"role": "system", "content": system_prompt}]

    if history:
        hist_lines = []
        for i, m in enumerate(history, 1):
            if m.get('question'):
                hist_lines.append(f"Turn {i} User: {m['question']}")
            if m.get('answer'):
                ans = m['answer'][:500]
                hist_lines.append(f"Turn {i} Assistant: {ans}")

        messages.append({
            "role": "user",
            "content": "[CONVERSATION HISTORY]\n" + '\n'.join(hist_lines) + "\n[END HISTORY]"
        })
        messages.append({
            "role": "assistant",
            "content": "Understood. I have read the conversation history and current drill state. Ready for your question."
        })

    content = user_question
    is_ui_data = user_question.strip().startswith('[UI_DATA]')
    if page_context and not is_ui_data:
        content = f"{user_question}\n\n[Dashboard Context]\n{page_context}"

    messages.append({"role": "user", "content": content})

    if is_ui_data:
        return _handle_ui_data(user_question, page_context, history,
                               thread_id, state)

    # Do not answer analytical questions from prior chat history. The previous
    # shortcut caused stale answers when users expected a fresh Genie query.
    tools_to_use = _TOOLS
    force_genie_first_turn = _should_force_genie_first_turn(
        user_question,
        page_context,
        history,
        is_ui_data,
    )

    tool_choice = (
        {"type": "function", "function": {"name": "query_genie"}}
        if force_genie_first_turn
        else 'auto'
    )

    if force_genie_first_turn:
        log.info('[Agent] Forcing query_genie on first data turn')

    # Use a fresh Genie conversation for each chatbot turn so stale Genie context cannot override the explicit question.
    genie_conv_id = None
    last_sql, last_rows = '', []

    for turn in range(MAX_TURNS):
        try:
            model_started = time.perf_counter()
            response = _get_client().chat.completions.create(
                model       = AGENT_MODEL,
                messages    = messages,
                tools       = tools_to_use if tools_to_use else None,
                tool_choice = tool_choice if tools_to_use else None,
                temperature = 0,
            )
            model_elapsed = time.perf_counter() - model_started
            model_call_timings.append(round(model_elapsed, 3))
            log.info('[Timing] agent_model_call_s=%.3f turn=%d', model_elapsed, turn + 1)
            performance_event('agent_model_call_completed', request_id=request_id,
                              turn=turn + 1, elapsed_s=round(model_elapsed, 3),
                              finish_reason=response.choices[0].finish_reason)
        except Exception as exc:
            log.error('[Agent] OpenAI error: %s', exc)
            return _err(user_question, thread_id, f'OpenAI error: {exc}')

        choice = response.choices[0]
        msg = choice.message
        has_tool_calls = bool(getattr(msg, 'tool_calls', None))

        # Azure/OpenAI requires this strict message order:
        # assistant message with tool_calls -> one tool message for each tool_call_id.
        # Therefore, do not append a retry/user message after an assistant tool-call
        # message unless every tool call has already received a tool response.
        if not has_tool_calls:
            messages.append(msg)
            raw_answer = msg.content or ''

            # Defensive guard: if the model returned placeholder/empty text instead
            # of calling the tool, force exactly query_genie on the next turn.
            # This block is safe because it only runs when msg has NO tool_calls.
            raw_compact = re.sub(r'[`"\'\s_]+', '', raw_answer or '').upper()
            leaked_placeholder = (
                not raw_answer.strip()
                or raw_compact in {'NEEDGENIE', 'CALLGENIE', 'QUERYGENIE', 'CALLDATABASE'}
                or raw_compact.startswith('NEEDGENIE')
            )

            if leaked_placeholder:
                log.warning(
                    '[Agent] turn=%d returned placeholder/empty text instead of calling query_genie — forcing tool call',
                    turn + 1
                )
                messages.append({
                    "role": "user",
                    "content": (
                        "The original user question requires dashboard data. "
                        "Call the query_genie tool now for the original user question. "
                        "Do not output placeholder text."
                    )
                })
                tool_choice = {"type": "function", "function": {"name": "query_genie"}}
                continue

            followups, clean_answer = _parse_followups(raw_answer)

            state = _update_state_from_result(state, last_rows,
                                              clean_answer, user_question)
            _save_state(thread_id, state)

            msg_id = None
            try:
                from services.conversation_store import save_message
                save_message(thread_id=thread_id, role='user',
                             content=user_question, question=user_question)
                msg_id = save_message(
                    thread_id=thread_id, role='assistant',
                    content=clean_answer, question=user_question,
                    answer=clean_answer, sql_query=last_sql,
                    followups=followups,
                    genie_conv_id=genie_conv_id or '',
                )
            except Exception:
                pass

            total_elapsed = time.perf_counter() - request_started
            timings = {
                'agent_model_calls_s': model_call_timings,
                'genie_calls': genie_call_timings,
                'total_agent_request_s': round(total_elapsed, 3),
            }
            log.info('[Timing] agent_request_total_s=%.3f model_total_s=%.3f genie_total_s=%.3f',
                     total_elapsed, sum(model_call_timings),
                     sum(t.get('total_s', 0.0) for t in genie_call_timings))
            performance_event(
                'agent_request_completed', request_id=request_id,
                total_s=round(total_elapsed, 3), model_calls_s=model_call_timings,
                genie_calls=genie_call_timings, sql=last_sql,
                row_count=len(last_rows), error=None,
            )
            return {
                'request_id':      request_id,
                'conversation_id': thread_id,
                'message_id':      msg_id,
                'question':        user_question,
                'answer':          clean_answer,
                'sql':             last_sql,
                'rows':            last_rows,
                'row_count':       len(last_rows),
                'followups':       followups,
                'timings':         timings,
                'error':           None,
            }

        # Tool-call branch. From this point, every assistant tool_call must be
        # followed by a tool response before the next model call.
        messages.append(msg)
        tool_choice = 'auto'  # reset so the model can write a final answer after Genie data is returned

        for tc in (msg.tool_calls or []):
            if tc.function.name != 'query_genie':
                messages.append({
                    "role": "tool", "tool_call_id": tc.id,
                    "content": json.dumps({"error": f"Unknown tool: {tc.function.name}"})
                })
                continue

            try:
                args = json.loads(tc.function.arguments)
            except Exception:
                args = {}
            q = args.get('question', user_question)

            # Risk/concern/watch-out questions must always use actual performance data.
            # Do this before NCRC/promo-window guards so an accidental NCRC/look-forward
            # rewrite from the model does not route risk into promo recommendation data.
            is_risk_query = _is_risk_question(user_question) or _is_risk_question(q)
            if is_risk_query:
                q = _force_actuals_table_for_risk(q, user_question)
            elif _ncrc_non_promo_window(q) or _ncrc_non_promo_window(user_question):
                log.info('[Agent] turn=%d blocked NCRC+non-promo-window query: %s', turn+1, q)
                messages.append({
                    "role":         "tool",
                    "tool_call_id": tc.id,
                    "content": json.dumps({
                        "error": "NO_NCRC_DATA_FOR_WINDOW",
                        "note": (
                            "NCRC/price-group data exists ONLY for promo weeks 21-23 of 2026, in "
                            "neither table for any other time window. Do not retry this query against "
                            "any table. Tell the user directly that NCRC/price-group data is only "
                            "available for the upcoming promo weeks (21-23 of 2026), not for the "
                            "window they asked about, and offer a plain sales/units comparison for "
                            "that window instead (without the NCRC breakdown), or NCRC data for the "
                            "promo weeks."
                        ),
                    }),
                })
                continue

            q = _enrich_question(q, page_context)

            
            log.info('[Agent] turn=%d query_genie: %s', turn+1, q)
            performance_event('genie_request_prepared', request_id=request_id,
                              turn=turn + 1, character_count=len(q), question=q)

            from services.genie_service import ask as genie_ask

            try:
                genie_result = genie_ask(q, None, request_id=request_id)
            except Exception as exc:
                log.exception('[Agent] query_genie failed')
                genie_result = {
                    "error": f"query_genie failed: {exc}",
                    "sql": "",
                    "rows": [],
                    "row_count": 0,
                }

            if genie_result.get('timings'):
                genie_call_timings.append(genie_result['timings'])

            if genie_result.get('conversation_id'):
                genie_conv_id = genie_result['conversation_id']
                # Do not reuse Genie conversation IDs across turns.

            if genie_result.get('sql'):
                last_sql = genie_result['sql']
            if genie_result.get('rows'):
                last_rows = genie_result['rows']

            messages.append({
                "role":         "tool",
                "tool_call_id": tc.id,
                "content":      _fmt_genie(genie_result),
            })

    return _err(user_question, thread_id,
                f'Agent did not converge after {MAX_TURNS} turns.')


# ── [UI_DATA] Handler ─────────────────────────────────────────────────────────

def _handle_ui_data(question: str, page_context: str,
                    history: list, thread_id: str,
                    state: DrillState) -> dict:
    import re as _re

    q_lower = question.lower()

    is_kpi         = 'clicked:' in q_lower and '| kpi summary:' in q_lower
    is_heatmap     = 'explain the performance of' in q_lower and 'vs ly)' in q_lower
    is_cost_ladder = 'full cost ladder analysis' in q_lower
    is_table_row   = '| row data:' in q_lower

    entity_match    = _re.search(r'Entity:\s*([^|]+)',      question)
    clicked_match   = _re.search(r'Clicked:\s*([^.]+)',     question)
    summary_match   = _re.search(r'KPI Summary:\s*([^|]+)', question)
    analysing_match = _re.search(r'Analysing:\s*([^|]+)',   question)

    entity        = (entity_match.group(1).strip()    if entity_match    else
                     analysing_match.group(1).strip() if analysing_match else 'this entity')
    clicked       = clicked_match.group(1).strip() if clicked_match else ''
    clicked_lower = clicked.lower()
    summary       = summary_match.group(1).strip() if summary_match else ''

    is_market_share = ('market share' in clicked_lower or 'mkt share' in clicked_lower) and is_kpi

    if 'revenue' in clicked_lower or 'sales' in clicked_lower:
        metric_col = 'NET_AMT';   metric_lbl = 'Revenue'
    elif 'unit' in clicked_lower:
        metric_col = 'ITEM_QTY';  metric_lbl = 'Units'
    elif 'agp' in clicked_lower or 'contribution' in clicked_lower or 'margin' in clicked_lower:
        metric_col = 'AGP_AMT';   metric_lbl = 'AGP'
    elif 'market share' in clicked_lower:
        metric_col = None;        metric_lbl = 'Market Share'
    else:
        metric_col = 'NET_AMT';   metric_lbl = 'Revenue'

    # Strip [UI_DATA] and bracket tags before building prompt — avoids Azure content filter
    clean_question = _re.sub(r'\[UI_DATA\]\s*', '', question)
    clean_question = _re.sub(r'\[DATA BOUNDARIES:[^\]]+\]', '', clean_question)
    clean_question = _re.sub(r'\[DEFAULT TIME WINDOW:[^\]]+\]', '', clean_question)
    clean_question = _re.sub(r'\[DEFAULT COMPARISON:[^\]]+\]', '', clean_question)
    clean_question = _re.sub(r'\[SCOPE:[^\]]+\]', '', clean_question)
    clean_question = clean_question.strip()

    COMMON_RULES = """
Guidelines:
1. Use the exact formatted values from the message — do not round, truncate or approximate
   - 43.94% stays 43.94% (not 43%)
   - $1.54M stays $1.54M (not $1.5M or $1M)
   - -0.81 pts stays -0.81 pts (not -1 pts)
2. The value in parentheses is the YoY change — always reference it
   - "43.94% (-0.81 pts vs LY)" means current=43.94%, change=-0.81pts
3. Avoid saying "without YoY data" or "data not provided" — everything needed is in the message
4. Avoid saying "I cannot determine" for values explicitly given
5. Keep answer to 4 bullet points maximum
6. Do not mention Genie, databases, or technical systems
7. Strip any [UI_DATA] style prefix — never show it"""

    if is_cost_ladder:
        prompt = f"""You are a senior retail buying analyst. Analyse this full cost waterfall for a buyer.

{clean_question}

{COMMON_RULES}

COST WATERFALL FRAMEWORK (Vendor List -> Dead Net):
  Vendor List Cost = starting point (what vendor charges)
  - Transaction Allowances = promotional funding from vendor (deduct from cost)
  - Buying Allowances = volume/scale rebates
  - Freight Allowances = logistics cost recovery
  Dead Net Cost = Vendor List - All Allowances (true cost to the business)
  COGS = what appears on P&L
  AGP $ = Revenue - COGS
  AGP % = AGP $ / Revenue
  BOG % = Buyer Own Gross % (margin after all store costs)

ANALYSIS TO PERFORM:
  1. Identify where cost increased vs LY (which line in waterfall changed most)
  2. Calculate how the change in clicked metric flows through to final margin
  3. Check if allowances are covering cost increases or if they fell
  4. Determine if this is a vendor-driven or market-driven cost issue

Answer format:
- What "{clicked}" means in the cost waterfall and its role in margin
- Exact CY vs LY values and the % change — is this healthy or concerning?
- Which part of the waterfall changed most and what it means for dead net margin
- Then add 3 specific follow-up questions based on the actual entity and metrics in this data.
Reference the specific entity name and metric values shown — avoid generic labels.
Format:
```followups
["What is driving the dead net cost change for {entity}?","How do allowances for {entity} compare to category average?","Which vendor funding lines changed most vs LY for {entity}?"]
```"""

    elif is_heatmap:
        prompt = f"""You are a retail analytics expert. Explain this heatmap tile performance.

{clean_question}

{COMMON_RULES}

Answer format:
- What the metric value means (use the exact value shown)
- Whether it is healthy, concerning, or neutral based on the vs LY change
- What the YoY change implies for the business
Then add 3 specific follow-up questions referencing the actual entity name and metric values shown.
Format:
```followups
["What is driving the performance change for {entity}?","Which classes within {entity} are growing vs declining?","How does {entity} compare to other categories this period?"]
```"""

    elif is_table_row:
        prompt = f"""You are a retail analytics expert. Explain this table row's performance.

{clean_question}

{COMMON_RULES}

Rules:
- Use the exact values from each column — do not round or approximate
- The change/delta values show YoY performance — always reference them
- You are analysing {entity} — do not refer to a different hierarchy level

Answer format:
- What {entity} performance looks like based on the row data
- Whether the YoY changes are healthy, concerning, or neutral
- What the trend implies for the business
Then add 3 specific follow-up questions referencing the actual entity and metrics shown.
Format:
```followups
["What is driving the revenue change for {entity}?","Which metrics are most concerning for {entity} this period?","How has {entity} trended over the last 12 weeks?"]
```"""

    elif is_market_share:
        prompt = f"""You are a retail analytics expert. Explain this market share KPI.

{clean_question}

{COMMON_RULES}

Market share specific rules:
- State the exact market share % (e.g. 43.94% — do not round to 43%)
- The pts change in parentheses = gain or loss vs last year
- Negative pts = losing market share to competitors (concerning)
- Positive pts = gaining market share (healthy)
- Market share is the % of total food sales that {entity} holds
- You are analysing at the {entity} level — do not refer to a different hierarchy level

Answer format:
- State the exact market share % for {entity} and explain what this market position means
- State the exact pts change vs LY and whether this is gaining or losing ground
- What this trend implies for competitive positioning of {entity}
- One specific action to protect or grow market share

Then add 3 specific follow-up questions about market share for {entity}.
Reference the actual % value and pts change shown.
Format:
```followups
["Which departments within {entity} are gaining market share?","How has {entity} market share trended over last 26 weeks?","Which categories in {entity} are driving the share change?"]
```"""

    else:
        prompt = f"""You are a retail analytics expert. Explain this KPI to a retail buyer.

{clean_question}

{COMMON_RULES}

All KPIs currently showing: {summary}

Answer format:
- State the exact metric value and what it means in plain retail language
- Whether it is healthy, concerning, or neutral — based on the exact YoY change shown
- What the YoY change (in parentheses) implies for the business
Then add 3 specific follow-up questions based on what you just answered.
Use the actual entity name ({entity}) and metric ({metric_lbl}) and reference specific numbers — avoid placeholder text.

Example format only — replace with real questions:
```followups
["Which departments drove the {clicked} change in {metric_lbl}?","Show weekly {metric_lbl} trend for {entity} over last 26 weeks?","Which categories in {entity} have the worst {metric_lbl} performance?"]
```"""

    try:
        ui_resp = _get_client().chat.completions.create(
            model=AGENT_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0,
        )
        raw_answer = ui_resp.choices[0].message.content or ''
    except Exception as e:
        raw_answer = f"Error generating explanation: {e}"

    followups, ui_answer = _parse_followups(raw_answer)

    last_sql, last_rows = '', []
    final_answer = ui_answer

    try:
        if entity and entity not in ('this entity', 'this division', 'this department'):
            state.entity = entity
            state.last_answer_snippet = final_answer[:300]
            _save_state(thread_id, state)
    except Exception:
        pass

    msg_id = None
    try:
        from services.conversation_store import save_message
        save_message(thread_id=thread_id, role='user',
                     content=question, question=question)
        msg_id = save_message(
            thread_id=thread_id, role='assistant',
            content=final_answer, question=question,
            answer=final_answer, sql_query=last_sql,
            followups=followups,
            genie_conv_id=_genie_conv_ids.get(thread_id, ''),
        )
    except Exception:
        pass

    return {
        'conversation_id': thread_id,
        'message_id':      msg_id,
        'question':        question,
        'answer':          final_answer,
        'sql':             last_sql,
        'rows':            last_rows,
        'row_count':       len(last_rows),
        'followups':       followups,
        'error':           None,
    }


def _try_answer_from_history(question: str, history: list[dict]) -> str | None:
    if not history:
        return None

    hist_text = ''
    for m in history[-6:]:
        if m.get('question'):
            hist_text += f"Q: {m['question']}\n"
        if m.get('answer'):
            hist_text += f"A: {m['answer'][:400]}\n\n"

    if not hist_text.strip():
        return None

    q_lower = question.lower()
    # NOTE: promo/projection questions now go to Genie (unmasked_look_forward_transformed_data_dummy
    # has been added to the Genie space) — do NOT intercept them here any more.
    # project_keywords kept for reference only — no early-return on these.

    prompt = f"""You are a decision engine for a retail analytics chatbot.

CONVERSATION HISTORY:
{hist_text}

NEW QUESTION: {question}

TASK: Decide if the new question can be answered accurately and completely
from the conversation history above — without querying any database.

Answer ONLY with one of these two responses:

1. If history contains the exact answer — respond with:
ANSWER: [your complete answer using only facts from history]

2. If Genie/database must be called — respond with:
NEED_GENIE

RULES for choosing NEED_GENIE (be conservative — when in doubt, use NEED_GENIE):
- New time period requested (e.g. "last 26 weeks" when history has YTD)
- Different entity requested (e.g. history has Dept 7, user asks about Dept 2)
- User asks for data not mentioned in history at all
- Question needs current/fresh data ("what is it now", "latest", "this week")
- Vague question that could mean multiple things
- History only partially covers the question
- Any number, metric or entity not explicitly stated in history

RULES for choosing ANSWER (only if ALL conditions met):
- The exact metric AND entity AND time period are all in history
- The specific number is clearly stated in a prior answer
- E.g. "What was Dept 7's revenue decline?" when history says "Dept 7 declined -8.3% to $1.93M in L52W"
- E.g. "Which dept had worst decline?" when history already ranked all departments

Do not fabricate or estimate any number. If unsure, use NEED_GENIE."""

    try:
        resp = _get_client().chat.completions.create(
            model=AGENT_MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0,
            max_tokens=600,
        )
        result = (resp.choices[0].message.content or '').strip()

        if result.startswith('NEED_GENIE') or not result.startswith('ANSWER:'):
            return None

        answer = result[len('ANSWER:'):].strip()
        if not answer or len(answer) < 10:
            return None

        log.info('[Agent] History sufficient — skipping Genie')
        return answer

    except Exception as e:
        log.warning('[Agent] History check failed: %s', e)
        return None

# ── Helpers ───────────────────────────────────────────────────────────────────

def _fmt_genie(result: dict) -> str:
    if result.get('error'):
        return json.dumps({"error": result['error'],
                           "note": "Try rephrasing the query."})
    parts = []
    if result.get('answer'):
        parts.append(f"Genie answer: {result['answer']}")
    if result.get('sql'):
        parts.append(f"SQL: {result['sql']}")
    rows = result.get('rows', [])
    if rows:
        parts.append(f"Total rows: {len(rows)}")
        parts.append(f"Data (first 20 rows):\n{json.dumps(rows[:20], default=str)}")
    else:
        parts.append("No data rows returned.")
    return '\n\n'.join(parts)


def _parse_followups(answer: str) -> tuple:
    match = re.search(r'```followups\s*([\s\S]*?)```', answer, re.IGNORECASE)
    if not match:
        return [], answer
    try:
        fups = json.loads(match.group(1).strip())
        clean = answer.replace(match.group(0), '').strip()
        return fups if isinstance(fups, list) else [], clean
    except Exception:
        return [], answer

# ── Question enricher ─────────────────────────────────────────────────────────

def _match_entity_in_question(question: str) -> Optional[tuple]:
    """
    Match department/category names mentioned in the question text against
    the live DEPARTMENT_ID/CATEGORY_ID lookup. Returns ('category', row) or
    ('department', row) or None — the match type matters because a category
    match's row also carries a (possibly irrelevant) DEPARTMENT, but a
    department-only match has no specific category to report.
    Shared by _resolve_entity_ids (SQL enrichment) and _update_state_from_result
    (drill-state tracking) — both need the same name match, just for different
    purposes.
    """
    try:
        from services.data_service import get_dept_cat_lookup
        rows = get_dept_cat_lookup()
    except Exception as e:
        log.warning('[Agent] dept/cat lookup failed: %s', e)
        return None

    qlow = question.lower()
    best_cat = None   # (len(name), row) — prefer the longest matching name
    best_dept = None
    for r in rows:
        cat = str(r.get('CATEGORY') or '')
        dept = str(r.get('DEPARTMENT') or '')
        if cat and cat.lower() in qlow:
            if not best_cat or len(cat) > len(best_cat[0]):
                best_cat = (cat, r)
        if dept and dept.lower() in qlow:
            if not best_dept or len(dept) > len(best_dept[0]):
                best_dept = (dept, r)

    if best_cat:
        return ('category', best_cat[1])
    if best_dept:
        return ('department', best_dept[1])
    return None


def _resolve_entity_ids(question: str) -> Optional[str]:
    """
    Format a [RESOLVED ENTITY: ...] enrichment string with exact IDs, so the
    agent doesn't have to write its own name->ID lookup subquery — GPT-4o has
    been observed fabricating IDs (e.g. DEPARTMENT_ID=7, CATEGORY_ID=101 for
    "Surface Cleaners", which doesn't exist) when left to do that itself.
    """
    match = _match_entity_in_question(question)
    if not match:
        return None
    kind, r = match

    if kind == 'category':
        part = f"CATEGORY '{r['CATEGORY']}' = DEPARTMENT_ID {r['DEPARTMENT_ID']}, CATEGORY_ID {r['CATEGORY_ID']}"
    else:
        part = f"DEPARTMENT '{r['DEPARTMENT']}' = DEPARTMENT_ID {r['DEPARTMENT_ID']}"

    return (
        "[RESOLVED ENTITY: " + part +
        " — use these exact IDs verbatim in any SQL filter. Do NOT write your own "
        "name-to-ID lookup subquery or guess an ID — the one given here is already "
        "confirmed correct for the current data.]"
    )


_NCRC_RE        = re.compile(r'ncrc|price.?group', re.IGNORECASE)
_PROMO_WINDOW_RE = re.compile(r'\b(21|22|23)\b|promo(tion)?\s*week|upcoming\s*(week|promo)', re.IGNORECASE)
_NON_PROMO_WINDOW_RE = re.compile(
    r'last\s+\d+\s+weeks?|year.to.date|\bytd\b|last\s+\d+\s+(month|quarter)s?|'
    r'\bweek\s*1?\d\b(?!\s*\d)',  # "week 1".."week 14" but not "week 21"+
    re.IGNORECASE,
)

def _ncrc_non_promo_window(question: str) -> bool:
    """
    True when the question asks for NCRC/price-group data over a window other
    than the promo weeks (21-23 of 2026) — which structurally has no answer,
    since Table 1 (actuals) has zero NCRC rows and Table 2 (look_forward)
    only covers weeks 21-23. GPT-4o has been observed ignoring the
    documented refusal rule and silently querying/returning promo-week data
    anyway when asked for "the last 12 weeks" — this check intercepts that
    case in code instead of relying on the model to follow instructions.
    """
    if not _NCRC_RE.search(question):
        return False
    if _PROMO_WINDOW_RE.search(question):
        return False
    return bool(_NON_PROMO_WINDOW_RE.search(question))

_RISK_RE = re.compile(
    r'\brisk(?:s)?\b|concerning|concern|watch.?out|monitor|red.?flag|attention|urgent|priority|prioriti[sz]e|at.?risk|pressure|deteriorat',
    re.IGNORECASE,
)

_LOOK_FORWARD_TABLE_RE = re.compile(
    r'(?:box_ai_databrick_merch\.default\.)?unmasked_look_forward_transformed_data_dummy',
    re.IGNORECASE,
)

_PERFORMANCE_TABLE = ACTUALS_TABLE


def _is_risk_question(question: str) -> bool:
    return bool(_RISK_RE.search(question or ''))


def _force_actuals_table_for_risk(genie_question: str, original_question: str = '') -> str:
    """
    Risk questions must use actual historical performance data, never forward-looking
    recommendations. This rewrites any accidental look-forward table selection before
    the query is sent to Genie.
    """
    combined = f"{genie_question or ''} {original_question or ''}"
    if not _is_risk_question(combined):
        return genie_question

    q = genie_question or original_question or ''

    q = _LOOK_FORWARD_TABLE_RE.sub(_PERFORMANCE_TABLE, q)

    if 'new_product_trends_weekly_data_dummy_unmasked_flattened' not in q:
        q += f"\n\nUse the {_PERFORMANCE_TABLE} table."

    q += (
        "\n\n[RISK ROUTING RULE: This is a risk/concern/watch-out question. "
        "Use historical actuals from new_product_trends_weekly_data_dummy_unmasked_flattened only. "
        "Do NOT use unmasked_look_forward_transformed_data_dummy. "
        "Do NOT use promo recommendation, projected uplift, recommended price, NCRC, price-group, "
        "or final-plan data to answer risk questions. Identify risks from actual KPI signals such as "
        "sales decline, unit decline, AGP/margin pressure, markdowns, cost pressure, weak YoY change, "
        "market-share softness, AIV movement, or underperforming departments/categories/classes/UPCs.]"
    )
    q += "\n\n" + _actuals_sql_guidance()

    return q
_YTD_RE = re.compile(r'year.to.date|\bytd\b', re.IGNORECASE)
_INCLUDE_PARTIAL_RE = re.compile(
    r'including\s+this\s+week|with\s+partial\s+data|include\s+(the\s+)?(partial|incomplete|in.progress)\s+week',
    re.IGNORECASE,
)


def _wants_complete_weeks_reminder(question: str) -> bool:
    """
    True unless the question is YTD (which deliberately includes the
    partial week only when explicitly requested) or explicitly asks to include partial data.
    Used to nudge Genie toward INCOMPLETE_WEEK_FLAG=0 by default for any
    other time window — relying on the documented rule alone isn't reliable
    enough on its own (GPT-4o has been observed skipping documented rules).
    """
    if _YTD_RE.search(question):
        return False
    if _INCLUDE_PARTIAL_RE.search(question):
        return False
    return True


def _enrich_question_legacy(question: str, page_context: str) -> str:
    enrichments = []

    resolved = _resolve_entity_ids(question)
    if resolved:
        enrichments.append(resolved)

    if _wants_complete_weeks_reminder(question):
        enrichments.append(
            "[DEFAULT: use complete weeks only — filter INCOMPLETE_WEEK_FLAG_CLEAN = 0 on both CY and LY "
            "sides for this time window, unless this is a YTD question (YTD uses complete weeks by default; only explicitly requested partial data includes "
            "the in-progress current week) or the user explicitly asked to include partial/incomplete "
            "week data.]"
        )

    if page_context:
        fp = re.search(r'Filter Period:\s*([^|]+)', page_context or '')
        fc = re.search(r'Comparison:\s*([^|]+)', page_context or '')
        if fp:
            has_explicit_year = bool(re.search(r'\b(20\d{2})\b', question))
            if not has_explicit_year:
                enrichments.append(f"[DEFAULT TIME WINDOW: {fp.group(1).strip()}]")
        if fc:
            enrichments.append(f"[DEFAULT COMPARISON: {fc.group(1).strip()}]")

    enrichments.append(
        "[DATA BOUNDARIES: "
        "new_product_trends_weekly_data_dummy_unmasked_flattened: 2026 finalized reporting has Wk 1-13; Wk 14 is incomplete. "
        "2025 has 53 weeks (complete). 2024 has 52 weeks (complete). "
        "Weeks 15-20 of 2026 do NOT exist in new_product_trends_weekly_data_dummy_unmasked_flattened — do not query them. "
        "unmasked_look_forward_transformed_data_dummy: covers Wk 21-23 of 2026 only (future promo weeks). "
        "DEPARTMENT_ID 3 (Snacks) has ZERO rows in unmasked_look_forward_transformed_data_dummy — if asked about promos for "
        "this department, say it is not covered by promo planning data, do NOT say 'no promos were finalized'. "
        "Any finalized YoY comparison involving 2026 performance data MUST cap CY to latest complete week 13 unless partial data is explicitly requested.]"
    )

    enrichments.append(
        "[MANDATORY SQL TEMPLATE for any YTD / last-N-weeks / 'vs LY' comparison against "
        "new_product_trends_weekly_data_dummy_unmasked_flattened — copy this structure exactly, only substituting the "
        "department_id/category_id/week-count values. Do not deviate from this structure:\n"
        "```sql\n"
        "WITH cy AS (\n"
        "  SELECT SUM(NET_AMT) AS cy_revenue,\n"
        "         SUM(ITEM_QTY) AS cy_units\n"
        "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
        "  WHERE DEPARTMENT_ID = <id> AND CATEGORY_ID = <id>   -- exact integer IDs, NEVER name ILIKE/wildcard\n"
        "    AND FISCAL_YEAR_NBR = <current_year> AND FISCAL_WEEK_NBR <= <max_week>\n"
        "    -- CY uses finalized complete weeks by default — filter INCOMPLETE_WEEK_FLAG_CLEAN = 0 unless partial data is explicitly requested\n"
        "),\n"
        "ly_weeks AS (\n"
        "  SELECT DISTINCT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY\n"
        "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
        "  WHERE DEPARTMENT_ID = <id> AND CATEGORY_ID = <id>\n"
        "    AND FISCAL_YEAR_NBR = <current_year> AND FISCAL_WEEK_NBR <= <max_week>\n"
        "    AND COALESCE(INCOMPLETE_WEEK_FLAG,0) = 0   -- MUST filter here, or the LY total is inflated/wrong\n"
        "),\n"
        "ly AS (\n"
        "  SELECT SUM(NET_AMT) AS ly_revenue,\n"
        "         SUM(ITEM_QTY) AS ly_units\n"
        "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
        "  WHERE DEPARTMENT_ID = <id> AND CATEGORY_ID = <id>\n"
        "    AND (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY FROM ly_weeks)\n"
        ")\n"
        "SELECT cy.cy_revenue, ly.ly_revenue, TRY_DIVIDE(cy.cy_revenue-ly.ly_revenue, ly.ly_revenue)*100 AS revenue_yoy_pct,\n"
        "       cy.cy_units, ly.ly_units, TRY_DIVIDE(cy.cy_units-ly.ly_units, ly.ly_units)*100 AS units_yoy_pct\n"
        "FROM cy, ly\n"
        "```\n"
        "Three confirmed failure modes to avoid, with proof: "
        "(1) Filtering DEPARTMENT/CATEGORY by name with ILIKE or wildcards instead of exact DEPARTMENT_ID/"
        "CATEGORY_ID integers — 'DEPARTMENT 1' as a substring also matches 'DEPARTMENT 10'-'19', silently "
        "blending unrelated departments into the total. "
        "(2) Matching the prior year by raw week number ('FISCAL_YEAR_NBR=2025 AND FISCAL_WEEK_NBR<=14') instead "
        "of the FISCAL_YEAR_NBR_LY/FISCAL_WEEK_NBR_LY columns — for Dept 1/Cat 10 YTD this computes -6.5% revenue "
        "instead of the correct -0.49%. "
        "(3) Applying the INCOMPLETE_WEEK_FLAG filter to the CY side, or omitting it from the LY lookup — for the "
        "same example this computes -8.0% revenue instead of -0.49%, and flips units from +3.45% (correct, "
        "matches the dashboard heatmap) to negative (wrong). The dashboard heatmap is always the source of truth "
        "for these numbers — if your result disagrees with it, your SQL has one of these three bugs.]"
    )

    if re.search(r'which\s+departments?|all\s+departments?', question, re.IGNORECASE) and \
       not _resolve_entity_ids(question):
        enrichments.append(
            "[MANDATORY SQL TEMPLATE for ranking ALL departments (cross-department comparison, no "
            "single department/category named) against new_product_trends_weekly_data_dummy_unmasked_flattened — "
            "GROUP BY DEPARTMENT_ID DIRECTLY. Do NOT decompose by CATEGORY_ID and roll up to department:\n"
            "```sql\n"
            "WITH recent AS (\n"
            "  SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR\n"
            "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
            "  WHERE COALESCE(INCOMPLETE_WEEK_FLAG,0) = 0\n"
            "  GROUP BY FISCAL_YEAR_NBR, FISCAL_WEEK_NBR\n"
            "  ORDER BY FISCAL_YEAR_NBR DESC, FISCAL_WEEK_NBR DESC LIMIT <N>\n"
            "),\n"
            "cy AS (\n"
            "  SELECT DEPARTMENT_ID, DEPARTMENT,\n"
            "         SUM(NET_AMT) AS cy_revenue,\n"
            "         SUM(ITEM_QTY) AS cy_units\n"
            "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
            "  WHERE (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR FROM recent)\n"
            "  GROUP BY DEPARTMENT_ID, DEPARTMENT\n"
            "),\n"
            "ly_weeks AS (\n"
            "  SELECT DISTINCT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY\n"
            "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
            "  WHERE (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR, FISCAL_WEEK_NBR FROM recent)\n"
            "),\n"
            "ly AS (\n"
            "  SELECT DEPARTMENT_ID,\n"
            "         SUM(NET_AMT) AS ly_revenue,\n"
            "         SUM(ITEM_QTY) AS ly_units\n"
            "  FROM box_ai_databrick_merch.default.new_product_trends_weekly_data_dummy_unmasked_flattened\n"
            "  WHERE (FISCAL_YEAR_NBR, FISCAL_WEEK_NBR) IN (SELECT FISCAL_YEAR_NBR_LY, FISCAL_WEEK_NBR_LY FROM ly_weeks)\n"
            "  GROUP BY DEPARTMENT_ID\n"
            ")\n"
            "SELECT cy.DEPARTMENT, cy.cy_revenue, ly.ly_revenue, cy.cy_units, ly.ly_units\n"
            "FROM cy JOIN ly ON cy.DEPARTMENT_ID = ly.DEPARTMENT_ID\n"
            "```\n"
            "**Confirmed failure mode — do not repeat this.** A query that instead built a per-CATEGORY "
            "LY-week lookup CTE without deduplicating it (one row per UPC per week, not DISTINCT), then "
            "joined the fact table back to that un-deduplicated CTE, caused an N×N fan-out — verified: "
            "783 raw joined rows where only 55 distinct (category, LY-week) combinations existed for a "
            "single department, inflating SUM(ly_revenue)/SUM(ly_units) several-fold. This made every "
            "department's LY total look artificially huge, so 'cy_revenue > ly_revenue' was false "
            "everywhere and the query wrongly reported zero qualifying departments. Querying DEPARTMENT_ID "
            "directly (never via a category breakdown) avoids this fan-out entirely — there is no reason "
            "to decompose by category for a department-level ranking question.]"
        )

    if re.search(r'ncrc|price.?group', question, re.IGNORECASE) and \
       re.search(r'declin|degrowth|drop|decreas|worst|lowest', question, re.IGNORECASE):
        enrichments.append(
            "[MANDATORY SQL TEMPLATE for 'top declining NCRC/price-group items' against "
            "unmasked_look_forward_transformed_data_dummy — copy this structure exactly, only "
            "substituting department_id/category_id. GROUP BY NCRC ONLY (never UPC_NBR — a single NCRC "
            "covers multiple UPCs, and grouping by UPC_NBR too produces duplicate NCRC rows with "
            "fragmented, near-zero values, which is wrong):\n"
            "```sql\n"
            "SELECT NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC,\n"
            "       SUM(BASE_UNITS) AS base_units,\n"
            "       SUM(TRY_CAST(LY_UNITS AS DOUBLE)) AS ly_units,\n"
            "       SUM(BASE_UNITS) - SUM(TRY_CAST(LY_UNITS AS DOUBLE)) AS units_change,\n"
            "       TRY_DIVIDE(SUM(BASE_UNITS) - SUM(TRY_CAST(LY_UNITS AS DOUBLE)), SUM(TRY_CAST(LY_UNITS AS DOUBLE))) * 100 AS pct_change\n"
            "FROM box_ai_databrick_merch.default.unmasked_look_forward_transformed_data_dummy\n"
            "WHERE DEPARTMENT_ID = <id> AND CATEGORY_ID = <id> AND METRIC_PLAN = 'UNITS'\n"
            "GROUP BY NATIONAL_COMMON_RETAIL_CD, NATIONAL_COMMON_RETAIL_CD_DSC\n"
            "HAVING SUM(TRY_CAST(LY_UNITS AS DOUBLE)) > 0   -- exclude NCRCs with no real LY baseline, they produce meaningless/null pct_change\n"
            "ORDER BY units_change ASC   -- rank by ABSOLUTE unit loss, NOT pct_change\n"
            "LIMIT 5\n"
            "```\n"
            "**Sort by `units_change` (absolute), never by `pct_change`.** A tiny item that drops from "
            "10 units to 0 scores a 'worse' -100% than a major item dropping from 5,000 to 500 units "
            "(-90%) — sorting by pct_change ASC surfaces the trivial item and buries the materially "
            "significant one. This is a confirmed failure mode: for 'Trash Bags' it surfaced five NCRCs "
            "with LY baselines of 2.5-117 units (meaningless noise) while burying the real top decliner. "
            "Sorting by absolute units_change instead surfaces the items that actually matter. "
            "If `units_change` ties are possible, pct_change is a fine secondary tiebreaker, never primary. "
            "The HAVING clause is required — without it, rows with LY_UNITS=0 or NULL dominate the "
            "result with a meaningless pct_change, which previously caused a real decline (e.g. -100%, "
            "-89%) to be buried under a page of zero-value rows.]"
        )

    if re.search(
        r'recommend(ed|ation)?\s+promo|promo\s+(recommend|plan)|best\s+promo|'
        r'projection|project(ed)?\s+units|how\s+does\s+the\s+units',
        question, re.IGNORECASE,
    ):
        enrichments.append(
            "[MANDATORY FILTERS for any query against unmasked_look_forward_transformed_data_dummy "
            "about promo recommendations or unit projections — both filters below are REQUIRED, not "
            "optional, on every such query:\n"
            "(1) `METRIC_PLAN = 'UNITS'` — every item/week appears 3x (once per UNITS/REVENUE/AGP plan); "
            "omitting this triples your row count with irrelevant plan variants mixed in.\n"
            "(2) `TRY_CAST(RANK AS INT) = 1` — RANK restarts at 1 independently for EVERY NCRC's own "
            "3-5 candidate promo tactics, it is NOT comparable across NCRCs. Omitting this filter pulls "
            "every lower-ranked candidate (including NOT_PROMOTED placeholder rows) alongside the real "
            "recommendation, and CONFUSES interpretation — a confirmed failure mode from this exact "
            "scenario: omitting these two filters caused the agent to read a NOT_PROMOTED row sitting "
            "next to a real recommendation and incorrectly conclude 'no promo recommendation exists' "
            "for two NCRCs that actually had strong recommendations (100+ unit projected lift) once "
            "correctly filtered to RANK=1.\n"
            "**Never state 'no recommendation exists' for an NCRC without having applied both filters "
            "first** — if you haven't, you are looking at noise, not the absence of a recommendation. "
            "`ORDER BY TRY_CAST(RANK AS INT) ASC LIMIT N` across MULTIPLE NCRCs (without filtering "
            "RANK=1 first) is also wrong for the same underlying reason — collapse to RANK=1 per NCRC "
            "FIRST, then order/limit by a real business metric (RECOMMENDED_AGP, UNITS_LIFT_BASE, "
            "RECOMMENDED_UNITS, etc.) if highlighting a subset.]"
        )

    if re.search(r'categor|\bclass(es)?\b', question, re.IGNORECASE):
        enrichments.append(
            "[NAME vs ID — confirmed failure mode: a 'which categories declined' query grouped/selected "
            "by CATEGORY_ID only, never joining back to the CATEGORY name column, so the answer showed "
            "raw numbers ('Category 7') instead of real names. new_product_trends_weekly_data_dummy_unmasked_flattened "
            "already has DIVISION/DEPARTMENT/CATEGORY/CLASS as real name columns in the SAME row as their "
            "_ID counterparts — always GROUP BY and SELECT the NAME column (CATEGORY, CLASS), never the "
            "bare _ID alone, when working within this table. No join or lookup is needed to get the name "
            "here — it's already in the row.]"
        )

    if enrichments:
        return question + "\n\n" + "\n".join(enrichments)
    return question


def _enrich_question(question: str, page_context: str) -> str:
    """Add only compact, intent-compatible facts that Genie cannot safely infer.

    Genie Space owns general schema/query guidance. Keeping per-request context
    short reduces generation latency and avoids injecting a single-entity SQL
    template into ranking questions.
    """
    hints: list[str] = []

    resolved = _resolve_entity_ids(question)
    if resolved:
        hints.append(resolved)

    if page_context:
        fp = re.search(r'Filter Period:\s*([^|]+)', page_context)
        fc = re.search(r'Comparison:\s*([^|]+)', page_context)
        if fp and not re.search(r'\b20\d{2}\b', question):
            hints.append(f"[DEFAULT TIME WINDOW: {fp.group(1).strip()}]")
        if fc:
            hints.append(f"[DEFAULT COMPARISON: {fc.group(1).strip()}]")

    is_risk = _is_risk_question(question)
    is_performance = (ACTUALS_TABLE in question or 'new_product_trends_weekly_data_dummy_unmasked_flattened' in question or is_risk or (_is_analytics_question(question) and not _is_promo_or_ncrc_question(question)))
    is_ytd = bool(_YTD_RE.search(question))
    is_comparison = bool(re.search(
        r'\b(vs|versus|ly|last year|change|grew|growth)\b|declin|degrowth', question, re.I
    ))
    is_category_ranking = bool(re.search(r'categor', question, re.I)) and bool(
        re.search(r'top|bottom|lowest|highest|worst|best|rank|declin|contribut', question, re.I)
    )
    is_class_ranking = bool(re.search(r'\bclass(?:es)?\b', question, re.I)) and bool(
        re.search(r'top|bottom|lowest|highest|worst|best|rank|declin|contribut', question, re.I)
    )
    is_department_ranking = bool(re.search(r'departments?', question, re.I)) and bool(
        re.search(r'top|bottom|lowest|highest|worst|best|rank|which|all', question, re.I)
    ) and not resolved
    if is_risk:
        hints.append(
            "[RISK ROUTING: use only new_product_trends_weekly_data_dummy_unmasked_flattened. "
            "Never use unmasked_look_forward_transformed_data_dummy for risk, concern, monitor, "
            "watch-out, or red-flag questions. Risk must be based on actual historical KPI signals: "
            "sales decline, unit decline, AGP/margin pressure, markdowns, cost pressure, weak YoY change, "
            "market-share softness, AIV movement, or underperforming departments/categories/classes/UPCs. "
            "Do not use promo recommendations, projected uplift, recommended prices, NCRC, price-group, "
            "or Final_Plan data as risk evidence.]"
        )

    if is_performance:
        hints.append(_actuals_sql_guidance())
        if is_comparison:
            if is_ytd:
                hints.append(
                    "[YTD COMPARISON: Use finalized complete CY rows only by default. For 2026 YTD, use weeks 1-13 unless the user explicitly asks for incomplete week 14. Build LY from FISCAL_YEAR_NBR_LY_CLEAN and FISCAL_WEEK_NBR_LY_CLEAN; never match LY by raw week number.]"
                )
            else:
                hints.append(
                    "[PERIOD COMPARISON: choose the requested N most-recent DISTINCT complete CY weeks using INCOMPLETE_WEEK_FLAG_CLEAN=0, then map LY through FISCAL_YEAR_NBR_LY_CLEAN and FISCAL_WEEK_NBR_LY_CLEAN. Use identical CY/LY windows.]"
                )

        if is_category_ranking:
            hints.append(
                "[CATEGORY RANKING: filter only the resolved parent department; do not require a single "
                "CATEGORY_ID. GROUP BY CATEGORY_ID, CATEGORY and return CATEGORY as the label.]"
            )
        elif is_class_ranking:
            hints.append(
                "[CLASS RANKING: filter the resolved parent department/category when supplied; do not "
                "require a single CLASS_ID. GROUP BY CLASS_ID, CLASS and return CLASS as the label.]"
            )
        elif is_department_ranking:
            hints.append(
                "[DEPARTMENT RANKING: GROUP BY DEPARTMENT_ID, DEPARTMENT directly; do not roll up from "
                "a category join.]"
            )

    if re.search(r'ncrc|price.?group', question, re.I) and re.search(
        r'declin|degrowth|drop|decreas|worst|lowest', question, re.I
    ):
        hints.append(
            "[NCRC DECLINE: use unmasked_look_forward_transformed_data_dummy, METRIC_PLAN='UNITS', "
            "GROUP BY NATIONAL_COMMON_RETAIL_CD and its description only, require "
            "SUM(TRY_CAST(LY_UNITS AS DOUBLE))>0, and rank by absolute unit change.]"
        )

    if re.search(
        r'recommend(ed|ation)?\s+promo|promo\s+(recommend|plan)|best\s+promo|projection|project(ed)?\s+units',
        question, re.I,
    ):
        hints.append(
            "[PROMO QUERY: use unmasked_look_forward_transformed_data_dummy with "
            "METRIC_PLAN='UNITS' and TRY_CAST(RANK AS INT)=1.]"
        )

    return question if not hints else question + "\n\n" + "\n".join(hints)

def _err(question, session_id, msg: str) -> dict:
    log.error('[Agent] %s', msg)
    return {
        'conversation_id': session_id, 'message_id': None,
        'question': question, 'answer': '',
        'sql': '', 'rows': [], 'row_count': 0,
        'followups': [], 'error': msg,
    }


def clear_session(session_id: str) -> None:
    _genie_conv_ids.pop(session_id, None)

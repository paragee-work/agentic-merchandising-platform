import json
import os
import threading

# ── Load .env if present ─────────────────────────────────────────
try:
    from dotenv import load_dotenv
    _here = os.path.dirname(__file__)
    for _p in [_here, os.path.join(_here,'..'), os.path.join(_here,'..','..'), os.path.join(_here,'..','..','..') ]:
        _env = os.path.join(_p, '.env')
        if os.path.exists(_env):
            load_dotenv(_env); break
except ImportError:
    pass

AZURE_OPENAI_API_KEY = os.getenv('AZURE_OPENAI_API_KEY', '')
AZURE_OPENAI_ENDPOINT = os.getenv('AZURE_OPENAI_ENDPOINT', '')
AZURE_OPENAI_API_VERSION = os.getenv('AZURE_OPENAI_API_VERSION', '2025-01-01-preview')
AZURE_OPENAI_MODEL = os.getenv('OPENAI_AGENT_MODEL', 'gpt-4o')

try:
    from openai import AzureOpenAI
    OPENAI_AVAILABLE = True
except ImportError:
    AzureOpenAI = None
    OPENAI_AVAILABLE = False

_client = None


def _get_client():
    """
    Azure OpenAI client only.
    This service intentionally does not support OPENAI_API_KEY / standard OpenAI.
    """
    global _client

    if not OPENAI_AVAILABLE:
        raise RuntimeError("openai package not installed — run: pip install openai")

    if not AZURE_OPENAI_API_KEY or not AZURE_OPENAI_ENDPOINT:
        raise RuntimeError(
            "Azure OpenAI is not configured. Set AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT."
        )

    if _client is None:
        _client = AzureOpenAI(
            api_key=AZURE_OPENAI_API_KEY,
            azure_endpoint=AZURE_OPENAI_ENDPOINT,
            api_version=AZURE_OPENAI_API_VERSION,
            timeout=60.0,
            max_retries=2,
        )

    return _client


def is_configured() -> bool:
    return bool(AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT and OPENAI_AVAILABLE)

_history: list = []
_div_context_cache = None
_div_context_cache_time = 0.0
_lock = threading.Lock()
_promotion_explanation_cache = {}
_promotion_explanation_cache_lock = threading.Lock()
_PROMOTION_EXPLANATION_CACHE_TTL = 600
_PROMOTION_EXPLANATION_CACHE_MAX = 100

_CONTEXT_TTL = 1800   # 30 min — matches data_service.CACHE_TTL_SECONDS

def _fmt_money(v):
    """Mirror of Fmt.money() in format.js — keeps AI context numbers in sync with UI display."""
    try:
        n = float(v or 0)
    except (TypeError, ValueError):
        return '—'
    a = abs(n)
    if a >= 1e9: return f'${n/1e9:.2f}B'
    if a >= 1e6: return f'${n/1e6:.2f}M'
    if a >= 1e3: return f'${n/1e3:.1f}K'
    return f'${n:.0f}'

def _load_division_context():
    """Load division KPI context — same data as the KPI page (YTD, one row per dept)."""
    lines = ["=== LIVE DIVISION DATA (DIVISION 1, YTD) ==="]
    try:
        from services.data_service import get_dept_rows
        rows = get_dept_rows()   # all periods — uses Databricks cache if already warm
        total_sales = 0.0
        dept_lines = []
        seen = set()
        for row in rows:
            if str(row.get('time_period', '')).strip().lower() != 'year_to_date':
                continue
            dept_id = str(row.get('DEPARTMENT_ID', '')).strip()
            if dept_id in seen:
                continue   # deduplicate: keep only first comparison row per dept
            seen.add(dept_id)
            try:
                sales = float(row.get('SALES_P2', 0) or 0)
                agp   = float(row.get('AGP_PCT_P2', 0) or 0)
                if 0 < agp < 1: agp *= 100
                mkt   = float(row.get('MARKET_SHARE_FOOD_P2', 0) or 0)
                chg   = float(row.get('SALES_PCT_CHG', 0) or 0)
                dept  = str(row.get('Department', '')).strip()
                total_sales += sales
                if dept:
                    dept_lines.append(
                        f"  {dept}: Revenue={_fmt_money(sales)} ({chg:+.1f}% vs LY)"
                        f"  Margin%={agp:.1f}%  FoodMktShare={mkt:.1f}%"
                    )
            except Exception:
                pass
        if not dept_lines:
            return "=== LIVE DIVISION DATA: unavailable — do NOT estimate or invent numbers ==="
        lines.append(f"Division Total Revenue (YTD): {_fmt_money(total_sales)}")
        lines.extend(dept_lines)
    except Exception as e:
        return f"=== LIVE DIVISION DATA: error ({e}) — do NOT estimate or invent numbers ==="
    return "\n".join(lines)

def _get_division_context():
    import time
    global _div_context_cache, _div_context_cache_time
    with _lock:
        if _div_context_cache is None or (time.time() - _div_context_cache_time > _CONTEXT_TTL):
            _div_context_cache = _load_division_context()
            _div_context_cache_time = time.time()
        return _div_context_cache

# ── DEEP-DIVE & BULLET-DRIVEN RULES ──────────────────────────────
RULES = """
CRITICAL SYSTEM MANDATES:
1. You are a retail dashboard assistant explaining metric changes to a business user in simple language.
2. NO strategies, NO recommendations, NO action items — only explain what the numbers mean in business context.
3. Respond in exactly 3-4 bullet points. Each bullet explains ONE metric — what it is, what changed, and what that means simply.
4. Use the EXACT numbers from the context — do not reformat, rescale or recompute any value.
5. Plain English only — no jargon like 'waterfall', 'compression', 'basis points', 'YoY drivers'.
6. Never contradict yourself in the same sentence (e.g. do not say 'increased... down' in the same bullet).
7. End with one plain summary sentence (not a question, not a recommendation) that ties all bullets together.
"""

def _build_system(page_context=''):
    return "\n".join([
        "You are a sharp, numbers-first retail analytics AI.",
        "IMPORTANT: Use ONLY the numbers provided in the context below. "
        "If the context is unavailable or shows no data, say so explicitly — "
        "do NOT estimate, guess, or invent figures. "
        "All monetary values are in USD, pre-formatted (e.g. '$1.54M'). Report them EXACTLY as shown.\n",
        _get_division_context(),
        page_context or '',
        RULES,
    ])

def enrich_genie_response(question: str, raw_answer: str, rows: list) -> str:
    """
    Rewrite Genie's raw database answer in plain business language.
    Uses Azure OpenAI only. Falls back to raw_answer on any failure.
    """
    if not raw_answer:
        return raw_answer

    try:
        client = _get_client()
    except Exception:
        return raw_answer

    rows_ctx = ''
    if rows:
        import json as _json
        sample = rows[:12]
        rows_ctx = f'\n\nData ({len(rows)} rows returned):\n{_json.dumps(sample, default=str)}'

    prompt = (
        f'User question: {question}\n\n'
        f'Raw answer from the database: {raw_answer}'
        f'{rows_ctx}\n\n'
        'Rewrite the above as a concise, business-friendly explanation for retail executives:\n'
        '- Lead with the single most important business insight\n'
        '- Use 2-4 bullet points; each bullet must be concrete and quantified\n'
        '- All values are in USD. Format currency with $ and scale (K for thousands, M for millions); format % to 1 decimal place\n'
        '- Explain what the numbers mean (e.g. "growing", "below target", "top performer")\n'
        '- Never mention "database", "query", "schema", "rows", or any technical term\n'
        '- Do NOT add a follow-up question at the end\n'
        '- If data is missing or the question cannot be answered, say so simply'
    )

    try:
        resp = client.chat.completions.create(
            model=AZURE_OPENAI_MODEL,
            messages=[
                {
                    'role': 'system',
                    'content': (
                        'You are a senior retail analytics consultant. You translate data results '
                        'into clear, jargon-free business insights for executives and category managers.'
                    ),
                },
                {'role': 'user', 'content': prompt},
            ],
            max_tokens=450,
            temperature=0.25,
        )
        return (resp.choices[0].message.content or '').strip()
    except Exception:
        return raw_answer


def generate_promotion_explanation(context: dict) -> str:
    """
    Generate the UPC3 promotion optimizer explanation using Azure OpenAI only.
    The caller owns UI fallback on failure.
    """
    if not isinstance(context, dict):
        raise ValueError('Promotion explanation context must be an object')

    cache_key = _promotion_explanation_cache_key(context)
    cached = _get_cached_promotion_explanation(cache_key)
    if cached:
        return cached

    prompt = _build_promotion_explanation_prompt(context)
    messages = [
        {
            'role': 'system',
            'content': (
                'You are a senior retail promotion optimization analyst. '
                'Explain recommendations using only supplied optimizer context. '
                'Do not invent product facts, performance history, funding, margin, '
                'confidence, or guardrail details. Never mention prompts, JSON, APIs, '
                'models, databases, Genie, or technical systems.'
            ),
        },
        {'role': 'user', 'content': prompt},
    ]

    client = _get_client()
    resp = client.chat.completions.create(
        model=AZURE_OPENAI_MODEL,
        messages=messages,
        max_tokens=420,
        temperature=0.2,
    )

    explanation = (resp.choices[0].message.content or '').strip()
    _set_cached_promotion_explanation(cache_key, explanation)
    return explanation


def _promotion_explanation_cache_key(context: dict) -> str:
    product = context.get('product') or {}
    request_context = context.get('context') or {}
    selected = context.get('selected_candidate') or {}
    key_payload = {
        'ncrc_id': product.get('ncrc_id') or '',
        'week': request_context.get('week_key') or request_context.get('week') or '',
        'objective': request_context.get('selected_objective') or '',
        'selected_candidate': selected,
    }
    return json.dumps(key_payload, sort_keys=True, default=str, ensure_ascii=False)


def _get_cached_promotion_explanation(cache_key: str) -> str:
    import time
    now = time.time()
    with _promotion_explanation_cache_lock:
        cached = _promotion_explanation_cache.get(cache_key)
        if not cached:
            return ''
        if now - cached.get('created_at', 0) > _PROMOTION_EXPLANATION_CACHE_TTL:
            _promotion_explanation_cache.pop(cache_key, None)
            return ''
        return cached.get('explanation', '')


def _set_cached_promotion_explanation(cache_key: str, explanation: str) -> None:
    if not explanation:
        return
    import time
    with _promotion_explanation_cache_lock:
        _promotion_explanation_cache[cache_key] = {
            'created_at': time.time(),
            'explanation': explanation,
        }
        if len(_promotion_explanation_cache) <= _PROMOTION_EXPLANATION_CACHE_MAX:
            return
        oldest_key = min(
            _promotion_explanation_cache,
            key=lambda key: _promotion_explanation_cache[key].get('created_at', 0),
        )
        _promotion_explanation_cache.pop(oldest_key, None)


def _build_promotion_explanation_prompt(context: dict) -> str:
    compact_context = json.dumps(context, default=str, ensure_ascii=False)[:18000]
    return (
        'Write the text for a right-side "Why this promotion?" panel.\n\n'
        'Required content, in this order but without section headings:\n'
        '1. Bottom-line recommendation.\n'
        '2. Why the selected tactic fits the selected objective.\n'
        '3. Projected business impact using only supplied units, sales, AGP, lift, margin, or score values.\n'
        '4. Comparison against the other visible candidate tactics.\n'
        '5. Reliability or confidence interpretation.\n'
        '6. Guardrail or risk signals.\n'
        '7. Vendor funding or margin impact when available.\n'
        '8. Final action-oriented recommendation.\n\n'
        'Style rules:\n'
        '- Business-facing, confident, concise, and explainable.\n'
        '- 2 to 4 short paragraphs total, no markdown table, no bullets.\n'
        '- Start exactly with "Bottom line:".\n'
        '- Use exact values and tactic names from the context; do not add or estimate numbers.\n'
        '- If a metric is unavailable, omit it or say it is not available.\n'
        '- Treat "revenue" objective as the Sales view.\n'
        '- If the selected tactic is not ranked #1, explain why it is staged rather than calling it the top option.\n\n'
        'Promotion optimizer context:\n'
        f'{compact_context}'
    )


def clear_history():
    with _lock:
        _history.clear()

def chat(message, page_context=''):
    """
    Main chat entry-point. Supports the contextual-agent payload protocol:
        "<user-visible question> [HIDDEN_PAYLOAD] [NEW_SESSION] Context Data: <table dump>"

    Azure OpenAI only. No OPENAI_API_KEY fallback.
    """
    try:
        client = _get_client()
    except Exception as e:
        return f"AI not configured: {str(e)}"

    with _lock:
        # ── Contextual-agent payload handling ─────────────────────────
        if "[HIDDEN_PAYLOAD]" in message or "[NEW_SESSION]" in message:
            _history.clear()
            parts       = message.split("[HIDDEN_PAYLOAD]")
            user_query  = parts[0].replace("[NEW_SESSION]", "").strip()
            hidden_data = parts[1].strip() if len(parts) > 1 else ""
            ai_prompt = (
                f"Target Metric: {user_query}\n\n"
                f"Context Data: {hidden_data}\n\n"
                "INSTRUCTION: Perform a deep-dive analysis on the Target Metric "
                "using the context data to find root causes or dimensional breakdowns. "
                "Do NOT compare unrelated KPIs. Use short bullet points and numbers. "
                "Use a markdown table only if breaking down this specific metric. "
                "No paragraphs."
            )
            _history.append({"role": "user", "content": ai_prompt})
        else:
            _history.append({"role": "user", "content": message})

        if len(_history) > 16:
            del _history[:-16]

        snapshot = list(_history)

    try:
        resp = client.chat.completions.create(
            model=AZURE_OPENAI_MODEL,
            messages=[{"role": "system", "content": _build_system(page_context)}] + snapshot,
            max_tokens=400,
            temperature=0.2,
        )
        reply = (resp.choices[0].message.content or '').strip()

        with _lock:
            _history.append({"role": "assistant", "content": reply})

        return reply
    except Exception as e:
        return f"AI error: {str(e)}"

"""
genie_service.py — Databricks Genie Conversation API
=====================================================
Implements the exact same flow as the official Genie notebook:
  1. POST /start-conversation  → get conversation_id + message_id
  2. GET  /conversations/{id}/messages/{msg_id}  → poll until COMPLETED
  3. Parse attachments: att["text"] for answer, att["query"] for SQL
  4. GET  /conversations/{id}/messages/{msg_id}/query-result/{attachment_id}
         → fetch actual data rows (max 5000)
         → fallback to /attachments/{attachment_id}/query-result on 404

Setup:
    Add to src/.env:
        DATABRICKS_HOST            = https://adb-xxxx.azuredatabricks.net
        DATABRICKS_TOKEN           = dapixxx...
        DATABRICKS_GENIE_SPACE_ID  = 01jnxxx...   ← from Databricks UI → AI/BI → Genie → Space URL
"""

from __future__ import annotations
import os, time, logging, requests
from services.performance_log import performance_event

log = logging.getLogger(__name__)

try:
    from dotenv import load_dotenv
    _here = os.path.dirname(__file__)
    for _p in [_here, os.path.join(_here,'..'), os.path.join(_here,'..','..'),
               os.path.join(_here,'..','..','..'),]:
        if os.path.exists(os.path.join(_p, '.env')):
            load_dotenv(os.path.join(_p, '.env'), override=True); break
except ImportError:
    pass


# ── Read credentials fresh on every call (avoids stale token after rotation) ──

def _headers() -> dict:
    return {
        'Authorization': f'Bearer {os.getenv("DATABRICKS_TOKEN", "")}',
        'Content-Type':  'application/json',
    }

def _base_url() -> str:
    host     = os.getenv('DATABRICKS_HOST', '').rstrip('/')
    space_id = os.getenv('DATABRICKS_GENIE_SPACE_ID', '')
    return f'{host}/api/2.0/genie/spaces/{space_id}'

def is_configured() -> bool:
    return bool(
        os.getenv('DATABRICKS_HOST') and
        os.getenv('DATABRICKS_TOKEN') and
        os.getenv('DATABRICKS_GENIE_SPACE_ID')
    )


POLL_INTERVAL_S = 1.0
MAX_WAIT_S      = 120.0
ANSWER_PAYLOAD_CONFIRM_POLLS = 2


# ── API methods ────────────────────────────────────────────────────────────────

def _start_conversation(question: str) -> dict:
    """POST /start-conversation → { conversation: {id}, message: {id} }"""
    url  = f'{_base_url()}/start-conversation'
    resp = requests.post(url, headers=_headers(), json={'content': question}, timeout=30)
    resp.raise_for_status()
    return resp.json()


def _continue_conversation(conversation_id: str, question: str) -> dict:
    """POST /conversations/{id}/messages → continue existing conversation"""
    url  = f'{_base_url()}/conversations/{conversation_id}/messages'
    resp = requests.post(url, headers=_headers(), json={'content': question}, timeout=30)
    resp.raise_for_status()
    return resp.json()


def _get_message(conversation_id: str, message_id: str) -> dict:
    """GET /conversations/{id}/messages/{msg_id} → poll for status"""
    url  = f'{_base_url()}/conversations/{conversation_id}/messages/{message_id}'
    resp = requests.get(url, headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def _get_query_result(conversation_id: str, message_id: str, attachment_id: str) -> dict:
    """
    Fetch actual data rows for a query attachment.
    Tries primary endpoint first, falls back to alternative on 404.
    """
    primary_url = (f'{_base_url()}/conversations/{conversation_id}'
                   f'/messages/{message_id}/query-result/{attachment_id}')
    resp = requests.get(primary_url, headers=_headers(), timeout=30)
    if resp.status_code == 404:
        fallback_url = (f'{_base_url()}/conversations/{conversation_id}'
                        f'/messages/{message_id}/attachments/{attachment_id}/query-result')
        resp = requests.get(fallback_url, headers=_headers(), timeout=30)
    resp.raise_for_status()
    return resp.json()


def _has_complete_answer_payload(message: dict) -> bool:
    """Detect a finished Genie answer whose top-level status is stale.

    Genie occasionally remains in ASKING_AI after it has attached both the
    generated SQL and its final narrative answer. Requiring both artifacts
    avoids treating an intermediate query-only message as complete.
    """
    has_sql = False
    has_answer = False
    for attachment in message.get('attachments') or []:
        query = attachment.get('query')
        if isinstance(query, dict):
            has_sql = has_sql or bool(query.get('query'))
        else:
            has_sql = has_sql or bool(query)

        text = attachment.get('text')
        if isinstance(text, dict):
            has_answer = has_answer or bool(text.get('content'))
        else:
            has_answer = has_answer or bool(text)

    return has_sql and has_answer


def _wait_for_completion(conversation_id: str, message_id: str) -> dict:
    """Poll until message status is COMPLETED or FAILED."""
    start = time.time()
    start_perf = time.perf_counter()
    msg   = {}
    answer_payload_polls = 0
    while time.time() - start < MAX_WAIT_S:
        msg    = _get_message(conversation_id, message_id)
        status = msg.get('status', '')
        log.debug('[Genie] conversation=%s status=%s elapsed=%.1fs',
                  conversation_id, status, time.time()-start)
        if status == 'COMPLETED':
            return {'status': 'COMPLETED', 'message': msg,
                    'elapsed_s': round(time.perf_counter() - start_perf, 3)}
        if status in ('FAILED', 'ERROR', 'CANCELLED'):
            return {'status': status, 'message': msg,
                    'elapsed_s': round(time.perf_counter() - start_perf, 3)}

        # Databricks can leave the message status at ASKING_AI even after its
        # final SQL and answer attachments are present. Confirm the complete
        # payload on two consecutive polls, then use the normal attachment and
        # query-result parsing path instead of timing out and rerunning SQL.
        if _has_complete_answer_payload(msg):
            answer_payload_polls += 1
            if answer_payload_polls >= ANSWER_PAYLOAD_CONFIRM_POLLS:
                log.warning('[Genie] Recovering complete answer payload from stale status=%s',
                            status)
                return {'status': 'COMPLETED', 'message': msg,
                        'recovered_from_status': status,
                        'elapsed_s': round(time.perf_counter() - start_perf, 3)}
        else:
            answer_payload_polls = 0
        time.sleep(POLL_INTERVAL_S)
    return {'status': 'TIMEOUT', 'message': msg,
            'elapsed_s': round(time.perf_counter() - start_perf, 3)}


def _parse_attachments(result: dict, conversation_id: str, message_id: str) -> tuple:
    """Parse attachments from a COMPLETED message."""
    answer_parts = []
    sql          = ''
    rows         = []

    if result['status'] != 'COMPLETED':
        return '', '', []

    final_msg = result.get('message', {})
    for att in (final_msg.get('attachments') or []):
        att_id = att.get('attachment_id') or att.get('id')

        text_content = att.get('text')
        if text_content:
            if isinstance(text_content, dict):
                answer_parts.append(text_content.get('content', str(text_content)))
            else:
                answer_parts.append(str(text_content))

        query_content = att.get('query')
        if query_content:
            if isinstance(query_content, dict):
                sql = query_content.get('query', '')
            else:
                sql = str(query_content)

            if att_id:
                try:
                    qr   = _get_query_result(conversation_id, message_id, att_id)
                    rows = _parse_query_result(qr)
                except Exception as e:
                    log.warning('[Genie] Could not fetch rows for attachment %s: %s', att_id, e)

    return '\n\n'.join(answer_parts), sql, rows


def _parse_query_result(result_data: dict) -> list[dict]:
    """Parse Genie query result into a list of dicts."""
    sr = result_data.get('statement_response', result_data)

    manifest     = sr.get('manifest', {})
    columns_info = manifest.get('schema', {}).get('columns', [])
    col_names    = [c.get('name', f'col_{i}') for i, c in enumerate(columns_info)]

    result_section = sr.get('result', {})
    data_array     = result_section.get('data_array', [])

    if not col_names:
        cols      = result_data.get('columns', [])
        col_names = [c.get('name', f'col_{i}') if isinstance(c, dict) else str(c)
                     for i, c in enumerate(cols)]
    if not data_array:
        data_array = result_data.get('data', result_data.get('rows', []))

    if col_names and data_array:
        return [dict(zip(col_names, row)) for row in data_array]
    return []


def _extract_sql_from_message(message: dict) -> str:
    """Extract generated SQL even when Genie marks the message as failed."""
    for attachment in message.get('attachments') or []:
        query = attachment.get('query')
        if isinstance(query, dict) and query.get('query'):
            return str(query['query'])
        if query:
            return str(query)
    return ''


def _failure_detail(message: dict) -> object:
    """Prefer concise API error fields, retaining the payload as a final fallback."""
    for key in ('error', 'error_message', 'message', 'details'):
        value = message.get(key)
        if value:
            return value
    return message


# ── Public entry point ─────────────────────────────────────────────────────────

def ask(question: str, conversation_id: str | None = None,
        request_id: str | None = None) -> dict:
    """
    Send a natural language question to Databricks Genie.

    Args:
        question:        Plain English question.
        conversation_id: Optional — pass to continue an existing conversation.

    Returns:
        {
            "conversation_id": str,
            "message_id":      str,
            "question":        str,
            "answer":          str,
            "sql":             str,
            "rows":            list,
            "row_count":       int,
            "error":           str | None
        }
    """
    if not is_configured():
        return _err(question,
                    "Genie not configured. Add DATABRICKS_GENIE_SPACE_ID to src/.env\n"
                    "Find your Space ID: Databricks UI → AI/BI → Genie → your Space → copy ID from URL")

    total_started = time.perf_counter()
    start_started = time.perf_counter()
    performance_event('genie_call_started', request_id=request_id,
                      conversation_id=conversation_id, question=question,
                      character_count=len(question))
    try:
        if conversation_id:
            resp            = _continue_conversation(conversation_id, question)
            message_id      = resp.get('id') or resp.get('message_id')
        else:
            resp            = _start_conversation(question)
            conversation_id = resp.get('conversation', {}).get('id')
            message_id      = resp.get('message', {}).get('id')

        if not conversation_id or not message_id:
            return _err(question, f'Unexpected start-conversation response: {resp}')

        start_elapsed = time.perf_counter() - start_started
        log.info('[Timing] genie_start_conversation_s=%.3f conversation=%s message=%s',
                 start_elapsed, conversation_id, message_id)

    except Exception as e:
        return _err(question, f'Failed to start Genie conversation: {e}')

    try:
        result = _wait_for_completion(conversation_id, message_id)
        poll_elapsed = result.get('elapsed_s', 0.0)

        if result['status'] != 'COMPLETED':
            total_elapsed = time.perf_counter() - total_started
            failed_message = result.get('message') or {}
            failed_sql = _extract_sql_from_message(failed_message)
            failure = _failure_detail(failed_message)
            timings = {
                'start_conversation_s': round(start_elapsed, 3),
                'genie_processing_poll_s': round(poll_elapsed, 3),
                'query_result_fetch_s': 0.0,
                'total_s': round(total_elapsed, 3),
            }
            performance_event(
                'genie_call_failed', request_id=request_id,
                conversation_id=conversation_id, message_id=message_id,
                status=result['status'], timings=timings, sql=failed_sql,
                failure_detail=failure,
            )
            return _err(question,
                        f"Genie returned status: {result['status']}: {failure}",
                        conversation_id=conversation_id,
                        message_id=message_id, timings=timings,
                        sql=failed_sql, failure_detail=failure)

        fetch_started = time.perf_counter()
        answer, sql, rows = _parse_attachments(result, conversation_id, message_id)
        fetch_elapsed = time.perf_counter() - fetch_started

    except Exception as e:
        return _err(question, f'Error processing Genie response: {e}',
                    conversation_id=conversation_id, message_id=message_id)

    total_elapsed = time.perf_counter() - total_started
    timings = {
        'start_conversation_s': round(start_elapsed, 3),
        'genie_processing_poll_s': round(poll_elapsed, 3),
        'query_result_fetch_s': round(fetch_elapsed, 3),
        'total_s': round(total_elapsed, 3),
    }
    log.info('[Timing] genie_total_s=%.3f poll_s=%.3f result_fetch_s=%.3f rows=%d',
             total_elapsed, poll_elapsed, fetch_elapsed, len(rows))
    log.info('[Genie SQL] conversation=%s message=%s\n%s',
             conversation_id, message_id, sql or '<no SQL returned>')
    performance_event(
        'genie_call_completed', request_id=request_id,
        conversation_id=conversation_id, message_id=message_id,
        status='COMPLETED', timings=timings, sql=sql,
        row_count=len(rows), answer=answer,
    )

    return {
        'conversation_id': conversation_id,
        'message_id':      message_id,
        'question':        question,
        'answer':          answer,
        'sql':             sql,
        'rows':            rows,
        'row_count':       len(rows),
        'timings':         timings,
        'error':           None,
    }


def _err(question: str, msg: str, **kwargs) -> dict:
    log.error('[Genie] %s', msg)
    return {
        'conversation_id': kwargs.get('conversation_id'),
        'message_id':      kwargs.get('message_id'),
        'question':        question,
        'answer':          '',
        'rows':            [],
        'row_count':       0,
        'timings':         kwargs.get('timings', {}),
        'failure_detail':  kwargs.get('failure_detail'),
        'sql':             kwargs.get('sql', ''),
        'error':           msg,
    }

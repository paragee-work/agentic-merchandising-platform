"""
AI/chatbot API routes — OpenAI agent with persistent conversation history.
"""
from flask import request, jsonify, Response, stream_with_context
from . import bp
import json
import queue
import threading
import time


# ── CHAT (legacy + new) ───────────────────────────────────────────────────────

@bp.route('/api/chat', methods=['POST'])
def api_chat():
    """
    POST /api/chat
    Body: { message, context, conversation_id }
    Returns: { reply, conversation_id, message_id, followups }
    """
    body         = request.get_json(force=True) or {}
    message      = body.get('message', '')
    if not message:
        msgs    = body.get('messages', [])
        message = msgs[-1]['content'] if msgs else ''
    session_id   = body.get('conversation_id')
    page_context = body.get('context', '')

    try:
        from services.agent_service import run as agent_run
        result = agent_run(message, session_id, page_context)
        return jsonify({
            'request_id':      result.get('request_id'),
            'reply':           result.get('answer') or result.get('error', ''),
            'conversation_id': result.get('conversation_id'),
            'message_id':      result.get('message_id'),
            'followups':       result.get('followups', []),
            'timings':         result.get('timings', {}),
        })
    except Exception as e:
        return jsonify({'reply': f'Error: {e}'})


@bp.route('/api/promo-explanation', methods=['POST'])
def api_promo_explanation():
    """
    POST /api/promo-explanation
    Body: promotion optimizer context from the UPC3 tactic editor.
    Returns: { explanation }
    """
    try:
        payload = request.get_json(force=True, silent=True) or {}
        from services.ai_service import generate_promotion_explanation
        explanation = generate_promotion_explanation(payload)
        if not explanation:
            return jsonify({'error': 'Empty explanation'}), 502
        return jsonify({'explanation': explanation})
    except Exception as e:
        return jsonify({'error': str(e)}), 503


@bp.route('/api/clear', methods=['POST'])
def api_clear():
    """Clear session — keeps DB history but resets in-memory Genie conv ID."""
    try:
        from services.ai_service import clear_history
        clear_history()
    except Exception:
        pass
    try:
        data = request.get_json(force=True, silent=True) or {}
        sid  = data.get('conversation_id')
        if sid:
            from services.agent_service import clear_session
            clear_session(sid)
    except Exception:
        pass
    return jsonify({'status': 'cleared'})

# ── GENIE (agent-powered) ─────────────────────────────────────────────────────


@bp.route('/api/genie/stream', methods=['POST'])
def api_genie_stream():
    """
    POST /api/genie/stream
    Streams safe progress statuses while the normal agent/Genie call runs, then emits the final JSON.
    This is not chain-of-thought; it only tells the user the chatbot is actively working.
    """
    data         = request.get_json(force=True, silent=True) or {}
    question     = (data.get('question') or '').strip()
    session_id   = data.get('conversation_id')
    page_context = data.get('page_context', '')

    if not question:
        return jsonify({'error': 'No question provided'}), 400

    def sse(event: str, payload) -> str:
        if not isinstance(payload, str):
            payload = json.dumps(payload, default=str)
        return f"event: {event}\ndata: {payload}\n\n"

    @stream_with_context
    def generate():
        qout: queue.Queue = queue.Queue(maxsize=1)

        def worker():
            try:
                from services.agent_service import run as agent_run
                qout.put(agent_run(question, session_id, page_context))
            except Exception as exc:
                qout.put({
                    'answer': '', 'sql': '', 'rows': [], 'row_count': 0,
                    'followups': [], 'error': str(exc),
                    'conversation_id': session_id,
                })

        threading.Thread(target=worker, daemon=True).start()

        first_status_seconds = 4.5
        final_status_seconds = 4.5

        yield sse('status', 'Refining the Question')
        first_started = time.monotonic()
        result = None

        while time.monotonic() - first_started < first_status_seconds:
            remaining = first_status_seconds - (time.monotonic() - first_started)
            try:
                result = qout.get(timeout=max(0.1, min(0.5, remaining)))
                break
            except queue.Empty:
                continue

        if result is not None:
            yield sse('status', 'Preparing the Answer')
            time.sleep(final_status_seconds)
            yield sse('final', result)
            return

        yield sse('status', 'Pulling the Data')

        while True:
            try:
                result = qout.get(timeout=10.0)
                yield sse('status', 'Preparing the Answer')
                time.sleep(final_status_seconds)
                yield sse('final', result)
                break
            except queue.Empty:
                yield ': ping\n\n'

    headers = {
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        'Connection': 'keep-alive',
    }
    return Response(generate(), mimetype='text/event-stream', headers=headers)


@bp.route('/api/genie', methods=['POST'])
def api_genie():
    """
    POST /api/genie
    Body: { question, conversation_id, page_context }
    Returns: { conversation_id, message_id, answer, sql, rows, row_count, followups, error }
    """
    try:
        data         = request.get_json(force=True, silent=True) or {}
        question     = (data.get('question') or '').strip()
        session_id   = data.get('conversation_id')
        page_context = data.get('page_context', '')
        if not question:
            return jsonify({'error': 'No question provided'}), 400

        from services.agent_service import run as agent_run
        result = agent_run(question, session_id, page_context)
        return jsonify(result)

    except Exception as e:
        return jsonify({'answer': '', 'sql': '', 'rows': [],
                        'row_count': 0, 'followups': [], 'error': str(e)})


# ── CONVERSATION HISTORY API ──────────────────────────────────────────────────

@bp.route('/api/chat/threads', methods=['GET'])
def api_chat_threads():
    """GET /api/chat/threads — return recent conversation threads."""
    try:
        from services.conversation_store import init_db, get_recent_threads
        init_db()
        threads = get_recent_threads(limit=20)
        return jsonify({'threads': threads})
    except Exception as e:
        return jsonify({'threads': [], 'error': str(e)})


@bp.route('/api/chat/thread/<thread_id>', methods=['GET'])
def api_chat_thread(thread_id):
    """GET /api/chat/thread/<id> — return messages in a thread."""
    try:
        from services.conversation_store import init_db, get_thread_history, get_thread
        init_db()
        thread = get_thread(thread_id)
        if not thread:
            return jsonify({'error': 'Thread not found'}), 404
        messages = get_thread_history(thread_id, max_messages=50)
        return jsonify({'thread': thread, 'messages': messages})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

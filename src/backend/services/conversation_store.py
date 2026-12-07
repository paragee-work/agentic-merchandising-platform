"""
conversation_store.py — SQLite-backed conversation + drill-down state
"""
import sqlite3, json, os, uuid, time, logging

log = logging.getLogger(__name__)

_DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        '..', '..', 'chat_history.db')

def _conn():
    c = sqlite3.connect(_DB_PATH, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    return c

def init_db():
    with _conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS threads (
            thread_id    TEXT PRIMARY KEY,
            user_id      TEXT DEFAULT 'default',
            page_context TEXT DEFAULT '',
            drill_state  TEXT DEFAULT '{}',
            created_at   REAL NOT NULL,
            updated_at   REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
            message_id    TEXT PRIMARY KEY,
            thread_id     TEXT NOT NULL,
            role          TEXT NOT NULL,
            content       TEXT NOT NULL,
            question      TEXT DEFAULT '',
            answer        TEXT DEFAULT '',
            sql_query     TEXT DEFAULT '',
            followups     TEXT DEFAULT '[]',
            genie_conv_id TEXT DEFAULT '',
            created_at    REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_thread
            ON messages(thread_id, created_at);
        """)

def create_thread(page_context: str = '', user_id: str = 'default') -> str:
    tid = str(uuid.uuid4())
    now = time.time()
    with _conn() as c:
        c.execute(
            "INSERT INTO threads VALUES (?,?,?,?,?,?)",
            (tid, user_id, page_context, '{}', now, now)
        )
    return tid

def get_thread(thread_id: str) -> dict | None:
    with _conn() as c:
        row = c.execute("SELECT * FROM threads WHERE thread_id=?",
                        (thread_id,)).fetchone()
    return dict(row) if row else None

def save_message(thread_id: str, role: str, content: str,
                 question: str = '', answer: str = '',
                 sql_query: str = '', followups: list = None,
                 genie_conv_id: str = '') -> str:
    import traceback as _tb
    stack = _tb.format_stack()
    caller = stack[-3].strip() if len(stack) >= 3 else ''
    log.warning('[SAVE] role=%s q=%.40s caller=%.120s', role, question, caller)
    mid = str(uuid.uuid4())
    now = time.time()
    with _conn() as c:
        c.execute(
            "INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?)",
            (mid, thread_id, role, content, question, answer,
             sql_query, json.dumps(followups or []), genie_conv_id, now)
        )
        c.execute("UPDATE threads SET updated_at=? WHERE thread_id=?",
                  (now, thread_id))
    return mid

def get_thread_history(thread_id: str, max_messages: int = 8) -> list[dict]:
    with _conn() as c:
        rows = c.execute(
            """SELECT role, question, answer, created_at
               FROM messages WHERE thread_id=?
               ORDER BY created_at DESC LIMIT ?""",
            (thread_id, max_messages)
        ).fetchall()
    return [dict(r) for r in reversed(rows)]

def get_drill_state(thread_id: str) -> dict:
    with _conn() as c:
        row = c.execute("SELECT drill_state FROM threads WHERE thread_id=?",
                        (thread_id,)).fetchone()
    if not row:
        return {}
    try:
        return json.loads(row['drill_state'] or '{}')
    except Exception:
        return {}

def save_drill_state(thread_id: str, state: dict) -> None:
    with _conn() as c:
        c.execute("UPDATE threads SET drill_state=?, updated_at=? WHERE thread_id=?",
                  (json.dumps(state), time.time(), thread_id))

def get_recent_threads(user_id: str = 'default', limit: int = 20) -> list[dict]:
    with _conn() as c:
        rows = c.execute(
            """SELECT t.thread_id, t.created_at, t.updated_at,
                      COUNT(m.message_id) as message_count,
                      MIN(CASE WHEN m.role='user' THEN m.question END) as first_question
               FROM threads t
               LEFT JOIN messages m ON t.thread_id = m.thread_id
               WHERE t.user_id = ?
               GROUP BY t.thread_id
               ORDER BY t.updated_at DESC LIMIT ?""",
            (user_id, limit)
        ).fetchall()
    return [dict(r) for r in rows]
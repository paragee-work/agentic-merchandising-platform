"""
databricks_client.py — Unity Catalog SQL execution client
==========================================================
Connects to a Databricks SQL Warehouse and executes queries
against Unity Catalog tables.

Configuration (set in src/.env):
    DATABRICKS_HOST       = https://adb-xxxx.azuredatabricks.net
    DATABRICKS_TOKEN      = dapixxx...
    DATABRICKS_HTTP_PATH  = /sql/1.0/warehouses/abc123def456

How to find DATABRICKS_HTTP_PATH:
    Databricks UI → SQL Warehouses → your warehouse → Connection details → HTTP path

Install:
    pip install databricks-sql-connector
"""

from __future__ import annotations
import os, logging, threading
from typing import Any

log = logging.getLogger(__name__)

# ── Load .env ─────────────────────────────────────────────────────────────────
try:
    from dotenv import load_dotenv
    _here = os.path.dirname(__file__)
    for _p in [_here, os.path.join(_here, '..'),
               os.path.join(_here, '..', '..'),
               os.path.join(_here, '..', '..', '..'),]:
        _env = os.path.join(_p, '.env')
        if os.path.exists(_env):
            load_dotenv(_env, override=True); break
except ImportError:
    pass


# ── Read env vars fresh on every call ─────────────────────────────────────────
# FIX: module-level constants are stale after token rotation or .env change.
# _get_env() re-reads .env on every new connection attempt.

def _get_env() -> tuple[str, str, str]:
    """Read credentials fresh from .env and environment on every call."""
    try:
        from dotenv import load_dotenv
        _here = os.path.dirname(__file__)
        for _p in [_here, os.path.join(_here, '..'),
                   os.path.join(_here, '..', '..'),
                   os.path.join(_here, '..', '..', '..'),]:
            _env = os.path.join(_p, '.env')
            if os.path.exists(_env):
                load_dotenv(_env, override=True); break
    except ImportError:
        pass
    return (
        os.getenv('DATABRICKS_HOST', '').rstrip('/'),
        os.getenv('DATABRICKS_TOKEN', ''),
        os.getenv('DATABRICKS_HTTP_PATH', ''),
    )


# Keep module-level vars for backward compatibility with any external imports
DATABRICKS_HOST      = os.getenv('DATABRICKS_HOST', '').rstrip('/')
DATABRICKS_TOKEN     = os.getenv('DATABRICKS_TOKEN', '')
DATABRICKS_HTTP_PATH = os.getenv('DATABRICKS_HTTP_PATH', '')


# ── Connection (lazy, thread-safe singleton) ───────────────────────────────────
_connection    = None
_connection_ok = False
_conn_lock     = threading.Lock()

# Serializes all cursor operations on the shared connection.
# The databricks-sql-connector does not support concurrent cursors on one connection;
# without this lock two threads calling execute() simultaneously corrupt each other's
# results or raise "cursor already active" errors.
_query_lock = threading.Lock()


def _get_connection():
    """
    Return a cached Databricks SQL connection, creating one if needed.
    Reads credentials fresh from .env on every new connection attempt so
    token rotation never requires a server restart.
    The lock only guards the _connection variable — NOT the slow dbsql.connect()
    call, so other threads are not blocked during warehouse cold-start.
    """
    global _connection, _connection_ok

    # Fast path — healthy connection already exists
    if _connection is not None and _connection_ok:
        return _connection

    with _conn_lock:
        # Re-check under lock — another thread may have connected while we waited
        if _connection is not None and _connection_ok:
            return _connection
        if _connection is not None:
            try:
                _connection.close()
            except Exception:
                pass
            _connection = None

        # FIX: read fresh credentials instead of stale module-level constants
        host, token, http_path = _get_env()

        if not host or not token or not http_path:
            raise RuntimeError(
                "Databricks not configured. Set DATABRICKS_HOST, "
                "DATABRICKS_TOKEN, DATABRICKS_HTTP_PATH in src/.env"
            )

    # ── Connect OUTSIDE the lock ───────────────────────────────────────────
    # dbsql.connect() can take minutes on warehouse cold-start.
    # Releasing the lock lets other threads attempt their own queries in parallel.
    try:
        from databricks import sql as dbsql
        new_conn = dbsql.connect(
            server_hostname  = host.replace('https://', ''),
            http_path        = http_path,
            access_token     = token,
            # Disable CloudFetch: by default the connector stages large results in
            # Azure Blob Storage and downloads them from there. Over a slow internet
            # link (< 0.1 MB/s) this causes 3-5 minute waits. With use_cloud_fetch=False
            # all results stream back directly through the warehouse HTTP endpoint.
            use_cloud_fetch  = False,
            _socket_timeout  = 120,
        )
    except ImportError:
        raise RuntimeError(
            "databricks-sql-connector not installed. "
            "Run: pip install databricks-sql-connector"
        )

    with _conn_lock:
        if not _connection_ok:
            _connection    = new_conn
            _connection_ok = True
            log.info("[DatabricksClient] Connected to %s", host)
        else:
            try:
                new_conn.close()  # another thread connected first — discard ours
            except Exception:
                pass

    return _connection


# ── Public API ────────────────────────────────────────────────────────────────

def execute(sql: str, params: dict | None = None) -> list[dict[str, Any]]:
    """
    Execute a SQL query on Databricks and return rows as a list of dicts.

    Args:
        sql:    SQL string with :name style placeholders.
        params: Dict of {name: value} bindings.

    Returns:
        List of row dicts, e.g. [{"DEPARTMENT": "PRODUCE", "SALES_P2": 12345.6}, ...]
    """
    global _connection, _connection_ok
    final_sql, _ = _named_to_positional(sql, params or {})
    log.debug("[DatabricksClient] SQL:\n%s", final_sql)

    last_err = None
    for attempt in range(3):
        try:
            conn = _get_connection()
            with _query_lock:
                with conn.cursor() as cursor:
                    cursor.execute(final_sql)
                    cols = [d[0] for d in cursor.description] if cursor.description else []
                    rows = [dict(zip(cols, row)) for row in cursor.fetchall()]
            log.info("[DatabricksClient] Returned %d rows", len(rows))
            return rows
        except Exception as e:
            last_err       = e
            _connection_ok = False
            _connection    = None
            log.warning("[DatabricksClient] Attempt %d failed: %s — retrying", attempt + 1, e)
            if attempt < 2:
                import time; time.sleep(1)
    raise last_err


def execute_scalar(sql: str, params: dict | None = None) -> Any:
    """Execute a query and return a single scalar value (first col of first row)."""
    rows = execute(sql, params)
    if rows:
        return next(iter(rows[0].values()))
    return None


def is_configured() -> bool:
    """Return True if all required env vars are set."""
    host, token, http_path = _get_env()
    return bool(host and token and http_path)


def test_connection() -> dict:
    """
    Smoke-test the connection. Safe to call at startup.
    Returns { "ok": bool, "message": str }
    """
    if not is_configured():
        return {
            "ok": False,
            "message": (
                "Missing config. Set DATABRICKS_HOST, DATABRICKS_TOKEN, "
                "DATABRICKS_HTTP_PATH in src/.env"
            )
        }
    try:
        result = execute_scalar("SELECT current_user()")
        return {"ok": True, "message": f"Connected as {result}"}
    except Exception as e:
        return {"ok": False, "message": str(e)}


# ── Helpers ───────────────────────────────────────────────────────────────────

def _named_to_positional(sql: str, params: dict) -> tuple[str, list]:
    """
    Inline :name placeholders directly into SQL.
    Databricks SQL does not support %s positional params —
    so we safely inline values: strings get quoted, numbers are bare.
    """
    import re

    def replace(m: re.Match) -> str:
        key = m.group(1)
        if key not in params:
            raise ValueError(f"Param ':{key}' in SQL but not in params dict.")
        val = params[key]
        if val is None:
            return "NULL"
        if isinstance(val, bool):
            return "TRUE" if val else "FALSE"
        if isinstance(val, (int, float)):
            return str(val)
        return "'" + str(val).replace("'", "''") + "'"

    rewritten = re.sub(r":([a-zA-Z_][a-zA-Z0-9_]*)", replace, sql)
    return rewritten, []


# Alias so older imports using `query` still work
query = execute
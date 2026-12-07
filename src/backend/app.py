import os, sys
sys.path.insert(0, os.path.dirname(__file__))

from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env'), override=True)

import logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(name)s] %(message)s')
# Databricks Thrift HTTP client logs one line per round-trip ("Received status code 200")
# which floods the console on every query. Cap it at WARNING so only real errors appear.
logging.getLogger('databricks.sql').setLevel(logging.WARNING)
logging.getLogger('databricks').setLevel(logging.WARNING)

from flask import Flask
from flask_cors import CORS

_BASE     = os.path.dirname(os.path.abspath(__file__))
_FRONTEND = os.path.join(_BASE, '..', 'frontend')


def create_app():
    template_dir = os.path.abspath(os.path.join(_FRONTEND, 'templates'))
    static_dir   = os.path.abspath(os.path.join(_FRONTEND, 'static'))

    app = Flask(
        __name__,
        template_folder=template_dir,
        static_folder=static_dir,
        static_url_path='/static'
    )
    CORS(app)
    app.secret_key = os.getenv('SECRET_KEY', 'analytics-dev-key')

    from routes import bp
    app.register_blueprint(bp)

    @app.before_request
    def _protect_swagger():
        from flask import request, redirect, url_for, session
        if request.path.startswith('/api/docs') and not session.get('user_name'):
            return redirect(url_for('dashboard.login', next=request.path))

    @app.after_request
    def _set_security_headers(response):
        response.headers['X-Frame-Options']           = 'SAMEORIGIN'
        response.headers['X-Content-Type-Options']    = 'nosniff'
        response.headers['X-XSS-Protection']          = '1; mode=block'
        response.headers['Referrer-Policy']           = 'strict-origin-when-cross-origin'
        response.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
        if not response.headers.get('Cache-Control'):
            response.headers['Cache-Control'] = 'no-store'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "frame-ancestors 'self'"
        )
        return response

    try:
        from flask_swagger_ui import get_swaggerui_blueprint
        swagger_bp = get_swaggerui_blueprint('/api/docs', '/static/swagger.json')
        app.register_blueprint(swagger_bp, url_prefix='/api/docs')
    except ImportError:
        print("  [WARN] flask-swagger-ui not installed — run: pip install flask-swagger-ui")

    return app


app = create_app()


def _prewarm():
    import time, threading as _t
    _log = logging.getLogger(__name__)
    delay = 15 if os.getenv('WEBSITE_SITE_NAME') else 2
    time.sleep(delay)

    try:
        from services.data_service import (
            get_dept_rows, get_cat_rows, get_class_rows, get_vendor_rows,
            get_upc_perf_rows, get_trend_rows, COMPARISON_MAP,
        )
    except Exception as e:
        logging.getLogger(__name__).warning("[prewarm] import failed: %s", e)
        return

    def _run(label, fn, *args, **kwargs):
        try:
            fn(*args, **kwargs)
            _log.info("[prewarm] %s ✓", label)
        except Exception as exc:
            _log.warning("[prewarm] %s failed: %s", label, exc)

    periods = ['year_to_date', 'last_52_weeks', 'last_26_weeks', 'last_12_weeks']

    # ── Wave 1: fast/small tables — dept rows for all periods (sequential, very fast) ──
    for p in periods:
        _run(f"get_dept_rows({p})", get_dept_rows, p)

    # ── Wave 2: cat rows per period, targeted to dept 1 (fast — avoids full-table scan) ──
    # Full-table cat/class queries (no dept_id) are NOT prewarm'd — they return
    # hundreds of MB and hold _query_lock for minutes, blocking all page views.
    # trend_rows is also excluded: the table has 800k+ rows and must be dept-scoped.
    wave2 = []
    for p in periods:
        wave2.append(_t.Thread(
            target=_run,
            args=(f"get_cat_rows({p}, dept1)", get_cat_rows),
            kwargs={"period": p, "dept_id": "1"},
            daemon=True,
        ))
    for th in wave2:
        th.start()

    # ── Wave 3: vendor rows — keyword args, background ──
    def _vendor_wave():
        for p in periods:
            comp = COMPARISON_MAP.get(p, '')
            _run(f"get_vendor_rows({p})", get_vendor_rows, period=p, comparison=comp)
    _t.Thread(target=_vendor_wave, daemon=True).start()

    # Wait for wave 2 to finish (up to 2 min)
    for th in wave2:
        th.join(timeout=120)


import threading

def _keepalive():
    """Fire a cheap query every 25 minutes to prevent Databricks warehouse auto-suspend."""
    import time
    _log = logging.getLogger(__name__)
    time.sleep(120)  # wait 2 min after startup before first ping
    while True:
        try:
            from services.databricks_client import execute
            execute("SELECT 1", {})
            _log.info("[keepalive] Databricks warehouse pinged — staying warm")
        except Exception as e:
            _log.warning("[keepalive] ping failed: %s", e)
        time.sleep(25 * 60)  # 25 minutes

# Guard explanation:
#   app.debug is always False here — it's only set True inside app.run(debug=True),
#   which hasn't been called yet. So `not app.debug` was always True, causing both
#   the Werkzeug monitor process AND the worker child to run prewarm (double queries).
#
#   Correct logic:
#     - Debug worker child : WERKZEUG_RUN_MAIN == 'true'  → prewarm ✓
#     - Production (gunicorn imports module): __name__ != '__main__'  → prewarm ✓
#     - Debug monitor parent: neither condition true          → skip   ✓
_werkzeug_main = os.environ.get('WERKZEUG_RUN_MAIN')
if _werkzeug_main == 'true' or __name__ != '__main__':
    threading.Thread(target=_prewarm,   daemon=True).start()
    threading.Thread(target=_keepalive, daemon=True).start()

if __name__ == '__main__':
    print("\n  Analytics Dashboard running at http://127.0.0.1:5000\n")
    app.run(debug=True, port=5000)

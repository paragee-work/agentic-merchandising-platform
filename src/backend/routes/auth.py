"""
Login gate for the dashboard. Only users listed via AUTH_USER_*_NAME in .env
can sign in; everyone else is redirected to /login. Login ID is the person's
full name (not their email) — see AUTH_USER_n_NAME in .env.

Failed-attempt lockout: since the login ID (a person's name) isn't secret,
repeated guessing is throttled per user_id with an in-memory counter (see
_LOCKOUT_THRESHOLD / _LOCKOUT_SECONDS below). This resets on app restart and
is per-process, so it will not fully hold across multiple gunicorn workers.
"""
import os
import threading
import time

from flask import request, render_template, redirect, url_for, session
from werkzeug.security import check_password_hash

from . import bp

PUBLIC_ENDPOINTS = {'dashboard.login', 'dashboard.logout'}

_LOCKOUT_THRESHOLD = 5
_LOCKOUT_SECONDS = 15 * 60

_attempts_lock = threading.Lock()
_failed_attempts = {}  # user_id -> {"count": int, "locked_until": float|None}


def _load_allowed_users():
    users = {}
    i = 1
    while True:
        name = os.getenv(f'AUTH_USER_{i}_NAME')
        if not name:
            break
        users[name.strip().lower()] = {
            'name': name,
            'email': os.getenv(f'AUTH_USER_{i}_EMAIL', ''),
            'password_hash': os.getenv(f'AUTH_USER_{i}_PASSWORD_HASH', ''),
        }
        i += 1
    return users


def _lockout_remaining(user_id):
    with _attempts_lock:
        entry = _failed_attempts.get(user_id)
        if not entry or not entry.get('locked_until'):
            return 0
        remaining = entry['locked_until'] - time.time()
        if remaining <= 0:
            _failed_attempts.pop(user_id, None)
            return 0
        return remaining


def _record_failure(user_id):
    with _attempts_lock:
        entry = _failed_attempts.setdefault(user_id, {'count': 0, 'locked_until': None})
        entry['count'] += 1
        if entry['count'] >= _LOCKOUT_THRESHOLD:
            entry['locked_until'] = time.time() + _LOCKOUT_SECONDS


def _clear_failures(user_id):
    with _attempts_lock:
        _failed_attempts.pop(user_id, None)


@bp.before_request
def _require_login():
    if request.endpoint in PUBLIC_ENDPOINTS or request.endpoint is None:
        return None
    if not session.get('user_name'):
        return redirect(url_for('dashboard.login', next=request.path))
    return None


@bp.route('/login', methods=['GET', 'POST'])
def login():
    error = None
    if request.method == 'POST':
        user_id = (request.form.get('user_id') or '').strip().lower()
        password = request.form.get('password') or ''

        remaining = _lockout_remaining(user_id)
        if remaining > 0:
            error = f'Too many failed attempts. Try again in {int(remaining // 60) + 1} minute(s).'
            return render_template('pages/login.html', error=error)

        user = _load_allowed_users().get(user_id)
        if user and user['password_hash'] and check_password_hash(user['password_hash'], password):
            _clear_failures(user_id)
            session.clear()
            session['user_name'] = user['name']
            session['user_email'] = user['email']
            next_url = request.args.get('next') or url_for('dashboard.division')
            return redirect(next_url)

        _record_failure(user_id)
        error = 'Invalid ID or password.'
    return render_template('pages/login.html', error=error)


@bp.route('/logout')
def logout():
    session.clear()
    return redirect(url_for('dashboard.login'))

"""Structured JSON-lines performance logging for assistant/Genie requests."""
from __future__ import annotations

import json
import logging
import os
import pathlib
import threading
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler

_LOCK = threading.Lock()
_LOGGER: logging.Logger | None = None


def _get_logger() -> logging.Logger:
    global _LOGGER
    if _LOGGER is not None:
        return _LOGGER

    with _LOCK:
        if _LOGGER is not None:
            return _LOGGER

        logger = logging.getLogger('assistant.performance.file')
        logger.setLevel(logging.INFO)
        logger.propagate = False
        if not logger.handlers:
            default_path = pathlib.Path(__file__).resolve().parents[2] / 'logs' / 'assistant_performance.jsonl'
            path = pathlib.Path(os.getenv('ASSISTANT_PERFORMANCE_LOG', str(default_path)))
            path.parent.mkdir(parents=True, exist_ok=True)
            handler = RotatingFileHandler(
                path, maxBytes=10 * 1024 * 1024, backupCount=5, encoding='utf-8'
            )
            handler.setFormatter(logging.Formatter('%(message)s'))
            logger.addHandler(handler)
        _LOGGER = logger
        return logger


def performance_event(event: str, **fields) -> None:
    """Write one searchable JSON object per event without breaking requests on log errors."""
    try:
        payload = {
            'timestamp': datetime.now(timezone.utc).isoformat(),
            'event': event,
            **fields,
        }
        _get_logger().info(json.dumps(payload, ensure_ascii=False, default=str))
    except Exception:
        logging.getLogger(__name__).exception('Could not write performance event')


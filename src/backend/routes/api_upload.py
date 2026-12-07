"""
api_upload.py — File upload endpoint for AI chatbot
====================================================
POST /api/chat-upload

Accepts a multipart/form-data POST with:
    file:            uploaded file (Excel, PDF, PowerPoint, CSV)
    question:        user's question about the file
    conversation_id: optional — session ID for multi-turn context

Extracts text content from the file, sends it to the OpenAI agent
alongside the user's question, returns the same shape as /api/genie:
    { conversation_id, answer, sql, rows, row_count, error, filename }

Supported file types:
    .xlsx / .xls  — Excel  (requires: openpyxl)
    .csv          — CSV    (built-in)
    .pdf          — PDF    (requires: pdfplumber)
    .pptx         — PPT    (requires: python-pptx)

Install dependencies:
    pip install openpyxl pdfplumber python-pptx

Place at:
    src/backend/routes/api_upload.py

Register in src/backend/routes/__init__.py:
    from . import views, api_data, api_vendor, api_ai, api_admin, api_upload, debug
"""

import os
import tempfile
import logging

from flask import request, jsonify
from werkzeug.utils import secure_filename

from . import bp

log = logging.getLogger(__name__)

# ── Config ────────────────────────────────────────────────────────────────────
ALLOWED_EXTENSIONS = {'.xlsx', '.xls', '.csv', '.pdf', '.pptx'}
MAX_CONTENT_LENGTH = 20 * 1024 * 1024   # 20 MB — also set in Flask app config
MAX_CHARS_TO_LLM   = 14_000             # ~3500 tokens — keeps prompt under limits


# ── Route ─────────────────────────────────────────────────────────────────────

@bp.route('/api/chat-upload', methods=['POST'])
def api_chat_upload():
    """
    POST /api/chat-upload — upload a file and ask a question about it.

    Form fields:
        file            — the uploaded file (multipart)
        question        — user's question (default: "Summarise this file")
        conversation_id — optional session ID for multi-turn
    """
    file        = request.files.get('file')
    question    = (request.form.get('question') or 'Summarise this file and highlight the key insights.').strip()
    session_id  = request.form.get('conversation_id') or None

    # ── Validate ──────────────────────────────────────────────────────────────
    if not file or not file.filename:
        return jsonify({'error': 'No file received.'}), 400

    filename = secure_filename(file.filename)
    ext      = os.path.splitext(filename)[1].lower()

    if ext not in ALLOWED_EXTENSIONS:
        return jsonify({
            'error': f'Unsupported file type "{ext}". '
                     f'Upload Excel (.xlsx/.xls), CSV, PDF, or PowerPoint (.pptx).'
        }), 400

    # ── Save to temp file ─────────────────────────────────────────────────────
    try:
        tmp = tempfile.NamedTemporaryFile(suffix=ext, delete=False)
        file.save(tmp.name)
        tmp.close()
        log.info('[api_upload] Saved %s to %s (%.1f KB)',
                 filename, tmp.name, os.path.getsize(tmp.name)/1024)
    except Exception as e:
        log.error('[api_upload] Could not save file: %s', e)
        return jsonify({'error': f'Could not save uploaded file: {e}'}), 500

    # ── Extract content ───────────────────────────────────────────────────────
    try:
        content = _extract(tmp.name, ext, filename)
    except Exception as e:
        content = f'[Error reading file: {e}]'
        log.error('[api_upload] Extraction failed for %s: %s', filename, e)
    finally:
        try:
            os.unlink(tmp.name)
        except Exception:
            pass

    if not content or content.startswith('[Error'):
        return jsonify({'error': content or 'Could not extract text from file.'}), 400

    # ── Build context prompt ──────────────────────────────────────────────────
    truncated = len(content) > MAX_CHARS_TO_LLM
    snippet   = content[:MAX_CHARS_TO_LLM]
    if truncated:
        snippet += f'\n\n[... file truncated at {MAX_CHARS_TO_LLM} characters ...]'

    file_context = (
        f"The user has uploaded a file: **{filename}**\n\n"
        f"File contents:\n```\n{snippet}\n```\n\n"
        f"Answer the following question based ONLY on this file content. "
        f"Do not query Genie for this — use only the file data provided."
    )
    full_question = f"{file_context}\n\nUser question: {question}"

    # ── Run through agent ─────────────────────────────────────────────────────
    try:
        from services.agent_service import run as agent_run
        result = agent_run(full_question, session_id, page_context='file_upload')
        result['filename']  = filename
        result['truncated'] = truncated
        return jsonify(result)
    except Exception as e:
        log.error('[api_upload] Agent error: %s', e)
        return jsonify({
            'answer':          '',
            'sql':             '',
            'rows':            [],
            'row_count':       0,
            'error':           f'Agent error: {e}',
            'filename':        filename,
        }), 500


# ── Content extractors ────────────────────────────────────────────────────────

def _extract(filepath: str, ext: str, filename: str) -> str:
    """Dispatch to the right extractor based on file extension."""
    if ext in ('.xlsx', '.xls'):
        return _extract_excel(filepath)
    if ext == '.csv':
        return _extract_csv(filepath)
    if ext == '.pdf':
        return _extract_pdf(filepath)
    if ext == '.pptx':
        return _extract_pptx(filepath)
    return ''


def _extract_excel(filepath: str) -> str:
    """Extract text from Excel workbook — up to 3 sheets, 300 rows each."""
    try:
        import openpyxl
    except ImportError:
        return '[Excel reading requires: pip install openpyxl]'

    wb    = openpyxl.load_workbook(filepath, data_only=True, read_only=True)
    lines = []
    for sheet_name in wb.sheetnames[:3]:
        ws = wb[sheet_name]
        lines.append(f'=== Sheet: {sheet_name} ===')
        row_count = 0
        for row in ws.iter_rows(max_row=300, values_only=True):
            cells = ['' if c is None else str(c) for c in row]
            if any(c.strip() for c in cells):
                lines.append('\t'.join(cells))
                row_count += 1
        lines.append(f'[{row_count} rows in sheet "{sheet_name}"]')
    wb.close()
    return '\n'.join(lines)


def _extract_csv(filepath: str) -> str:
    """Read CSV file as plain text — up to 50 KB."""
    with open(filepath, 'r', encoding='utf-8', errors='replace') as f:
        return f.read(50_000)


def _extract_pdf(filepath: str) -> str:
    """Extract text from PDF — up to 25 pages."""
    try:
        import pdfplumber
    except ImportError:
        return '[PDF reading requires: pip install pdfplumber]'

    lines = []
    with pdfplumber.open(filepath) as pdf:
        for i, page in enumerate(pdf.pages[:25]):
            text = page.extract_text()
            if text and text.strip():
                lines.append(f'--- Page {i+1} ---')
                lines.append(text.strip())
    return '\n'.join(lines)


def _extract_pptx(filepath: str) -> str:
    """Extract text from PowerPoint — up to 40 slides."""
    try:
        from pptx import Presentation
    except ImportError:
        return '[PowerPoint reading requires: pip install python-pptx]'

    prs   = Presentation(filepath)
    lines = []
    for i, slide in enumerate(prs.slides[:40]):
        slide_lines = []
        for shape in slide.shapes:
            if hasattr(shape, 'text') and shape.text and shape.text.strip():
                slide_lines.append(shape.text.strip())
        if slide_lines:
            lines.append(f'--- Slide {i+1} ---')
            lines.extend(slide_lines)
    return '\n'.join(lines)

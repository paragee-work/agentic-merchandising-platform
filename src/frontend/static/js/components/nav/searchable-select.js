/**
 * searchable-select.js — v4 (auto-size)
 * Upgrades <select data-searchable> with a compact, auto-sized combo box.
 * Width matches the original select's natural width — never stretches full-width
 * unless the select itself is full-width (e.g. inside a filter panel).
 */
window.SearchableSelect = (function () {

    function init(selectOrId) {
        var sel = typeof selectOrId === 'string'
            ? document.getElementById(selectOrId)
            : selectOrId;
        if (!sel || sel.tagName !== 'SELECT' || sel._ss_done) return;
        sel._ss_done = true;

        /* Measure natural width of the original select before hiding */
        var naturalW = sel.offsetWidth || 0;
        /* If inside page-meta (header bar), cap width tightly */
        var inPageMeta = !!sel.closest('.page-meta');
        var inFilterPanel = !!sel.closest('.page-filter-panel, #uFilterPanel, #deptFilterPanel, [id$="FilterPanel"]');

        /* ── Wrapper ── */
        var wrap = document.createElement('div');
        wrap.style.cssText = 'position:relative;display:inline-block;vertical-align:middle;' +
            (inFilterPanel ? 'width:100%;' : (naturalW > 0 ? 'width:' + naturalW + 'px;' : 'width:auto;'));

        /* ── Combo input ── */
        var combo = document.createElement('input');
        combo.type = 'text';
        combo.readOnly = true;
        combo.className = sel.className;
        /* Copy only relevant styles — not width */
        combo.style.cssText = [
            'width:100%',
            'box-sizing:border-box',
            'cursor:pointer',
            'padding:5px 28px 5px 10px',   /* right padding for chevron */
            'font-family:inherit',
            'background:#fff url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\' viewBox=\'0 0 10 6\'%3E%3Cpath d=\'M0 0l5 6 5-6z\' fill=\'%2394a3b8\'/%3E%3C/svg%3E") no-repeat right 8px center',
            'background-size:10px 6px',
            'border:1px solid #e2e8f0',
            'border-radius:7px',
            'font-size:12px',
            'color:#334155',
            'outline:none',
            'white-space:nowrap',
            'overflow:hidden',
            'text-overflow:ellipsis',
        ].join(';');

        function _showCurrent() {
            var cur = Array.from(sel.options).find(function (o) { return o.value === sel.value; });
            combo.value = cur ? cur.text.trim() : '';
        }
        _showCurrent();

        /* ── Dropdown ── */
        var drop = document.createElement('div');
        drop.style.cssText = [
            'display:none;position:absolute;top:calc(100% + 3px);left:0;min-width:100%;',
            'z-index:99999;background:#fff;border:1px solid #e2e8f0;border-radius:8px;',
            'box-shadow:0 8px 28px rgba(0,0,0,.13);overflow:hidden;'
        ].join('');

        /* Search input */
        var search = document.createElement('input');
        search.type = 'text';
        search.placeholder = 'Search…';
        search.style.cssText = [
            'width:100%;box-sizing:border-box;padding:8px 10px;',
            'border:none;border-bottom:1px solid #f1f5f9;',
            'font-size:12px;font-family:inherit;outline:none;color:#0f172a;background:#fff;'
        ].join('');

        var list = document.createElement('div');
        list.style.cssText = 'max-height:220px;overflow-y:auto;';

        drop.appendChild(search);
        drop.appendChild(list);

        function _opts() {
            return Array.from(sel.options).map(function (o) {
                return { value: o.value, label: o.text.trim() };
            });
        }

        function renderList(q) {
            var all = _opts();
            var filtered = q
                ? all.filter(function (o) { return o.label.toLowerCase().indexOf(q.toLowerCase()) !== -1; })
                : all;
            list.innerHTML = '';
            if (!filtered.length) {
                list.innerHTML = '<div style="padding:8px 10px;color:#94a3b8;font-size:12px">No results</div>';
                return;
            }
            filtered.slice(0, 150).forEach(function (o) {
                var item = document.createElement('div');
                item.textContent = o.label || '(All)';
                var active = o.value === sel.value;
                item.style.cssText = 'padding:7px 10px;cursor:pointer;font-size:12px;color:#0f172a;' +
                    (active ? 'background:#eff6ff;font-weight:600;' : '');
                item.onmouseover = function () { item.style.background = '#f8fafc'; };
                item.onmouseout = function () { item.style.background = active ? '#eff6ff' : ''; };
                item.onmousedown = function (e) {
                    e.preventDefault();
                    sel.value = o.value;
                    _showCurrent();
                    _close();
                    sel.dispatchEvent(new Event('change', { bubbles: true }));
                };
                list.appendChild(item);
            });
        }

        var _isOpen = false;

        function _open() {
            if (_isOpen) return;
            _isOpen = true;
            search.value = '';
            renderList('');
            drop.style.display = 'block';
            /* Flip above if not enough room below */
            setTimeout(function () {
                var rect = drop.getBoundingClientRect();
                if (rect.bottom > window.innerHeight) {
                    drop.style.top = 'auto';
                    drop.style.bottom = 'calc(100% + 3px)';
                }
                search.focus();
            }, 10);
        }

        function _close() {
            _isOpen = false;
            drop.style.display = 'none';
            drop.style.top = 'calc(100% + 3px)';
            drop.style.bottom = 'auto';
            search.value = '';
        }

        combo.addEventListener('click', function () { _isOpen ? _close() : _open(); });
        combo.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); _open(); }
            if (e.key === 'Escape') _close();
        });
        search.addEventListener('input', function () { renderList(search.value); });
        search.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { _close(); combo.focus(); }
        });
        document.addEventListener('click', function (e) {
            if (_isOpen && !wrap.contains(e.target)) _close();
        });

        /* Hide original select, insert wrapper */
        sel.style.display = 'none';
        sel.parentNode.insertBefore(wrap, sel);
        wrap.appendChild(combo);
        wrap.appendChild(drop);
        wrap.appendChild(sel);

        sel._ss_refresh = function () {
            _showCurrent();
            if (_isOpen) renderList(search.value);
        };
    }

    function initAll() {
        document.querySelectorAll('select[data-searchable]').forEach(init);
    }

    function refresh(selectOrId) {
        var sel = typeof selectOrId === 'string' ? document.getElementById(selectOrId) : selectOrId;
        if (sel && sel._ss_refresh) sel._ss_refresh();
        else if (sel) { sel._ss_done = false; init(sel); }
    }

    return { init: init, initAll: initAll, refresh: refresh };
})();
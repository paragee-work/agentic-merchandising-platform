/* tooltip.js — global custom tooltip via data-tooltip attribute
   Works on both HTML and SVG elements. Instant display, follows cursor,
   flips to stay on screen. Replaces native title= (which has a ~1s delay
   and doesn't work on SVG in Chrome).
*/
window.AppTooltip = (function () {
  var _tip = null;
  var _visible = false;

  function _el() {
    if (!_tip) {
      _tip = document.createElement('div');
      _tip.style.cssText =
        'position:fixed;z-index:99999;pointer-events:none;' +
        'background:#1e293b;color:#f8fafc;font-size:12px;font-family:DM Sans,sans-serif;' +
        'padding:5px 10px;border-radius:6px;white-space:nowrap;' +
        'box-shadow:0 4px 16px rgba(0,0,0,.25);opacity:0;transition:opacity .08s;' +
        'max-width:320px;white-space:normal;line-height:1.4';
      document.body.appendChild(_tip);
    }
    return _tip;
  }

  function _getText(target) {
    var el = target;
    while (el && el !== document.body) {
      var t = el.getAttribute && el.getAttribute('data-tooltip');
      if (t) return t;
      el = el.parentElement;
    }
    return null;
  }

  function _pos(x, y) {
    var tip = _el();
    var tw = tip.offsetWidth || 160, th = tip.offsetHeight || 30;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = x + 14;
    var top  = y - th - 8;
    if (left + tw > vw - 8) left = x - tw - 14;
    if (top < 8) top = y + 18;
    tip.style.left = left + 'px';
    tip.style.top  = top  + 'px';
  }

  function _hide() {
    if (_tip) _tip.style.opacity = '0';
    _visible = false;
  }

  document.addEventListener('mouseover', function (e) {
    var text = _getText(e.target);
    if (!text) { _hide(); return; }
    var tip = _el();
    tip.textContent = text;
    _pos(e.clientX, e.clientY);
    tip.style.opacity = '1';
    _visible = true;
  });

  document.addEventListener('mousemove', function (e) {
    if (_visible) _pos(e.clientX, e.clientY);
  });

  document.addEventListener('mouseout', function (e) {
    var text = _getText(e.target);
    if (text) _hide();
  });
})();

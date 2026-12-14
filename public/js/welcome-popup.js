/* Welcome pop-up (join our WhatsApp channel).
   Settings come from Admin > Site Links > "Welcome pop-up" through GET /api/public/welcome-popup:
     { enabled, title, message, buttonText, link, frequency, version }
   frequency: session (once per visit) | everyPage (every page they open) | afterSignup (once, for new accounts)
   Every admin save bumps `version`, so customers see an updated pop-up again.
   Styled with the site's own CSS variables so it follows the current theme. Text is inserted with
   textContent only, and the button only opens an https link. */
(function () {
  'use strict';
  if (window.__mysWelcomeLoaded) return; window.__mysWelcomeLoaded = true;

  var path = (location.pathname || '/').toLowerCase();
  if (/^\/(login|register|signup|forgot|reset|verify|api)/.test(path) || /admin/.test(path.split('/')[1] || '')) return;
  if (window.MYS_NO_WELCOME_AUTOSTART) return;

  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return window['__wp_' + k] || null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { window['__wp_' + k] = v; } }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function isNewAccount() {
    // "Only right after they sign up": accounts made in the last 3 days, once.
    try {
      var u = JSON.parse(localStorage.getItem('ksl_user') || localStorage.getItem('mys_user') || 'null');
      var t = u && (u.createdAt || u.created_at || u.joinedAt);
      if (!t) return true;                       // no date on file: show once rather than never
      return Date.now() - new Date(t).getTime() < 3 * 24 * 3600 * 1000;
    } catch (e) { return true; }
  }

  function shouldShow(cfg) {
    var v = String(cfg.version || 1);
    if (cfg.frequency === 'everyPage') return !document.getElementById('mysWpOverlay');
    if (cfg.frequency === 'afterSignup') return lsGet('mys_wp_signup_v' + v) !== '1' && isNewAccount();
    return ssGet('mys_wp_session_v' + v) !== '1';   // session
  }
  function markShown(cfg) {
    var v = String(cfg.version || 1);
    if (cfg.frequency === 'afterSignup') lsSet('mys_wp_signup_v' + v, '1');
    else if (cfg.frequency !== 'everyPage') ssSet('mys_wp_session_v' + v, '1');
  }

  function css() {
    if (document.getElementById('mysWpStyle')) return;
    var s = document.createElement('style'); s.id = 'mysWpStyle';
    s.textContent =
      '#mysWpOverlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(8,8,8,.68);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);opacity:0;transition:opacity .24s}' +
      '#mysWpOverlay.in{opacity:1}' +
      '#mysWpOverlay .wp-box{position:relative;width:100%;max-width:420px;max-height:calc(100vh - 32px);overflow:auto;text-align:center;padding:34px 24px 22px;border-radius:22px;background:var(--card,#101010);color:var(--t1,#f5f5f5);border:1px solid var(--border2,#3a3a3a);box-shadow:0 24px 70px rgba(0,0,0,.55),0 0 44px -22px var(--gold,#e11d2e);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;transform:translateY(12px) scale(.97);transition:transform .26s cubic-bezier(.2,.7,.3,1)}' +
      '#mysWpOverlay.in .wp-box{transform:none}' +
      '#mysWpOverlay .wp-x{position:absolute;top:8px;right:8px;width:40px;height:40px;border:0;border-radius:12px;background:transparent;color:var(--t2,#b3b3b3);font-size:24px;line-height:1;cursor:pointer}' +
      '#mysWpOverlay .wp-ic{width:62px;height:62px;margin:0 auto 14px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#25d366;color:#fff;box-shadow:0 10px 26px -8px rgba(37,211,102,.7)}' +
      '#mysWpOverlay .wp-ic svg{width:32px;height:32px;fill:currentColor}' +
      '#mysWpOverlay h2{margin:0 0 8px;font-size:21px;font-weight:800;line-height:1.25}' +
      '#mysWpOverlay p{margin:0 0 20px;font-size:14.5px;line-height:1.55;color:var(--t2,#b3b3b3);white-space:pre-line;word-wrap:break-word}' +
      '#mysWpOverlay .wp-go{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:14px 16px;border-radius:14px;border:0;background:#25d366;color:#fff;font:800 15.5px system-ui,sans-serif;text-decoration:none;cursor:pointer;box-shadow:0 10px 24px -10px rgba(37,211,102,.8)}' +
      '#mysWpOverlay .wp-later{display:block;width:100%;margin-top:10px;padding:12px;border:0;background:transparent;color:var(--t2,#b3b3b3);font:600 14px system-ui,sans-serif;cursor:pointer}';
    /* Website colour (red). */
    s.textContent +=
      '#mysWpOverlay .wp-box{background:#e11d2e!important;color:#fff!important;border-color:#f4626e!important}' +
      '#mysWpOverlay h2,#mysWpOverlay p,#mysWpOverlay .wp-x,#mysWpOverlay .wp-later{color:#fff!important}' +
      '#mysWpOverlay .wp-ic{background:#fff!important;color:#e11d2e!important;box-shadow:none!important}' +
      '#mysWpOverlay .wp-go{background:#fff!important;color:#b91c1c!important;box-shadow:0 10px 24px -10px rgba(0,0,0,.5)!important}';
    document.head.appendChild(s);
  }

  function close() {
    var o = document.getElementById('mysWpOverlay'); if (!o) return;
    document.removeEventListener('keydown', onKey);
    document.documentElement.style.overflow = '';
    o.classList.remove('in'); setTimeout(function () { o.remove(); }, 220);
  }
  function onKey(e) { if (e.key === 'Escape') close(); }

  function open(cfg) {
    if (document.getElementById('mysWpOverlay')) return;
    css();
    var o = document.createElement('div'); o.id = 'mysWpOverlay';
    o.innerHTML =
      '<div class="wp-box" role="dialog" aria-modal="true">' +
        '<button type="button" class="wp-x" aria-label="Close">\u00D7</button>' +
        '<div class="wp-ic"><svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.2 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.8s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1.1c.2-.3.4-.2.6-.1l2 .9c.3.1.5.2.6.3.1.1.1.6-.1 1.2z"/></svg></div>' +
        '<h2></h2><p></p>' +
        '<a class="wp-go" target="_blank" rel="noopener noreferrer"></a>' +
        '<button type="button" class="wp-later">Maybe later</button>' +
      '</div>';
    o.querySelector('h2').textContent = cfg.title || 'Welcome';
    var p = o.querySelector('p'); if (cfg.message) p.textContent = cfg.message; else p.style.display = 'none';
    var a = o.querySelector('.wp-go'); a.href = cfg.link; a.textContent = cfg.buttonText || 'Join now';
    a.addEventListener('click', function () { setTimeout(close, 150); });
    o.querySelector('.wp-x').onclick = close;
    o.querySelector('.wp-later').onclick = close;
    o.addEventListener('click', function (e) { if (e.target === o) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(o);
    document.documentElement.style.overflow = 'hidden';
    markShown(cfg);
    requestAnimationFrame(function () { requestAnimationFrame(function () { o.classList.add('in'); }); });
  }

  function start() {
    fetch('/api/public/welcome-popup', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) {
        if (!cfg || !cfg.enabled || !/^https:\/\//i.test(String(cfg.link || ''))) return;
        if (!shouldShow(cfg)) return;
        setTimeout(function () { if (shouldShow(cfg)) open(cfg); }, 900);
      })
      .catch(function () { /* the pop-up must never break the page */ });
  }
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
})();

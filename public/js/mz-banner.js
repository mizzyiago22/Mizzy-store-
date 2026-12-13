/* mz-banner.js — nice banners for confirmations and results.
 *   mzBanner(message, type, opts)   slide-down banner. type: 'ok' | 'err' | 'warn' | 'info'
 *   mzConfirm(opts)                 returns Promise<boolean>; replaces window.confirm()
 *     opts: { title, message, confirmText, cancelText, type }
 * Everything is inserted with textContent, so server messages can never inject HTML.
 */
(function () {
  if (window.mzBanner) return;

  var ICONS = { ok: '✓', err: '✕', warn: '!', info: 'i' };
  var COLORS = {
    ok: { bg: '#e8f8ef', bd: '#2ecc71', fg: '#116b3a', dot: '#2ecc71' },
    err: { bg: '#fdecea', bd: '#e74c3c', fg: '#8e1f14', dot: '#e74c3c' },
    warn: { bg: '#fff6e0', bd: '#f5a623', fg: '#7a4b00', dot: '#f5a623' },
    info: { bg: '#f4f4f4', bd: '#e54755', fg: '#7f121c', dot: '#e54755' }
  };

  var css = document.createElement('style');
  css.textContent =
    '#mzBannerStack{position:fixed;top:12px;left:0;right:0;z-index:100000;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;padding:0 12px}' +
    '.mz-banner{pointer-events:auto;display:flex;align-items:flex-start;gap:12px;width:100%;max-width:520px;box-sizing:border-box;padding:13px 14px;border-radius:14px;border:1px solid;box-shadow:0 10px 30px rgba(0,0,0,.18);font:500 14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;transform:translateY(-16px);opacity:0;transition:transform .25s ease,opacity .25s ease}' +
    '.mz-banner.show{transform:none;opacity:1}' +
    '.mz-ico{flex:0 0 auto;width:26px;height:26px;border-radius:50%;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px}' +
    '.mz-txt{flex:1;min-width:0;word-wrap:break-word}.mz-txt b{display:block;margin-bottom:2px;font-size:14.5px}' +
    '.mz-x{flex:0 0 auto;background:none;border:0;color:inherit;opacity:.55;font-size:20px;line-height:1;cursor:pointer;padding:0 2px}.mz-x:hover{opacity:1}' +
    '.mz-ov{position:fixed;inset:0;z-index:100001;background:rgba(15,15,15,.55);display:flex;align-items:center;justify-content:center;padding:16px;opacity:0;transition:opacity .2s}' +
    '.mz-ov.show{opacity:1}' +
    '.mz-dlg{width:100%;max-width:400px;background:var(--card,#fff);color:var(--t1,#222222);border-radius:18px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.35);transform:translateY(14px) scale(.97);transition:transform .2s}' +
    '.mz-ov.show .mz-dlg{transform:none}' +
    '.mz-dh{display:flex;align-items:center;gap:12px;padding:16px 18px;border-bottom:1px solid}' +
    '.mz-dh b{font-size:16px}' +
    '.mz-db{padding:16px 18px;font-size:14.5px;line-height:1.55;color:var(--t2,#565656);white-space:pre-line}' +
    '.mz-dlg.mz-big{max-width:560px}.mz-dlg.mz-big .mz-dh{padding:20px 22px}.mz-dlg.mz-big .mz-dh b{font-size:18px;line-height:1.3}' +
    '.mz-dlg.mz-big .mz-db{padding:18px 22px 6px;font-size:15px}' +
    '.mz-pdesc{margin:0 22px 16px;padding:14px 16px;border-radius:12px;background:rgba(128,128,128,.10);font-size:14.5px;line-height:1.6;color:var(--t1,#222);white-space:pre-line;word-wrap:break-word;overflow-wrap:anywhere;max-height:min(46vh,380px);overflow-y:auto;-webkit-overflow-scrolling:touch}' +
    '.mz-pdesc-l{margin:8px 22px 6px;font:700 12px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;opacity:.6}' +
    '.mz-dlg.mz-big .mz-df{padding:0 22px 22px}.mz-dlg.mz-big .mz-df button{padding:14px 10px;font-size:15px}' +
    '.mz-df{display:flex;gap:10px;padding:0 18px 18px}' +
    '.mz-df button{flex:1;padding:12px 10px;border-radius:12px;border:1px solid rgba(128,128,128,.35);font:600 14px system-ui,sans-serif;cursor:pointer;background:transparent;color:inherit}' +
    '.mz-df button.mz-go{border:0;color:#fff}';
  document.head.appendChild(css);

  function stack() {
    var s = document.getElementById('mzBannerStack');
    if (!s) { s = document.createElement('div'); s.id = 'mzBannerStack'; document.body.appendChild(s); }
    return s;
  }

  window.mzBanner = function (message, type, opts) {
    type = COLORS[type] ? type : 'info';
    opts = opts || {};
    var c = COLORS[type];
    var el = document.createElement('div');
    el.className = 'mz-banner';
    el.setAttribute('role', type === 'err' ? 'alert' : 'status');
    el.style.cssText = 'background:' + c.bg + ';border-color:' + c.bd + ';color:' + c.fg;
    var ico = document.createElement('div'); ico.className = 'mz-ico'; ico.style.background = c.dot; ico.textContent = ICONS[type];
    var tx = document.createElement('div'); tx.className = 'mz-txt';
    if (opts.title) { var b = document.createElement('b'); b.textContent = opts.title; tx.appendChild(b); }
    tx.appendChild(document.createTextNode(String(message == null ? '' : message)));
    var x = document.createElement('button'); x.className = 'mz-x'; x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
    el.appendChild(ico); el.appendChild(tx); el.appendChild(x);
    stack().appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    var done = false;
    function close() {
      if (done) return; done = true;
      el.classList.remove('show');
      setTimeout(function () { el.remove(); }, 260);
    }
    x.onclick = close;
    var ms = opts.ms != null ? opts.ms : (type === 'err' ? 7000 : 5000);
    if (ms > 0) setTimeout(close, ms);
    return close;
  };

  window.mzConfirm = function (opts) {
    opts = opts || {};
    var type = COLORS[opts.type] ? opts.type : 'warn';
    var c = COLORS[type];
    return new Promise(function (resolve) {
      var ov = document.createElement('div'); ov.className = 'mz-ov';
      var dlg = document.createElement('div'); dlg.className = 'mz-dlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
      var hd = document.createElement('div'); hd.className = 'mz-dh'; hd.style.cssText = 'background:' + c.bg + ';border-color:' + c.bd + ';color:' + c.fg;
      var ico = document.createElement('div'); ico.className = 'mz-ico'; ico.style.background = c.dot; ico.textContent = ICONS[type];
      var ti = document.createElement('b'); ti.textContent = opts.title || 'Please confirm';
      hd.appendChild(ico); hd.appendChild(ti);
      var bd = document.createElement('div'); bd.className = 'mz-db'; bd.textContent = opts.message || '';
      var ft = document.createElement('div'); ft.className = 'mz-df';
      var no = document.createElement('button'); no.type = 'button'; no.textContent = opts.cancelText || 'Not now';
      var yes = document.createElement('button'); yes.type = 'button'; yes.className = 'mz-go'; yes.style.background = c.dot; yes.textContent = opts.confirmText || 'Confirm';
      ft.appendChild(no); ft.appendChild(yes);
      dlg.appendChild(hd); dlg.appendChild(bd);
      if (opts.description != null) {
        dlg.classList.add('mz-big');
        var dl = document.createElement('div'); dl.className = 'mz-pdesc-l'; dl.textContent = 'Description';
        var dd = document.createElement('div'); dd.className = 'mz-pdesc';
        dd.textContent = String(opts.description).trim() || 'No description provided for this product.';
        dlg.appendChild(dl); dlg.appendChild(dd);
      }
      dlg.appendChild(ft); ov.appendChild(dlg);
      document.body.appendChild(ov);
      requestAnimationFrame(function () { ov.classList.add('show'); yes.focus(); });
      function finish(v) {
        document.removeEventListener('keydown', onKey);
        ov.classList.remove('show');
        setTimeout(function () { ov.remove(); }, 200);
        resolve(v);
      }
      function onKey(e) { if (e.key === 'Escape') finish(false); }
      document.addEventListener('keydown', onKey);
      no.onclick = function () { finish(false); };
      yes.onclick = function () { finish(true); };
      ov.addEventListener('click', function (e) { if (e.target === ov) finish(false); });
    });
  };
  // mzAsk(message[, opts]) -> Promise<boolean>. Drop-in for window.confirm(): `if (!await mzAsk(msg)) return;`
  // Picks a sensible title/colour/button label from the wording unless opts override them.
  window.mzAsk = function (message, opts) {
    message = String(message == null ? '' : message);
    opts = opts || {};
    var danger = /delete|permanent|remove|revoke|cannot be undone|can't be undone|restrict|reverse|cancel this/i.test(message);
    var buy = /purchase|buy |boost |deducted|pay /i.test(message);
    var o = {
      message: message,
      type: danger ? 'err' : (buy ? 'info' : 'warn'),
      title: danger ? 'Are you sure?' : (buy ? 'Confirm purchase' : 'Please confirm'),
      confirmText: danger ? 'Yes, continue' : (buy ? 'Confirm & pay' : 'Yes, continue'),
      cancelText: 'Cancel'
    };
    for (var k in opts) o[k] = opts[k];
    return window.mzConfirm(o);
  };

  // Any leftover alert() now shows as the floating site banner instead of the browser popup.
  window.alert = function (msg) {
    var m = String(msg == null ? '' : msg);
    var bad = /error|fail|invalid|cannot|can't|couldn't|unable|denied|not |wrong|insufficient|expired/i.test(m);
    window.mzBanner(m, bad ? 'err' : 'ok');
  };
  /* ── mzOrderSummary(opts) → Promise<{qty:number}|null> ─────────────────────────────
     "Order Summary" confirmation popup used for marketplace, tools and working-picture purchases.
       opts: { title, unitPrice, qty, maxQty, confirmText }
     maxQty <= 1 hides the quantity stepper (item is bought one at a time).
     Resolves {qty} on confirm, null on cancel. Colours come from the site theme variables. */
  var osCss = document.createElement('style');
  osCss.textContent =
    '.os-ov{position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:16px;opacity:0;transition:opacity .2s;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}' +
    '.os-ov.show{opacity:1}' +
    '.os-box{width:100%;max-width:420px;max-height:92vh;overflow:auto;background:var(--card,#fff);color:var(--t1,#1a1a1a);border:1px solid var(--border2,#dbd7d7);border-radius:20px;box-shadow:0 24px 70px rgba(0,0,0,.5);transform:translateY(16px) scale(.98);transition:transform .22s}' +
    '.os-ov.show .os-box{transform:none}' +
    '.os-head{display:flex;align-items:center;gap:14px;padding:16px 18px;background:linear-gradient(135deg,var(--gold,#e11d2e),var(--gold2,#b91c1c));color:#fff}' +
    '.os-ic{flex:0 0 46px;height:46px;border-radius:13px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center}' +
    '.os-ic svg,.os-lock svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.os-ht{flex:1;min-width:0}.os-ht b{display:block;font-size:18px;font-weight:800;line-height:1.2}.os-ht span{font-size:13px;opacity:.88}' +
    '.os-x{flex:0 0 36px;height:36px;border-radius:50%;border:0;background:rgba(255,255,255,.22);color:#fff;font-size:20px;line-height:1;cursor:pointer}' +
    '.os-body{padding:16px 18px 18px}' +
    '.os-item{padding:14px;border-radius:14px;background:var(--bg4,#f5f5f5);border:1px solid var(--border,#eae8e8);font-weight:700;font-size:15px;line-height:1.4;word-wrap:break-word}' +
    '.os-item small{display:block;margin-top:6px;font-weight:600;font-size:13px;color:var(--t2,#666)}' +
    '.os-item small b{color:var(--gold,#e11d2e)}' +
    '.os-lab{margin:18px 0 8px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--t2,#666)}' +
    '.os-qty{display:flex;align-items:center;gap:10px}' +
    '.os-qty button{width:48px;height:46px;border-radius:12px;border:1px solid var(--border2,#dbd7d7);background:var(--bg4,#f5f5f5);color:inherit;font-size:22px;font-weight:700;cursor:pointer}' +
    '.os-qty button:disabled{opacity:.4;cursor:not-allowed}' +
    '.os-qty input{width:88px;height:46px;text-align:center;border-radius:12px;border:1px solid var(--border2,#dbd7d7);background:var(--bg,#fff);color:inherit;font-size:17px;font-weight:700;-moz-appearance:textfield}' +
    '.os-qty input::-webkit-outer-spin-button,.os-qty input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}' +
    '.os-max{font-size:13px;color:var(--t2,#666)}' +
    '.os-promo{display:flex;gap:8px}' +
    '.os-promo input{flex:1;min-width:0;height:46px;padding:0 14px;border-radius:12px;border:1px solid var(--border2,#dbd7d7);background:var(--bg,#fff);color:inherit;font:600 15px system-ui,sans-serif;text-transform:uppercase}' +
    '.os-promo button{flex:0 0 auto;height:46px;padding:0 18px;border-radius:12px;border:1px solid var(--border2,#dbd7d7);background:var(--bg4,#f5f5f5);color:inherit;font:800 14px system-ui,sans-serif;cursor:pointer}' +
    '.os-pmsg{margin:7px 2px 0;font-size:12.5px;font-weight:600;min-height:0}.os-pmsg.ok{color:#16a34a}.os-pmsg.err{color:#dc2626}' +
    '.os-disc{color:#16a34a !important}' +
    '.os-sum{margin-top:18px;padding:14px 16px;border-radius:14px;background:var(--bg4,#f5f5f5);border:1px solid var(--border,#eae8e8)}' +
    '.os-row{display:flex;justify-content:space-between;align-items:center;font-size:15px;color:var(--t2,#666)}' +
    '.os-row+.os-row{margin-top:12px;padding-top:12px;border-top:1px solid var(--border2,#dbd7d7);color:var(--t1,#1a1a1a);font-weight:800;font-size:16px}' +
    '.os-row+.os-row b{color:var(--gold,#e11d2e);font-size:18px}' +
    '.os-go{margin-top:18px;width:100%;display:flex;align-items:center;justify-content:center;gap:10px;padding:15px;border-radius:14px;border:0;background:linear-gradient(135deg,var(--gold,#e11d2e),var(--gold2,#b91c1c));color:#fff;font:800 16px system-ui,sans-serif;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,.28)}' +
    '.os-go:active{transform:scale(.99)}' +
    '.os-lock{display:inline-flex}.os-lock svg{width:18px;height:18px}' +
    '.os-note{margin:12px 0 0;text-align:center;font-size:12.5px;color:var(--t2,#666)}';
  document.head.appendChild(osCss);

  window.mzOrderSummary = function (opts) {
    opts = opts || {};
    var unit = Math.max(0, Number(opts.unitPrice) || 0);
    var max = Math.max(1, Math.min(parseInt(opts.maxQty, 10) || 1, 1000));
    var qty = Math.max(1, Math.min(parseInt(opts.qty, 10) || 1, max));
    function money(n) { return '\u20A6' + (Math.round(n * 100) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    return new Promise(function (resolve) {
      var ov = document.createElement('div'); ov.className = 'os-ov';
      ov.innerHTML =
        '<div class="os-box" role="dialog" aria-modal="true" aria-label="Order Summary">' +
          '<div class="os-head"><div class="os-ic"><svg viewBox="0 0 24 24"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h3l2.6 12.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 7H6"/></svg></div>' +
          '<div class="os-ht"><b>Order Summary</b><span>Review before purchasing</span></div>' +
          '<button type="button" class="os-x" aria-label="Close">\u00D7</button></div>' +
          '<div class="os-body">' +
            '<div class="os-item"><span class="os-t"></span><small>Unit price: <b class="os-u"></b></small></div>' +
            '<div class="os-qwrap"><div class="os-lab">Quantity</div>' +
              '<div class="os-qty"><button type="button" class="os-m" aria-label="Decrease">\u2212</button>' +
              '<input class="os-q" type="number" inputmode="numeric" min="1"/>' +
              '<button type="button" class="os-p" aria-label="Increase">+</button><span class="os-max"></span></div></div>' +
            '<div class="os-pwrap"><div class="os-lab">Promo code (optional)</div>' +
              '<div class="os-promo"><input class="os-pc" type="text" placeholder="ENTER CODE..." maxlength="24" autocomplete="off" autocapitalize="characters"/>' +
              '<button type="button" class="os-pa">Apply</button></div><div class="os-pmsg"></div></div>' +
            '<div class="os-sum"><div class="os-row"><span>Subtotal</span><span class="os-s"></span></div>' +
            '<div class="os-row os-drow os-disc" style="display:none;margin-top:10px;padding-top:0;border-top:0;font-weight:700;font-size:15px"><span class="os-dl">Promo discount</span><span class="os-d"></span></div>' +
            '<div class="os-row"><span>Total</span><b class="os-tot"></b></div></div>' +
            '<button type="button" class="os-go"><span class="os-lock"><svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span><span class="os-gt"></span></button>' +
            '<p class="os-note">Your wallet will be debited. This action cannot be undone.</p>' +
          '</div></div>';
      var $ = function (c) { return ov.querySelector(c); };
      $('.os-t').textContent = opts.title || 'this item';
      $('.os-u').textContent = money(unit);
      $('.os-gt').textContent = opts.confirmText || 'Confirm Purchase';
      var qi = $('.os-q'); qi.max = String(max);
      if (max <= 1) { $('.os-qwrap').style.display = 'none'; } else { $('.os-max').textContent = 'Max: ' + max; }
      var promo = null;   // { code, amount } once a code has been checked
      function totals() {
        var sub = unit * qty, d = promo ? Math.min(promo.amount, sub) : 0;
        $('.os-s').textContent = money(sub);
        $('.os-drow').style.display = promo ? 'flex' : 'none';
        if (promo) { $('.os-dl').textContent = 'Promo ' + promo.code; $('.os-d').textContent = '\u2212' + money(d); }
        $('.os-tot').textContent = money(Math.max(0, sub - d));
        return d;
      }
      function paint() {
        qi.value = qty;
        totals();
        $('.os-m').disabled = qty <= 1; $('.os-p').disabled = qty >= max;
      }
      $('.os-m').onclick = function () { if (qty > 1) { qty--; paint(); } };
      $('.os-p').onclick = function () { if (qty < max) { qty++; paint(); } };
      qi.oninput = function () { var v = parseInt(qi.value, 10); if (!isNaN(v)) { qty = Math.max(1, Math.min(v, max)); totals(); $('.os-m').disabled = qty <= 1; $('.os-p').disabled = qty >= max; } };
      // Promo code: checked with the server first (it is only used when the purchase goes through).
      var pc = $('.os-pc'), pm = $('.os-pmsg'), pa = $('.os-pa');
      function pmsg(t, ok) { pm.textContent = t || ''; pm.className = 'os-pmsg' + (t ? (ok ? ' ok' : ' err') : ''); }
      pc.oninput = function () { if (promo) { promo = null; totals(); } pmsg(''); pa.textContent = 'Apply'; };
      pa.onclick = function () {
        var code = pc.value.trim();
        if (!code) { pmsg('Enter a promo code.', false); return; }
        var tk = null; try { tk = localStorage.getItem('ksl_token'); } catch (e) {}
        if (!tk) { pmsg('Please log in to use a promo code.', false); return; }
        pa.disabled = true; pa.textContent = '...';
        fetch('/api/promo/check', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk }, body: JSON.stringify({ code: code }) })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            if (res.ok && res.d.ok) { promo = { code: res.d.code, amount: Number(res.d.amount) || 0 }; totals(); pmsg('Promo applied: ' + money(promo.amount) + ' off.', true); pa.textContent = 'Applied'; }
            else { promo = null; totals(); pmsg((res.d && res.d.error) || 'This promo code is not valid.', false); pa.textContent = 'Apply'; }
          })
          .catch(function () { pmsg('Could not check the code. Try again.', false); pa.textContent = 'Apply'; })
          .then(function () { pa.disabled = false; });
      };
      qi.onblur = paint;
      paint();
      var done = false;
      function finish(v) {
        if (done) return; done = true;
        document.removeEventListener('keydown', onKey);
        ov.classList.remove('show');
        setTimeout(function () { ov.remove(); }, 200);
        resolve(v);
      }
      function onKey(e) { if (e.key === 'Escape') finish(null); }
      document.addEventListener('keydown', onKey);
      $('.os-x').onclick = function () { finish(null); };
      ov.addEventListener('click', function (e) { if (e.target === ov) finish(null); });
      $('.os-go').onclick = function () { if (pc.value.trim() && !promo) { pmsg('Tap Apply to use this code, or clear the box.', false); return; } finish({ qty: qty, promoCode: promo ? promo.code : '', discount: promo ? Math.min(promo.amount, unit * qty) : 0 }); };
      document.body.appendChild(ov);
      requestAnimationFrame(function () { ov.classList.add('show'); });
    });
  };
})();

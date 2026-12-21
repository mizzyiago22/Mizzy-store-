/* Add-funds popup + payment-received banner.
   - Clicks on any link/button that goes to /deposit open this popup instead of leaving the page.
   - The popup is centred. An outside tap or × closes it for this page view only.
   - A generated bank-transfer account is remembered, so it reopens on the next page the customer opens,
     until it is paid, expires, or the customer taps Done.
   - When money arrives (server event "deposit_received") a banner shows for 5 seconds.
   Colours come from the site's CSS variables, so it follows the brand and light/dark theme. */
(function () {
  'use strict';
  if (location.pathname === '/deposit') return;

  var CSS = [
    '.dpm-ov{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;padding:16px;backdrop-filter:blur(3px)}',
    '.dpm-ov.open{display:flex}',
    '.dpm{width:100%;max-width:420px;max-height:88vh;overflow:auto;background:var(--card,#141414);color:var(--t1,#fff);border:1px solid var(--border,rgba(128,128,128,.25));border-radius:20px;box-shadow:0 24px 60px rgba(0,0,0,.45);font-family:var(--brand-body-font,inherit);animation:dpmIn .22s ease-out}',
    '@keyframes dpmIn{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}',
    '.dpm-head{padding:18px 20px;background:linear-gradient(135deg,var(--gold,#f20e22),var(--gold2,#c00a1a));color:#fff;display:flex;justify-content:space-between;align-items:flex-start;border-radius:20px 20px 0 0}',
    '.dpm-kicker{font-size:.7rem;letter-spacing:.12em;text-transform:uppercase;opacity:.85}',
    '.dpm-title{font-size:1.25rem;font-weight:800;margin-top:2px;font-family:var(--brand-heading-font,inherit)}',
    '.dpm-x{background:rgba(255,255,255,.18);border:0;color:#fff;width:34px;height:34px;border-radius:10px;font-size:1.2rem;cursor:pointer;flex-shrink:0}',
    '.dpm-body{padding:18px 20px 20px}',
    '.dpm-label{font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--t2,#999);margin:0 0 8px;font-weight:700}',
    '.dpm-amt{display:flex;align-items:center;gap:8px;background:var(--bg3,rgba(128,128,128,.08));border:1px solid var(--border,rgba(128,128,128,.25));border-radius:14px;padding:0 14px}',
    '.dpm-amt span{font-weight:800;color:var(--t2,#999)}',
    '.dpm-amt input{flex:1;border:0;background:transparent;color:var(--t1,#fff);font-size:1.4rem;font-weight:800;padding:14px 0;outline:none;min-width:0;font-family:inherit}',
    '.dpm-hint{font-size:.78rem;color:var(--t2,#999);margin-top:6px}',
    '.dpm-chips{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0 18px}',
    '.dpm-chip{padding:9px 0;border-radius:10px;border:1px solid var(--border,rgba(128,128,128,.25));background:transparent;color:var(--t1,#fff);font-size:.8rem;font-weight:700;cursor:pointer}',
    '.dpm-chip:hover,.dpm-chip.on{border-color:var(--gold,#f20e22);color:var(--gold,#f20e22)}',
    '.dpm-method{width:100%;display:flex;align-items:center;gap:12px;text-align:left;padding:14px;border-radius:14px;border:1px solid var(--border,rgba(128,128,128,.25));background:var(--bg3,rgba(128,128,128,.06));color:var(--t1,#fff);cursor:pointer;margin-bottom:10px;font-family:inherit}',
    '.dpm-method:hover{border-color:var(--gold,#f20e22)}',
    '.dpm-method[disabled]{opacity:.5;cursor:not-allowed}',
    '.dpm-ico{width:40px;height:40px;border-radius:12px;background:var(--gold,#f20e22);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;flex-shrink:0}',
    '.dpm-mt{font-weight:700;font-size:.95rem}',
    '.dpm-ms{font-size:.78rem;color:var(--t2,#999);margin-top:2px}',
    '.dpm-tag{margin-left:auto;font-size:.68rem;font-weight:700;padding:4px 8px;border-radius:999px;background:rgba(34,197,94,.15);color:var(--green,#22c55e);white-space:nowrap}',
    '.dpm-result{border:1px solid var(--border,rgba(128,128,128,.25));border-radius:14px;padding:4px 14px;background:var(--bg3,rgba(128,128,128,.06))}',
    '.dpm-row{display:flex;justify-content:space-between;gap:10px;padding:11px 0;border-bottom:1px solid var(--border,rgba(128,128,128,.2));font-size:.88rem}',
    '.dpm-row:last-child{border-bottom:0}',
    '.dpm-row span{color:var(--t2,#999)}',
    '.dpm-row b{text-align:right;word-break:break-word}',
    '.dpm-accbox{padding:14px 0 12px;display:flex;flex-direction:column;gap:6px}',
    '.dpm-acc{font-size:1.5rem;font-weight:800;letter-spacing:2px;font-variant-numeric:tabular-nums;color:var(--gold,#f20e22)}',
    '.dpm-btn{width:100%;margin-top:12px;padding:13px;border-radius:12px;border:0;background:var(--gold,#f20e22);color:#fff;font-weight:800;font-size:.95rem;cursor:pointer;font-family:inherit}',
    '.dpm-btn.ghost{background:transparent;border:1px solid var(--border,rgba(128,128,128,.3));color:var(--t1,#fff)}',
    '.dpm-btn[disabled]{opacity:.6;cursor:wait}',
    '.dpm-note{font-size:.76rem;color:var(--t2,#999);line-height:1.5;margin:12px 0 0}',
    '.dpm-msg{margin-top:10px;font-size:.85rem;min-height:1em}',
    '.dpm-msg.err{color:var(--red,#ef4444)}',
    '.dpm-banner{position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:100000;width:min(92vw,420px);display:flex;gap:12px;align-items:center;padding:14px 16px;border-radius:16px;background:linear-gradient(135deg,var(--gold,#f20e22),var(--gold2,#c00a1a));color:#fff;box-shadow:0 18px 40px rgba(0,0,0,.35);font-family:var(--brand-body-font,inherit);animation:dpmDrop .3s ease-out}',
    '.dpm-banner.out{opacity:0;transition:opacity .4s}',
    '@keyframes dpmDrop{from{opacity:0;transform:translate(-50%,-12px)}to{opacity:1;transform:translate(-50%,0)}}',
    '.dpm-bico{width:38px;height:38px;border-radius:50%;background:rgba(255,255,255,.22);display:flex;align-items:center;justify-content:center;font-weight:900;flex-shrink:0}',
    '.dpm-bt{font-weight:800;font-size:.95rem}',
    '.dpm-bs{font-size:.82rem;opacity:.92;margin-top:2px}'
  ].join('');

  var style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  var ov = document.createElement('div');
  ov.className = 'dpm-ov';
  ov.innerHTML =
    '<div class="dpm" role="dialog" aria-modal="true" aria-labelledby="dpmTitle">' +
      '<div class="dpm-head"><div><div class="dpm-kicker">Add funds</div><div class="dpm-title" id="dpmTitle">Deposit to wallet</div></div>' +
      '<button class="dpm-x" type="button" aria-label="Close" data-dpm="close">&times;</button></div>' +
      '<div class="dpm-body">' +
        '<div id="dpmPick">' +
          '<div class="dpm-label">Amount (NGN)</div>' +
          '<div class="dpm-amt"><span>₦</span><input id="dpmAmt" type="number" inputmode="numeric" min="100" step="100" placeholder="1000"/></div>' +
          '<div class="dpm-hint">Minimum deposit: ₦100</div>' +
          '<div class="dpm-chips">' +
            '<button class="dpm-chip" type="button" data-amt="1000">₦1,000</button>' +
            '<button class="dpm-chip" type="button" data-amt="5000">₦5,000</button>' +
            '<button class="dpm-chip" type="button" data-amt="10000">₦10,000</button>' +
            '<button class="dpm-chip" type="button" data-amt="50000">₦50,000</button>' +
          '</div>' +
          '<div class="dpm-label">Choose payment method</div>' +
          '<div id="dpmMethods"></div>' +
          '<div class="dpm-msg" id="dpmMsg"></div>' +
        '</div>' +
        '<div id="dpmResult" style="display:none"></div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(ov);

  var $ = function (id) { return document.getElementById(id); };
  var token = function () { try { return localStorage.getItem('ksl_token') || ''; } catch (e) { return ''; } };
  var session = function () { var t = token(); return t ? t.slice(-16) : ''; };
  var fmt = function (n) { return '₦' + Number(n || 0).toLocaleString('en-NG'); };
  var setMsg = function (text, isErr) { var m = $('dpmMsg'); m.textContent = text || ''; m.className = 'dpm-msg' + (isErr ? ' err' : ''); };
  var clock = function (iso) { try { return new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };

  // ── Remembered account (per browser, per login) ───────────────────────────
  function getPending() {
    try {
      var p = JSON.parse(localStorage.getItem('dpm_pending') || 'null');
      if (!p || p.session !== session() || !p.expiresAt || new Date(p.expiresAt).getTime() <= Date.now()) { clearPending(); return null; }
      return p;
    } catch (e) { return null; }
  }
  function savePending(p) { try { localStorage.setItem('dpm_pending', JSON.stringify(p)); } catch (e) {} }
  function clearPending() { try { localStorage.removeItem('dpm_pending'); } catch (e) {} }

  // ── API ───────────────────────────────────────────────────────────────────
  function api(path, opts) {
    opts = opts || {};
    var h = { 'Content-Type': 'application/json' };
    if (token()) h.Authorization = 'Bearer ' + token();
    return fetch(path, { method: opts.method || 'GET', headers: h, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
          return d;
        });
      });
  }

  // ── Methods ───────────────────────────────────────────────────────────────
  var methods = null;
  function loadMethods() {
    methods = null;
    $('dpmMethods').innerHTML = '<div class="dpm-hint">Loading payment options…</div>';
    api('/api/deposit/payment-methods').then(function (d) { methods = d || {}; renderMethods(); })
      .catch(function () { methods = {}; renderMethods(); });
  }
  function renderMethods() {
    var gw = (methods && methods.gateways) || {};
    var pl = (methods && methods.paymentlink) || { enabled: true };
    var dp = gw.donniepulse || { enabled: false };
    var html = '';
    if (dp.enabled) {
      html += '<button class="dpm-method" type="button" data-method="donniepulse">' +
        '<span class="dpm-ico">D</span><span><div class="dpm-mt">Bank transfer</div><div class="dpm-ms">Dedicated account · credited automatically</div></span>' +
        '<span class="dpm-tag">Instant</span></button>';
    }
    if (pl.enabled !== false) {
      html += '<button class="dpm-method" type="button" data-method="link">' +
        '<span class="dpm-ico">C</span><span><div class="dpm-mt">Card, OPay or USSD</div><div class="dpm-ms">Pay on the secure payment page</div></span></button>';
    }
    if (!html) html = '<div class="dpm-hint">Deposits are unavailable right now. ' + (dp.disabledMessage || pl.disabledMessage || '') + '</div>';
    $('dpmMethods').innerHTML = html;
  }

  // ── Views ─────────────────────────────────────────────────────────────────
  function showPick() { $('dpmPick').style.display = 'block'; $('dpmResult').style.display = 'none'; $('dpmResult').innerHTML = ''; }

  function accountView(p) {
    $('dpmPick').style.display = 'none';
    $('dpmResult').style.display = 'block';
    $('dpmResult').innerHTML =
      '<div class="dpm-label">Transfer exactly ' + fmt(p.amount) + ' to</div>' +
      '<div class="dpm-result">' +
        '<div class="dpm-accbox"><span style="font-size:.78rem;color:var(--t2,#999)">Account number</span><div class="dpm-acc" id="dpmAccNo">' + (p.accountNumber || '—') + '</div></div>' +
        '<div class="dpm-row"><span>Bank</span><b>' + (p.bankName || '—') + '</b></div>' +
        '<div class="dpm-row"><span>Account name</span><b>' + (p.accountName || '—') + '</b></div>' +
      '</div>' +
      '<button class="dpm-btn" type="button" data-dpm="copy">Copy account number</button>' +
      '<button class="dpm-btn ghost" type="button" data-dpm="done">Done</button>' +
      '<p class="dpm-note">Your wallet is credited automatically once the transfer is confirmed. This account is valid until ' + (clock(p.expiresAt) || 'it expires') + ' and works only for this deposit.</p>';
  }

  function open() {
    ov.classList.add('open');
    if (!token()) { showPick(); setMsg('Please log in to add funds.', true); return; }
    var p = getPending();
    if (p) { accountView(p); return; }
    showPick();
    loadMethods();
    setTimeout(function () { var a = $('dpmAmt'); if (a) a.focus(); }, 50);
  }
  function close() { ov.classList.remove('open'); }

  // ── Generate a bank-transfer account ──────────────────────────────────────
  function generateAccount() {
    var amount = Math.floor(parseFloat($('dpmAmt').value));
    if (!token()) return setMsg('Please log in to add funds.', true);
    if (!amount || amount < 100) return setMsg('Enter an amount of at least ₦100.', true);
    var btn = ov.querySelector('[data-method="donniepulse"]');
    if (btn) btn.disabled = true;
    setMsg('Generating your account number…');
    api('/api/deposit/donniepulse/account', { method: 'POST', body: { amount: amount } }).then(function (d) {
      var p = { session: session(), amount: d.amount || amount, accountNumber: d.accountNumber, bankName: d.bankName, accountName: d.accountName, expiresAt: d.expiresAt || new Date(Date.now() + 1800000).toISOString() };
      savePending(p);
      accountView(p);
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      setMsg(e.message, true);
    });
  }

  // ── Card / OPay / USSD: pay on the payment page, opened from inside the popup ─
  function showLinkStep() {
    var amount = Math.floor(parseFloat($('dpmAmt').value));
    if (!token()) return setMsg('Please log in to add funds.', true);
    if (!amount || amount < 100) return setMsg('Enter an amount of at least ₦100.', true);
    $('dpmPick').style.display = 'none';
    $('dpmResult').style.display = 'block';
    $('dpmResult').innerHTML =
      '<div class="dpm-label">Card, OPay or USSD</div>' +
      '<div class="dpm-result">' +
        '<div class="dpm-row"><span>Amount</span><b>' + fmt(amount) + '</b></div>' +
        '<div class="dpm-row"><span>Payment</span><b>Secure payment page</b></div>' +
      '</div>' +
      '<div class="dpm-msg" id="dpmLinkMsg"></div>' +
      '<button class="dpm-btn" type="button" data-dpm="paylink">Continue to payment</button>' +
      '<button class="dpm-btn ghost" type="button" data-dpm="back">Back</button>' +
      '<p class="dpm-note">You will be taken to the secure payment page to complete your deposit.</p>';
  }
  function startPaymentLink() {
    var amount = Math.floor(parseFloat($('dpmAmt').value));
    var btn = ov.querySelector('[data-dpm="paylink"]');
    var msg = $('dpmLinkMsg');
    var gw = (methods && methods.gateways) || {};
    var url = (gw.paystack && gw.paystack.enabled) ? '/api/deposit/paystack/create' : '/api/deposit/paymentlink/create';
    if (btn) { btn.disabled = true; btn.textContent = 'Preparing payment…'; }
    api(url, { method: 'POST', body: { amount: amount, method: 'banktransfer' } }).then(function (d) {
      if (!d || !d.link) throw new Error('Payment page could not be opened. Please try again.');
      location.href = d.link;
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = 'Continue to payment'; }
      if (msg) { msg.textContent = e.message; msg.className = 'dpm-msg err'; }
    });
  }

  // ── Popup clicks ──────────────────────────────────────────────────────────
  ov.addEventListener('click', function (e) {
    if (e.target === ov) return close();            // outside tap closes the popup
    var t = e.target.closest('[data-dpm], [data-method], [data-amt]');
    if (!t) return;
    if (t.dataset.dpm === 'close') return close();
    if (t.dataset.dpm === 'done') { clearPending(); return close(); }
    if (t.dataset.dpm === 'back') return showPick();
    if (t.dataset.dpm === 'paylink') return startPaymentLink();
    if (t.dataset.dpm === 'copy') {
      var v = ($('dpmAccNo') || {}).textContent || '';
      if (v && navigator.clipboard) navigator.clipboard.writeText(v).then(function () { t.textContent = 'Copied'; setTimeout(function () { t.textContent = 'Copy account number'; }, 2000); }).catch(function () {});
      return;
    }
    if (t.dataset.amt) {
      $('dpmAmt').value = t.dataset.amt;
      ov.querySelectorAll('.dpm-chip').forEach(function (c) { c.classList.toggle('on', c === t); });
      return;
    }
    if (t.dataset.method === 'donniepulse') return generateAccount();
    if (t.dataset.method === 'link') return showLinkStep();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ov.classList.contains('open')) close(); });

  // ── Catch clicks to /deposit (links and buttons) before the page navigates ─
  document.addEventListener('click', function (e) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
    var el = e.target && e.target.closest ? e.target : null;
    if (!el) return;
    var a = el.closest('a[href="/deposit"]');
    var b = a ? null : el.closest('button[onclick*="/deposit"]');
    if (!a && !b) return;
    if (ov.contains(el)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    open();
  }, true);

  // ── "Payment received" banner (5 seconds) ─────────────────────────────────
  function showBanner(amount) {
    var old = document.querySelector('.dpm-banner');
    if (old) old.remove();
    var b = document.createElement('div');
    b.className = 'dpm-banner';
    b.setAttribute('role', 'status');
    b.innerHTML = '<div class="dpm-bico">✓</div><div><div class="dpm-bt">Payment received</div>' +
      '<div class="dpm-bs">' + fmt(amount) + ' has been added to your wallet.</div></div>';
    document.body.appendChild(b);
    setTimeout(function () { b.classList.add('out'); }, 4600);
    setTimeout(function () { b.remove(); }, 5000);
  }

  // ── Live: deposit confirmed by the server ─────────────────────────────────
  function listen() {
    if (!token() || !window.EventSource) return;
    try {
      var es = new EventSource('/api/user/events');
      es.addEventListener('deposit_received', function (e) {
        var d = {};
        try { d = JSON.parse(e.data); } catch (err) {}
        clearPending();
        if (ov.classList.contains('open')) close();
        showBanner(d.creditAmount || d.receivedAmount || 0);
      });
    } catch (e) {}
  }

  // ── On load: bring back an unfinished account ─────────────────────────────
  listen();
  if (location.pathname !== '/deposit' && getPending()) {
    setTimeout(open, 400);
  }
})();

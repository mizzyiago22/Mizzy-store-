// ── Marketplace 2 (Sameeha Social Hub API) ────────────────────────────────────────
// Pulls every product from https://sameehasocialhub.com/api/v1 and resells it.
// A product is only shown to customers once the admin sets a selling price.
// Admin can switch Marketplace 2 on/off; when it is off, customers see a
// maintenance screen and cannot buy.
//
// .env:
//   SAMEEHA_API_KEY=your_sameehasocialhub_key   (or save it in Admin > Marketplace 2)
//   SAMEEHA_BASE_URL=https://sameehasocialhub.com/api/v1   (optional, this is the default)
//   SAMEEHA_LOW_BALANCE_NGN=5000                       (optional, email alert level)
//   ADMIN_ALERT_EMAIL=you@example.com                  (where alerts are emailed)
//
// ── DELIVERY GUARANTEE ──────────────────────────────────────────────────────
// Sameeha Social Hub returns the purchased keys exactly once, in the /buy response.
// This module is built so a customer can never be charged without receiving
// them:
//   1. An order record is written BEFORE the customer is charged, and carries a
//      client-supplied idempotency ref, so a double-tap or a retry after a
//      dropped connection returns the SAME order/keys instead of charging again.
//   2. The moment the supplier answers, the keys are saved to the order AND to
//      the customer's purchases (both with retries) before anything else runs.
//   3. If the supplier gives a definite error (out of stock, low supplier
//      balance, bad request…) the customer is refunded automatically.
//   4. If the outcome is UNKNOWN (timeout, network drop, supplier 5xx) the order
//      is held as "review" - the customer is NOT refunded blindly (the supplier
//      may have delivered) - and the admin is emailed. The admin panel can then
//      deliver the keys manually or refund.
//   5. A background reconciler re-syncs any delivered order whose keys did not
//      reach the customer's purchases, and flags orders stuck in "pending".
//   6. Keys are always returned in the buy response, and are also available to
//      the customer through GET /api/market2/orders.

const axios = require('axios');
const FF = require('./feature-flags');
const crypto = require('crypto');
let PA; try { PA = require('./price-adjust'); } catch (e) { PA = { apply: (_k, v) => v }; }
let PR; try { PR = require('./price-rules'); } catch (e) { PR = { apply: (_m, _c, v) => v, onChange() {} }; }
const { sealRef, openRef } = require('./opaque-ref');

// Crisp branded SVG data-URIs for popular social media and digital account logs
// used as fallback when the API does not supply a direct image URL.
const BRAND_LOGOS = {
  textplus: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="100%" height="100%" rx="100" fill="#2eb82e"/><path d="M60 85c0-12 10-22 22-22h36c12 0 22 10 22 22v30c0 12-10 22-22 22H82c-12 0-22-10-22-22V85z" fill="#ffffff" opacity="0.2"/><path d="M72 100a35 35 0 0030 30l10-10a5 5 0 015-1 40 40 0 0013 2 5 5 0 015 5v17a5 5 0 01-5 5A65 65 0 0165 83a5 5 0 015-5h17a5 5 0 015 5 40 40 0 002 13 5 5 0 01-1 5l-10 10z" fill="#ffffff"/><text x="100" y="165" font-family="Arial, sans-serif" font-size="22" font-weight="900" fill="#ffffff" text-anchor="middle">text+</text></svg>'),
  nextplus: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="100%" height="100%" rx="100" fill="#2eb82e"/><path d="M72 100a35 35 0 0030 30l10-10a5 5 0 015-1 40 40 0 0013 2 5 5 0 015 5v17a5 5 0 01-5 5A65 65 0 0165 83a5 5 0 015-5h17a5 5 0 015 5 40 40 0 002 13 5 5 0 01-1 5l-10 10z" fill="#ffffff"/><text x="100" y="165" font-family="Arial, sans-serif" font-size="22" font-weight="900" fill="#ffffff" text-anchor="middle">next+</text></svg>'),
  microsoft: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="100%" height="100%" rx="30" fill="#f3f4f6"/><g transform="translate(45,45)"><rect x="0" y="0" width="50" height="50" fill="#f25022"/><rect x="58" y="0" width="50" height="50" fill="#7fba00"/><rect x="0" y="58" width="50" height="50" fill="#00a4ef"/><rect x="58" y="58" width="50" height="50" fill="#ffb900"/></g></svg>'),
  facebook: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#1877F2"/><path d="M225 135h-25v85h-35v-85h-17v-30h17V85c0-24 14.5-37 36-37 10.3 0 21.2 1.8 21.2 1.8v23.3h-12c-11.9 0-15.6 7.4-15.6 15v17h26.4l-4.2 30z" fill="#ffffff"/></svg>'),
  instagram: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><defs><linearGradient id="ig" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="#fdf497"/><stop offset="20%" stop-color="#fd5949"/><stop offset="40%" stop-color="#d6249f"/><stop offset="100%" stop-color="#285AEB"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#ig)"/><circle cx="200" cy="125" r="38" fill="none" stroke="#ffffff" stroke-width="15"/><rect x="135" y="60" width="130" height="130" rx="36" fill="none" stroke="#ffffff" stroke-width="15"/><circle cx="240" cy="85" r="8" fill="#ffffff"/></svg>'),
  whatsapp: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#25D366"/><path d="M200 50c-41.4 0-75 33.6-75 75 0 13.2 3.4 25.6 9.4 36.4L125 200l39.5-10.4c10.4 5.7 22.4 8.8 35.5 8.8 41.4 0 75-33.6 75-75s-33.6-75-75-75zm0 136.2c-11.3 0-22-3.1-31.3-8.6l-2.2-1.3-23.4 6.1 6.3-22.8-1.5-2.3c-6.1-9.7-9.3-20.9-9.3-32.3 0-33.8 27.6-61.4 61.4-61.4 33.8 0 61.4 27.6 61.4 61.4 0 33.8-27.6 61.4-61.4 61.4z" fill="#ffffff"/></svg>'),
  tiktok: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#000000"/><path d="M232 75c8.5 9.5 20.5 15.5 34 16v24c-13.5-.2-25.5-5-34-12.8V155c0 30.4-24.6 55-55 55s-55-24.6-55-55 24.6-55 55-55c5.3 0 10.4.8 15.2 2.2v25.2c-4.6-2.1-9.8-3.4-15.2-3.4-17.1 0-31 13.9-31 31s13.9 31 31 31 31-13.9 31-31V50h24v25z" fill="#25F4EE"/><path d="M230 73c8.5 9.5 20.5 15.5 34 16v24c-13.5-.2-25.5-5-34-12.8V153c0 30.4-24.6 55-55 55s-55-24.6-55-55 24.6-55 55-55c5.3 0 10.4.8 15.2 2.2v25.2c-4.6-2.1-9.8-3.4-15.2-3.4-17.1 0-31 13.9-31 31s13.9 31 31 31 31-13.9 31-31V48h24v25z" fill="#FE2C55"/></svg>'),
  telegram: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#24A1DE"/><path d="M130 120l110-48c5-2 9 1 7 7l-19 89c-1 6-5 7-10 4l-29-21-14 13c-2 2-3 3-6 3l2-30 54-49c2-2-1-3-4-1l-67 42-29-9c-6-2-6-6 1-9z" fill="#ffffff"/></svg>'),
  twitter: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#000000"/><path d="M145 65l42 56-43 64h10l37-56 30 56h34l-45-60 40-60h-10l-35 52-27-52h-38z" fill="#ffffff"/></svg>'),
  gmail: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#EA4335"/><path d="M120 75v100h25V115l55 40 55-40v60h25V75l-80 58z" fill="#ffffff"/></svg>'),
  netflix: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250" width="400" height="250"><rect width="100%" height="100%" fill="#141414"/><path d="M150 60h24v130h-24zm76 0h24v130h-24z" fill="#E50914"/><path d="M150 60l76 130h24L174 60z" fill="#B81D24"/></svg>')
};

function resolveLogPicture(category, name, apiPic, adminPic) {
  if (adminPic && String(adminPic).trim()) return String(adminPic).trim();
  if (apiPic && String(apiPic).trim()) return String(apiPic).trim();
  const c = String(category || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  const t = c + ' ' + n;
  if (t.includes('facebook') || t.includes('fb')) return BRAND_LOGOS.facebook;
  if (t.includes('instagram') || t.includes('ig')) return BRAND_LOGOS.instagram;
  if (t.includes('tiktok') || t.includes('tik tok')) return BRAND_LOGOS.tiktok;
  if (t.includes('twitter') || t.includes(' x ') || t.startsWith('x ') || t.includes('x.com')) return BRAND_LOGOS.twitter;
  if (t.includes('gmail') || t.includes('google') || t.includes('gsuite')) return BRAND_LOGOS.gmail;
  if (t.includes('telegram') || t.includes('tg')) return BRAND_LOGOS.telegram;
  if (t.includes('whatsapp') || t.includes('wa')) return BRAND_LOGOS.whatsapp;
  if (t.includes('snapchat') || t.includes('snap')) return BRAND_LOGOS.snapchat;
  if (t.includes('netflix')) return BRAND_LOGOS.netflix;
  if (t.includes('discord')) return BRAND_LOGOS.discord;
  if (t.includes('reddit')) return BRAND_LOGOS.reddit;
  if (t.includes('linkedin')) return BRAND_LOGOS.linkedin;
  if (t.includes('spotify')) return BRAND_LOGOS.spotify;
  if (t.includes('apple') || t.includes('icloud')) return BRAND_LOGOS.apple;
  return BRAND_LOGOS.default;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function withRetry(fn, tries = 3, delayMs = 250) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries - 1) await sleep(delayMs * (i + 1)); }
  }
  throw last;
}

function register(app, deps) {
  const { mongoose, User, Transaction, auth, anyAdminAuth, sendAdminEmail } = deps;
  const holds = require('./product-holds');   // new supplier products wait for the admin's price
  const brandLogoFor = deps.brandLogoFor || (async () => '');

  let runtimeApiKey = '';
  let runtimeBaseUrl = '';
  const encryptionKey = () => crypto.createHash('sha256').update(String(process.env.JWT_SECRET || 'provider-config-key')).digest();
  function encryptSecret(value) { const iv=crypto.randomBytes(12); const cipher=crypto.createCipheriv('aes-256-gcm',encryptionKey(),iv); const encrypted=Buffer.concat([cipher.update(String(value),'utf8'),cipher.final()]); return 'v1:'+iv.toString('hex')+':'+cipher.getAuthTag().toString('hex')+':'+encrypted.toString('hex'); }
  function decryptSecret(value) { try { const p=String(value||'').split(':'); if(p.length!==4||p[0]!=='v1')return ''; const decipher=crypto.createDecipheriv('aes-256-gcm',encryptionKey(),Buffer.from(p[1],'hex')); decipher.setAuthTag(Buffer.from(p[2],'hex')); return Buffer.concat([decipher.update(Buffer.from(p[3],'hex')),decipher.final()]).toString('utf8'); } catch(e) { return ''; } }
  const baseUrl = () => String(runtimeBaseUrl || process.env.SAMEEHA_BASE_URL || 'https://sameehasocialhub.com/api/v1').replace(/\/+$/, '');
  const apiKey = () => String(runtimeApiKey || process.env.SAMEEHA_API_KEY || '').trim();

  // ── Models ────────────────────────────────────────────────────────────────
  const cfgSchema = new mongoose.Schema({
    key: { type: String, default: 'main', unique: true },
    market1Enabled: { type: Boolean, default: true },
    market1MaintenanceMessage: { type: String, default: 'The marketplace is under maintenance. Please check back shortly.' },
    market2Enabled: { type: Boolean, default: true },
    maintenanceMessage: { type: String, default: 'This marketplace is under maintenance. Please check back shortly.' },
    provider: { type: String, default: '' },   // 'sameeha' once a key was saved for the new supplier
    apiKeyCipher: { type: String, default: '' },
    customBaseUrl: { type: String, default: '' },
    lowBalanceNgn: { type: Number, default: Number(process.env.SAMEEHA_LOW_BALANCE_NGN || process.env.RAKIB_LOW_BALANCE_NGN || 5000) },
    alertEmail: { type: String, default: '' },
    defaultMarkupNgn: { type: Number, default: null },   // MYS-MARKUP-CONTROLS: null = use the built-in default
    lastBalance: { type: Number, default: 0 },
    lastBalanceAt: { type: Date, default: null },
    lastBalanceError: { type: String, default: '' },
    lastAlertAt: { type: Date, default: null }
  });
  const Market2Config = mongoose.models.Market2Config || mongoose.model('Market2Config', cfgSchema);

  const priceSchema = new mongoose.Schema({
    productId: { type: Number, unique: true, required: true },
    sellPrice: { type: Number, default: 0 },   // 0 = hidden from users
    enabled: { type: Boolean, default: true },
    customTitle: { type: String, default: '' },
    description: { type: String, default: '' },
    picture: { type: String, default: '' },
    updatedAt: { type: Date, default: Date.now }
  });
  const Market2Price = mongoose.models.Market2PriceSameeha || mongoose.model('Market2PriceSameeha', priceSchema, 'market2prices_sameeha');

  const orderSchema = new mongoose.Schema({
    ref: { type: String, unique: true, sparse: true, required: true },            // idempotency key
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    userEmail: String,
    productId: Number,
    productName: String,
    title: String,
    quantity: Number,
    unitSell: Number,
    sellTotal: Number,
    costTotal: Number,
    profit: Number,
    status: { type: String, default: 'pending', index: true },     // pending | delivered | partial | review | failed | refunded
    debited: { type: Boolean, default: false },
    refunded: { type: Boolean, default: false },
    refundedAmount: { type: Number, default: 0 },
    supplierOrderId: String,
    keys: [String],
    deliverySynced: { type: Boolean, default: false },              // keys are in the customer's purchases
    txRecorded: { type: Boolean, default: false },
    note: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now, index: true },
    updatedAt: { type: Date, default: Date.now }
  });
  const Market2Order = mongoose.models.Market2Order || mongoose.model('Market2Order', orderSchema);

  async function getCfg() {
    let c = await Market2Config.findOne({ key: 'main' });
    if (!c) c = await Market2Config.create({ key: 'main' });
    const mine = c.provider === 'sameeha';   // ignore any leftover key/URL from the previous supplier
    runtimeApiKey = (mine && c.apiKeyCipher) ? decryptSecret(c.apiKeyCipher) : '';
    runtimeBaseUrl = mine ? (c.customBaseUrl || '') : '';
    return c;
  }

  // ── Supplier API client ───────────────────────────────────────────────────
  // err.status    HTTP status (0 when no response was received)
  // err.ambiguous true when we cannot tell whether the supplier processed the
  //               request (timeout / network error / 5xx). Never auto-refund these.
  async function rakib(method, path, { params, data, timeout } = {}) {
    if (!apiKey()) {
      const e = new Error('Marketplace 2 is not connected yet (SAMEEHA_API_KEY missing).');
      e.status = 503; e.ambiguous = false; throw e;
    }
    try {
      const r = await axios({
        method, url: baseUrl() + path, params, data, timeout: timeout || 30000,
        headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', Accept: 'application/json' }
      });
      return r.data;
    } catch (err) {
      const status = err.response?.status || 0;
      const body = err.response?.data || {};
      const map = {
        401: 'Sameeha Social Hub API key is invalid.', 402: 'Supplier wallet balance is too low.',
        404: 'Product not found.', 409: 'This product is out of stock.', 429: 'Too many requests - try again shortly.'
      };
      const e = new Error((body && (body.detail || body.error)) || map[status] || err.message || 'Supplier request failed');
      e.status = status || 502;
      e.code = (body && body.error) || '';
      e.ambiguous = !status || status >= 500;
      throw e;
    }
  }

  // ── Catalogue (categories + every product page), cached 60s ───────────────
  let cache = { at: 0, categories: [], products: [] };
  async function loadCatalogue(force) {
    await getCfg();
    if (!force && Date.now() - cache.at < 60 * 1000 && cache.products.length) return cache;

    let categories = [];
    try {
      const c = await rakib('get', '/categories');
      categories = (Array.isArray(c?.results) ? c.results : []).map(x => ({ id: Number(x.id), name: x.name }));
    } catch (e) { if (e.status === 401 || e.status === 503) throw e; /* names are optional */ }

    const all = [];
    const seen = new Set();
    let total = Infinity;
    for (let page = 1; page <= 100 && all.length < total; page++) {
      const d = await rakib('get', '/products', { params: { page } });
      const rows = Array.isArray(d?.results) ? d.results : [];
      if (Number.isFinite(Number(d?.count))) total = Number(d.count);
      let added = 0;
      for (const p of rows) { if (!seen.has(p.id)) { seen.add(p.id); all.push(p); added++; } }
      if (!rows.length || !added) break;
    }
    cache = { at: Date.now(), categories, products: all };
    return cache;
  }

  async function mergedProducts(force) {
    const { categories, products } = await loadCatalogue(force);
    const catName = new Map(categories.map(c => [Number(c.id), c.name]));
    const prices = await Market2Price.find({}).lean();
    const mkCfg = await getCfg();   // MYS-MARKUP-CONTROLS
    const byId = new Map(prices.map(p => [Number(p.productId), p]));
    // Brand-new supplier products stay hidden until priced. Anything the admin already priced is never held.
    const heldIds = await holds.heldSet('m2', products.map(p => Number(p.id)), new Set(prices.filter(x => Number(x.sellPrice) > 0).map(x => Number(x.productId))));
    return products.map(p => {
      const o = byId.get(Number(p.id)) || {};
      const cost = Number(p.price) || 0;
      const defaultMarkup = (mkCfg.defaultMarkupNgn !== null && mkCfg.defaultMarkupNgn !== undefined && Number(mkCfg.defaultMarkupNgn) >= 0) ? Number(mkCfg.defaultMarkupNgn) : Math.max(0, Number(process.env.SAMEEHA_DEFAULT_MARKUP_NGN || process.env.RAKIB_DEFAULT_MARKUP_NGN || 300) || 0);
      const category = catName.get(Number(p.category_id)) || 'Other';
      // A product with its own typed price is final: neither the category rule nor the provider adjustment is added on top.
      const normal = Number(o.sellPrice) > 0 ? Math.max(1, Math.ceil(Number(o.sellPrice))) : PR.apply('m2', category, PA.apply('m2', cost > 0 ? cost + defaultMarkup : 0, { floor: cost }), { floor: cost });
      const isHeld = heldIds.has(Number(p.id));   // new product, waiting for the admin
      const sell = isHeld ? 0 : normal;
      const name = p.name || 'Account';
      const stock = Math.max(0, Number(p.stock) || 0);
      const apiPic = String(p.picture || p.image || p.image_url || '').trim();
      return {
        id: Number(p.id),
        name,
        customTitle: o.customTitle || '',
        description: (o.description || '').trim(),
        picture: resolveLogPicture(category, name, apiPic, o.picture),
        category,
        categoryId: Number(p.category_id),
        cost,
        sellPrice: sell,
        normalPrice: normal,   // what it will sell for when released at the normal price
        profit: sell ? sell - cost : 0,
        stock,
        inStock: p.in_stock !== false && stock > 0,
        enabled: o.enabled !== false,
        priced: sell > 0,
        held: isHeld
      };
    });
  }

  // ── Balance monitor + email ───────────────────────────────────────────────
  async function alertAdmin(subject, text) {
    try {
      const cfg = await getCfg();
      await sendAdminEmail(cfg.alertEmail || process.env.ADMIN_ALERT_EMAIL, subject, text);
    } catch (e) { console.error('[Market2] admin alert failed:', e.message); }
  }

  async function checkBalance() {
    const cfg = await getCfg();
    try {
      const d = await rakib('get', '/balance');
      const bal = Number(d?.balance) || 0;
      cfg.lastBalance = bal; cfg.lastBalanceAt = new Date(); cfg.lastBalanceError = '';
      const low = Number(cfg.lowBalanceNgn) || 0;
      const cooledDown = !cfg.lastAlertAt || Date.now() - cfg.lastAlertAt.getTime() > 6 * 3600 * 1000;
      if (low > 0 && bal < low && cooledDown) {
        const r = await sendAdminEmail(cfg.alertEmail || process.env.ADMIN_ALERT_EMAIL,
          'Marketplace 2 supplier balance is low',
          `Your Sameeha Social Hub wallet balance is ₦${bal.toLocaleString('en-NG')}, below your ₦${low.toLocaleString('en-NG')} warning level.\n\nTop up now or Marketplace 2 purchases will start failing.`);
        if (r?.sent) cfg.lastAlertAt = new Date();
      }
      await cfg.save();
      return { balance: bal, currency: d?.currency || 'NGN', threshold: low };
    } catch (e) {
      cfg.lastBalanceError = String(e.message).slice(0, 300); cfg.lastBalanceAt = new Date();
      await cfg.save().catch(() => {});
      throw e;
    }
  }
  setTimeout(() => {
    checkBalance().catch(() => {});
    setInterval(() => checkBalance().catch(() => {}), 15 * 60 * 1000);
  }, 25000);

  // ── Delivery helpers ──────────────────────────────────────────────────────
  // Normalise a supplier key entry to readable text (never "[object Object]").
  const toKeyText = (k) => {
    if (k == null) return '';
    if (typeof k === 'string') return k.trim();
    if (typeof k !== 'object') return String(k);
    const v = k.key ?? k.credential ?? k.details ?? k.detail ?? k.value ?? k.data ?? k.login ?? k.log ?? k.text ?? k.account ?? k.content;
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) return v.map(toKeyText).filter(Boolean).join('\n');
    const clean = Object.fromEntries(Object.entries(k).filter(([, x]) => x !== null && x !== undefined && x !== ''));
    try { return JSON.stringify(clean); } catch { return ''; }
  };

  // Put the keys into the customer's purchases + ledger. Idempotent: safe to
  // call any number of times for the same order (never duplicates).
  async function deliverToUser(orderId) {
    const o = await Market2Order.findById(orderId);
    if (!o || !o.keys || !o.keys.length || !['delivered', 'partial'].includes(o.status)) return false;
    if (!o.deliverySynced) {
      const paid = o.sellTotal;
      await User.updateOne(
        { _id: o.userId, 'purchaseDetails.logId': { $ne: o._id } },
        { $push: { purchaseDetails: {
          logId: o._id, logTitle: `[Marketplace 2] ${o.title}`, logType: 'log', source: 'market2',
          logDetails: o.keys.join('\n'), pricePaid: paid, purchasedAt: o.createdAt || new Date()
        } } });
      await Market2Order.updateOne({ _id: o._id }, { $set: { deliverySynced: true, updatedAt: new Date() } });
    }
    if (!o.txRecorded) {
      const claimed = await Market2Order.findOneAndUpdate({ _id: o._id, txRecorded: false }, { $set: { txRecorded: true } });
      if (claimed) {
        try {
          await Transaction.create({ userId: o.userId, type: 'purchase', amount: o.sellTotal, description: `Bought ${o.title} - Marketplace 2`, status: 'success' });
        } catch (e) {
          await Market2Order.updateOne({ _id: o._id }, { $set: { txRecorded: false } }).catch(() => {});
          console.error('[Market2] ledger entry failed (will retry):', e.message);
        }
      }
    }
    return true;
  }

  // Refund once and only once per order.
  async function refundOrder(orderId, amount, note, finalStatus) {
    const claimed = await Market2Order.findOneAndUpdate(
      { _id: orderId, refunded: false }, { $set: { refunded: true, updatedAt: new Date() } }, { new: true });
    if (!claimed) return false;
    try {
      await withRetry(() => User.updateOne({ _id: claimed.userId }, { $inc: { balance: amount } }), 4, 300);
    } catch (e) {
      await Market2Order.updateOne({ _id: orderId }, { $set: { refunded: false } }).catch(() => {});
      throw e;
    }
    const set = { refundedAmount: amount, updatedAt: new Date(), note: note || '' };
    if (finalStatus) set.status = finalStatus;
    await Market2Order.updateOne({ _id: orderId }, { $set: set });
    try { await Transaction.create({ userId: claimed.userId, type: 'refund', amount, description: `Refund - ${claimed.title} (Marketplace 2)`, status: 'success' }); } catch (e) { /* ledger is best-effort */ }
    return true;
  }

  const customerView = (o) => ({
    orderId: String(o._id), ref: o.ref, status: o.status, title: o.title, quantity: o.quantity,
    amountPaid: Math.max(0, (o.sellTotal || 0)), keys: o.keys || [], createdAt: o.createdAt
  });

  // ── Manual marketplace (Marketplace 1) on/off switch ───────────────────────
  app.use(['/api/logs/buy', '/api/logs/buy-multi'], async (req, res, next) => {
    if (req.method !== 'POST') return next();
    try {
      const cfg = await getCfg();
      if (cfg.market1Enabled === false) return res.status(503).json({ error: cfg.market1MaintenanceMessage || cfg.maintenanceMessage, maintenance: true });
    } catch (e) { /* never block on a db hiccup */ }
    next();
  });
  app.get('/api/logs', async (req, res, next) => {
    if (req.query?.type === 'tool') return next();
    try {
      const cfg = await getCfg();
      if (cfg.market1Enabled === false) {
        return res.status(503).json({ error: cfg.market1MaintenanceMessage || cfg.maintenanceMessage || 'Marketplace is under maintenance. Please check back shortly.', maintenance: true });
      }
    } catch (e) {}
    next();
  });

  // ── Public ────────────────────────────────────────────────────────────────
  // Marketplace 1 status was previously requested by the storefront but had no
  // matching route. Store the toggle in the same settings document used by the
  // existing Admin controls so it persists across restarts.
  app.get('/api/market/status', async (req, res) => {
    try {
      const c = await getCfg();
      res.set('Cache-Control', 'no-store');
      res.json({ market1Enabled: c.market1Enabled !== false, maintenanceMessage: c.market1MaintenanceMessage || 'The marketplace is under maintenance. Please check back shortly.' });
    } catch (e) {
      res.status(500).json({ market1Enabled: true, maintenanceMessage: 'Marketplace status is temporarily unavailable.' });
    }
  });

  app.get('/api/market2/status', async (req, res) => {
    try { const c = await getCfg(); res.json({ market2Enabled: c.market2Enabled, maintenanceMessage: c.maintenanceMessage }); }
    catch (e) { res.json({ market2Enabled: true, maintenanceMessage: '' }); }
  });

  // Admin → Features: categories switched off are hidden from customers and cannot be bought.
  FF.registerCategorySource('market2', async () => (await mergedProducts(false)).filter(p => p.priced && p.enabled).map(p => p.category));
  app.get('/api/market2/products', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const products = (await mergedProducts(false))
        .filter(p => p.priced && p.enabled && !FF.isHidden('market2', p.category) && !(FF.hidesOos('market2') && !p.inStock))
      const list = await Promise.all(products.map(async (p, index) => {
        const title = p.customTitle || p.name;
        const brandLogo = await brandLogoFor(title, p.category);
        return {
          id: index, productKey: sealRef('market2:product', { id: Number(p.id) }, process.env.JWT_SECRET),
          title, description: p.description, picture: brandLogo || p.picture,
          category: p.category, price: p.sellPrice, stock: p.stock, inStock: p.inStock
        };
      }));
      // Admin > Product logos: generated placeholder pictures count as "no logo" so every matching rule applies
      let shown = list.map(i => ({ ...i, _fb: i.picture, picture: /^data:/.test(String(i.picture || '')) ? '' : i.picture }));
      if (app.locals.applyLogoRules) shown = await app.locals.applyLogoRules(shown, 'title', 'm2');
      res.json(shown.map(({ _fb, ...i }) => ({ ...i, picture: i.picture || _fb })));
    } catch (e) { res.status(e.status === 503 ? 503 : 502).json({ error: 'Could not load Marketplace 2 right now. Please try again.' }); }
  });

  // The customer's own Marketplace 2 orders (keys included) - a second place,
  // besides My Purchases, where credentials can always be recovered.
  app.get('/api/market2/orders', auth, async (req, res) => {
    try {
      const q = { userId: req.user._id };
      if (req.query.ref) q.ref = String(req.query.ref).slice(0, 80);
      const orders = await Market2Order.find(q).sort({ createdAt: -1 }).limit(req.query.ref ? 1 : 50).lean();
      res.json(orders.map(customerView));
    } catch (e) { res.status(500).json({ error: 'Could not load your orders.' }); }
  });

  app.post('/api/market2/buy', auth, async (req, res) => {
    let order = null;
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      let productId = 0;
      try { productId = Number(openRef('market2:product', String(req.body?.productId || ''), process.env.JWT_SECRET).id); } catch (_) {}
      const quantity = Math.max(1, Math.min(100, parseInt(req.body?.quantity, 10) || 1));
      if (!Number.isSafeInteger(productId) || productId <= 0) return res.status(400).json({ error: 'Pick a product first.' });
      if (!apiKey()) return res.status(503).json({ error: 'Marketplace 2 is not available right now. Nothing was charged.' });
      const ref = String(req.body?.clientRef || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || crypto.randomUUID();

      // Idempotency: the same click/retry must never charge twice.
      const existing = await Market2Order.findOne({ ref });
      if (existing) {
        if (String(existing.userId) !== String(req.user._id)) return res.status(409).json({ error: 'Invalid request. Please refresh and try again.' });
        if (['delivered', 'partial'].includes(existing.status)) {
          deliverToUser(existing._id).catch(() => {});
          return res.json({ ok: true, repeated: true, ...customerView(existing), title: existing.title, balance: (await User.findById(req.user._id).select('balance'))?.balance });
        }
        if (existing.status === 'failed' || existing.status === 'refunded') return res.status(400).json({ error: existing.note || 'This order did not go through. Nothing was charged.' });
        return res.status(202).json({ ok: true, pending: true, orderId: String(existing._id), ref, message: 'Your order is still being processed. Your credentials will appear in My Purchases as soon as it completes.' });
      }

      const product = (await mergedProducts(true)).find(p => p.id === productId);
      if (!product || !product.priced || !product.enabled) return res.status(404).json({ error: 'This product is not available.' });
      if (FF.isHidden('market2', product.category)) return res.status(404).json({ error: 'This product is not available.' });
      if (!product.inStock || product.stock < quantity) return res.status(409).json({ error: `Only ${product.stock} left in stock.` });
      if (product.sellPrice <= product.cost) return res.status(400).json({ error: 'This product is temporarily unavailable.' });

      const title = `${product.customTitle || product.name}${quantity > 1 ? ` ×${quantity}` : ''}`;
      const total = product.sellPrice * quantity;

      // 1) Record the order BEFORE touching the customer's money.
      order = await Market2Order.create({
        ref, userId: req.user._id, userEmail: req.user.email, productId, productName: product.name, title,
        quantity, unitSell: product.sellPrice, sellTotal: total, costTotal: product.cost * quantity,
        profit: total - product.cost * quantity, status: 'pending'
      });

      // 2) Atomic debit so two taps can never double-spend.
      const user = await User.findOneAndUpdate(
        { _id: req.user._id, balance: { $gte: total } }, { $inc: { balance: -total } }, { new: true });
      if (!user) {
        await Market2Order.updateOne({ _id: order._id }, { $set: { status: 'failed', note: 'Insufficient balance', updatedAt: new Date() } });
        return res.status(400).json({ error: 'Insufficient balance. Please deposit funds.' });
      }
      await Market2Order.updateOne({ _id: order._id }, { $set: { debited: true } }).catch(() => {});

      // 3) Buy from the supplier.
      let bought;
      try {
        bought = await rakib('post', '/buy', { data: { product: productId, quantity }, timeout: 45000 });
      } catch (e) {
        if (!e.ambiguous) {
          // Definite failure: the supplier did not sell anything → full automatic refund.
          const msg = e.status === 402 ? 'This product is temporarily unavailable. Nothing was charged.' : 'We could not complete this purchase. Nothing was charged.';
          try { await refundOrder(order._id, total, msg, 'failed'); }
          catch (re) {
            await Market2Order.updateOne({ _id: order._id }, { $set: { status: 'review', note: 'Supplier rejected the order but the automatic refund failed - refund manually. ' + re.message, updatedAt: new Date() } }).catch(() => {});
            alertAdmin('Marketplace 2: refund failed - action needed', `Order ${order._id} for ${req.user.email} (${title}, ₦${total}) was rejected by the supplier but the automatic refund failed. Please refund it from Admin → Logs 2.`);
            return res.status(202).json({ ok: true, pending: true, orderId: String(order._id), ref, message: 'We could not complete your order. Your payment is safe and is being returned - contact support if your balance is not restored shortly.' });
          }
          if (e.status === 402 || e.status === 401) checkBalance().catch(() => {});
          cache.at = 0;
          return res.status(400).json({ error: msg });
        }
        // Unknown outcome: keep the money held, flag for review. Never refund blindly.
        await Market2Order.updateOne({ _id: order._id }, { $set: { status: 'review', note: 'Supplier did not answer clearly (' + e.message + '). Check the Sameeha Social Hub order history, then deliver the keys or refund.', updatedAt: new Date() } }).catch(() => {});
        alertAdmin('Marketplace 2: order needs review', `Order ${order._id} for ${req.user.email} (${title}, ₦${total}) got no clear answer from Sameeha Social Hub (${e.message}).\n\nThe customer has been charged. Open Admin → Logs 2 → "Needs attention" and either deliver the keys (from your Sameeha Social Hub order history) or refund the customer.`);
        return res.status(202).json({ ok: true, pending: true, orderId: String(order._id), ref, message: 'Your payment was received and your order is being verified. Your credentials will appear in My Purchases shortly - please do not buy again. Contact support if you have not received them in 15 minutes.' });
      }

      // 4) The supplier sold it. Persist the keys IMMEDIATELY, before anything else.
      const keys = Array.isArray(bought?.keys) ? bought.keys.map(toKeyText).filter(Boolean) : [];
      const supplierCost = Number(bought?.charge);
      const costTotal = Number.isFinite(supplierCost) && supplierCost > 0 ? supplierCost : product.cost * quantity;

      if (!keys.length) {
        await Market2Order.updateOne({ _id: order._id }, { $set: { status: 'review', supplierOrderId: String(bought?.order_id || ''), costTotal, note: 'Supplier accepted the order but returned no keys. Retrieve them from your Sameeha Social Hub order history and deliver them from the admin panel.', updatedAt: new Date() } }).catch(() => {});
        alertAdmin('Marketplace 2: supplier returned NO keys', `Order ${order._id} (supplier order ${bought?.order_id || 'unknown'}) for ${req.user.email} was accepted by Sameeha Social Hub but no keys came back. Open Admin → Logs 2 → "Needs attention" to deliver them manually.`);
        return res.status(202).json({ ok: true, pending: true, orderId: String(order._id), ref, message: 'Your payment was received and your order is being finalised. Your credentials will appear in My Purchases shortly - please do not buy again.' });
      }

      const delivered = keys.length;
      const missing = Math.max(0, quantity - delivered);
      const sellTotal = order.unitSell * delivered;
      const patch = {
        status: missing ? 'partial' : 'delivered', keys, supplierOrderId: String(bought?.order_id || ''),
        sellTotal, costTotal, profit: sellTotal - costTotal, updatedAt: new Date(),
        note: missing ? `Supplier delivered ${delivered} of ${quantity} keys; the difference was refunded.` : ''
      };
      let savedToOrder = true;
      try { await withRetry(() => Market2Order.updateOne({ _id: order._id }, { $set: patch }), 4, 300); }
      catch (e) {
        savedToOrder = false;
        // Absolute last resort: the keys exist only in memory right now.
        console.error('[Market2] CRITICAL could not save keys to order', String(order._id), 'user', req.user.email, 'keys:', JSON.stringify(keys));
      }

      // 5) Deliver to the customer's purchases (retried; the reconciler covers any remaining failure).
      let synced = false;
      try {
        if (savedToOrder) { await withRetry(() => deliverToUser(order._id), 3, 300); synced = true; }
        else {
          await withRetry(() => User.updateOne({ _id: user._id }, { $push: { purchaseDetails: {
            logId: order._id, logTitle: `[Marketplace 2] ${title}`, logType: 'log', source: 'market2',
            logDetails: keys.join('\n'), pricePaid: sellTotal, purchasedAt: new Date() } } }), 3, 300);
          synced = true;
        }
      } catch (e) { console.error('[Market2] delivery sync pending - reconciler will retry:', e.message); }

      // Partial delivery: give back the money for the keys that were not delivered.
      if (missing) {
        try { await refundOrder(order._id, order.unitSell * missing, patch.note, 'partial'); } catch (e) { console.error('[Market2] partial refund failed:', e.message); }
        alertAdmin('Marketplace 2: partial delivery', `Order ${order._id} for ${req.user.email}: ordered ${quantity}, supplier delivered ${delivered}. The missing ${missing} were refunded automatically.`);
      }

      cache.at = 0;
      checkBalance().catch(() => {});
      const fresh = await User.findById(user._id).select('balance').lean().catch(() => null);
      res.json({ ok: true, title, quantity: delivered, amountPaid: sellTotal, keys, balance: fresh ? fresh.balance : user.balance, orderId: String(order._id), ref, partial: !!missing, saved: synced });
    } catch (e) {
      // Something unexpected. If the order exists and the money moved, it must not be lost.
      console.error('[Market2] buy error:', e);
      if (order && order._id) {
        try {
          const o = await Market2Order.findById(order._id);
          if (o && o.status === 'pending' && o.debited) {
            await Market2Order.updateOne({ _id: o._id }, { $set: { status: 'review', note: 'Unexpected server error during purchase: ' + e.message, updatedAt: new Date() } });
            alertAdmin('Marketplace 2: order needs review', `Order ${o._id} for ${o.userEmail} hit a server error after payment (${e.message}). Check Admin → Logs 2.`);
            return res.status(202).json({ ok: true, pending: true, orderId: String(o._id), ref: o.ref, message: 'Your order is being verified. Please do not buy again - your credentials will appear in My Purchases shortly.' });
          }
          if (o && o.status === 'delivered') {
            return res.json({ ok: true, ...customerView(o), title: o.title, quantity: o.quantity });
          }
        } catch (e2) { /* fall through */ }
      }
      res.status(500).json({ error: 'Purchase failed. If you were charged, your credentials will appear in My Purchases - otherwise nothing was taken.' });
    }
  });

  // ── Reconciler: never leave a paid order undelivered ──────────────────────
  async function reconcile() {
    try {
      const unsynced = await Market2Order.find({
        status: { $in: ['delivered', 'partial'] }, 'keys.0': { $exists: true },
        $or: [{ deliverySynced: false }, { txRecorded: false }]
      }).limit(50);
      for (const o of unsynced) { await deliverToUser(o._id).catch(e => console.error('[Market2] reconcile deliver failed:', e.message)); }

      const stale = await Market2Order.find({ status: 'pending', createdAt: { $lt: new Date(Date.now() - 10 * 60 * 1000) } }).limit(50);
      for (const o of stale) {
        const r = await Market2Order.updateOne({ _id: o._id, status: 'pending' }, { $set: { status: 'review', note: 'Order was interrupted (server restart or crash) - verify against Sameeha Social Hub order history.', updatedAt: new Date() } });
        if (r.modifiedCount) alertAdmin('Marketplace 2: interrupted order', `Order ${o._id} for ${o.userEmail} (${o.title}) was interrupted. Open Admin → Logs 2 → "Needs attention".`);
      }
    } catch (e) { console.error('[Market2] reconcile error:', e.message); }
  }
  setTimeout(() => { reconcile(); setInterval(reconcile, 2 * 60 * 1000); }, 15000);

  // ── Admin ─────────────────────────────────────────────────────────────────
  app.get('/api/admin/market2/config', anyAdminAuth, async (req, res) => {
    const c = await getCfg();
    res.json({ ...c.toObject(), apiConnected: !!apiKey(), apiKeyConfigured: !!apiKey(), baseUrl: baseUrl(), apiKeyCipher: undefined });
  });
  app.put('/api/admin/market2/config', anyAdminAuth, async (req, res) => {
    const c = await getCfg(); const b = req.body || {};
    if (typeof b.market1Enabled === 'boolean') c.market1Enabled = b.market1Enabled;
    if (typeof b.market1MaintenanceMessage === 'string') c.market1MaintenanceMessage = b.market1MaintenanceMessage.slice(0, 300);
    if (typeof b.market2Enabled === 'boolean') c.market2Enabled = b.market2Enabled;
    if (typeof b.maintenanceMessage === 'string') c.maintenanceMessage = b.maintenanceMessage.slice(0, 300);
    if (b.lowBalanceNgn !== undefined && Number(b.lowBalanceNgn) >= 0) c.lowBalanceNgn = Number(b.lowBalanceNgn);
    if (typeof b.alertEmail === 'string') c.alertEmail = b.alertEmail.trim().slice(0, 200);
    if (b.defaultMarkupNgn !== undefined) {
      if (b.defaultMarkupNgn === null || b.defaultMarkupNgn === '') c.defaultMarkupNgn = null;
      else {
        const n = Number(b.defaultMarkupNgn);
        if (!Number.isFinite(n) || n < 0 || n > 1000000) return res.status(400).json({ error: 'Default markup must be ₦0 or more.' });
        c.defaultMarkupNgn = Math.round(n);
      }
    }
    if (typeof b.apiKey === 'string' && b.apiKey.trim()) { c.apiKeyCipher = encryptSecret(b.apiKey.trim()); c.provider = 'sameeha'; if (c.customBaseUrl && !/sameehasocialhub\.com/.test(c.customBaseUrl)) c.customBaseUrl = ''; }
    if (typeof b.baseUrl === 'string' && b.baseUrl.trim()) {
      try { const u = new URL(b.baseUrl.trim()); if (u.protocol !== 'https:' || u.hostname !== 'sameehasocialhub.com') return res.status(400).json({ error: 'Use the official HTTPS provider API URL.' }); c.customBaseUrl = b.baseUrl.trim().replace(/\/+$/, ''); }
      catch(e) { return res.status(400).json({ error: 'Enter a valid HTTPS provider API URL.' }); }
    }
    await c.save();
    await getCfg();
    res.json({ ok: true, apiKeyConfigured: !!apiKey(), baseUrl: baseUrl() });
  });
  app.get('/api/admin/market2/products', anyAdminAuth, async (req, res) => {
    try { res.json(await mergedProducts(req.query.refresh === '1')); }
    catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  });
  app.put('/api/admin/market2/products/:id', anyAdminAuth, async (req, res) => {
    const productId = parseInt(req.params.id, 10);
    if (!productId) return res.status(400).json({ error: 'Bad product id' });
    const b = req.body || {}; const set = { updatedAt: new Date() };
    if (b.sellPrice !== undefined) {
      const n = Number(b.sellPrice);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Price must be ₦0 or more (0 hides it).' });
      set.sellPrice = n;
    }
    if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
    if (typeof b.customTitle === 'string') set.customTitle = b.customTitle.slice(0, 150);
    if (typeof b.description === 'string') set.description = b.description.slice(0, 1000);
    if (typeof b.picture === 'string') set.picture = b.picture.trim().slice(0, 1000);
    await Market2Price.updateOne({ productId }, { $set: set }, { upsert: true });
    if (set.sellPrice > 0) await holds.release('m2', [productId]);   // priced by the admin: on sale for good
    res.json({ ok: true });
  });
  app.get('/api/admin/market2/balance', anyAdminAuth, async (req, res) => {
    try { res.json(await checkBalance()); } catch (e) { res.status(502).json({ error: e.message }); }
  });
  app.get('/api/admin/market2/orders', anyAdminAuth, async (req, res) => {
    const orders = await Market2Order.find({}).sort({ createdAt: -1 }).limit(200).select('-keys').lean();
    const attention = await Market2Order.find({ $or: [{ status: 'review' }, { status: 'pending', createdAt: { $lt: new Date(Date.now() - 2 * 60 * 1000) } }, { status: { $in: ['delivered', 'partial'] }, deliverySynced: false }] })
      .sort({ createdAt: -1 }).limit(100).select('-keys').lean();
    const agg = await Market2Order.aggregate([
      { $match: { status: { $in: ['delivered', 'partial'] } } },
      { $group: { _id: null, sales: { $sum: '$sellTotal' }, cost: { $sum: '$costTotal' }, profit: { $sum: '$profit' }, count: { $sum: 1 } } }]);
    res.json({ orders, attention, totals: agg[0] || { sales: 0, cost: 0, profit: 0, count: 0 } });
  });
  app.get('/api/admin/market2/orders/:id/keys', anyAdminAuth, async (req, res) => {
    const o = await Market2Order.findById(req.params.id).lean().catch(() => null);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    res.json({ keys: o.keys || [], status: o.status, userEmail: o.userEmail });
  });
  // Deliver keys by hand (e.g. copied from the Sameeha Social Hub order history).
  app.post('/api/admin/market2/orders/:id/deliver', anyAdminAuth, async (req, res) => {
    try {
      const raw = Array.isArray(req.body?.keys) ? req.body.keys : String(req.body?.keys || '').split(/\r?\n/);
      const keys = raw.map(toKeyText).filter(Boolean);
      if (!keys.length) return res.status(400).json({ error: 'Paste at least one key (one per line).' });
      const o = await Market2Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found' });
      if (o.refunded) return res.status(400).json({ error: 'This order was already refunded.' });
      if (o.status === 'delivered' && o.deliverySynced) return res.status(400).json({ error: 'This order was already delivered.' });
      const costTotal = Number(req.body?.costTotal) > 0 ? Number(req.body.costTotal) : (o.costTotal || 0);
      await Market2Order.updateOne({ _id: o._id }, { $set: { status: 'delivered', keys, costTotal, profit: o.sellTotal - costTotal, note: 'Delivered manually by admin.', updatedAt: new Date() } });
      await deliverToUser(o._id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/market2/orders/:id/refund', anyAdminAuth, async (req, res) => {
    try {
      const o = await Market2Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found' });
      if (o.status === 'delivered' && o.deliverySynced) return res.status(400).json({ error: 'The customer already received this order.' });
      if (!o.debited) return res.status(400).json({ error: 'This customer was never charged for this order.' });
      const ok = await refundOrder(o._id, o.sellTotal, 'Refunded by admin.', 'refunded');
      if (!ok) return res.status(400).json({ error: 'Already refunded.' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/market2/orders/:id/resync', anyAdminAuth, async (req, res) => {
    try { res.json({ ok: await deliverToUser(req.params.id) }); } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { register, resolveLogPicture };

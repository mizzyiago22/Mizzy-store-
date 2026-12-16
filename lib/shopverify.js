const crypto = require('crypto');
const axios = require('axios');

// ── Proxies (ShopVerify API) ───────────────────────────────────────────────
// Resells proxies from ShopVerify. Base URL: https://shopverify2.com/api/v1
// Customers see only the types and packages the admin has switched on AND priced.
// Our price (₦, set in Admin > Proxies) is what the customer pays. The supplier's own
// price is kept only to protect us: every purchase is quoted first and sent with a
// max_total, so the supplier cannot charge more than we expect.
//
// Key: paste it in Admin > Proxies (stored encrypted), or set SHOPVERIFY_API_KEY in the environment.
// Server IP: ShopVerify only accepts calls from the addresses on your allowed list.
//
// Purchases: the wallet is charged first. If ShopVerify refuses the purchase, the customer is
// refunded. If the answer is unclear (timeout or server error) the order is held for review and
// nothing is refunded blindly, so the admin can check with the supplier.

const DEFAULT_BASE = 'https://shopverify2.com/api/v1';

function register(app, deps) {
  const { mongoose, User, Transaction, auth, anyAdminAuth, sendAdminEmail } = deps;
  const S = mongoose.Schema;

  // ── Models ──────────────────────────────────────────────
  const Config = mongoose.models.ShopVerifyConfig || mongoose.model('ShopVerifyConfig', new S({
    key: { type: String, default: 'main', unique: true },
    enabled: { type: Boolean, default: true },
    maintenanceMessage: { type: String, default: 'Proxies are under maintenance. Please check back soon.' },
    apiKeyCipher: { type: String, default: '' },
    baseUrl: { type: String, default: '' },
    maxQuantity: { type: Number, default: 10 },
    priceBufferPct: { type: Number, default: 2 },
    rateNgn: { type: Number, default: 1 },            // ₦ per 1 unit of the supplier's price
    updatedAt: { type: Date, default: Date.now },
  }));
  const TypeSetting = mongoose.models.ShopVerifyType || mongoose.model('ShopVerifyType', new S({
    typeId: { type: Number, unique: true, required: true },
    enabled: { type: Boolean, default: true },
    markupNgn: { type: Number, default: null },        // ₦ added to each package's cost (category markup)
    customName: { type: String, default: '' },
    logo: { type: String, default: '' },               // small image as a data URL, shown on the category card
    updatedAt: { type: Date, default: Date.now },
  }));
  const PackagePrice = mongoose.models.ShopVerifyPackage || mongoose.model('ShopVerifyPackage', new S({
    typeId: { type: Number, required: true },
    packageId: { type: Number, required: true },
    sellPrice: { type: Number, default: 0 },          // ₦ per proxy, what the customer pays
    enabled: { type: Boolean, default: true },
    customName: { type: String, default: '' },
    updatedAt: { type: Date, default: Date.now },
  }));
  PackagePrice.collection.createIndex({ typeId: 1, packageId: 1 }, { unique: true }).catch(() => {});
  const Order = mongoose.models.ShopVerifyOrder || mongoose.model('ShopVerifyOrder', new S({
    userId: { type: S.Types.ObjectId, ref: 'User', required: true, index: true },
    ref: { type: String, unique: true, required: true },
    typeId: Number,
    packageId: Number,
    title: String,
    quantity: { type: Number, default: 1 },
    price: Number,                                    // ₦ charged to the wallet
    supplierTotal: Number,                            // what ShopVerify quoted, in their currency
    debited: { type: Boolean, default: false },
    refunded: { type: Boolean, default: false },
    status: { type: String, default: 'pending', index: true },   // pending | delivered | failed | review
    items: [String],                                  // the proxy lines delivered
    providerOrderId: { type: String, default: '' },
    lastError: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  }));

  // ── Key handling (AES-256-GCM, same as the other supplier keys) ─────────
  const encKey = () => crypto.createHash('sha256').update(String(process.env.JWT_SECRET || 'provider-config-key')).digest();
  function encryptSecret(v) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
    const e = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), e.toString('base64')].join(':');
  }
  function decryptSecret(v) {
    try {
      const p = String(v || '').split(':');
      if (p.length !== 4 || p[0] !== 'v1') return '';
      const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(p[1], 'base64'));
      d.setAuthTag(Buffer.from(p[2], 'base64'));
      return Buffer.concat([d.update(Buffer.from(p[3], 'base64')), d.final()]).toString('utf8');
    } catch (e) { return ''; }
  }

  let storedKey = '';
  let storedBase = '';
  const apiKey = () => String(storedKey || process.env.SHOPVERIFY_API_KEY || '').trim();
  const baseUrl = () => String(storedBase || process.env.SHOPVERIFY_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');

  async function getCfg() {
    let c = await Config.findOne({ key: 'main' });
    if (!c) c = await Config.create({ key: 'main' });
    storedKey = decryptSecret(c.apiKeyCipher);
    storedBase = c.baseUrl || '';
    return c;
  }

  // ── Supplier calls ──────────────────────────────────────
  // Every answer is { ... } or { error: { code, message } }. Errors become exceptions with a code.
  async function supplier(method, path, { params, data, timeout } = {}) {
    const key = apiKey();
    if (!key) { const e = new Error('Proxies are not connected yet.'); e.status = 503; e.code = 'not_connected'; throw e; }
    let r;
    try {
      r = await axios({
        method, url: baseUrl() + path, params, data, timeout: timeout || 20000, validateStatus: () => true,
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Content-Type': 'application/json' },
      });
    } catch (err) {
      const e = new Error('Supplier did not answer.'); e.status = 502; e.code = 'no_answer'; e.ambiguous = true; throw e;
    }
    const body = r.data && typeof r.data === 'object' ? r.data : {};
    if (r.status >= 400) {
      const code = String((body.error && body.error.code) || '');
      const msg = String((body.error && body.error.message) || body.message || ('Supplier error ' + r.status));
      const e = new Error(msg); e.providerMessage = msg; e.code = code || ('http_' + r.status);
      e.status = r.status >= 500 ? 502 : r.status;
      // Unclear outcome: the supplier failed while handling the call. Maintenance or "try later" is a clean refusal.
      e.ambiguous = r.status >= 500 && !['maintenance', 'unavailable'].includes(code);
      throw e;
    }
    return body.data !== undefined ? body.data : body;
  }

  // The docs do not show every answer shape, so these readers accept the common ones.
  function findArray(x, keys) {
    if (Array.isArray(x)) return x;
    if (!x || typeof x !== 'object') return [];
    for (const k of keys) if (Array.isArray(x[k])) return x[k];
    if (x.data && typeof x.data === 'object') { const d = findArray(x.data, keys); if (d.length) return d; }
    for (const v of Object.values(x)) if (Array.isArray(v)) return v;
    return [];
  }
  function findNumber(x, keys) {
    if (!x || typeof x !== 'object') return NaN;
    for (const k of keys) { const n = Number(x[k]); if (x[k] !== undefined && x[k] !== null && x[k] !== '' && Number.isFinite(n)) return n; }
    if (x.data && typeof x.data === 'object') return findNumber(x.data, keys);
    return NaN;
  }
  const str = (v, max = 120) => String(v == null ? '' : v).slice(0, max);

  const cacheMap = new Map();   // countries / ips per request, short-lived
  const CACHE_MS = 5 * 60 * 1000;   // countries and addresses are kept for 5 minutes
  const fresh = (at) => Date.now() - at < CACHE_MS;
  const cacheKey = (...p) => p.join('|');

  // ── Catalogue snapshot (saved in the database) ──────────
  // The supplier's type and package lists are stored in MongoDB, so customer pages read from the
  // database instead of waiting on ShopVerify. A background job refreshes it every few minutes.
  const CatalogueSnapshot = mongoose.models.ShopVerifyCatalogue || mongoose.model('ShopVerifyCatalogue', new S({
    key: { type: String, unique: true, default: 'main' },
    types: { type: Array, default: [] },
    packages: { type: Object, default: {} },   // typeId -> [package]
    errors: { type: Object, default: {} },     // typeId -> message, when the supplier failed for that type
    fetchedAt: { type: Date, default: null },
  }));
  const SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;
  const REFRESH_CONCURRENCY = 4;
  let refreshing = null;

  // Live calls to the supplier (used by the refresh job, and by "Test connection").
  async function loadTypes() {
    const payload = await supplier('get', '/proxies');
    return findArray(payload, ['types', 'proxy_types', 'items']).map(t => ({
      id: Math.trunc(Number(t.id ?? t.type_id ?? t.proxy_type_id)),
      name: str(t.name ?? t.title ?? t.label ?? ''),
    })).filter(t => Number.isSafeInteger(t.id) && t.id > 0);
  }
  async function loadPackages(typeId) {
    const payload = await supplier('get', '/proxies/' + typeId);
    return findArray(payload, ['packages', 'items', 'plans']).map(p => {
      const id = Math.trunc(Number(p.id ?? p.package ?? p.package_id));
      const sp = findNumber(p, ['price', 'cost', 'total', 'amount', 'unit_price']);
      return {
        id, name: str(p.name ?? p.title ?? p.label ?? ('Package ' + id)),
        supplierPrice: Number.isFinite(sp) ? sp : 0,
        ipTypes: findArray(p, ['ip_types', 'ipTypes']).map(v => str(typeof v === 'object' ? (v.id ?? v.name ?? v.value) : v, 40)).filter(Boolean),
        raw: p,
      };
    }).filter(p => Number.isSafeInteger(p.id) && p.id > 0);
  }

  // Asks ShopVerify for every type and its packages, then saves the result. One refresh runs at a time.
  function refreshCatalogue() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const types = await loadTypes();
      const prev = await CatalogueSnapshot.findOne({ key: 'main' }).lean();
      const packages = {}, errors = {};
      let next = 0;
      const worker = async () => {
        while (next < types.length) {
          const t = types[next++];
          try { packages[t.id] = await loadPackages(t.id); }
          catch (e) {
            errors[t.id] = e.providerMessage || e.message || 'Could not load packages';
            packages[t.id] = (prev && prev.packages && prev.packages[t.id]) || [];   // keep the last good list
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(REFRESH_CONCURRENCY, types.length) }, () => worker()));
      const doc = { types, packages, errors, fetchedAt: new Date() };
      await CatalogueSnapshot.updateOne({ key: 'main' }, { $set: doc }, { upsert: true });
      return doc;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  // Reads the saved catalogue. Only the very first load waits for ShopVerify; an old snapshot is
  // served straight away while a refresh runs in the background.
  async function getSnapshot(force) {
    if (force) return refreshCatalogue();
    const doc = await CatalogueSnapshot.findOne({ key: 'main' }).lean();
    if (!doc || !doc.fetchedAt) return refreshCatalogue();
    if (Date.now() - new Date(doc.fetchedAt).getTime() > SNAPSHOT_MAX_AGE_MS) refreshCatalogue().catch(() => {});
    return doc;
  }

  // Our settings merged with the supplier's list.
  async function mergedTypes(force) {
    const snap = await getSnapshot(force);
    const settings = await TypeSetting.find({}).lean();
    const byType = new Map(settings.map(s => [Number(s.typeId), s]));
    return (snap.types || []).map(t => ({ ...t, setting: byType.get(t.id) || {} }));
  }
  async function mergedPackages(typeId, force) {
    const snap = await getSnapshot(force);
    const pkgs = (snap.packages && snap.packages[String(typeId)]) || [];
    if (!pkgs.length && snap.errors && snap.errors[String(typeId)]) throw new Error(snap.errors[String(typeId)]);
    const [prices, cfg, ts] = await Promise.all([
      PackagePrice.find({ typeId }).lean(),
      getCfg(),
      TypeSetting.findOne({ typeId }).lean(),
    ]);
    const byPkg = new Map(prices.map(p => [Number(p.packageId), p]));
    const rate = Number(cfg.rateNgn) > 0 ? Number(cfg.rateNgn) : 1;
    const markup = ts && ts.markupNgn !== null && ts.markupNgn !== undefined ? Number(ts.markupNgn) : null;
    return pkgs.map(p => {
      const o = byPkg.get(p.id) || {};
      const manual = Math.max(0, Math.ceil(Number(o.sellPrice) || 0));
      // Automatic price: supplier cost converted to ₦, plus the category markup. Needs a cost above 0.
      const auto = markup !== null && p.supplierPrice > 0 ? Math.ceil(p.supplierPrice * rate + markup) : 0;
      return {
        ...p, name: o.customName || p.name,
        manualPrice: manual, autoPrice: auto,
        sellPrice: manual > 0 ? manual : auto,
        enabled: o.enabled !== false,
      };
    });
  }
  const typeEnabled = (t) => t.setting.enabled === true;   // new types start OFF until the admin turns them on

  async function quoteSupplier(typeId, params) {
    const payload = await supplier('get', '/proxies/' + typeId + '/quote', { params });
    return findNumber(payload, ['total', 'amount', 'price', 'total_price', 'total_cost']);
  }

  const friendly = (e) => {
    const c = String(e.code || '');
    if (c === 'insufficient_balance') return 'Proxies are temporarily unavailable. Nothing was charged.';
    if (c === 'price_changed') return 'The price just changed. Nothing was charged. Please try again.';
    if (c === 'refused') return String(e.providerMessage || 'This proxy could not be sold right now.').slice(0, 200) + ' Nothing was charged.';
    if (c === 'ip_not_allowed' || c === 'bad_key' || c === 'suspended' || c === 'not_connected') return 'Proxies are not available right now. Nothing was charged.';
    if (c === 'too_many_requests' || c === 'maintenance' || c === 'unavailable') return 'Proxies are busy right now. Nothing was charged. Please try again.';
    if (c === 'not_found') return 'That package is no longer available. Nothing was charged.';
    return 'The purchase could not be completed. Nothing was charged. Please try again.';
  };

  async function refund(order, amount, desc, note) {
    const c = await Order.findOneAndUpdate({ _id: order._id, refunded: false }, { $set: { refunded: true, status: 'failed', lastError: note, updatedAt: new Date() } }, { new: true });
    if (!c) return;
    await User.updateOne({ _id: order.userId }, { $inc: { balance: amount } });
    await Transaction.create({ userId: order.userId, type: 'refund', amount, description: desc, status: 'success' }).catch(() => {});
  }

  // Maps the customer's choices to the supplier's parameter names. Only safe short values pass through.
  const SAFE = /^[\w.:\-]{1,60}$/;
  function buyParams(b) {
    const out = {};
    const ipType = String(b.ipType || ''), countryId = String(b.countryId || ''), ip = String(b.ip || ''), ipCountry = String(b.ipCountry || '');
    if (ipType && SAFE.test(ipType)) out.ip_type = ipType;
    if (countryId && SAFE.test(countryId)) out.country_id = countryId;
    if (ip && SAFE.test(ip)) out.ip = ip;
    if (ipCountry && SAFE.test(ipCountry)) out.ip_country = ipCountry;
    return out;
  }
  function parseQty(v, max) {
    const q = Math.trunc(Number(v));
    return Number.isSafeInteger(q) && q >= 1 && q <= max ? q : 0;
  }
  const idParam = (v) => { const n = Math.trunc(Number(v)); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

  const view = (o) => ({
    orderId: o.ref, title: o.title, quantity: o.quantity, price: o.price, status: o.status,
    items: o.status === 'delivered' ? (o.items || []) : [], providerOrderId: o.providerOrderId || '', createdAt: o.createdAt,
  });

  // Keep the saved catalogue fresh: once shortly after start-up, then every few minutes.
  setTimeout(() => refreshCatalogue().catch(() => {}), 3000);
  setInterval(() => refreshCatalogue().catch(() => {}), SNAPSHOT_MAX_AGE_MS).unref?.();

  // ── Customer routes ────────────────────────────────────
  app.get('/api/proxies/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { const c = await getCfg(); res.json({ enabled: c.enabled, connected: !!apiKey(), maintenanceMessage: c.maintenanceMessage, maxQuantity: c.maxQuantity }); }
    catch (e) { res.status(500).json({ error: 'Could not load status.' }); }
  });

  app.get('/api/proxies/types', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const out = [];
      const rows = await Promise.all((await mergedTypes(false)).filter(typeEnabled).map(async t => {
        let pk = [];
        try { pk = (await mergedPackages(t.id, false)).filter(p => p.enabled && p.sellPrice > 0); } catch (_) { return null; }
        if (!pk.length) return null;
        return { id: t.id, logo: t.setting.logo || '', name: t.setting.customName || t.name || ('Type ' + t.id), fromPrice: Math.min(...pk.map(p => p.sellPrice)), packages: pk.length };
      }));
      res.json(rows.filter(Boolean));
    } catch (e) { res.status(e.status === 503 ? 503 : 502).json({ error: 'Could not load proxies right now. Please try again.' }); }
  });

  app.get('/api/proxies/types/:typeId/packages', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const typeId = idParam(req.params.typeId);
      const t = (await mergedTypes(false)).find(x => x.id === typeId);
      if (!t || !typeEnabled(t)) return res.status(404).json({ error: 'That proxy type is not available.' });
      const list = (await mergedPackages(typeId, false)).filter(p => p.enabled && p.sellPrice > 0)
        .map(p => ({ id: p.id, name: p.name, price: p.sellPrice, ipTypes: p.ipTypes }));
      res.json(list);
    } catch (e) { res.status(e.status === 503 ? 503 : 502).json({ error: 'Could not load packages right now. Please try again.' }); }
  });

  app.get('/api/proxies/types/:typeId/countries', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const typeId = idParam(req.params.typeId), pkg = idParam(req.query.package);
      if (!typeId || !pkg) return res.status(400).json({ error: 'Pick a package first.' });
      const k = cacheKey('c', typeId, pkg), hit = cacheMap.get(k);
      if (hit && fresh(hit.at)) return res.json(hit.items);
      const payload = await supplier('get', '/proxies/' + typeId + '/countries', { params: { package: pkg } });
      const items = findArray(payload, ['countries', 'items']).map(c => ({
        id: str(c.id ?? c.country_id ?? c.code, 20), code: str(c.code ?? c.iso ?? c.country_code ?? '', 10), name: str(c.name ?? c.country ?? c.id ?? '', 80),
      })).filter(c => c.id);
      cacheMap.set(k, { at: Date.now(), items });
      res.json(items);
    } catch (e) { res.status(502).json({ error: 'Could not load countries right now. Please try again.' }); }
  });

  app.get('/api/proxies/types/:typeId/ips', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const typeId = idParam(req.params.typeId);
      const country = String(req.query.country || '').slice(0, 20);
      if (!typeId) return res.status(400).json({ error: 'Bad proxy type.' });
      const params = { page: 1 };
      if (country && SAFE.test(country)) params.country = country;
      const k = cacheKey('i', typeId, country), hit = cacheMap.get(k);
      if (hit && fresh(hit.at)) return res.json(hit.items);
      const payload = await supplier('get', '/proxies/' + typeId + '/ips', { params });
      const items = findArray(payload, ['ips', 'items', 'addresses']).slice(0, 200).map(i => {
        const ip = str(typeof i === 'object' ? (i.ip ?? i.address ?? '') : i, 60);
        return { ip, label: str(typeof i === 'object' ? (i.label ?? i.ip ?? i.address ?? ip) : ip, 80) };
      }).filter(i => SAFE.test(i.ip));
      cacheMap.set(k, { at: Date.now(), items });
      res.json(items);
    } catch (e) { res.status(502).json({ error: 'Could not load addresses right now. Please try again.' }); }
  });

  // Checks price and stock with the supplier, and returns what the customer will pay (our price).
  app.get('/api/proxies/types/:typeId/quote', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const typeId = idParam(req.params.typeId), pkgId = idParam(req.query.package);
      const quantity = parseQty(req.query.quantity, c.maxQuantity || 10);
      if (!typeId || !pkgId || !quantity) return res.status(400).json({ error: 'Pick a package and a quantity first.' });
      const t = (await mergedTypes(false)).find(x => x.id === typeId);
      if (!t || !typeEnabled(t)) return res.status(404).json({ error: 'That proxy type is not available.' });
      const pkg = (await mergedPackages(typeId, false)).find(p => p.id === pkgId && p.enabled && p.sellPrice > 0);
      if (!pkg) return res.status(404).json({ error: 'That package is no longer available.' });
      const supplierTotal = await quoteSupplier(typeId, { package: pkgId, quantity, ...buyParams(req.query) });
      res.json({ ok: true, quantity, unitPrice: pkg.sellPrice, amountDue: pkg.sellPrice * quantity, inStock: Number.isFinite(supplierTotal) });
    } catch (e) {
      if (e.status === 503) return res.status(503).json({ error: e.message });
      res.status(e.code === 'refused' ? 409 : 502).json({ error: friendly(e) });
    }
  });

  app.get('/api/proxies/orders', auth, async (req, res) => {
    try {
      const q = { userId: req.user._id };
      if (req.query.ref) q.ref = String(req.query.ref).slice(0, 80);
      const rows = await Order.find(q).sort({ createdAt: -1 }).limit(req.query.ref ? 1 : 50).lean();
      res.json(rows.map(view));
    } catch (e) { res.status(500).json({ error: 'Could not load your orders.' }); }
  });

  app.post('/api/proxies/types/:typeId/buy', auth, async (req, res) => {
    const typeId = idParam(req.params.typeId);
    const b = req.body || {};
    const ref = String(b.clientRef || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || crypto.randomUUID();
    const pkgId = idParam(b.package);
    let order = null;
    try {
      const cfg = await getCfg();
      if (!cfg.enabled) return res.status(503).json({ error: cfg.maintenanceMessage, maintenance: true });
      if (!apiKey()) return res.status(503).json({ error: 'Proxies are not available right now. Nothing was charged.' });
      if (!typeId || !pkgId) return res.status(400).json({ error: 'Pick a package first.' });
      const quantity = parseQty(b.quantity, cfg.maxQuantity || 10);
      if (!quantity) return res.status(400).json({ error: 'Quantity must be between 1 and ' + (cfg.maxQuantity || 10) + '.' });

      // Same purchase reference twice (double tap, retry): return the same order, never charge again.
      const dup = await Order.findOne({ ref });
      if (dup) {
        if (String(dup.userId) !== String(req.user._id)) return res.status(409).json({ error: 'Invalid purchase reference.' });
        return res.json({ ok: true, repeated: true, ...view(dup) });
      }

      const t = (await mergedTypes(false)).find(x => x.id === typeId);
      if (!t || !typeEnabled(t)) return res.status(404).json({ error: 'That proxy type is not available.' });
      const pkg = (await mergedPackages(typeId, false)).find(p => p.id === pkgId && p.enabled && p.sellPrice > 0);
      if (!pkg) return res.status(404).json({ error: 'That package is no longer available.' });

      const price = pkg.sellPrice * quantity;
      const params = buyParams(b);
      order = await Order.create({ userId: req.user._id, ref, typeId, packageId: pkgId, title: (t.setting.customName || t.name) + ' — ' + pkg.name, quantity, price, status: 'pending' });

      const user = await User.findOneAndUpdate({ _id: req.user._id, balance: { $gte: price } }, { $inc: { balance: -price } }, { new: true });
      if (!user) {
        await Order.updateOne({ _id: order._id }, { $set: { status: 'failed', lastError: 'Insufficient wallet balance' } });
        return res.status(400).json({ error: 'Insufficient wallet balance. Please deposit funds.' });
      }
      await Order.updateOne({ _id: order._id }, { $set: { debited: true } });

      // Quote first, then buy with a ceiling so the supplier cannot raise the price on us.
      let supplierTotal = NaN;
      try { supplierTotal = await quoteSupplier(typeId, { package: pkgId, quantity, ...params }); }
      catch (e) {
        if (e.ambiguous) { await Order.updateOne({ _id: order._id }, { $set: { status: 'review', lastError: e.message, updatedAt: new Date() } }); return res.status(202).json({ ok: true, pending: true, orderId: ref, message: 'We are checking this purchase with the supplier. Your money is safe; check My Purchases in a few minutes.' }); }
        await refund(order, price, 'Proxy purchase refund', e.message);
        return res.status(e.code === 'refused' ? 409 : 400).json({ error: friendly(e) });
      }
      const buffer = 1 + Math.max(0, Number(cfg.priceBufferPct) || 0) / 100;
      const maxTotal = Number.isFinite(supplierTotal) ? Math.ceil(supplierTotal * buffer) : undefined;
      await Order.updateOne({ _id: order._id }, { $set: { supplierTotal: Number.isFinite(supplierTotal) ? supplierTotal : undefined } });

      let bought;
      try {
        bought = await supplier('post', '/proxies/' + typeId + '/orders', {
          data: { package: pkgId, quantity, ...params, reference: ref, ...(maxTotal !== undefined ? { max_total: maxTotal } : {}) },
          timeout: 60000,
        });
      } catch (e) {
        if (e.ambiguous) {
          await Order.updateOne({ _id: order._id }, { $set: { status: 'review', lastError: e.message, updatedAt: new Date() } });
          return res.status(202).json({ ok: true, pending: true, orderId: ref, message: 'We are checking this purchase with the supplier. Your money is safe; check My Purchases in a few minutes.' });
        }
        await refund(order, price, 'Proxy purchase refund', e.message);
        return res.status(e.code === 'refused' ? 409 : 400).json({ error: friendly(e) });
      }

      const items = findArray(bought, ['proxies', 'items', 'lines', 'delivered', 'delivered_items', 'credentials'])
        .map(i => typeof i === 'string' ? i : (i && (i.proxy ?? i.address ?? i.credentials ?? i.line ?? Object.values(i).join(':')))).map(s => str(s, 500).trim()).filter(Boolean);
      const providerOrderId = str(bought.order_id ?? bought.id ?? (bought.order && bought.order.id) ?? '', 60);
      if (!items.length) {
        // Charged but nothing to show: hold for the admin instead of guessing.
        await Order.updateOne({ _id: order._id }, { $set: { status: 'review', providerOrderId, lastError: 'Supplier answered without proxy lines', updatedAt: new Date() } });
        return res.status(202).json({ ok: true, pending: true, orderId: ref, message: 'Your order is being checked. Your money is safe; check My Purchases in a few minutes.' });
      }
      await Order.updateOne({ _id: order._id }, { $set: { status: 'delivered', items, providerOrderId, updatedAt: new Date() } });
      await User.updateOne({ _id: req.user._id }, { $push: { purchaseDetails: {
        logId: order._id, logTitle: '[Proxies] ' + order.title, logType: 'log',
        logDetails: items.join('\n'), providerOrderId, orderRef: ref, pricePaid: price, source: 'proxies', purchasedAt: new Date(),
      } } });

      res.json({ ok: true, title: order.title, quantity, amountPaid: price, items, providerOrderId, balance: user.balance, orderId: ref });
    } catch (e) {
      console.error('[proxies] buy failed:', e.message);
      if (order) await Order.updateOne({ _id: order._id, status: 'pending' }, { $set: { status: 'review', lastError: e.message } }).catch(() => {});
      res.status(e.status === 503 ? 503 : 500).json({ error: 'Could not complete this purchase. If money was taken, it will be checked and returned if needed.' });
    }
  });

  // ── Admin routes ───────────────────────────────────────
  app.get('/api/admin/proxies/config', anyAdminAuth, async (req, res) => {
    try {
      const c = await getCfg();
      res.json({ enabled: c.enabled, maintenanceMessage: c.maintenanceMessage, maxQuantity: c.maxQuantity, priceBufferPct: c.priceBufferPct, rateNgn: c.rateNgn,
        apiKeyConfigured: !!apiKey(), baseUrl: baseUrl(), defaultBaseUrl: DEFAULT_BASE });
    } catch (e) { res.status(500).json({ error: 'Could not load config.' }); }
  });

  app.put('/api/admin/proxies/config', anyAdminAuth, async (req, res) => {
    try {
      const b = req.body || {}; const set = { updatedAt: new Date() };
      if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
      if (typeof b.maintenanceMessage === 'string') set.maintenanceMessage = b.maintenanceMessage.slice(0, 300);
      if (b.maxQuantity !== undefined) { const n = Math.trunc(Number(b.maxQuantity)); if (!(n >= 1 && n <= 1000)) return res.status(400).json({ error: 'Max quantity must be between 1 and 1000.' }); set.maxQuantity = n; }
      if (b.priceBufferPct !== undefined) { const n = Number(b.priceBufferPct); if (!(n >= 0 && n <= 50)) return res.status(400).json({ error: 'Buffer must be between 0% and 50%.' }); set.priceBufferPct = n; }
      if (b.rateNgn !== undefined) { const n = Number(b.rateNgn); if (!(n > 0 && n <= 1000000)) return res.status(400).json({ error: 'Rate must be more than ₦0.' }); set.rateNgn = n; }
      if (typeof b.baseUrl === 'string') set.baseUrl = b.baseUrl.trim().slice(0, 300);
      if (typeof b.apiKey === 'string' && b.apiKey.trim()) set.apiKeyCipher = encryptSecret(b.apiKey.trim());
      await Config.updateOne({ key: 'main' }, { $set: set }, { upsert: true });
      await getCfg();
      cacheMap.clear(); refreshCatalogue().catch(() => {});
      res.json({ ok: true, apiKeyConfigured: !!apiKey(), baseUrl: baseUrl() });
    } catch (e) { res.status(500).json({ error: 'Could not save config.' }); }
  });

  // Calls the supplier's type list and returns a sample of the raw answer, so the admin can confirm the connection.
  app.post('/api/admin/proxies/test', anyAdminAuth, async (req, res) => {
    try {
      await getCfg();
      const types = await loadTypes();
      const raw = JSON.stringify(await supplier('get', '/proxies')).slice(0, 2000);
      res.json({ ok: true, types: types.length, sample: types.slice(0, 5), raw });
    } catch (e) { res.status(e.status || 502).json({ error: e.message || 'Could not reach ShopVerify.', code: e.code || '' }); }
  });

  // Full list for the admin: every supplier type and package, with our switches and prices.
  app.get('/api/admin/proxies/catalogue', anyAdminAuth, async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      const out = [];
      if (force) await refreshCatalogue();
      for (const t of await mergedTypes(false)) {
        let packages = [];
        let error = '';
        try {
          packages = (await mergedPackages(t.id, false)).map(p => ({
            id: p.id, name: p.name, supplierName: (p.raw && (p.raw.name || p.raw.title)) || p.name,
            supplierPrice: p.supplierPrice, manualPrice: p.manualPrice, autoPrice: p.autoPrice, sellPrice: p.sellPrice,
            enabled: p.enabled, customName: p.customName || '',
          }));
        } catch (e) { error = e.message; }
        out.push({
          id: t.id, name: t.name, customName: t.setting.customName || '', logo: t.setting.logo || '', enabled: typeEnabled(t),
          markupNgn: t.setting.markupNgn === undefined ? null : t.setting.markupNgn,
          live: packages.filter(p => p.enabled && p.sellPrice > 0).length, packages, error,
        });
      }
      res.json(out);
    } catch (e) { res.status(e.status || 502).json({ error: e.message || 'Could not load the catalogue.' }); }
  });

  // Category save. Saving a markup switches the category ON, so its packages go live at once.
  app.put('/api/admin/proxies/types/:typeId', anyAdminAuth, async (req, res) => {
    const typeId = idParam(req.params.typeId);
    if (!typeId) return res.status(400).json({ error: 'Bad type id.' });
    const b = req.body || {}; const set = { updatedAt: new Date() };
    if (typeof b.customName === 'string') set.customName = b.customName.trim().slice(0, 80);
    if (b.markupNgn !== undefined) {
      if (b.markupNgn === null || b.markupNgn === '') set.markupNgn = null;
      else {
        const n = Number(b.markupNgn);
        if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Markup must be ₦0 or more.' });
        set.markupNgn = Math.ceil(n);
      }
      set.enabled = true;
    }
    if (typeof b.logo === 'string') {
      if (b.logo === '') set.logo = '';
      else if (b.logo.length <= 120000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(b.logo)) set.logo = b.logo;
      else return res.status(400).json({ error: 'Logo must be a PNG, JPG or WebP image under about 100 KB.' });
    }
    if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
    await TypeSetting.updateOne({ typeId }, { $set: set }, { upsert: true });
    const live = (await mergedPackages(typeId, false)).filter(p => p.enabled && p.sellPrice > 0).length;
    res.json({ ok: true, live });
  });

  // Package save. Typing a price switches the package and its category ON, so it can be bought at once.
  app.put('/api/admin/proxies/packages/:typeId/:packageId', anyAdminAuth, async (req, res) => {
    const typeId = idParam(req.params.typeId), packageId = idParam(req.params.packageId);
    if (!typeId || !packageId) return res.status(400).json({ error: 'Bad package id.' });
    const b = req.body || {}; const set = { updatedAt: new Date() };
    if (b.sellPrice !== undefined) {
      const n = Number(b.sellPrice);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Price must be ₦0 or more. Leave it at 0 to use the category markup.' });
      set.sellPrice = Math.ceil(n);
      if (n > 0 && typeof b.enabled !== 'boolean') set.enabled = true;
    }
    if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
    if (typeof b.customName === 'string') set.customName = b.customName.trim().slice(0, 120);
    await PackagePrice.updateOne({ typeId, packageId }, { $set: set }, { upsert: true });
    if (set.sellPrice > 0 || set.enabled === true) {
      await TypeSetting.updateOne({ typeId }, { $set: { enabled: true, updatedAt: new Date() } }, { upsert: true });
    }
    const live = (await mergedPackages(typeId, false)).filter(p => p.enabled && p.sellPrice > 0).length;
    res.json({ ok: true, live });
  });

  app.get('/api/admin/proxies/orders', anyAdminAuth, async (req, res) => {
    try {
      const rows = await Order.find({}).sort({ createdAt: -1 }).limit(200).lean();
      const sales = rows.filter(o => o.status === 'delivered').reduce((s, o) => s + (o.price || 0), 0);
      const attention = rows.filter(o => o.status === 'review' || (o.status === 'pending' && o.debited && !o.refunded));
      res.json({
        totals: { count: rows.length, sales, delivered: rows.filter(o => o.status === 'delivered').length },
        attention: attention.map(o => ({ ...view(o), id: String(o._id), lastError: o.lastError })),
        orders: rows.map(o => ({ ...view(o), id: String(o._id), userId: String(o.userId), debited: o.debited, refunded: o.refunded, lastError: o.lastError })),
      });
    } catch (e) { res.status(500).json({ error: 'Could not load orders.' }); }
  });

  // Admin: the proxy lines for one order (to check a delivery or a held purchase).
  app.get('/api/admin/proxies/orders/:id', anyAdminAuth, async (req, res) => {
    try {
      const o = await Order.findById(req.params.id).lean();
      if (!o) return res.status(404).json({ error: 'Order not found.' });
      res.json({ id: String(o._id), status: o.status, items: o.items || [], providerOrderId: o.providerOrderId || '', lastError: o.lastError || '' });
    } catch (e) { res.status(500).json({ error: 'Could not load the order.' }); }
  });

  // Admin refund for an order held for review (only when it was not delivered and not already refunded).
  app.post('/api/admin/proxies/orders/:id/refund', anyAdminAuth, async (req, res) => {
    try {
      const o = await Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found.' });
      if (o.status === 'delivered') return res.status(400).json({ error: 'This order was delivered, so it cannot be refunded here.' });
      if (!o.debited) return res.status(400).json({ error: 'Nothing was charged for this order.' });
      await refund(o, o.price, 'Admin refund (Proxies)', 'Refunded by admin');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not refund.' }); }
  });

  if (typeof sendAdminEmail !== 'function') console.error('[proxies] sendAdminEmail missing; alerts disabled');
}

module.exports = { register };

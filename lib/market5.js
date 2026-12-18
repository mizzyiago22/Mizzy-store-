const FF = require('./feature-flags');            // this site's on/off switches (Admin > Features)
const { sealRef, openRef } = require('./opaque-ref'); // customers never see the supplier's real product ids
let PA; try { PA = require('./price-adjust'); } catch (e) { PA = { apply: (_k, v) => v }; }
let PR; try { PR = require('./price-rules'); } catch (e) { PR = { apply: (_m, _c, v) => v, onChange() {} }; }
// Small adapter so the code below reads the same on every site.
const availability = {
  isOff: (section, kind, name) => kind === 'cat' && FF.isHidden(section, name),
  hidesOos: (section) => FF.hidesOos(section),
  setOne: async (section, kind, name, hidden) => FF.setCategoryHidden(section, name, hidden),
};
const crypto = require('crypto');
const axios = require('axios');

// ── Marketplace 5 (Spencer Store API) ───────────────────────────────────────
// Resells products from the Spencer Store API. Base URL: https://spenceraccstore.com/api/v1
// A product is only shown to customers once the admin sets a selling price (or a default markup).
// Admin can switch Marketplace 5 on/off; when it is off, customers see a maintenance message.
//
// Key: paste it in Admin > Marketplace 5 (stored encrypted), or set SPENCER_API_KEY in the environment.
//
// One-time switch from ExpressLogs (runs on first start): the old ExpressLogs key is forgotten,
// old price overrides are removed, and the ExpressLogs product list disappears because it is no
// longer fetched. Customers' past ExpressLogs orders stay in their purchase history.
//
// Purchases: the wallet is charged first. If Spencer refuses the purchase, the customer is refunded.
// If the answer is unclear (timeout or server error) the order is held for review and nothing is
// refunded blindly, so the admin can check with the supplier.

function register(app, deps) {
  const { mongoose, User, Transaction, auth, anyAdminAuth, sendAdminEmail } = deps;
  const holds = require('./product-holds');   // new supplier products wait for the admin's price
  const S = mongoose.Schema;

  // ── Models ──────────────────────────────────────────────
  const Config = mongoose.models.Market5SpencerConfig || mongoose.model('Market5SpencerConfig', new S({
    key: { type: String, default: 'main', unique: true },
    enabled: { type: Boolean, default: true },
    maintenanceMessage: { type: String, default: 'Marketplace 5 is under maintenance. Please check back soon.' },
    defaultMarkupNgn: { type: Number, default: 0 },
    lowBalanceNgn: { type: Number, default: 5000 },
    alertEmail: { type: String, default: '' },
    apiKeyCipher: { type: String, default: '' },
    baseUrl: { type: String, default: '' },
    migratedFromExpressLogs: { type: Boolean, default: false },
    updatedAt: { type: Date, default: Date.now },
  }));
  const Price = mongoose.models.Market5SpencerPrice || mongoose.model('Market5SpencerPrice', new S({
    productId: { type: Number, unique: true, required: true },
    sellPrice: { type: Number, default: 0 },
    enabled: { type: Boolean, default: true },
    customTitle: { type: String, default: '' },
    customCategory: { type: String, default: '' },
    description: { type: String, default: '' },
    picture: { type: String, default: '' },
    updatedAt: { type: Date, default: Date.now },
  }));
  const Order = mongoose.models.Market5SpencerOrder || mongoose.model('Market5SpencerOrder', new S({
    userId: { type: S.Types.ObjectId, ref: 'User', required: true, index: true },
    ref: { type: String, unique: true, required: true },
    productId: Number,
    title: String,
    category: String,
    cost: Number,
    price: Number,
    debited: { type: Boolean, default: false },
    refunded: { type: Boolean, default: false },
    status: { type: String, default: 'pending', index: true },   // pending | delivered | failed | review
    keys: [String],
    providerOrderId: { type: String, default: '' },
    lastError: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  }));
  // Old ExpressLogs collections, used only to wipe the old key and old price overrides once.
  const OldConfig = mongoose.models.Market5Config || mongoose.model('Market5Config', new S({}, { strict: false }));
  const OldPrice = mongoose.models.Market5Price || mongoose.model('Market5Price', new S({}, { strict: false }));

  // ── Key handling (AES-256-GCM, same idea as the other supplier keys) ─────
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
  const apiKey = () => String(storedKey || process.env.SPENCER_API_KEY || '').trim();
  const baseUrl = () => String(storedBase || process.env.SPENCER_BASE_URL || 'https://spenceraccstore.com/api/v1').replace(/\/+$/, '');

  async function getCfg() {
    let c = await Config.findOne({ key: 'main' });
    if (!c) c = await Config.create({ key: 'main' });
    storedKey = decryptSecret(c.apiKeyCipher);
    storedBase = c.baseUrl || '';
    return c;
  }

  // One-time switch away from ExpressLogs.
  async function migrateFromExpressLogs() {
    try {
      const c = await getCfg();
      if (c.migratedFromExpressLogs) return;
      await OldConfig.updateMany({}, { $unset: { apiKeyCipher: '', expresslogsKey: '', apiKey: '' } });
      await OldPrice.deleteMany({});
      c.migratedFromExpressLogs = true;
      c.updatedAt = new Date();
      await c.save();
      console.log('[market5] switched from ExpressLogs to Spencer Store: old key and price overrides removed');
    } catch (e) { console.error('[market5] migration failed:', e.message); }
  }
  migrateFromExpressLogs();

  // ── Supplier calls ─────────────────────────────────────
  async function supplier(method, path, { params, data, timeout } = {}) {
    const key = apiKey();
    if (!key) { const e = new Error('Marketplace 5 is not connected yet.'); e.status = 503; throw e; }
    let r;
    try {
      r = await axios({
        method, url: baseUrl() + path, params, data, timeout: timeout || 20000, validateStatus: () => true,
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Content-Type': 'application/json' },
      });
    } catch (err) {
      const e = new Error('Supplier did not answer.'); e.status = 502; e.ambiguous = true; throw e;
    }
    const body = r.data || {};
    if (r.status >= 400 || body.status !== 'success') {
      const msg = String(body.message || body.error || ('Supplier error ' + r.status));
      const e = new Error(msg); e.providerMessage = msg;
      e.status = r.status >= 500 ? 502 : (r.status >= 400 ? r.status : 400);
      e.ambiguous = r.status >= 500 || !r.status;
      throw e;
    }
    return body;
  }

  let cache = { at: 0, items: [] };
  async function loadCatalogue(force) {
    if (!force && cache.items.length && Date.now() - cache.at < 5 * 60 * 1000) return cache;
    const cats = (await supplier('get', '/categories')).data || [];
    const items = [];
    for (const c of cats) {
      const body = await supplier('get', '/products', { params: { category_id: c.category_id } });
      for (const p of body.products || []) items.push({ ...p, category: String(c.category_name || c.slug || 'Other') });
    }
    cache = { at: Date.now(), items };
    return cache;
  }

  // Each product: id, name, price (cost), stock, category, plus the admin's price and text overrides.
  async function mergedProducts(force) {
    const { items } = await loadCatalogue(force);
    const cfg = await getCfg();
    const prices = await Price.find({}).lean();
    const byId = new Map(prices.map(p => [Number(p.productId), p]));
    const heldIds = await holds.heldSet('m5', items.map(p => Number(p.product_id)), new Set(prices.filter(x => Number(x.sellPrice) > 0).map(x => Number(x.productId))));
    const markup = Number(cfg.defaultMarkupNgn) || 0;
    const seen = new Set();
    return items.filter(p => { const id = Number(p.product_id); if (seen.has(id)) return false; seen.add(id); return true; })
      .map(p => {
        const id = Number(p.product_id);
        const o = byId.get(id) || {};
        const cost = Number(p.price) || 0;
        const category = o.customCategory || p.category;
        // A product with its own typed price is final: neither the category rule nor the provider adjustment is added on top.
        const normal = Number(o.sellPrice) > 0 ? Math.max(1, Math.ceil(Number(o.sellPrice))) : PR.apply('m5', category, PA.apply('m5', cost > 0 && markup > 0 ? cost + markup : 0, { floor: cost }), { floor: cost });
        const isHeld = heldIds.has(id);   // new product, waiting for the admin
        const sell = isHeld ? 0 : normal;
        const stock = Math.max(0, Number(p.stock_count) || 0);
        return {
          id, name: p.name || 'Account', customTitle: o.customTitle || '', description: o.description || '', picture: o.picture || '',
          category, cost, sellPrice: Math.ceil(sell), normalPrice: Math.ceil(normal), priced: sell > 0, held: isHeld, enabled: o.enabled !== false,
          inStock: !!p.in_stock && stock > 0, stock,
        };
      });
  }

  const friendly = (e) => {
    const m = String(e.providerMessage || e.message || '');
    if (/stock|sold out|not available|unavailable/i.test(m)) return 'This product just sold out. Nothing was charged.';
    if (/balance/i.test(m)) return 'This product is temporarily unavailable. Nothing was charged.';
    return 'The purchase could not be completed. Nothing was charged. Please try again.';
  };

  async function refund(order, amount, desc, note) {
    const c = await Order.findOneAndUpdate({ _id: order._id, refunded: false }, { $set: { refunded: true, status: 'failed', lastError: note, updatedAt: new Date() } }, { new: true });
    if (!c) return;
    await User.updateOne({ _id: order.userId }, { $inc: { balance: amount } });
    await Transaction.create({ userId: order.userId, type: 'refund', amount, description: desc, status: 'success' }).catch(() => {});
  }

  const view = (o) => ({
    orderId: o.ref, title: o.title, category: o.category, price: o.price, status: o.status,
    keys: o.status === 'delivered' ? (o.keys || []) : [], providerOrderId: o.providerOrderId || '', createdAt: o.createdAt,
  });

  // ── Customer routes ────────────────────────────────────
  app.get('/api/market5/status', async (req, res) => {
    try { const c = await getCfg(); res.json({ enabled: c.enabled, connected: !!apiKey(), maintenanceMessage: c.maintenanceMessage }); }
    catch (e) { res.status(500).json({ error: 'Could not load status.' }); }
  });

  FF.registerCategorySource('market5', async () => (await mergedProducts(false)).filter(p => p.priced && p.enabled).map(p => p.category));

  app.get('/api/market5/products', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const list = (await mergedProducts(false))
        .filter(p => p.priced && p.enabled && !availability.isOff('market5', 'cat', p.category) && !(availability.hidesOos('market5') && !p.inStock))
        .sort((x, y) => String(x.category).localeCompare(String(y.category)) || (Number(y.inStock) - Number(x.inStock)) || (x.sellPrice - y.sellPrice))
        .map((p, index) => ({ id: index, productKey: sealRef('market5:product', { id: Number(p.id) }, process.env.JWT_SECRET), title: p.customTitle || p.name, description: p.description, picture: p.picture, category: p.category, price: p.sellPrice, stock: p.stock, inStock: p.inStock }));
      // Admin > Product logos: generated placeholder pictures count as "no logo" so every matching rule applies
      let shown = list.map(i => ({ ...i, _fb: i.picture, picture: /^data:/.test(String(i.picture || '')) ? '' : i.picture }));
      if (app.locals.applyLogoRules) shown = await app.locals.applyLogoRules(shown, 'title', 'm5');
      res.json(shown.map(({ _fb, ...i }) => ({ ...i, picture: i.picture || _fb })));
    } catch (e) { res.status(e.status === 503 ? 503 : 502).json({ error: 'Could not load Marketplace 5 right now. Please try again.' }); }
  });

  app.get('/api/market5/categories', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      const map = new Map();
      (await mergedProducts(false)).filter(p => p.priced && p.enabled && !(availability.hidesOos('market5') && !p.inStock)).forEach(p => {
        const e = map.get(p.category) || { name: p.category, count: 0, stock: 0 };
        e.count++; if (p.inStock) e.stock += Number(p.stock) || 0; map.set(p.category, e);
      });
      res.json([...map.values()].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) { res.status(502).json({ error: 'Could not load categories.' }); }
  });

  app.get('/api/market5/orders', auth, async (req, res) => {
    try {
      const q = { userId: req.user._id };
      if (req.query.ref) q.ref = String(req.query.ref).slice(0, 80);
      const rows = await Order.find(q).sort({ createdAt: -1 }).limit(req.query.ref ? 1 : 50).lean();
      res.json(rows.map(view));
    } catch (e) { res.status(500).json({ error: 'Could not load your orders.' }); }
  });

  app.post('/api/market5/buy', auth, async (req, res) => {
    let productId = 0;
    try { productId = Number(openRef('market5:product', String(req.body?.productId || ''), process.env.JWT_SECRET).id); } catch (_) {}
    const ref = String(req.body?.clientRef || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || crypto.randomUUID();
    if (!Number.isSafeInteger(productId) || productId <= 0) return res.status(400).json({ error: 'Pick a product first.' });
    let order = null;
    try {
      const cfg = await getCfg();
      if (!cfg.enabled) return res.status(503).json({ error: cfg.maintenanceMessage, maintenance: true });
      if (!apiKey()) return res.status(503).json({ error: 'Marketplace 5 is not available right now. Nothing was charged.' });

      // Same purchase reference twice (double tap, retry): return the same order, never charge again.
      const dup = await Order.findOne({ ref });
      if (dup) {
        if (String(dup.userId) !== String(req.user._id)) return res.status(409).json({ error: 'Invalid purchase reference.' });
        return res.json({ ok: true, repeated: true, ...view(dup) });
      }

      const product = (await mergedProducts(false)).find(p => p.id === productId);
      if (!product || !product.priced || !product.enabled || !product.inStock) return res.status(404).json({ error: 'That product is no longer available.' });
      if (availability.isOff('market5', 'cat', product.category)) return res.status(403).json({ error: 'This category is currently unavailable. Nothing was charged.' });

      const price = product.sellPrice;
      order = await Order.create({ userId: req.user._id, ref, productId, title: product.customTitle || product.name, category: product.category, cost: product.cost, price, status: 'pending' });

      const user = await User.findOneAndUpdate({ _id: req.user._id, balance: { $gte: price } }, { $inc: { balance: -price } }, { new: true });
      if (!user) {
        await Order.updateOne({ _id: order._id }, { $set: { status: 'failed', lastError: 'Insufficient wallet balance' } });
        return res.status(400).json({ error: 'Insufficient wallet balance. Please deposit funds.' });
      }
      await Order.updateOne({ _id: order._id }, { $set: { debited: true } });

      let bought;
      try {
        bought = await supplier('post', '/purchase', { data: { product_id: productId, quantity: 1 }, timeout: 45000 });
      } catch (e) {
        if (e.ambiguous) {
          await Order.updateOne({ _id: order._id }, { $set: { status: 'review', lastError: e.message, updatedAt: new Date() } });
          return res.status(202).json({ ok: true, pending: true, orderId: ref, message: 'We are checking this purchase with the supplier. Your money is safe; check My Purchases in a few minutes.' });
        }
        await refund(order, price, 'Purchase refund', e.message);
        return res.status(e.status === 409 ? 409 : 400).json({ error: friendly(e) });
      }

      const od = bought.order_details || {};
      const keys = (Array.isArray(bought.delivered_items) ? bought.delivered_items : [])
        .map(i => String((i && i.credentials) || '').trim()).filter(Boolean);
      const providerOrderId = String(od.order_id || '');
      await Order.updateOne({ _id: order._id }, { $set: { status: 'delivered', keys, providerOrderId, updatedAt: new Date() } });
      await User.updateOne({ _id: req.user._id }, { $push: { purchaseDetails: {
        logId: order._id, logTitle: '[Marketplace 5] ' + (product.customTitle || product.name), logType: 'log',
        logDetails: keys.join('\n'), providerOrderId, orderRef: ref, pricePaid: price, source: 'market5', purchasedAt: new Date(),
      } } });

      res.json({ ok: true, title: product.customTitle || product.name, quantity: 1, amountPaid: price, keys, providerOrderId, balance: user.balance, orderId: ref });
    } catch (e) {
      console.error('[market5] buy failed:', e.message);
      if (order) await Order.updateOne({ _id: order._id, status: 'pending' }, { $set: { status: 'review', lastError: e.message } }).catch(() => {});
      res.status(e.status === 503 ? 503 : 500).json({ error: 'Could not complete this purchase. If money was taken, it will be checked and returned if needed.' });
    }
  });

  // ── Admin routes ───────────────────────────────────────
  app.get('/api/admin/market5/config', anyAdminAuth, async (req, res) => {
    try {
      const c = await getCfg();
      res.json({ enabled: c.enabled, maintenanceMessage: c.maintenanceMessage, defaultMarkupNgn: c.defaultMarkupNgn, lowBalanceNgn: c.lowBalanceNgn, alertEmail: c.alertEmail,
        apiConnected: !!apiKey(), apiKeyConfigured: !!apiKey(), baseUrl: baseUrl(), migratedFromExpressLogs: c.migratedFromExpressLogs });
    } catch (e) { res.status(500).json({ error: 'Could not load config.' }); }
  });

  app.put('/api/admin/market5/config', anyAdminAuth, async (req, res) => {
    try {
      const b = req.body || {}; const set = { updatedAt: new Date() };
      if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
      else if (typeof b.market5Enabled === 'boolean') set.enabled = b.market5Enabled;
      if (typeof b.maintenanceMessage === 'string') set.maintenanceMessage = b.maintenanceMessage.slice(0, 300);
      if (b.defaultMarkupNgn !== undefined) { const n = Number(b.defaultMarkupNgn); if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Markup must be ₦0 or more.' }); set.defaultMarkupNgn = n; }
      if (b.lowBalanceNgn !== undefined) { const n = Number(b.lowBalanceNgn); if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Low balance must be ₦0 or more.' }); set.lowBalanceNgn = n; }
      if (typeof b.alertEmail === 'string') set.alertEmail = b.alertEmail.trim().slice(0, 200);
      if (typeof b.baseUrl === 'string') set.baseUrl = b.baseUrl.trim().slice(0, 300);
      if (typeof b.apiKey === 'string' && b.apiKey.trim()) set.apiKeyCipher = encryptSecret(b.apiKey.trim());
      await Config.updateOne({ key: 'main' }, { $set: set }, { upsert: true });
      await getCfg();
      cache = { at: 0, items: [] };
      res.json({ ok: true, apiKeyConfigured: !!apiKey(), baseUrl: baseUrl() });
    } catch (e) { res.status(500).json({ error: 'Could not save config.' }); }
  });

  app.get('/api/admin/market5/categories', anyAdminAuth, async (req, res) => {
    try {
      const map = new Map();
      (await mergedProducts(req.query.refresh === '1')).forEach(p => {
        const e = map.get(p.category) || { name: p.category, products: 0, live: 0, hidden: availability.isOff('market5', 'cat', p.category) };
        e.products++; if (p.priced && p.enabled && !e.hidden) e.live++; map.set(p.category, e);
      });
      res.json([...map.values()].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) { res.status(e.status || 502).json({ error: e.message || 'Could not load categories.' }); }
  });

  app.put('/api/admin/market5/categories', anyAdminAuth, async (req, res) => {
    try {
      const name = String((req.body || {}).name || '').trim();
      if (!name) return res.status(400).json({ error: 'Category name is missing.' });
      const hidden = (req.body || {}).hidden === true;
      await availability.setOne('market5', 'cat', name, hidden, 'admin');
      res.json({ ok: true, name, hidden });
    } catch (e) { res.status(500).json({ error: 'Could not save. Please try again.' }); }
  });

  app.get('/api/admin/market5/products', anyAdminAuth, async (req, res) => {
    try { res.json(await mergedProducts(req.query.refresh === '1')); }
    catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  });

  app.put('/api/admin/market5/products/:id', anyAdminAuth, async (req, res) => {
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
    if (typeof b.category === 'string') set.customCategory = b.category.trim().slice(0, 60);
    if (typeof b.description === 'string') set.description = b.description.slice(0, 1000);
    if (typeof b.picture === 'string') set.picture = b.picture.trim().slice(0, 1000);
    await Price.updateOne({ productId }, { $set: set }, { upsert: true });
    if (set.sellPrice > 0) await holds.release('m5', [productId]);
    res.json({ ok: true });
  });

  app.get('/api/admin/market5/balance', anyAdminAuth, async (req, res) => {
    try {
      const body = await supplier('get', '/balance');
      const bal = Number((body.data || {}).balance) || 0;
      const c = await getCfg();
      res.json({ balance: bal, threshold: c.lowBalanceNgn, low: bal < c.lowBalanceNgn });
    } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  });

  app.get('/api/admin/market5/orders', anyAdminAuth, async (req, res) => {
    try {
      const rows = await Order.find({}).sort({ createdAt: -1 }).limit(200).lean();
      res.json(rows.map(o => ({ ...view(o), id: String(o._id), userId: String(o.userId), debited: o.debited, refunded: o.refunded, lastError: o.lastError })));
    } catch (e) { res.status(500).json({ error: 'Could not load orders.' }); }
  });

  // Admin refund for an order held for review (only when it was not delivered and not already refunded).
  app.post('/api/admin/market5/orders/:id/refund', anyAdminAuth, async (req, res) => {
    try {
      const o = await Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found.' });
      if (o.status === 'delivered') return res.status(400).json({ error: 'This order was delivered, so it cannot be refunded here.' });
      if (!o.debited) return res.status(400).json({ error: 'Nothing was charged for this order.' });
      await refund(o, o.price, 'Admin refund (Marketplace 5)', 'Refunded by admin');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not refund.' }); }
  });

  if (typeof sendAdminEmail !== 'function') console.error('[market5] sendAdminEmail missing; alerts disabled');
}

module.exports = { register };

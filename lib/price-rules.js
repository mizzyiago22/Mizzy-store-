// Category Price Rules — "add ₦500 to every product in this category of this marketplace".
//
//   m2 / m3 / m4 / m5  (supplier marketplaces)  LIVE rule: the rule is added on top of the price the site
//        already works out (supplier cost + markup, or your own typed price) in the SAME function that both
//        DISPLAYS and CHARGES the price. So provider 400 + rule 500 = customer sees AND pays 900, new products
//        in that category pick the rule up automatically, and "Restore default" removes it again.
//   m1  (your own listings)  has no supplier cost, you type the price yourself, and it is charged from many
//        places. So for m1 the add / subtract is written straight into the stored prices (bulk edit) - the
//        same as editing every product in the category by hand.
//
// apply() is synchronous (reads an in-memory copy refreshed from MongoDB every 15 s and right after every
// admin change) so it can sit inside the existing synchronous price code.

const MARKETS = {
  m1: 'Marketplace 1',
  m2: 'Marketplace 2',
  m3: 'Marketplace 3',
  m4: 'Marketplace 4',
  m5: 'Marketplace 5',
};
const LIVE_MARKETS = new Set(['m2', 'm3', 'm4', 'm5']);
const MAX_AMOUNT = 1000000;
const MIN_PCT = -90, MAX_PCT = 500;

const store = { map: {}, listeners: [], Model: null, LogModel: null, loadedAt: 0 };

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
const keyOf = (mk, cat) => mk + '|' + norm(cat);

function get(mk, category) {
  const a = store.map[keyOf(mk, category)];
  return { amountNgn: Number(a && a.amountNgn) || 0, percent: Number(a && a.percent) || 0 };
}

/**
 * Apply the category's rule to a customer price.
 *  opts.floor  supplier cost: a SUBTRACTION never takes the price below this.
 * A price that is not a positive number is returned untouched (a hidden / unpriced product stays hidden).
 */
function apply(mk, category, price, opts) {
  const base = Number(price);
  if (!Number.isFinite(base) || base <= 0) return price;
  const a = get(mk, category);
  if (!a.amountNgn && !a.percent) return price;
  let p = base * (1 + a.percent / 100) + a.amountNgn;
  if (!Number.isFinite(p)) return price;
  p = Math.round(p * 100) / 100;
  const o = opts || {};
  if (o.floor !== undefined && o.floor !== null && Number.isFinite(Number(o.floor))) p = Math.max(p, Math.min(Math.ceil(Number(o.floor)), base));
  return Math.max(1, Math.ceil(p));
}

function onChange(fn) { if (typeof fn === 'function') store.listeners.push(fn); }
function fire() { for (const fn of store.listeners) { try { fn(); } catch { /* never block a save */ } } }

async function reload() {
  if (!store.Model) return;
  const rows = await store.Model.find({}).lean();
  const next = {};
  for (const r of rows) {
    if (!LIVE_MARKETS.has(r.market)) continue;
    next[keyOf(r.market, r.category)] = { market: r.market, category: r.category, amountNgn: Number(r.amountNgn) || 0, percent: Number(r.percent) || 0, updatedAt: r.updatedAt };
  }
  const sig = (m) => JSON.stringify(Object.entries(m).map(([k, v]) => [k, v.amountNgn, v.percent]).sort());
  const changed = sig(next) !== sig(store.map);
  store.map = next;
  store.loadedAt = Date.now();
  if (changed) fire();
}

function list() {
  return Object.values(store.map)
    .filter(r => r.amountNgn || r.percent)
    .map(r => ({ market: r.market, marketName: MARKETS[r.market], category: r.category, amountNgn: r.amountNgn, percent: r.percent, updatedAt: r.updatedAt }))
    .sort((a, b) => a.market.localeCompare(b.market) || String(a.category).localeCompare(String(b.category)));
}

function register(app, deps) {
  const { mongoose, anyAdminAuth, Log } = deps;
  const S = mongoose.Schema;
  store.Model = mongoose.models.PriceRule || mongoose.model('PriceRule', new S({
    market: { type: String, index: true },
    category: { type: String },
    amountNgn: { type: Number, default: 0 },
    percent: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now },
  }));
  store.LogModel = mongoose.models.PriceRuleLog || mongoose.model('PriceRuleLog', new S({
    market: String, category: String, action: String, type: String, value: Number, note: String,
    before: { amountNgn: Number, percent: Number }, after: { amountNgn: Number, percent: Number },
    at: { type: Date, default: Date.now },
  }));

  reload().catch(() => {});
  setInterval(() => reload().catch(() => {}), 15000).unref?.();

  // Only the owner (passcode login) may change prices — not support sub-admins.
  const ownerOnly = (req, res, next) => (req.adminRole === 'super' ? next() : res.status(403).json({ error: 'Only the owner can change price rules.' }));

  app.get('/api/admin/price-rules', anyAdminAuth, ownerOnly, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      await reload();
      const log = await store.LogModel.find({}).sort({ at: -1 }).limit(30).lean();
      res.json({
        rules: list(),
        log: log.map(l => ({ market: l.market, marketName: MARKETS[l.market], category: l.category, action: l.action, type: l.type, value: l.value, note: l.note, after: l.after, at: l.at })),
        limits: { maxAmount: MAX_AMOUNT, minPercent: MIN_PCT, maxPercent: MAX_PCT },
      });
    } catch (e) { res.status(500).json({ error: 'Could not load price rules.' }); }
  });

  // body: { market: 'm2'|'m3'|'m4'|'m5', category: 'Facebook', action: 'add'|'subtract'|'set'|'reset', type: 'amount'|'percent', value }
  app.post('/api/admin/price-rules', anyAdminAuth, ownerOnly, async (req, res) => {
    try {
      const b = req.body || {};
      const market = String(b.market || '');
      if (!LIVE_MARKETS.has(market)) return res.status(400).json({ error: 'Pick Marketplace 2, 3, 4 or 5 (Marketplace 1 uses the bulk edit).' });
      const category = String(b.category || '').trim().slice(0, 80);
      if (!category) return res.status(400).json({ error: 'Pick a category.' });
      const action = String(b.action || '');
      if (!['add', 'subtract', 'set', 'reset'].includes(action)) return res.status(400).json({ error: 'Choose add, subtract, set or restore default.' });
      const type = b.type === 'percent' ? 'percent' : 'amount';
      let value = 0;
      if (action !== 'reset') {
        value = Number(b.value);
        if (!Number.isFinite(value)) return res.status(400).json({ error: 'Enter a number.' });
        if ((action === 'add' || action === 'subtract') && value <= 0) return res.status(400).json({ error: 'Enter an amount greater than 0 (use Subtract to lower prices).' });
        if (Math.abs(value) > (type === 'percent' ? MAX_PCT : MAX_AMOUNT)) return res.status(400).json({ error: 'That value is too large.' });
      }
      await reload();
      const before = get(market, category);
      const after = { ...before };
      const field = type === 'percent' ? 'percent' : 'amountNgn';
      if (action === 'reset') { after.amountNgn = 0; after.percent = 0; }
      else if (action === 'add') after[field] = before[field] + value;
      else if (action === 'subtract') after[field] = before[field] - value;
      else after[field] = value;
      after.amountNgn = Math.round(after.amountNgn * 100) / 100;
      after.percent = Math.round(after.percent * 100) / 100;
      if (Math.abs(after.amountNgn) > MAX_AMOUNT) return res.status(400).json({ error: 'The total would be too large.' });
      if (after.percent < MIN_PCT || after.percent > MAX_PCT) return res.status(400).json({ error: `Percent must stay between ${MIN_PCT}% and ${MAX_PCT}%.` });

      // Match the stored spelling of the category case-insensitively so one category never has two rules.
      const existing = (await store.Model.find({ market }).lean()).find(r => norm(r.category) === norm(category));
      if (existing) await store.Model.updateOne({ _id: existing._id }, { $set: { amountNgn: after.amountNgn, percent: after.percent, updatedAt: new Date() } });
      else await store.Model.create({ market, category, amountNgn: after.amountNgn, percent: after.percent, updatedAt: new Date() });
      await store.LogModel.create({ market, category, action, type, value, before, after }).catch(() => {});
      await reload();
      fire();   // every market drops its short-lived copy at once, so the new price shows on the very next page load
      res.json({ ok: true, market, category, rule: after });
    } catch (e) { console.error('[price-rules]', e.message); res.status(500).json({ error: 'Could not save the price rule.' }); }
  });

  // ── Marketplace 1 (own listings): list for search, single price save, bulk category add / subtract ──
  const money = (n) => Math.max(1, Math.round(Number(n) || 0));

  app.get('/api/admin/price-center/m1', anyAdminAuth, ownerOnly, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const rows = await Log.find({}).select('title category type listingType price available subAccounts._id subAccounts.label subAccounts.price subAccounts.sold').lean();
      res.json(rows.map(l => ({
        id: String(l._id), title: l.title, category: l.category || 'Other', type: l.type, folder: l.listingType === 'folder',
        price: l.price || 0, available: l.available !== false,
        subs: (l.subAccounts || []).map(s => ({ id: String(s._id), label: s.label, price: s.price || 0, sold: !!s.sold })),
      })));
    } catch (e) { res.status(500).json({ error: 'Could not load Marketplace 1 products.' }); }
  });

  // body: { price, subAccountId? }  — saved to the database at once; the customer pages read it live (no-store).
  app.put('/api/admin/price-center/m1/:id', anyAdminAuth, ownerOnly, async (req, res) => {
    try {
      const price = Number(req.body && req.body.price);
      if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Enter a price above ₦0.' });
      const log = await Log.findById(req.params.id);
      if (!log) return res.status(404).json({ error: 'Product not found.' });
      const subId = req.body && req.body.subAccountId;
      if (log.listingType === 'folder') {
        if (!subId) return res.status(400).json({ error: 'Pick which sub-account to price.' });
        const r = await Log.updateOne({ _id: log._id, 'subAccounts._id': subId }, { $set: { 'subAccounts.$.price': money(price) } });
        if (!r.matchedCount && !r.n) return res.status(404).json({ error: 'Sub-account not found.' });
      } else {
        await Log.updateOne({ _id: log._id }, { $set: { price: money(price) } });
      }
      await store.LogModel.create({ market: 'm1', category: log.category, action: 'set', type: 'amount', value: money(price), note: 'Single product: ' + log.title }).catch(() => {});
      res.json({ ok: true });
    } catch (e) { console.error('[price-center m1]', e.message); res.status(500).json({ error: 'Could not save the price.' }); }
  });

  // body: { category, action: 'add'|'subtract', type: 'amount'|'percent', value }  — edits every unsold product in the category.
  app.post('/api/admin/price-center/m1-bulk', anyAdminAuth, ownerOnly, async (req, res) => {
    try {
      const b = req.body || {};
      const category = String(b.category || '').trim();
      if (!category) return res.status(400).json({ error: 'Pick a category.' });
      const action = String(b.action || '');
      if (!['add', 'subtract'].includes(action)) return res.status(400).json({ error: 'Choose add or subtract.' });
      const type = b.type === 'percent' ? 'percent' : 'amount';
      const value = Number(b.value);
      if (!Number.isFinite(value) || value <= 0) return res.status(400).json({ error: 'Enter an amount greater than 0.' });
      if (value > (type === 'percent' ? (action === 'subtract' ? 90 : MAX_PCT) : MAX_AMOUNT)) return res.status(400).json({ error: 'That value is too large.' });
      const sign = action === 'add' ? 1 : -1;
      const move = (p) => money(type === 'percent' ? p * (1 + sign * value / 100) : p + sign * value);
      const logs = await Log.find({}).select('category listingType price subAccounts');
      let products = 0;
      for (const l of logs) {
        if (norm(l.category) !== norm(category)) continue;
        if (l.listingType === 'folder') {
          let touched = false;
          (l.subAccounts || []).forEach(s => { if (!s.sold && s.price > 0) { s.price = move(s.price); touched = true; } });
          if (touched) { l.markModified('subAccounts'); await l.save(); products++; }
        } else if (l.price > 0) {
          await Log.updateOne({ _id: l._id }, { $set: { price: move(l.price) } });
          products++;
        }
      }
      if (!products) return res.status(400).json({ error: 'No products to update in that category.' });
      await store.LogModel.create({ market: 'm1', category, action, type, value, note: products + ' product(s) changed' }).catch(() => {});
      res.json({ ok: true, updated: products });
    } catch (e) { console.error('[price-center m1-bulk]', e.message); res.status(500).json({ error: 'Could not update the category.' }); }
  });
}

module.exports = { register, apply, get, list, onChange, MARKETS, _store: store };

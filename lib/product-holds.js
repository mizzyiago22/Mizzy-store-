// New supplier products wait here until the admin prices them (or presses "Use normal price").
//
// RULES
//  1. The first time a marketplace is read after this feature is installed, EVERYTHING already listed is
//     recorded as approved. Nothing that is on sale today disappears.
//  2. After that, only a product the site has NEVER seen before is held (hidden from customers).
//  3. A product the admin has already priced is never held, and once a product has been seen it is never held
//     again - going out of stock, vanishing from the supplier list and coming back later keeps its price.
//  4. Saving a price above zero, using "Use normal price", or applying a bulk price releases it for good.
//
// Safety: the baseline is only recorded when the supplier list actually has products in it, so a failed or empty
// first read can never cause the whole shop to be treated as "new" later.
const mongoose = require('mongoose');

const Hold = mongoose.models.ProviderProductHold || mongoose.model('ProviderProductHold', (() => {
  const s = new mongoose.Schema({
    provider: { type: String, required: true },          // m2 | m3 | m4 | m5
    productId: { type: Number, required: true },         // -1 = baseline marker for the provider
    held: { type: Boolean, default: false },
    firstSeenAt: { type: Date, default: Date.now },
    releasedAt: { type: Date, default: null }
  });
  s.index({ provider: 1, productId: 1 }, { unique: true });
  return s;
})());

const TTL_MS = 15 * 1000;
const memo = {};

const toIds = (list) => [...new Set((list || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];

// ids: every product id the marketplace currently lists. Returns a Set of ids that are held.
// priced (optional): ids the admin ALREADY typed a selling price for. Those are never held.
async function heldSet(provider, ids, priced) {
  const wanted = toIds(ids);
  const pricedSet = priced instanceof Set ? priced : new Set((priced || []).map(Number));
  try {
    // An empty list says nothing about what is new - never record a baseline from it.
    if (!wanted.length) return new Set();
    // Reuse the last answer only while every listed product is one we already know
    // (and none of the held ones was priced meanwhile). A brand-new product is never served from the cache.
    const m = memo[provider];
    if (m && Date.now() - m.at < TTL_MS && wanted.every(id => m.known.has(id)) && ![...m.set].some(id => pricedSet.has(id))) return m.set;

    const baselineDone = !!(await Hold.exists({ provider, productId: -1 }));
    const known = new Set((await Hold.find({ provider, productId: { $gt: 0 } }).select('productId').lean()).map(r => Number(r.productId)));
    const fresh = wanted.filter(id => !known.has(id));
    if (fresh.length || !baselineDone) {
      const ops = fresh.map(id => ({ updateOne: {
        filter: { provider, productId: id },
        update: { $setOnInsert: { held: baselineDone && !pricedSet.has(id), firstSeenAt: new Date() } },
        upsert: true
      } }));
      if (!baselineDone) ops.push({ updateOne: { filter: { provider, productId: -1 }, update: { $setOnInsert: { held: false } }, upsert: true } });
      for (let i = 0; i < ops.length; i += 1000) await Hold.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
    }
    let after = await Hold.find({ provider, productId: { $gt: 0 } }).select('productId held').lean();
    // Heal: anything still marked held although the admin already priced it goes straight back on sale.
    const healed = after.filter(r => r.held && pricedSet.has(Number(r.productId))).map(r => Number(r.productId));
    if (healed.length) {
      await Hold.updateMany({ provider, productId: { $in: healed } }, { $set: { held: false, releasedAt: new Date() } });
      const hs = new Set(healed);
      after = after.map(r => hs.has(Number(r.productId)) ? { ...r, held: false } : r);
    }
    const held = new Set(after.filter(r => r.held).map(r => Number(r.productId)));
    memo[provider] = { at: Date.now(), set: held, known: new Set(after.map(r => Number(r.productId))) };
    return held;
  } catch (e) {
    // If the database hiccups, do NOT hide the shop: fall back to "nothing is held".
    console.error('[product-holds] heldSet failed:', e.message);
    delete memo[provider];
    return new Set();
  }
}

// The admin priced these (or chose the normal price): they go on sale and stay on sale.
async function release(provider, ids) {
  const list = toIds(ids);
  delete memo[provider];
  if (!list.length) return;
  const now = new Date();
  for (let i = 0; i < list.length; i += 1000) {
    await Hold.bulkWrite(list.slice(i, i + 1000).map(id => ({ updateOne: {
      filter: { provider, productId: id },
      update: { $set: { held: false, releasedAt: now }, $setOnInsert: { firstSeenAt: now } },
      upsert: true
    } })), { ordered: false });
  }
}

// Admin route: put products on sale at the NORMAL price (supplier cost + the marketplace markup + category rule).
const PROVIDERS = new Set(['m2', 'm3', 'm4', 'm5']);
function register(app, deps) {
  const { anyAdminAuth } = deps;
  // body: { items: [{ mk: 'm2', id: 123 }, ...] }
  app.post('/api/admin/holds/release', anyAdminAuth, async (req, res) => {
    try {
      const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
      if (!items.length) return res.status(400).json({ error: 'Pick at least one product.' });
      if (items.length > 20000) return res.status(400).json({ error: 'Too many products at once.' });
      const by = {};
      for (const it of items) {
        const mk = String(it && it.mk || ''); const id = Number(it && it.id);
        if (!PROVIDERS.has(mk) || !Number.isFinite(id) || id <= 0) continue;
        (by[mk] = by[mk] || []).push(id);
      }
      let released = 0;
      for (const mk of Object.keys(by)) { await release(mk, by[mk]); released += by[mk].length; }
      if (!released) return res.status(400).json({ error: 'Nothing to release.' });
      res.json({ ok: true, released });
    } catch (e) { console.error('[holds]', e.message); res.status(500).json({ error: 'Could not put the products on sale.' }); }
  });
}

module.exports = { heldSet, release, register };

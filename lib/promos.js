// Promo codes: admin creates a code with a discount amount, a user limit and a duration.
// Customers type the code in the "Order Summary" popup before confirming a purchase.
//
// How the discount is applied (no purchase route had to be rewritten):
//   1. The popup sends { promoCode } together with the normal buy request.
//   2. promoGate (below) runs first on the buy routes. It reserves one use of the code for this
//      customer (a customer can use a code once) and credits the discount to the wallet.
//   3. The normal buy route runs and charges the FULL price, so the customer pays price - discount.
//   4. When the route answers: on success the use is confirmed (and if the discount was bigger than
//      the price, the extra is taken back so the item is at most free); on ANY failure the credit is
//      taken back and the use is released. The store never gives away a discount on a failed order.
//
// Mounted from server.js with: require('./lib/promos').register(app, { mongoose, User, Transaction, auth, anyAdminAuth });

const BUY_ROUTES = [
  '/api/logs/buy/:id',
  '/api/market2/buy',
  '/api/market3/buy',
  '/api/market4/buy',
  '/api/market5/buy',
  '/api/working-pics/:id/buy'
];

function register(app, { mongoose, User, Transaction, auth, anyAdminAuth }) {
  const { Schema } = mongoose;

  const PromoCode = mongoose.models.PromoCode || mongoose.model('PromoCode', new Schema({
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    amount: { type: Number, required: true, min: 1 },          // naira taken off the order
    maxUses: { type: Number, default: 0, min: 0 },             // number of customers who can use it (0 = unlimited)
    used: { type: Number, default: 0, min: 0 },
    startsAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null },                  // null = never expires
    active: { type: Boolean, default: true },
    note: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now }
  }));

  const PromoRedemption = mongoose.models.PromoRedemption || mongoose.model('PromoRedemption', (function () {
    const s = new Schema({
      promoId: { type: Schema.Types.ObjectId, ref: 'PromoCode', index: true },
      userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
      code: String,
      amount: { type: Number, default: 0 },                    // discount actually applied
      status: { type: String, enum: ['reserved', 'applied'], default: 'reserved' },
      createdAt: { type: Date, default: Date.now }
    });
    s.index({ promoId: 1, userId: 1 }, { unique: true });      // one use per customer per code
    return s;
  })());

  const cleanCode = c => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);

  // Why a code can't be used right now, or null if it can.
  function problem(p, alreadyUsed) {
    const now = Date.now();
    if (!p || !p.active) return 'This promo code is not valid.';
    if (p.startsAt && new Date(p.startsAt).getTime() > now) return 'This promo code is not active yet.';
    if (p.expiresAt && new Date(p.expiresAt).getTime() <= now) return 'This promo code has expired.';
    if (p.maxUses > 0 && p.used >= p.maxUses) return 'This promo code has reached its user limit.';
    if (alreadyUsed) return 'You have already used this promo code.';
    return null;
  }

  // ── Customer: check a code (does not use it) ─────────────────────────────────────────────
  app.post('/api/promo/check', auth, async (req, res) => {
    try {
      const code = cleanCode(req.body && req.body.code);
      if (!code) return res.status(400).json({ error: 'Enter a promo code.' });
      const p = await PromoCode.findOne({ code }).lean();
      const mine = p ? await PromoRedemption.exists({ promoId: p._id, userId: req.user._id }) : null;
      const bad = problem(p, !!mine);
      if (bad) return res.status(400).json({ error: bad });
      res.json({ ok: true, code: p.code, amount: p.amount, expiresAt: p.expiresAt });
    } catch (e) { res.status(500).json({ error: 'Could not check this code. Try again.' }); }
  });

  // ── Purchase hook ────────────────────────────────────────────────────────────────────────
  const inflight = new Set();

  async function releaseUse(promoId, userId) {
    await PromoRedemption.deleteOne({ promoId, userId }).catch(() => {});
    await PromoCode.updateOne({ _id: promoId, used: { $gt: 0 } }, { $inc: { used: -1 } }).catch(() => {});
  }

  async function promoFlow(req, res, next) {
    const userId = req.user._id;
    const key = String(userId);
    const code = cleanCode(req.body && req.body.promoCode);
    if (!code) return next();
    if (inflight.has(key)) return res.status(429).json({ error: 'Another purchase is still being processed. Please wait a moment.' });

    const p = await PromoCode.findOne({ code });
    const mine = p ? await PromoRedemption.exists({ promoId: p._id, userId }) : null;
    const bad = problem(p, !!mine);
    if (bad) return res.status(400).json({ error: bad + ' Nothing was charged.' });

    // Reserve one use (atomic, so the user limit can never be passed) and record this customer.
    const now = new Date();
    const reserved = await PromoCode.findOneAndUpdate(
      { _id: p._id, active: true, $and: [
        { $or: [{ maxUses: 0 }, { $expr: { $lt: ['$used', '$maxUses'] } }] },
        { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }
      ] },
      { $inc: { used: 1 } }, { new: true });
    if (!reserved) return res.status(400).json({ error: 'This promo code has reached its user limit. Nothing was charged.' });
    try { await PromoRedemption.create({ promoId: p._id, userId, code: p.code, amount: p.amount, status: 'reserved' }); }
    catch (e) {
      await PromoCode.updateOne({ _id: p._id, used: { $gt: 0 } }, { $inc: { used: -1 } }).catch(() => {});
      return res.status(400).json({ error: 'You have already used this promo code. Nothing was charged.' });
    }

    const D = p.amount;
    // Credit the discount; the doc returned is the one from BEFORE the credit.
    const before = await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: D } }, { new: false }).select('balance').lean();
    if (!before) { await releaseUse(p._id, userId); return res.status(500).json({ error: 'Could not apply the promo code.' }); }
    const B0 = Number(before.balance) || 0;
    inflight.add(key);

    let settled = false, finalizing = false;
    const undo = async (why) => {
      if (settled) return; settled = true;
      inflight.delete(key);
      await User.updateOne({ _id: userId }, { $inc: { balance: -D } }).catch(e => console.error('[promo] could not take credit back:', e.message));
      await releaseUse(p._id, userId);
      if (why) console.log('[promo] released ' + p.code + ' for ' + key + ': ' + why);
    };

    const origJson = res.json.bind(res);
    res.json = function (body) {
      if (settled) return origJson(body);
      const okStatus = res.statusCode === 200;
      const good = okStatus && body && !body.error && body.pending !== true && body.ok !== false;
      if (!good) {
        undo('purchase did not complete (' + res.statusCode + ')').then(() => origJson(body), () => origJson(body));
        return res;
      }
      finalizing = true;
      (async () => {
        const fresh = await User.findById(userId).select('balance').lean();
        const F = Number(fresh && fresh.balance) || 0;
        const paid = B0 + D - F;                    // what this purchase actually took from the wallet
        if (!(paid > 0)) { await undo('nothing was charged'); return origJson(body); }
        const applied = Math.min(D, paid);          // the discount can never exceed the price
        let finalBal = F;
        if (applied < D) {
          const upd = await User.findOneAndUpdate({ _id: userId }, { $inc: { balance: -(D - applied) } }, { new: true }).select('balance').lean();
          finalBal = Number(upd && upd.balance) || F - (D - applied);
        }
        settled = true; inflight.delete(key);
        await PromoRedemption.updateOne({ promoId: p._id, userId }, { $set: { amount: applied, status: 'applied' } }).catch(() => {});
        body.promoDiscount = applied;
        if (body.newBalance !== undefined) body.newBalance = finalBal;
        if (body.balance !== undefined) body.balance = finalBal;
        origJson(body);
      })().catch(async (e) => { console.error('[promo] settle error:', e.message); await undo('settle error'); origJson(body); });
      return res;
    };
    // Anything that ends the request without a normal JSON answer (crash, dropped connection).
    res.on('close', () => { if (!settled && !finalizing) undo('connection closed before the order finished').catch(() => {}); });
    next();
  }

  function promoGate(req, res, next) {
    if (!req.body || !req.body.promoCode) return next();
    auth(req, res, function () {
      promoFlow(req, res, next).catch(e => {
        console.error('[promo] gate error:', e.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not apply the promo code. Nothing was charged.' });
      });
    });
  }
  BUY_ROUTES.forEach(r => app.post(r, promoGate));

  // ── Admin ────────────────────────────────────────────────────────────────────────────────
  const view = p => {
    const now = Date.now();
    let status = 'active';
    if (!p.active) status = 'off';
    else if (p.expiresAt && new Date(p.expiresAt).getTime() <= now) status = 'expired';
    else if (p.startsAt && new Date(p.startsAt).getTime() > now) status = 'scheduled';
    else if (p.maxUses > 0 && p.used >= p.maxUses) status = 'full';
    return { id: String(p._id), code: p.code, amount: p.amount, maxUses: p.maxUses, used: p.used, startsAt: p.startsAt, expiresAt: p.expiresAt, active: p.active, note: p.note, status, createdAt: p.createdAt };
  };

  app.get('/api/admin/promos', anyAdminAuth, async (req, res) => {
    try { res.json((await PromoCode.find({}).sort({ createdAt: -1 }).lean()).map(view)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/admin/promos', anyAdminAuth, async (req, res) => {
    try {
      const b = req.body || {};
      let code = cleanCode(b.code);
      if (!code) code = 'PROMO' + Math.random().toString(36).slice(2, 8).toUpperCase();
      const amount = Math.round(Number(b.amount));
      if (!Number.isFinite(amount) || amount < 1) return res.status(400).json({ error: 'Enter the discount amount in naira (at least 1).' });
      const maxUses = Math.max(0, Math.floor(Number(b.maxUses) || 0));
      const hours = Number(b.durationHours) || 0;
      const expiresAt = hours > 0 ? new Date(Date.now() + hours * 3600 * 1000) : null;
      if (await PromoCode.exists({ code })) return res.status(400).json({ error: 'That code already exists. Choose another one.' });
      const p = await PromoCode.create({ code, amount, maxUses, expiresAt, note: String(b.note || '').slice(0, 120) });
      res.json(view(p));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Edit: switch on/off, change the discount, the user limit, or extend / change the duration (hours from now; 0 = never expires).
  app.put('/api/admin/promos/:id', anyAdminAuth, async (req, res) => {
    try {
      const b = req.body || {}, set = {};
      if (b.active !== undefined) set.active = !!b.active;
      if (b.amount !== undefined) { const a = Math.round(Number(b.amount)); if (!(a >= 1)) return res.status(400).json({ error: 'Discount must be at least \u20A61.' }); set.amount = a; }
      if (b.maxUses !== undefined) set.maxUses = Math.max(0, Math.floor(Number(b.maxUses) || 0));
      if (b.durationHours !== undefined) { const h = Number(b.durationHours) || 0; set.expiresAt = h > 0 ? new Date(Date.now() + h * 3600 * 1000) : null; }
      if (b.note !== undefined) set.note = String(b.note).slice(0, 120);
      const p = await PromoCode.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
      if (!p) return res.status(404).json({ error: 'Promo code not found.' });
      res.json(view(p));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.delete('/api/admin/promos/:id', anyAdminAuth, async (req, res) => {
    try {
      await PromoCode.deleteOne({ _id: req.params.id });
      await PromoRedemption.deleteMany({ promoId: req.params.id });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Who used a code.
  app.get('/api/admin/promos/:id/uses', anyAdminAuth, async (req, res) => {
    try {
      const rows = await PromoRedemption.find({ promoId: req.params.id, status: 'applied' }).sort({ createdAt: -1 }).limit(200).lean();
      const users = await User.find({ _id: { $in: rows.map(r => r.userId) } }).select('name email').lean();
      const map = {}; users.forEach(u => { map[String(u._id)] = u; });
      res.json(rows.map(r => ({ name: (map[String(r.userId)] || {}).name || '', email: (map[String(r.userId)] || {}).email || '', amount: r.amount, at: r.createdAt })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { register };

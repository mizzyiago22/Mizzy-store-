// DonniePulse helper (deposit provider). Used by server.js as `klsDonniePulse`.
// Env: DONNIEPULSE_API_KEY, DONNIEPULSE_AUTH_KEY, optional DONNIEPULSE_BASE_URL.
// Docs: https://docs.donniepulse.com/
// Every request sends the headers Apikey + Authkey.
// Webhooks are signed with header `x-signature` = HMAC-SHA512(raw body, AUTHKEY), hex.
const axios = require('axios');
const crypto = require('crypto');

const BASE = (process.env.DONNIEPULSE_BASE_URL || 'https://donniepulse.com/api/v1').replace(/\/+$/, '');
const apiKey = () => String(process.env.DONNIEPULSE_API_KEY || '').trim();
const authKey = () => String(process.env.DONNIEPULSE_AUTH_KEY || '').trim();
const isConfigured = () => !!(apiKey() && authKey());

const http = () => axios.create({
  baseURL: BASE,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Apikey: apiKey(),
    Authkey: authKey(),
  },
});

function fail(err, fallback) {
  const msg = err?.response?.data?.message || err?.message || fallback;
  const e = new Error(msg);
  e.status = err?.response?.status || 502;
  return e;
}

/**
 * Verify the x-signature header against the RAW request body.
 * Must be called with the exact bytes DonniePulse sent (req.rawBody), not re-serialised JSON.
 */
function verifyWebhookSignature(rawBody, signature) {
  if (!authKey() || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha512', authKey()).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature).trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Retrieve a transaction by ref_id. Used as an independent check before crediting.
 * Returns the parsed JSON body. Throws on network/HTTP error so the caller can retry later.
 */
async function getTransaction(refId) {
  if (!isConfigured()) throw new Error('DonniePulse is not configured');
  try {
    const r = await http().get('/transaction/' + encodeURIComponent(refId));
    return r.data;
  } catch (err) {
    throw fail(err, 'DonniePulse transaction lookup failed');
  }
}

/**
 * Create a virtual account for a user.
 * NOTE: the request body fields below are the ones named in the DonniePulse docs summary
 * (request_ref_id, customer_email). The exact field list for /virtual-account is NOT
 * confirmed yet. Check it against https://docs.donniepulse.com/ in sandbox before going live.
 */
async function createVirtualAccount({ requestRefId, customerEmail, customerName }) {
  if (!isConfigured()) throw new Error('DonniePulse is not configured');
  try {
    const r = await http().post('/virtual-account', {
      request_ref_id: requestRefId,
      customer_email: customerEmail,
      customer_name: customerName,
    });
    return r.data;
  } catch (err) {
    throw fail(err, 'DonniePulse virtual account creation failed');
  }
}

module.exports = { isConfigured, verifyWebhookSignature, getTransaction, createVirtualAccount, BASE };

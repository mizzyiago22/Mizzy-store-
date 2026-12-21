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
 * Live logs showed DonniePulse signs notices with the Apikey (hex HMAC-SHA512), not the Authkey
 * as the docs state, so both keys are accepted. Both are secrets this server already holds.
 */
function verifyWebhookSignature(rawBody, signature) {
  if (!rawBody || !signature) return false;
  const sig = Buffer.from(String(signature).trim(), 'utf8');
  return [apiKey(), authKey()].some((key) => {
    if (!key) return false;
    const expected = crypto.createHmac('sha512', key).update(rawBody).digest('hex');
    const exp = Buffer.from(expected, 'utf8');
    return exp.length === sig.length && crypto.timingSafeEqual(exp, sig);
  });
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
 * Create a ONE-TIME virtual account for a single deposit (DonniePulse Hosted Checkout style).
 * POST /virtual-account/create  account_type = "onetime_account"
 * Returns the whole JSON body; the account is in body.response_data.
 */
async function createVirtualAccount({ amount, requestRefId, email, customerName, phone, redirectUrl, bankCode = 'paga', expireSeconds = 1800 }) {
  if (!isConfigured()) throw new Error('DonniePulse is not configured');
  const body = {
    account_type: 'onetime_account',
    bank_code: bankCode,
    amount: Number(amount),
    ref_id: String(requestRefId),
    email_address: email,
    redirect_url: redirectUrl,
    expire_seconds: expireSeconds,
  };
  if (customerName) body.account_name = customerName;
  if (phone) body.phone_number = phone;
  try {
    const r = await http().post('/virtual-account/create', body);
    if (String(r.data?.status || '').trim().toLowerCase() !== 'successful') {
      throw new Error(r.data?.message || 'DonniePulse did not create the account');
    }
    return r.data;
  } catch (err) {
    throw fail(err, 'DonniePulse virtual account creation failed');
  }
}

/**
 * Diagnostics only: returns true/false for which key and encoding the signature matches.
 * Logs no secret and no signature value.
 */
function diagnoseSignature(rawBody, signature) {
  const out = { authKeyHex: false, authKeyBase64: false, apiKeyHex: false, apiKeyBase64: false };
  if (!rawBody || !signature) return out;
  const sig = String(signature).trim();
  const test = (key) => {
    if (!key) return { hex: false, b64: false };
    const mac = crypto.createHmac('sha512', key).update(rawBody);
    return { hex: mac.digest('hex') === sig, b64: crypto.createHmac('sha512', key).update(rawBody).digest('base64') === sig };
  };
  const a = test(authKey());
  const k = test(apiKey());
  return { authKeyHex: a.hex, authKeyBase64: a.b64, apiKeyHex: k.hex, apiKeyBase64: k.b64 };
}

async function getBankList() { return []; }

module.exports = { getBankList, isConfigured, verifyWebhookSignature, getTransaction, createVirtualAccount, diagnoseSignature, BASE };

import crypto from 'crypto';
import { readJson, writeJson, deleteJson } from '../lib/jsonStore.js';
import { persistEnvVars, clearEnvVars, newerDurableToken } from '../lib/durableTokens.js';

const TOKEN_FILE = '.qbo-tokens.json';
const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';

const pendingStates = new Map();

/** Single-flight lock so concurrent callers share one Intuit refresh. */
let refreshInFlight = null;

/** Tracks last refresh token we durable-synced (avoid TTL-only Render writes). */
let lastDurableRefreshToken =
  process.env.QBO_REFRESH_TOKEN != null
    ? String(process.env.QBO_REFRESH_TOKEN)
    : null;

/** @type {ReturnType<typeof setInterval>|null} */
let keepaliveTimer = null;

const DEFAULT_CASH_ACCOUNT_NAMES = [
  'Checking-Marion County Bank (3696)',
  'N/P-Marion County Bank (LOC 0549-100)',
];

function requireConfig() {
  const clientId = process.env.QBO_CLIENT_ID;
  const clientSecret = process.env.QBO_CLIENT_SECRET;
  const redirectUri = process.env.QBO_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error(
      'Missing QBO_CLIENT_ID, QBO_CLIENT_SECRET, or QBO_REDIRECT_URI. Set them in .env / Render.'
    );
  }
  return { clientId, clientSecret, redirectUri };
}

function environment() {
  const env = (process.env.QBO_ENVIRONMENT || 'production').toLowerCase();
  return env === 'sandbox' ? 'sandbox' : 'production';
}

function apiBase() {
  return environment() === 'sandbox'
    ? 'https://sandbox-quickbooks.api.intuit.com'
    : 'https://quickbooks.api.intuit.com';
}

function minorVersion() {
  return process.env.QBO_MINOR_VERSION || '75';
}

function parseExpiresAt(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function tokensFromEnv() {
  if (!process.env.QBO_REFRESH_TOKEN && !process.env.QBO_ACCESS_TOKEN) {
    return null;
  }
  if (!process.env.QBO_REALM_ID && !process.env.QBO_REFRESH_TOKEN) {
    return null;
  }
  return {
    accessToken: process.env.QBO_ACCESS_TOKEN || null,
    refreshToken: process.env.QBO_REFRESH_TOKEN || null,
    realmId: process.env.QBO_REALM_ID || null,
    expiresAt: parseExpiresAt(process.env.QBO_EXPIRES_AT),
    refreshExpiresAt: parseExpiresAt(process.env.QBO_REFRESH_EXPIRES_AT),
    obtainedAt: null,
    source: 'env',
  };
}

/**
 * Prefer the freshest token set between ephemeral file and env.
 * Access tokens live in memory/file; only refresh tokens are durable on Render.
 */
export function loadQboTokens() {
  const fromFile = readJson(TOKEN_FILE);
  const fromEnv = tokensFromEnv();

  if (!fromFile && !fromEnv) return null;

  if (fromFile && fromEnv) {
    const fileExp = parseExpiresAt(fromFile.expiresAt) || 0;
    const envExp = parseExpiresAt(fromEnv.expiresAt) || 0;
    // Prefer file when it has a newer access-token expiry (post-refresh in this process)
    if (fileExp >= envExp && fromFile.refreshToken) {
      return {
        accessToken: fromFile.accessToken || fromEnv.accessToken,
        refreshToken: fromFile.refreshToken,
        realmId: fromFile.realmId || fromEnv.realmId,
        expiresAt: parseExpiresAt(fromFile.expiresAt),
        refreshExpiresAt:
          parseExpiresAt(fromFile.refreshExpiresAt) ||
          fromEnv.refreshExpiresAt,
        obtainedAt: fromFile.obtainedAt || null,
        source: 'file',
      };
    }
    return {
      accessToken: fromEnv.accessToken || fromFile.accessToken,
      refreshToken: fromEnv.refreshToken || fromFile.refreshToken,
      realmId: fromEnv.realmId || fromFile.realmId,
      expiresAt: fromEnv.expiresAt || parseExpiresAt(fromFile.expiresAt),
      refreshExpiresAt:
        fromEnv.refreshExpiresAt || parseExpiresAt(fromFile.refreshExpiresAt),
      obtainedAt: fromFile.obtainedAt || null,
      source: 'env',
    };
  }

  if (fromFile) {
    return {
      ...fromFile,
      expiresAt: parseExpiresAt(fromFile.expiresAt),
      refreshExpiresAt: parseExpiresAt(fromFile.refreshExpiresAt),
      source: 'file',
    };
  }

  return fromEnv;
}

export async function saveQboTokens(tokens) {
  const payload = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    realmId: tokens.realmId,
    expiresAt: tokens.expiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt ?? null,
    obtainedAt: new Date().toISOString(),
    environment: environment(),
  };
  writeJson(TOKEN_FILE, payload);

  // Keep access token in process env for this instance only — do NOT sync it to
  // Render (env changes redeploy Free tier and race refresh-token rotation).
  if (payload.accessToken) process.env.QBO_ACCESS_TOKEN = String(payload.accessToken);
  if (payload.expiresAt != null) {
    process.env.QBO_EXPIRES_AT = String(payload.expiresAt);
  }

  // Durable: only sync when refresh token / realm actually change.
  // Include refresh expiry in the same write so we don't redeploy for TTL drift alone.
  const prevRefresh = lastDurableRefreshToken;
  const refreshChanged = prevRefresh !== String(payload.refreshToken || '');
  const realmChanged =
    process.env.QBO_REALM_ID !== String(payload.realmId || '');

  const durable = {};
  if (refreshChanged) {
    durable.QBO_REFRESH_TOKEN = payload.refreshToken;
    if (payload.refreshExpiresAt != null) {
      durable.QBO_REFRESH_EXPIRES_AT = payload.refreshExpiresAt;
    }
  }
  if (realmChanged) {
    durable.QBO_REALM_ID = payload.realmId;
  }

  let sync = { synced: true, updated: [], skipped: [] };
  if (Object.keys(durable).length) {
    sync = await persistEnvVars(durable, { onlyIfChanged: true });
    if (refreshChanged) lastDurableRefreshToken = String(payload.refreshToken || '');
  }
  payload.durableSync = sync;
  return payload;
}

export async function clearQboTokens({ clearDurable = true } = {}) {
  deleteJson(TOKEN_FILE);
  delete process.env.QBO_ACCESS_TOKEN;
  delete process.env.QBO_REFRESH_TOKEN;
  delete process.env.QBO_REALM_ID;
  delete process.env.QBO_EXPIRES_AT;
  delete process.env.QBO_REFRESH_EXPIRES_AT;
  if (clearDurable) {
    return clearEnvVars([
      'QBO_REFRESH_TOKEN',
      'QBO_ACCESS_TOKEN',
      'QBO_REALM_ID',
      'QBO_EXPIRES_AT',
      'QBO_REFRESH_EXPIRES_AT',
    ]);
  }
  return {
    cleared: [
      'QBO_REFRESH_TOKEN',
      'QBO_ACCESS_TOKEN',
      'QBO_REALM_ID',
      'QBO_EXPIRES_AT',
      'QBO_REFRESH_EXPIRES_AT',
    ],
  };
}

export function hasQboTokens() {
  const t = loadQboTokens();
  return Boolean(t?.refreshToken && t?.realmId);
}

export function getQboAuthStatus() {
  const t = loadQboTokens();
  if (!t?.refreshToken || !t?.realmId) {
    return { connected: false, reason: 'not_connected' };
  }
  const now = Date.now();
  const accessExpiresInMs =
    t.expiresAt != null ? t.expiresAt - now : null;
  const refreshExpiresInMs =
    t.refreshExpiresAt != null ? t.refreshExpiresAt - now : null;
  return {
    connected: true,
    realmId: t.realmId,
    source: t.source || null,
    accessExpiresAt: t.expiresAt || null,
    accessExpiresInMinutes:
      accessExpiresInMs != null
        ? Math.round(accessExpiresInMs / 60000)
        : null,
    refreshExpiresAt: t.refreshExpiresAt || null,
    refreshExpiresInDays:
      refreshExpiresInMs != null
        ? Math.round(refreshExpiresInMs / 86400000)
        : null,
    needsReauth:
      refreshExpiresInMs != null ? refreshExpiresInMs < 7 * 86400000 : false,
  };
}

export function buildQboAuthorizeUrl() {
  const { clientId, redirectUri } = requireConfig();
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, Date.now());

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    scope: 'com.intuit.quickbooks.accounting',
    redirect_uri: redirectUri,
    state,
  });

  return `${AUTH_URL}?${params.toString()}`;
}

async function tokenRequest(body) {
  const { clientId, clientSecret } = requireConfig();
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      `QBO token error (${res.status}): ${data.error_description || data.error || JSON.stringify(data)}`
    );
    err.code = data.error || null;
    err.status = res.status;
    throw err;
  }
  return data;
}

function buildTokenPayload(data, realmId, previousRefreshToken = null) {
  const now = Date.now();
  const expiresAt = now + (Number(data.expires_in) || 3600) * 1000;
  // Intuit refresh tokens typically last ~100 days; response includes x_refresh_token_expires_in
  const refreshTtlSec = Number(data.x_refresh_token_expires_in);
  const refreshExpiresAt = Number.isFinite(refreshTtlSec) && refreshTtlSec > 0
    ? now + refreshTtlSec * 1000
    : null;

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || previousRefreshToken,
    realmId: String(realmId),
    expiresAt,
    refreshExpiresAt,
  };
}

export async function exchangeQboCode({ code, state, realmId }) {
  const { redirectUri } = requireConfig();
  if (!pendingStates.has(state)) {
    // Allow callback without in-memory state on multi-instance / restart (still validate presence)
    console.warn('QBO OAuth state not found in memory; continuing with code exchange');
  } else {
    pendingStates.delete(state);
  }

  if (!realmId) {
    throw new Error('QBO callback missing realmId (company ID)');
  }

  const data = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  return saveQboTokens(buildTokenPayload(data, realmId));
}

export async function refreshQboAccessToken() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const current = loadQboTokens();
    if (!current?.refreshToken) {
      throw new Error('No QBO refresh token. Visit /qbo/auth to connect QuickBooks.');
    }
    if (!current.realmId) {
      throw new Error('No QBO realmId. Visit /qbo/auth to connect QuickBooks.');
    }

    try {
      const data = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
      });

      return await saveQboTokens(
        buildTokenPayload(data, current.realmId, current.refreshToken)
      );
    } catch (err) {
      // invalid_grant = refresh token revoked/expired/already rotated — force reauth
      if (
        err.code === 'invalid_grant' ||
        /invalid_grant/i.test(err.message || '')
      ) {
        const newer = await newerDurableToken('QBO_REFRESH_TOKEN', current.refreshToken);
        if (newer) {
          const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: newer });
          return await saveQboTokens(buildTokenPayload(data, current.realmId, newer));
        }
        await clearQboTokens({ clearDurable: true });
        throw new Error(
          'QuickBooks refresh token is no longer valid (revoked, expired, or already used). Reconnect at /qbo/auth'
        );
      }
      throw err;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function getValidAccessToken() {
  let tokens = loadQboTokens();
  if (!tokens?.refreshToken || !tokens?.realmId) {
    throw new Error('QuickBooks is not connected. Open /qbo/auth to authorize.');
  }

  // Refresh ~5 min before expiry, or immediately when access token / expiry unknown
  const skewMs = 5 * 60 * 1000;
  const needsRefresh =
    !tokens.accessToken ||
    !tokens.expiresAt ||
    Date.now() >= tokens.expiresAt - skewMs;

  if (needsRefresh) {
    tokens = await refreshQboAccessToken();
  }

  return tokens;
}

/**
 * On boot: hydrate a valid access token from the durable refresh token.
 */
export async function ensureQboSession() {
  const tokens = loadQboTokens();
  if (!tokens?.refreshToken || !tokens?.realmId) {
    return { ok: false, reason: 'not_connected' };
  }
  try {
    await getValidAccessToken();
    return { ok: true, ...getQboAuthStatus() };
  } catch (err) {
    console.error('QBO session restore failed:', err.message);
    return { ok: false, reason: err.message };
  }
}

/**
 * Periodically touch the access token so Free-tier idle + hourly expiry
 * don't leave us stranded on a stale refresh chain.
 */
export function startQboTokenKeepalive(intervalMs = 45 * 60 * 1000) {
  if (keepaliveTimer) clearInterval(keepaliveTimer);

  const tick = async () => {
    try {
      if (!hasQboTokens()) return;
      await getValidAccessToken();
    } catch (err) {
      console.warn('QBO keepalive failed:', err.message);
    }
  };

  // Don't block listen(); run shortly after boot, then on interval
  setTimeout(tick, 5_000);
  keepaliveTimer = setInterval(tick, intervalMs);
  if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();
  return keepaliveTimer;
}

export async function qboRequest(method, path, { query, body } = {}) {
  let tokens = await getValidAccessToken();
  const url = new URL(`${apiBase()}${path}`);
  url.searchParams.set('minorversion', minorVersion());
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v != null) url.searchParams.set(k, String(v));
    }
  }

  const doFetch = async (accessToken) => {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: body != null ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { res, data };
  };

  let { res, data } = await doFetch(tokens.accessToken);

  if (res.status === 401 && tokens.refreshToken) {
    tokens = await refreshQboAccessToken();
    ({ res, data } = await doFetch(tokens.accessToken));
  }

  if (!res.ok) {
    const fault = data?.Fault?.Error?.[0];
    const msg = fault
      ? `${fault.Message || fault.Detail || 'QBO error'} (${fault.code || res.status})`
      : `QBO HTTP ${res.status}: ${JSON.stringify(data).slice(0, 400)}`;
    throw new Error(msg);
  }

  return data;
}

export async function qboQuery(sql) {
  const tokens = await getValidAccessToken();
  const data = await qboRequest(
    'GET',
    `/v3/company/${tokens.realmId}/query`,
    { query: { query: sql } }
  );
  return data?.QueryResponse || {};
}

/** Automated Sales Tax and the company tax preference. Read only. */
export async function getQboTaxSettings() {
  const prefs = await qboQuery('SELECT * FROM Preferences');
  const row = Array.isArray(prefs.Preferences) ? prefs.Preferences[0] : prefs.Preferences;
  return {
    taxPrefs: row?.TaxPrefs || null,
    salesFormsPrefs: row?.SalesFormsPrefs || null,
  };
}

/** One QuickBooks invoice by the number Jobber syncs into DocNumber. */
export async function getQboInvoicesByDocNumber(docNumber) {
  const doc = String(docNumber || '').trim();
  if (!/^\d{3,8}$/.test(doc)) {
    throw new Error(`Invoice number ${docNumber} is not a QuickBooks doc number`);
  }
  const qr = await qboQuery(`SELECT * FROM Invoice WHERE DocNumber = '${doc}'`);
  const rows = qr.Invoice || [];
  return Array.isArray(rows) ? rows : [rows];
}

/** Replace a QuickBooks invoice. SyncToken must be the one just read. */
export async function updateQboInvoice(invoice) {
  const tokens = await getValidAccessToken();
  const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/invoice`, {
    body: invoice,
  });
  return data?.Invoice || null;
}

function parsePoFromNote(note = '') {
  const text = String(note || '');
  // Sherwin PRO+ puts the Jobber job number in PO#. "Job: 1 VEENSTRA PAINTING"
  // is the store account, not the job.
  const po =
    text.match(/PO#:\s*([A-Za-z0-9-]+)/i)?.[1] ||
    text.match(/PO[#:\s-]*([A-Za-z0-9-]+)/i)?.[1] ||
    text.match(/P\.?O\.?\s*#?\s*([A-Za-z0-9-]+)/i)?.[1] ||
    null;
  const jobNumber = po && /^\d{4,6}$/.test(po) ? po : null;
  return { poNumber: po, jobNumber };
}

/**
 * Recent Sherwin-Williams bills (VendorRef default 24).
 */
export async function getSherwinWilliamsBills({ maxResults = 20 } = {}) {
  const vendorId = process.env.QBO_SHERWIN_VENDOR_ID || '24';
  const limit = Math.min(Math.max(Number(maxResults) || 20, 1), 100);

  const sql =
    `SELECT * FROM Bill WHERE VendorRef = '${vendorId}' ` +
    `ORDERBY TxnDate DESC MAXRESULTS ${limit}`;

  const qr = await qboQuery(sql);
  const bills = qr.Bill || [];

  return bills.map((bill) => {
    const note = bill.PrivateNote || bill.Memo || '';
    const { poNumber, jobNumber } = parsePoFromNote(note);
    const lines = (bill.Line || [])
      .filter((l) => l.DetailType === 'ItemBasedExpenseLineDetail' || l.DetailType === 'AccountBasedExpenseLineDetail')
      .map((l) => ({
        description: l.Description || null,
        amount: l.Amount,
        detailType: l.DetailType,
        item:
          l.ItemBasedExpenseLineDetail?.ItemRef?.name ||
          l.AccountBasedExpenseLineDetail?.AccountRef?.name ||
          null,
      }));

    return {
      id: bill.Id,
      docNumber: bill.DocNumber || null,
      txnDate: bill.TxnDate,
      totalAmount: bill.TotalAmt,
      balance: bill.Balance,
      vendor: bill.VendorRef?.name || 'Sherwin-Williams',
      privateNote: note || null,
      poNumber,
      jobNumber,
      salesTax: bill.TxnTaxDetail?.TotalTax ?? null,
      lines,
    };
  });
}

function inferPaymentType(paymentAccountId, explicit) {
  if (explicit) return explicit;
  // Caller can set QBO_CC_ACCOUNT_IDS=1,2,3 for credit cards
  const ccIds = (process.env.QBO_CC_ACCOUNT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (ccIds.includes(String(paymentAccountId))) return 'CreditCard';
  return 'Check';
}

async function vendorRef(entityName) {
  if (!entityName) return null;
  const safe = String(entityName).replace(/'/g, "\\'");
  const vendors = await qboQuery(
    `SELECT Id, DisplayName FROM Vendor WHERE DisplayName = '${safe}' MAXRESULTS 1`
  );
  const vendor = vendors.Vendor?.[0];
  if (vendor?.Id) {
    return { value: String(vendor.Id), name: vendor.DisplayName, type: 'Vendor' };
  }
  return { name: entityName, type: 'Vendor' };
}

/**
 * Create a QBO Purchase (expense / check / CC charge).
 */
export async function postQboExpense({
  accountId,
  paymentAccountId,
  categoryAccountId,
  vendorName,
  payeeName,
  amount,
  txnDate,
  memo,
  paymentType,
}) {
  const tokens = await getValidAccessToken();
  const payAccount = paymentAccountId || accountId;
  if (!payAccount) throw new Error('paymentAccountId is required');
  if (!categoryAccountId) throw new Error('categoryAccountId is required');
  if (amount == null || Number.isNaN(Number(amount))) {
    throw new Error('amount is required');
  }

  const type = inferPaymentType(payAccount, paymentType);
  const entityName = payeeName || vendorName || undefined;

  const payload = {
    PaymentType: type,
    AccountRef: { value: String(payAccount) },
    TxnDate: txnDate || new Date().toISOString().slice(0, 10),
    PrivateNote: memo || undefined,
    Line: [
      {
        Amount: Number(amount),
        DetailType: 'AccountBasedExpenseLineDetail',
        Description: memo || undefined,
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: String(categoryAccountId) },
        },
      },
    ],
  };

  const entityRef = await vendorRef(entityName);
  if (entityRef) payload.EntityRef = entityRef;

  const data = await qboRequest(
    'POST',
    `/v3/company/${tokens.realmId}/purchase`,
    { body: payload }
  );

  const purchase = data?.Purchase;
  return {
    id: purchase?.Id,
    syncToken: purchase?.SyncToken,
    paymentType: purchase?.PaymentType,
    totalAmt: purchase?.TotalAmt,
    txnDate: purchase?.TxnDate,
    status: purchase?.Id ? 'created' : 'unknown',
  };
}

/**
 * Handwritten check already given to a vendor. DocNumber is the check number
 * so the bank feed can match it, and the vendor is the 1099 payee.
 */
export async function postQboCheck({
  paymentAccountId,
  categoryAccountId,
  vendorId,
  vendorName,
  amount,
  txnDate,
  checkNumber,
  memo,
}) {
  const tokens = await getValidAccessToken();
  if (!paymentAccountId) throw new Error('paymentAccountId is required');
  if (!categoryAccountId) throw new Error('categoryAccountId is required');
  if (!vendorId) throw new Error('vendorId is required');
  if (!checkNumber) throw new Error('checkNumber is required');
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('amount must be a positive number');

  const payload = {
    PaymentType: 'Check',
    AccountRef: { value: String(paymentAccountId) },
    EntityRef: { value: String(vendorId), name: vendorName || undefined, type: 'Vendor' },
    TxnDate: txnDate,
    DocNumber: String(checkNumber),
    PrintStatus: 'PrintComplete',
    PrivateNote: memo || undefined,
    Line: [
      {
        Amount: amt,
        DetailType: 'AccountBasedExpenseLineDetail',
        Description: memo || undefined,
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: String(categoryAccountId) },
        },
      },
    ],
  };

  const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/purchase`, {
    body: payload,
  });
  const purchase = data?.Purchase;
  return {
    id: purchase?.Id,
    docNumber: purchase?.DocNumber || String(checkNumber),
    totalAmt: purchase?.TotalAmt,
    txnDate: purchase?.TxnDate,
    payee: purchase?.EntityRef?.name || vendorName || null,
    status: purchase?.Id ? 'created' : 'unknown',
  };
}

/** Turn on 1099 tracking for a vendor that is already in QuickBooks. */
export async function enableVendor1099({ vendorId, syncToken }) {
  if (!vendorId || syncToken == null) throw new Error('vendorId and syncToken are required');
  const tokens = await getValidAccessToken();
  const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/vendor`, {
    body: { Id: String(vendorId), SyncToken: String(syncToken), sparse: true, Vendor1099: true },
  });
  return { id: data?.Vendor?.Id || vendorId, vendor1099: data?.Vendor?.Vendor1099 === true };
}

function shiftIsoDate(iso, days) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Posted records on this card for the same amount within ±1 day — a refund
 * already cleared in Banking (or posted earlier) shows up here.
 */
export async function findQboCardCreditDuplicates({ creditCardAccountId, amount, txnDate }) {
  const amt = Number(amount).toFixed(2);
  const where = `WHERE TxnDate >= '${shiftIsoDate(txnDate, -1)}' AND TxnDate <= '${shiftIsoDate(txnDate, 1)}'`;
  const dupes = [];
  for (const entity of ['Purchase', 'Deposit', 'Transfer', 'JournalEntry']) {
    const rows = (await qboQuery(`SELECT * FROM ${entity} ${where} MAXRESULTS 1000`))[entity] || [];
    for (const r of rows) {
      const total = Number(r.TotalAmt ?? r.Amount).toFixed(2);
      const touchesCard =
        String(r.AccountRef?.value) === String(creditCardAccountId) ||
        String(r.FromAccountRef?.value) === String(creditCardAccountId) ||
        String(r.ToAccountRef?.value) === String(creditCardAccountId) ||
        (r.Line || []).some(
          (l) =>
            String(l.JournalEntryLineDetail?.AccountRef?.value) === String(creditCardAccountId) &&
            Number(l.Amount).toFixed(2) === amt
        );
      if (touchesCard && (total === amt || entity === 'JournalEntry')) {
        dupes.push({ type: entity, id: r.Id, txnDate: r.TxnDate, credit: r.Credit ?? null });
      }
    }
  }
  return dupes;
}

/**
 * Create a QBO Credit Card Credit (refund/return on a card): Purchase with
 * Credit=true, booked back to the original expense account so it offsets it.
 * Refuses to post if the card already has a same-amount record ±1 day.
 */
export async function postQboCreditCardCredit({
  creditCardAccountId,
  categoryAccountId,
  amount,
  txnDate,
  payeeName,
  memo,
  allowDuplicate = false,
}) {
  const tokens = await getValidAccessToken();
  if (!creditCardAccountId) throw new Error('creditCardAccountId is required');
  if (!categoryAccountId) throw new Error('categoryAccountId is required');
  const amt = Math.abs(Number(amount));
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('amount must be a positive number');
  const date = txnDate || new Date().toISOString().slice(0, 10);

  const acct = (
    await qboQuery(
      `SELECT Id, Name, AccountType FROM Account WHERE Id = '${String(creditCardAccountId).replace(/'/g, '')}'`
    )
  ).Account?.[0];
  if (acct?.AccountType !== 'Credit Card') {
    throw new Error(
      `Account ${creditCardAccountId} is ${acct ? `"${acct.Name}" (${acct.AccountType})` : 'not found'} — credit card credits must post to a Credit Card account`
    );
  }

  if (!allowDuplicate) {
    const dupes = await findQboCardCreditDuplicates({ creditCardAccountId, amount: amt, txnDate: date });
    if (dupes.length) {
      return {
        status: 'skipped_duplicate',
        reason: `${acct.Name} already has a $${amt.toFixed(2)} record within ±1 day of ${date}`,
        existing: dupes,
      };
    }
  }

  const payload = {
    PaymentType: 'CreditCard',
    Credit: true,
    AccountRef: { value: String(creditCardAccountId) },
    TxnDate: date,
    PrivateNote: memo || undefined,
    Line: [
      {
        Amount: amt,
        DetailType: 'AccountBasedExpenseLineDetail',
        Description: memo || undefined,
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: String(categoryAccountId) },
        },
      },
    ],
  };
  const entityRef = await vendorRef(payeeName);
  if (entityRef) payload.EntityRef = entityRef;

  const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/purchase`, { body: payload });
  const purchase = data?.Purchase;
  return {
    id: purchase?.Id,
    syncToken: purchase?.SyncToken,
    credit: purchase?.Credit ?? null,
    totalAmt: purchase?.TotalAmt,
    txnDate: purchase?.TxnDate,
    creditCardAccount: acct.Name,
    status: purchase?.Id ? 'created' : 'unknown',
  };
}

/**
 * Create a QBO Bank Deposit (incoming funds: owner loans, refunds, non-invoice income).
 * depositAccountId = bank/checking receiving the money
 * sourceAccountId  = equity/liability/income account the money comes from (e.g. Loan from Shareholder)
 */
export async function postQboDeposit({
  depositAccountId,
  sourceAccountId,
  amount,
  txnDate,
  payeeName,
  memo,
}) {
  const tokens = await getValidAccessToken();
  if (!depositAccountId) throw new Error('depositAccountId is required');
  if (!sourceAccountId) throw new Error('sourceAccountId is required');
  if (amount == null || Number.isNaN(Number(amount))) {
    throw new Error('amount is required');
  }

  const lineDetail = {
    AccountRef: { value: String(sourceAccountId) },
  };

  if (payeeName) {
    const safe = String(payeeName).replace(/'/g, "\\'");
    const vendors = await qboQuery(
      `SELECT Id, DisplayName FROM Vendor WHERE DisplayName = '${safe}' MAXRESULTS 1`
    );
    const vendor = vendors.Vendor?.[0];
    if (vendor?.Id) {
      lineDetail.Entity = {
        value: String(vendor.Id),
        name: vendor.DisplayName,
        type: 'VENDOR',
      };
    } else {
      const customers = await qboQuery(
        `SELECT Id, DisplayName FROM Customer WHERE DisplayName = '${safe}' MAXRESULTS 1`
      );
      const customer = customers.Customer?.[0];
      if (customer?.Id) {
        lineDetail.Entity = {
          value: String(customer.Id),
          name: customer.DisplayName,
          type: 'CUSTOMER',
        };
      }
    }
  }

  const payload = {
    DepositToAccountRef: { value: String(depositAccountId) },
    TxnDate: txnDate || new Date().toISOString().slice(0, 10),
    PrivateNote: memo || undefined,
    Line: [
      {
        Amount: Number(amount),
        DetailType: 'DepositLineDetail',
        Description: memo || payeeName || undefined,
        DepositLineDetail: lineDetail,
      },
    ],
  };

  const data = await qboRequest(
    'POST',
    `/v3/company/${tokens.realmId}/deposit`,
    { body: payload }
  );

  const deposit = data?.Deposit;
  return {
    id: deposit?.Id,
    syncToken: deposit?.SyncToken,
    totalAmt: deposit?.TotalAmt,
    txnDate: deposit?.TxnDate,
    depositToAccountId: deposit?.DepositToAccountRef?.value || String(depositAccountId),
    status: deposit?.Id ? 'created' : 'unknown',
  };
}

async function findAccountsByNames(names) {
  const qr = await qboQuery('SELECT Id, Name, AccountType, AccountSubType, CurrentBalance, Active FROM Account MAXRESULTS 1000');
  const accounts = qr.Account || [];
  const wanted = names.map((n) => n.toLowerCase());

  return accounts.filter(
    (a) =>
      a.Active !== false &&
      wanted.some(
        (w) =>
          String(a.Name || '').toLowerCase() === w ||
          String(a.Name || '').toLowerCase().includes(w)
      )
  );
}

/**
 * Live cash / LOC / card balances from QBO Account objects.
 */
export async function getQboCashSummary() {
  const extraNames = (process.env.QBO_CASH_ACCOUNT_NAMES || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

  const names = [...DEFAULT_CASH_ACCOUNT_NAMES, ...extraNames];

  // Also pull Capital One style credit cards by subtype / name match
  const qr = await qboQuery(
    'SELECT Id, Name, AccountType, AccountSubType, CurrentBalance, CurrentBalanceWithSubAccounts, Active FROM Account MAXRESULTS 1000'
  );
  const accounts = (qr.Account || []).filter((a) => a.Active !== false);

  const byName = await findAccountsByNames(names);

  const capitalOne = accounts.filter(
    (a) =>
      /capital\s*one/i.test(a.Name || '') ||
      (a.AccountType === 'Credit Card' && /capital/i.test(a.Name || ''))
  );

  const uniq = new Map();
  for (const a of [...byName, ...capitalOne]) {
    uniq.set(a.Id, a);
  }

  const list = [...uniq.values()].map((a) => ({
    id: a.Id,
    name: a.Name,
    accountType: a.AccountType,
    accountSubType: a.AccountSubType,
    balance: a.CurrentBalanceWithSubAccounts ?? a.CurrentBalance ?? null,
  }));

  const checking = list.filter((a) => /checking/i.test(a.name));
  const loc = list.filter((a) => /N\/P|LOC|line of credit/i.test(a.name));
  const cards = list.filter(
    (a) => a.accountType === 'Credit Card' || /capital\s*one/i.test(a.name)
  );

  return {
    checking,
    lineOfCredit: loc,
    creditCards: cards,
    all: list,
  };
}

export async function getQboProfitAndLoss({ startDate, endDate } = {}) {
  const tokens = await getValidAccessToken();
  const end = endDate || new Date().toISOString().slice(0, 10);
  const start =
    startDate ||
    new Date(new Date(end).setMonth(new Date(end).getMonth() - 1))
      .toISOString()
      .slice(0, 10);

  const data = await qboRequest(
    'GET',
    `/v3/company/${tokens.realmId}/reports/ProfitAndLoss`,
    {
      query: {
        start_date: start,
        end_date: end,
        summarize_column_by: 'Total',
      },
    }
  );

  return {
    startDate: start,
    endDate: end,
    header: data?.Header || null,
    rows: data?.Rows || null,
  };
}

/**
 * Transfer funds between QBO accounts (CC payment, LOC draw/paydown, etc.).
 */
export async function postQboTransfer({
  fromAccountId,
  toAccountId,
  amount,
  txnDate,
  memo,
}) {
  const tokens = await getValidAccessToken();
  if (!fromAccountId) throw new Error('fromAccountId is required');
  if (!toAccountId) throw new Error('toAccountId is required');
  if (amount == null || Number.isNaN(Number(amount))) {
    throw new Error('amount is required');
  }

  const payload = {
    FromAccountRef: { value: String(fromAccountId) },
    ToAccountRef: { value: String(toAccountId) },
    Amount: Number(amount),
    TxnDate: txnDate || new Date().toISOString().slice(0, 10),
    PrivateNote: memo || undefined,
  };

  const data = await qboRequest(
    'POST',
    `/v3/company/${tokens.realmId}/transfer`,
    { body: payload }
  );

  const transfer = data?.Transfer;
  return {
    id: transfer?.Id,
    syncToken: transfer?.SyncToken,
    amount: transfer?.Amount,
    txnDate: transfer?.TxnDate,
    fromAccountId: transfer?.FromAccountRef?.value || String(fromAccountId),
    toAccountId: transfer?.ToAccountRef?.value || String(toAccountId),
    status: transfer?.Id ? 'created' : 'unknown',
  };
}

const QBO_TXN_TYPES = {
  purchase: { path: 'purchase', key: 'Purchase' },
  deposit: { path: 'deposit', key: 'Deposit' },
  bill: { path: 'bill', key: 'Bill' },
  vendorcredit: { path: 'vendorcredit', key: 'VendorCredit' },
};

function resolveQboTxnType(transactionType) {
  const raw = String(transactionType || '')
    .toLowerCase()
    .replace(/[_-\s]/g, '');
  const aliases = {
    purchase: 'purchase',
    deposit: 'deposit',
    bill: 'bill',
    vendorcredit: 'vendorcredit',
  };
  const typeKey = aliases[raw];
  if (!typeKey) {
    throw new Error(
      "transactionType must be 'purchase', 'deposit', 'bill', or 'vendorcredit'"
    );
  }
  return { typeKey, ...QBO_TXN_TYPES[typeKey] };
}

function summarizeTxnLines(txn) {
  return (txn?.Line || [])
    .filter(
      (line) =>
        line?.DetailType === 'AccountBasedExpenseLineDetail' ||
        line?.DetailType === 'ItemBasedExpenseLineDetail' ||
        line?.Amount != null
    )
    .map((line) => ({
      amount: line.Amount ?? null,
      description: line.Description || null,
      account:
        line.AccountBasedExpenseLineDetail?.AccountRef?.name ||
        line.ItemBasedExpenseLineDetail?.ItemRef?.name ||
        null,
      accountId:
        line.AccountBasedExpenseLineDetail?.AccountRef?.value ||
        line.ItemBasedExpenseLineDetail?.ItemRef?.value ||
        null,
    }));
}

function summarizeQboTransaction(txn, typeKey) {
  const totalAmt = txn?.TotalAmt ?? txn?.Amount ?? null;
  const balance = txn?.Balance ?? null;
  return {
    id: txn?.Id || null,
    syncToken: txn?.SyncToken ?? null,
    transactionType: typeKey,
    txnDate: txn?.TxnDate || null,
    dueDate: txn?.DueDate || null,
    totalAmt,
    balance,
    unpaid:
      typeKey === 'bill' && balance != null && totalAmt != null
        ? Number(balance) === Number(totalAmt)
        : null,
    vendor: txn?.VendorRef?.name || txn?.EntityRef?.name || null,
    vendorId: txn?.VendorRef?.value || txn?.EntityRef?.value || null,
    privateNote: txn?.PrivateNote || null,
    lines: summarizeTxnLines(txn),
    status: txn?.Id ? 'found' : 'unknown',
  };
}

/**
 * Read one QBO Purchase, Deposit, Bill, or VendorCredit by Id.
 */
export async function getQboTransaction({ transactionId, transactionType }) {
  const tokens = await getValidAccessToken();
  if (!transactionId) throw new Error('transactionId is required');
  const { typeKey, path, key } = resolveQboTxnType(transactionType);

  const read = await qboRequest(
    'GET',
    `/v3/company/${tokens.realmId}/${path}/${transactionId}`
  );
  const current = read?.[key];
  if (!current?.Id) {
    throw new Error(`Could not load ${path} ${transactionId}`);
  }
  return summarizeQboTransaction(current, typeKey);
}

/**
 * Delete a QBO Purchase, Deposit, Bill, or VendorCredit (fetches SyncToken first).
 */
export async function deleteQboTransaction({ transactionId, transactionType }) {
  const tokens = await getValidAccessToken();
  if (!transactionId) throw new Error('transactionId is required');

  const { typeKey, path, key } = resolveQboTxnType(transactionType);

  const read = await qboRequest(
    'GET',
    `/v3/company/${tokens.realmId}/${path}/${transactionId}`
  );

  const current = read?.[key];
  if (!current?.Id || current.SyncToken == null) {
    throw new Error(`Could not load ${path} ${transactionId} for delete (missing SyncToken)`);
  }

  const data = await qboRequest(
    'POST',
    `/v3/company/${tokens.realmId}/${path}`,
    {
      query: { operation: 'delete' },
      body: {
        Id: String(current.Id),
        SyncToken: String(current.SyncToken),
      },
    }
  );

  const deleted = data?.[key];
  return {
    id: deleted?.Id || String(transactionId),
    transactionType: typeKey,
    status: deleted?.status || 'Deleted',
  };
}

/**
 * List active QBO accounts, optionally filtered by name text and/or accountType.
 */
export async function getQboAccounts({ filter, accountType } = {}) {
  const qr = await qboQuery(
    'SELECT Id, Name, AccountType, AccountSubType, CurrentBalance, CurrentBalanceWithSubAccounts, Active FROM Account WHERE Active = true MAXRESULTS 1000'
  );

  let accounts = qr.Account || [];

  if (accountType) {
    const t = String(accountType).toLowerCase();
    accounts = accounts.filter(
      (a) =>
        String(a.AccountType || '').toLowerCase() === t ||
        String(a.AccountSubType || '').toLowerCase() === t ||
        String(a.AccountType || '').toLowerCase().includes(t)
    );
  }

  if (filter) {
    const f = String(filter).toLowerCase();
    accounts = accounts.filter((a) => String(a.Name || '').toLowerCase().includes(f));
  }

  return accounts.map((a) => ({
    id: a.Id,
    name: a.Name,
    accountType: a.AccountType,
    accountSubType: a.AccountSubType,
    balance: a.CurrentBalanceWithSubAccounts ?? a.CurrentBalance ?? null,
  }));
}

/** Owner reimbursement vendor already on the books. Override with QBO_REIMBURSEMENT_VENDOR_ID. */
export const DEFAULT_REIMBURSEMENT_VENDOR_ID = '12';
export const DEFAULT_REIMBURSEMENT_VENDOR_NAME = 'Reimbursement Brennan';

function reimbursementVendorId() {
  return String(process.env.QBO_REIMBURSEMENT_VENDOR_ID || DEFAULT_REIMBURSEMENT_VENDOR_ID);
}

function firstQueryRow(qr, key) {
  const rows = qr?.[key];
  if (!rows) return null;
  return Array.isArray(rows) ? rows[0] || null : rows;
}

function sqlSafe(value) {
  return String(value).replace(/'/g, '');
}

function isoDate(value, label) {
  const date = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`${label} must be YYYY-MM-DD`);
  }
  return date;
}

function moneyAmount(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) {
    throw new Error(`${label} must be a non-zero number`);
  }
  return Math.round(n * 100) / 100;
}

/**
 * Look up an existing vendor. Never creates a vendor.
 * Defaults to Reimbursement Brennan (id 12) when neither id nor name is given.
 */
async function requireExistingVendor({ vendorId, vendorName } = {}) {
  if (vendorId) {
    const vendor = firstQueryRow(
      await qboQuery(
        `SELECT Id, DisplayName, Active FROM Vendor WHERE Id = '${sqlSafe(vendorId)}'`
      ),
      'Vendor'
    );
    if (!vendor?.Id) {
      throw new Error(`Vendor ${vendorId} was not found in QuickBooks. This tool does not create vendors.`);
    }
    if (vendor.Active === false) {
      throw new Error(`Vendor ${vendor.DisplayName || vendorId} is inactive in QuickBooks`);
    }
    return vendor;
  }

  const name = String(vendorName || DEFAULT_REIMBURSEMENT_VENDOR_NAME).trim();
  if (!vendorName) {
    return requireExistingVendor({ vendorId: reimbursementVendorId() });
  }
  const vendor = firstQueryRow(
    await qboQuery(
      `SELECT Id, DisplayName, Active FROM Vendor WHERE DisplayName = '${sqlSafe(name)}' MAXRESULTS 1`
    ),
    'Vendor'
  );
  if (!vendor?.Id) {
    throw new Error(`Vendor "${name}" was not found in QuickBooks. This tool does not create vendors.`);
  }
  if (vendor.Active === false) {
    throw new Error(`Vendor ${vendor.DisplayName || name} is inactive in QuickBooks`);
  }
  return vendor;
}

/** Look up an existing account by Id. Never creates an account. */
async function requireExistingAccount(accountId) {
  if (!accountId) throw new Error('expenseAccountId is required');
  const account = firstQueryRow(
    await qboQuery(
      `SELECT Id, Name, AccountType, Active FROM Account WHERE Id = '${sqlSafe(accountId)}'`
    ),
    'Account'
  );
  if (!account?.Id) {
    throw new Error(
      `QuickBooks account ${accountId} was not found. This tool does not create accounts.`
    );
  }
  if (account.Active === false) {
    throw new Error(`Account ${account.Name || accountId} is inactive in QuickBooks`);
  }
  return account;
}

function normalizePayableLines(lines, { txnDate, allowNegative }) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('lines must include at least one amount, expense account, description, and date');
  }
  return lines.map((line, index) => {
    const n = index + 1;
    const amount = moneyAmount(line?.amount, `Line ${n} amount`);
    if (!allowNegative && amount < 0) {
      throw new Error(
        `Line ${n} amount is negative. Record a credit with a VendorCredit, not an unpaid Bill.`
      );
    }
    const expenseAccountId = line?.expenseAccountId || line?.categoryAccountId;
    if (!expenseAccountId) throw new Error(`Line ${n} expenseAccountId is required`);
    const description = String(line?.description || '').trim();
    if (!description) throw new Error(`Line ${n} description is required`);
    const date = isoDate(line?.date || line?.txnDate || txnDate, `Line ${n} date`);
    return {
      amount: allowNegative ? Math.abs(amount) : amount,
      expenseAccountId: String(expenseAccountId),
      description,
      date,
    };
  });
}

function groupLinesByDate(lines) {
  const groups = new Map();
  for (const line of lines) {
    const list = groups.get(line.date) || [];
    list.push(line);
    groups.set(line.date, list);
  }
  return [...groups.entries()];
}

async function payableLinesPayload(lines) {
  const payload = [];
  for (const line of lines) {
    const account = await requireExistingAccount(line.expenseAccountId);
    payload.push({
      Amount: line.amount,
      DetailType: 'AccountBasedExpenseLineDetail',
      Description: line.description,
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: String(account.Id), name: account.Name },
      },
    });
  }
  return payload;
}

function summarizeBill(bill, vendor) {
  const totalAmt = bill?.TotalAmt ?? null;
  const balance = bill?.Balance ?? null;
  return {
    id: bill?.Id || null,
    syncToken: bill?.SyncToken ?? null,
    txnDate: bill?.TxnDate || null,
    dueDate: bill?.DueDate || null,
    totalAmt,
    balance,
    unpaid: balance != null && totalAmt != null ? Number(balance) === Number(totalAmt) : null,
    vendor: bill?.VendorRef?.name || vendor?.DisplayName || null,
    vendorId: bill?.VendorRef?.value || vendor?.Id || null,
    privateNote: bill?.PrivateNote || null,
    status: bill?.Id ? 'created' : 'unknown',
  };
}

function summarizeVendorCredit(credit, vendor) {
  return {
    id: credit?.Id || null,
    syncToken: credit?.SyncToken ?? null,
    txnDate: credit?.TxnDate || null,
    totalAmt: credit?.TotalAmt ?? null,
    balance: credit?.Balance ?? null,
    vendor: credit?.VendorRef?.name || vendor?.DisplayName || null,
    vendorId: credit?.VendorRef?.value || vendor?.Id || null,
    privateNote: credit?.PrivateNote || null,
    status: credit?.Id ? 'created' : 'unknown',
  };
}

/**
 * Create an unpaid QBO Bill (A/P) for an existing vendor.
 * Does not pay the bill and does not create a BillPayment.
 */
export async function postQboUnpaidBill({
  vendorId,
  vendorName,
  txnDate,
  dueDate,
  memo,
  lines,
} = {}) {
  const tokens = await getValidAccessToken();
  const vendor = await requireExistingVendor({ vendorId, vendorName });
  const normalized = normalizePayableLines(lines, { txnDate, allowNegative: false });
  const created = [];

  for (const [date, dateLines] of groupLinesByDate(normalized)) {
    const payload = {
      VendorRef: { value: String(vendor.Id), name: vendor.DisplayName },
      TxnDate: date,
      PrivateNote: memo || undefined,
      Line: await payableLinesPayload(dateLines),
    };
    if (dueDate) payload.DueDate = isoDate(dueDate, 'dueDate');

    const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/bill`, {
      body: payload,
    });
    created.push(summarizeBill(data?.Bill, vendor));
  }

  return created.length === 1 ? created[0] : { count: created.length, bills: created };
}

/**
 * Create a QBO VendorCredit against an existing vendor.
 * Line amounts may be negative (a credit); QuickBooks stores the credit as a positive total.
 * Does not apply the credit to a bill and does not create a BillPayment.
 */
export async function postQboVendorCredit({
  vendorId,
  vendorName,
  txnDate,
  memo,
  lines,
} = {}) {
  const tokens = await getValidAccessToken();
  const vendor = await requireExistingVendor({ vendorId, vendorName });
  const normalized = normalizePayableLines(lines, { txnDate, allowNegative: true });
  const created = [];

  for (const [date, dateLines] of groupLinesByDate(normalized)) {
    const payload = {
      VendorRef: { value: String(vendor.Id), name: vendor.DisplayName },
      TxnDate: date,
      PrivateNote: memo || undefined,
      Line: await payableLinesPayload(dateLines),
    };

    const data = await qboRequest('POST', `/v3/company/${tokens.realmId}/vendorcredit`, {
      body: payload,
    });
    created.push(summarizeVendorCredit(data?.VendorCredit, vendor));
  }

  return created.length === 1 ? created[0] : { count: created.length, vendorCredits: created };
}

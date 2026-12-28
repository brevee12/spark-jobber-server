/**
 * Mocked QuickBooks reads and deletes for purchases, deposits, bills, and vendor credits.
 * Run: node src/services/qboDeleteTransaction.test.js
 * Does not call live QuickBooks.
 */
import { deleteQboTransaction, getQboTransaction } from './qbo.js';
import { callTool, toolDefinitions } from '../mcp/tools.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

process.env.QBO_ACCESS_TOKEN = 'test-access';
process.env.QBO_REFRESH_TOKEN = 'test-refresh';
process.env.QBO_REALM_ID = 'realm-1';
process.env.QBO_EXPIRES_AT = String(Date.now() + 60 * 60 * 1000);
process.env.QBO_ENVIRONMENT = 'sandbox';

const credit = {
  Id: '19176',
  SyncToken: '0',
  TxnDate: '2026-12-26',
  TotalAmt: 424.7,
  Balance: 424.7,
  VendorRef: { value: '12', name: 'Reimbursement Brennan' },
  PrivateNote: 'Vendor credit 2026-12-26. Business-purchased trim and baseboard.',
  Line: [
    {
      Amount: 424.7,
      Description: 'Business-Purchased Trim & Baseboard',
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: '16', name: 'Job Supplies' },
      },
    },
  ],
};

const bill = {
  Id: '19175',
  SyncToken: '0',
  TxnDate: '2026-12-26',
  DueDate: '2026-12-26',
  TotalAmt: 2753.24,
  Balance: 2753.24,
  VendorRef: { value: '12', name: 'Reimbursement Brennan' },
  PrivateNote: 'Owner reimbursement 2026-12-26. Unpaid.',
  Line: [
    {
      Amount: 895,
      Description: 'Mower Deck',
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: '110', name: 'Small Tools & Equipment' },
      },
    },
  ],
};

const purchase = {
  Id: '18001',
  SyncToken: '2',
  TxnDate: '2026-12-20',
  TotalAmt: 42.15,
  EntityRef: { value: '9', name: 'Sherwin-Williams' },
  PrivateNote: 'Paint supplies',
  Line: [
    {
      Amount: 42.15,
      Description: 'Primer',
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: '16', name: 'Job Supplies' },
      },
    },
  ],
};

const deposit = {
  Id: '18002',
  SyncToken: '1',
  TxnDate: '2026-12-21',
  TotalAmt: 1500,
  PrivateNote: 'Customer payment',
  Line: [
    {
      Amount: 1500,
      Description: 'Invoice payment',
      DetailType: 'DepositLineDetail',
      DepositLineDetail: {
        AccountRef: { value: '4', name: 'Undeposited Funds' },
      },
    },
  ],
};

const records = {
  vendorcredit: { '19176': credit },
  bill: { '19175': bill },
  purchase: { '18001': purchase },
  deposit: { '18002': deposit },
};

const keys = {
  vendorcredit: 'VendorCredit',
  bill: 'Bill',
  purchase: 'Purchase',
  deposit: 'Deposit',
};

const requests = [];
const originalFetch = globalThis.fetch;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function parseTxnUrl(href) {
  const match = href.match(/\/v3\/company\/realm-1\/(vendorcredit|bill|purchase|deposit)(?:\/([^?]+))?/);
  if (!match) return null;
  return { type: match[1], id: match[2] || null };
}

globalThis.fetch = async (url, opts = {}) => {
  const href = String(url);
  const method = String(opts.method || 'GET').toUpperCase();
  if (href.includes('oauth.platform.intuit.com') || href.includes('/oauth/')) {
    throw new Error(`unexpected token refresh in test: ${href}`);
  }

  const body = opts.body ? JSON.parse(opts.body) : null;
  requests.push({ method, href, body });

  const parsed = parseTxnUrl(href);
  if (!parsed) {
    throw new Error(`unexpected QBO call ${method} ${href}`);
  }

  if (method === 'GET' && parsed.id) {
    const record = records[parsed.type][parsed.id];
    if (!record) {
      return jsonResponse({ Fault: { Error: [{ Message: 'Object Not Found', code: '610' }] } }, 400);
    }
    return jsonResponse({ [keys[parsed.type]]: record });
  }

  if (method === 'POST' && href.includes('operation=delete') && body?.Id) {
    const record = records[parsed.type][body.Id];
    if (!record) {
      return jsonResponse({ Fault: { Error: [{ Message: 'Object Not Found', code: '610' }] } }, 400);
    }
    return jsonResponse({ [keys[parsed.type]]: { Id: body.Id, status: 'Deleted' } });
  }

  throw new Error(`unexpected QBO call ${method} ${href}`);
};

function deletePosts() {
  return requests.filter((r) => r.method === 'POST' && r.href.includes('operation=delete'));
}

try {
  const names = toolDefinitions.map((t) => t.name);
  assert(names.includes('qbo_get_transaction'), 'lists qbo_get_transaction');
  assert(names.includes('qbo_delete_transaction'), 'lists qbo_delete_transaction');

  const readCredit = await getQboTransaction({
    transactionId: '19176',
    transactionType: 'vendorcredit',
  });
  assertEq(readCredit.id, '19176', 'credit id');
  assertEq(readCredit.totalAmt, 424.7, 'credit amount');
  assertEq(readCredit.vendorId, '12', 'credit vendor');
  assertEq(readCredit.lines[0].description, 'Business-Purchased Trim & Baseboard', 'credit line');
  assertEq(readCredit.lines[0].account, 'Job Supplies', 'credit account');

  const mcpRead = await callTool('qbo_get_transaction', {
    transactionId: '19175',
    transactionType: 'bill',
  });
  assert(!mcpRead.isError, `MCP bill read failed: ${mcpRead.content?.[0]?.text || ''}`);
  const mcpBill = JSON.parse(mcpRead.content[0].text);
  assertEq(mcpBill.id, '19175', 'bill id');
  assertEq(mcpBill.totalAmt, 2753.24, 'bill total');
  assertEq(mcpBill.balance, 2753.24, 'bill balance');
  assertEq(mcpBill.unpaid, true, 'bill unpaid');

  const readPurchase = await getQboTransaction({
    transactionId: '18001',
    transactionType: 'purchase',
  });
  assertEq(readPurchase.id, '18001', 'purchase id');
  assertEq(readPurchase.totalAmt, 42.15, 'purchase amount');
  assertEq(readPurchase.vendor, 'Sherwin-Williams', 'purchase vendor');

  const readDeposit = await callTool('qbo_get_transaction', {
    transactionId: '18002',
    transactionType: 'deposit',
  });
  assert(!readDeposit.isError, `MCP deposit read failed: ${readDeposit.content?.[0]?.text || ''}`);
  const mcpDeposit = JSON.parse(readDeposit.content[0].text);
  assertEq(mcpDeposit.id, '18002', 'deposit id');
  assertEq(mcpDeposit.totalAmt, 1500, 'deposit amount');

  const deleted = await deleteQboTransaction({
    transactionId: '19176',
    transactionType: 'VendorCredit',
  });
  assertEq(deleted.id, '19176', 'deleted id');
  assertEq(deleted.transactionType, 'vendorcredit', 'deleted type');
  assertEq(deleted.status, 'Deleted', 'deleted status');

  const creditDelete = deletePosts().find((r) => r.href.includes('/vendorcredit'));
  assert(creditDelete, 'posted vendor credit delete');
  assertEq(creditDelete.body.Id, '19176', 'delete id');
  assertEq(creditDelete.body.SyncToken, '0', 'delete sync token');

  const mcpBillDelete = await callTool('qbo_delete_transaction', {
    transactionId: '19175',
    transactionType: 'bill',
  });
  assert(!mcpBillDelete.isError, `MCP bill delete failed: ${mcpBillDelete.content?.[0]?.text || ''}`);
  const deletedBill = JSON.parse(mcpBillDelete.content[0].text);
  assertEq(deletedBill.id, '19175', 'deleted bill id');
  assertEq(deletedBill.transactionType, 'bill', 'deleted bill type');
  const billDelete = deletePosts().find((r) => r.href.includes('/bill'));
  assert(billDelete, 'posted bill delete');
  assertEq(billDelete.body.SyncToken, '0', 'bill delete sync token');

  const deletedPurchase = await deleteQboTransaction({
    transactionId: '18001',
    transactionType: 'purchase',
  });
  assertEq(deletedPurchase.id, '18001', 'deleted purchase id');
  assertEq(deletedPurchase.transactionType, 'purchase', 'deleted purchase type');
  const purchaseDelete = deletePosts().find((r) => r.href.includes('/purchase'));
  assert(purchaseDelete, 'posted purchase delete');
  assertEq(purchaseDelete.body.SyncToken, '2', 'purchase delete sync token');

  const deletedDeposit = await deleteQboTransaction({
    transactionId: '18002',
    transactionType: 'deposit',
  });
  assertEq(deletedDeposit.id, '18002', 'deleted deposit id');
  assertEq(deletedDeposit.transactionType, 'deposit', 'deleted deposit type');
  const depositDelete = deletePosts().find((r) => r.href.includes('/deposit'));
  assert(depositDelete, 'posted deposit delete');
  assertEq(depositDelete.body.SyncToken, '1', 'deposit delete sync token');

  let badType = null;
  try {
    await deleteQboTransaction({ transactionId: '19176', transactionType: 'transfer' });
  } catch (err) {
    badType = err.message;
  }
  assert(/vendorcredit/.test(badType || ''), 'unsupported type refused');

  let missing = null;
  try {
    await getQboTransaction({ transactionId: '99999', transactionType: 'vendorcredit' });
  } catch (err) {
    missing = err.message;
  }
  assert(/Object Not Found|Could not load/.test(missing || ''), 'missing vendor credit refused');

  console.log('qboDeleteTransaction.test.js passed');
} finally {
  globalThis.fetch = originalFetch;
}

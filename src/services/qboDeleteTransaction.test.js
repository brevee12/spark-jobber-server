/**
 * Mocked QuickBooks reads and deletes for bills and vendor credits.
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

const requests = [];
const originalFetch = globalThis.fetch;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

globalThis.fetch = async (url, opts = {}) => {
  const href = String(url);
  const method = String(opts.method || 'GET').toUpperCase();
  if (href.includes('oauth.platform.intuit.com') || href.includes('/oauth/')) {
    throw new Error(`unexpected token refresh in test: ${href}`);
  }

  requests.push({ method, href, body: opts.body ? JSON.parse(opts.body) : null });

  if (method === 'GET' && href.includes('/vendorcredit/19176')) {
    return jsonResponse({ VendorCredit: credit });
  }
  if (method === 'GET' && href.includes('/bill/19175')) {
    return jsonResponse({ Bill: bill });
  }
  if (method === 'GET' && href.includes('/purchase/19176')) {
    return jsonResponse({ Fault: { Error: [{ Message: 'Object Not Found', code: '610' }] } }, 400);
  }
  if (
    method === 'POST' &&
    href.includes('/vendorcredit') &&
    href.includes('operation=delete')
  ) {
    return jsonResponse({ VendorCredit: { Id: '19176', status: 'Deleted' } });
  }
  if (method === 'POST' && href.includes('/bill') && href.includes('operation=delete')) {
    throw new Error('bill delete should not be called in this test');
  }

  throw new Error(`unexpected QBO call ${method} ${href}`);
};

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

  const deleted = await deleteQboTransaction({
    transactionId: '19176',
    transactionType: 'VendorCredit',
  });
  assertEq(deleted.id, '19176', 'deleted id');
  assertEq(deleted.transactionType, 'vendorcredit', 'deleted type');
  assertEq(deleted.status, 'Deleted', 'deleted status');

  const deleteCall = requests.find(
    (r) => r.method === 'POST' && r.href.includes('/vendorcredit') && r.href.includes('operation=delete')
  );
  assert(deleteCall, 'posted vendor credit delete');
  assertEq(deleteCall.body.Id, '19176', 'delete id');
  assertEq(deleteCall.body.SyncToken, '0', 'delete sync token');
  assert(
    requests.every((r) => !(r.method === 'POST' && r.href.includes('/bill'))),
    'did not delete the bill'
  );

  let badType = null;
  try {
    await deleteQboTransaction({ transactionId: '19176', transactionType: 'transfer' });
  } catch (err) {
    badType = err.message;
  }
  assert(/vendorcredit/.test(badType || ''), 'unsupported type refused');

  console.log('qboDeleteTransaction.test.js passed');
} finally {
  globalThis.fetch = originalFetch;
}

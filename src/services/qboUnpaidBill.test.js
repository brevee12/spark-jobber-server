/**
 * Mocked QuickBooks writes for unpaid bills and vendor credits.
 * Run: node src/services/qboUnpaidBill.test.js
 * Does not call live QuickBooks.
 */
import { postQboUnpaidBill, postQboVendorCredit } from './qbo.js';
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

const vendor = { Id: '12', DisplayName: 'Reimbursement Brennan', Active: true };
const accounts = {
  16: { Id: '16', Name: 'Job Supplies', AccountType: 'Cost of Goods Sold', Active: true },
  25: { Id: '25', Name: 'Uncategorized Expense', AccountType: 'Expense', Active: true },
};

const posts = [];
const originalFetch = globalThis.fetch;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function queryFromUrl(url) {
  return new URL(url).searchParams.get('query') || '';
}

globalThis.fetch = async (url, opts = {}) => {
  const href = String(url);
  const method = String(opts.method || 'GET').toUpperCase();
  if (href.includes('oauth.platform.intuit.com') || href.includes('/oauth/')) {
    throw new Error(`unexpected token refresh in test: ${href}`);
  }
  if (href.includes('/query')) {
    const sql = queryFromUrl(href);
    if (/FROM Vendor WHERE Id = '12'/.test(sql)) {
      return jsonResponse({ QueryResponse: { Vendor: [vendor] } });
    }
    if (/FROM Vendor WHERE Id = '99'/.test(sql)) {
      return jsonResponse({ QueryResponse: {} });
    }
    if (/FROM Vendor WHERE DisplayName = 'Reimbursement Brennan'/.test(sql)) {
      return jsonResponse({ QueryResponse: { Vendor: [vendor] } });
    }
    const accountMatch = sql.match(/FROM Account WHERE Id = '(\d+)'/);
    if (accountMatch) {
      const account = accounts[accountMatch[1]];
      return jsonResponse({ QueryResponse: account ? { Account: [account] } : {} });
    }
    throw new Error(`unexpected query: ${sql}`);
  }
  if (method === 'POST' && /\/bill(\?|$)/.test(href) && !href.includes('billpayment')) {
    const body = JSON.parse(opts.body);
    posts.push({ path: 'bill', body });
    const total = body.Line.reduce((sum, line) => sum + Number(line.Amount), 0);
    return jsonResponse({
      Bill: {
        Id: `bill-${posts.length}`,
        SyncToken: '0',
        TxnDate: body.TxnDate,
        DueDate: body.DueDate || body.TxnDate,
        TotalAmt: total,
        Balance: total,
        VendorRef: body.VendorRef,
        PrivateNote: body.PrivateNote || null,
      },
    });
  }
  if (method === 'POST' && href.includes('/vendorcredit')) {
    const body = JSON.parse(opts.body);
    posts.push({ path: 'vendorcredit', body });
    const total = body.Line.reduce((sum, line) => sum + Number(line.Amount), 0);
    return jsonResponse({
      VendorCredit: {
        Id: `vc-${posts.length}`,
        SyncToken: '0',
        TxnDate: body.TxnDate,
        TotalAmt: total,
        Balance: total,
        VendorRef: body.VendorRef,
        PrivateNote: body.PrivateNote || null,
      },
    });
  }
  throw new Error(`unexpected QBO call ${method} ${href}`);
};

try {
  {
    const names = toolDefinitions.map((t) => t.name);
    assert(names.includes('qbo_create_bill'), 'qbo_create_bill listed');
    assert(names.includes('qbo_create_vendor_credit'), 'qbo_create_vendor_credit listed');
    const billTool = toolDefinitions.find((t) => t.name === 'qbo_create_bill');
    assert(/unpaid Bill/i.test(billTool.description), 'bill tool says unpaid');
    assert(/BillPayment/.test(billTool.description), 'bill tool warns against paying');
  }

  posts.length = 0;
  const bill = await postQboUnpaidBill({
    memo: 'Owner reimbursement',
    lines: [
      {
        amount: 48.12,
        expenseAccountId: '16',
        description: 'Primer',
        date: '2026-11-04',
      },
      {
        amount: 22.5,
        expenseAccountId: '25',
        description: 'Tape',
        date: '2026-11-04',
      },
    ],
  });
  assertEq(posts.length, 1, 'one bill posted');
  assertEq(posts[0].path, 'bill', 'posted to bill');
  assertEq(posts[0].body.VendorRef.value, '12', 'default vendor id 12');
  assertEq(posts[0].body.VendorRef.name, 'Reimbursement Brennan', 'vendor name');
  assertEq(posts[0].body.TxnDate, '2026-11-04', 'bill date');
  assertEq(posts[0].body.Line.length, 2, 'two bill lines');
  assertEq(posts[0].body.Line[0].Amount, 48.12, 'first line amount');
  assertEq(posts[0].body.Line[0].AccountBasedExpenseLineDetail.AccountRef.value, '16', 'expense account');
  assertEq(posts[0].body.Line[0].Description, 'Primer', 'line description');
  assert(!posts[0].body.Balance, 'does not send a paid balance');
  assertEq(bill.unpaid, true, 'created bill is unpaid');
  assertEq(bill.balance, 70.62, 'balance equals total');
  assertEq(bill.vendorId, '12', 'returned vendor id');

  posts.length = 0;
  const split = await postQboUnpaidBill({
    lines: [
      { amount: 10, expenseAccountId: '16', description: 'Day one', date: '2026-11-01' },
      { amount: 15, expenseAccountId: '16', description: 'Day two', date: '2026-11-02' },
    ],
  });
  assertEq(posts.length, 2, 'different dates make two bills');
  assertEq(split.count, 2, 'split bill count');
  assertEq(posts[0].body.TxnDate, '2026-11-01', 'first split date');
  assertEq(posts[1].body.TxnDate, '2026-11-02', 'second split date');

  posts.length = 0;
  const credit = await postQboVendorCredit({
    lines: [
      {
        amount: -424.7,
        expenseAccountId: '16',
        description: 'Trim credit',
        date: '2026-11-06',
      },
    ],
  });
  assertEq(posts.length, 1, 'one vendor credit posted');
  assertEq(posts[0].path, 'vendorcredit', 'posted to vendorcredit');
  assertEq(posts[0].body.Line[0].Amount, 424.7, 'negative line stored as positive credit');
  assertEq(credit.totalAmt, 424.7, 'credit total');
  assertEq(credit.vendor, 'Reimbursement Brennan', 'credit vendor');

  posts.length = 0;
  let missingAccount = null;
  try {
    await postQboUnpaidBill({
      lines: [{ amount: 9, expenseAccountId: '999', description: 'Missing', date: '2026-11-04' }],
    });
  } catch (err) {
    missingAccount = err.message;
  }
  assert(/does not create accounts/.test(missingAccount || ''), 'missing account refused');
  assertEq(posts.length, 0, 'no bill posted for missing account');

  posts.length = 0;
  let missingVendor = null;
  try {
    await postQboUnpaidBill({
      vendorId: '99',
      lines: [{ amount: 9, expenseAccountId: '16', description: 'No vendor', date: '2026-11-04' }],
    });
  } catch (err) {
    missingVendor = err.message;
  }
  assert(/does not create vendors/.test(missingVendor || ''), 'missing vendor refused');
  assertEq(posts.length, 0, 'no bill posted for missing vendor');

  posts.length = 0;
  let negativeBill = null;
  try {
    await postQboUnpaidBill({
      lines: [{ amount: -424.7, expenseAccountId: '16', description: 'Trim', date: '2026-11-06' }],
    });
  } catch (err) {
    negativeBill = err.message;
  }
  assert(/VendorCredit/.test(negativeBill || ''), 'negative bill line refused');
  assertEq(posts.length, 0, 'no bill posted for negative line');

  posts.length = 0;
  const mcpBill = await callTool('qbo_create_bill', {
    lines: [{ amount: 5, expenseAccountId: '16', description: 'MCP bill', date: '2026-11-07' }],
  });
  assert(!mcpBill.isError, `MCP bill call failed: ${mcpBill.content?.[0]?.text || ''}`);
  const mcpBillBody = JSON.parse(mcpBill.content[0].text);
  assertEq(mcpBillBody.unpaid, true, 'MCP bill unpaid');
  assertEq(posts[0].path, 'bill', 'MCP posted bill');

  posts.length = 0;
  const mcpCredit = await callTool('qbo_create_vendor_credit', {
    lines: [{ amount: -12.34, expenseAccountId: '16', description: 'MCP credit', date: '2026-11-08' }],
  });
  assert(!mcpCredit.isError, `MCP credit call failed: ${mcpCredit.content?.[0]?.text || ''}`);
  const mcpCreditBody = JSON.parse(mcpCredit.content[0].text);
  assertEq(mcpCreditBody.totalAmt, 12.34, 'MCP credit total');
  assertEq(posts[0].path, 'vendorcredit', 'MCP posted vendor credit');

  assert(
    posts.every((p) => p.path !== 'billpayment'),
    'never posted a BillPayment'
  );

  console.log('qboUnpaidBill.test.js passed');
} finally {
  globalThis.fetch = originalFetch;
}

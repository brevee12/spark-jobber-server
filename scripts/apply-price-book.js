/**
 * Save the confirmed December 7, 2026 price book updates in Jobber.
 *
 * Dry run (default) lists each selling-price change.
 *   node scripts/apply-price-book.js
 * Save them:
 *   node scripts/apply-price-book.js --apply
 *
 * Uses a local Jobber token when one is present. Otherwise it uses the live
 * MCP (JOBBER_MCP_URL), which can edit prices only after this code is deployed.
 * Does not change unit costs, and does not change prices already on quotes, jobs, or invoices.
 */
import { editProduct, listProducts } from '../jobber/client.js';
import { applyPriceEdit, planPriceBookEdits } from '../src/services/priceBookUpdate.js';

const apply = process.argv.includes('--apply');
const mcpUrl = process.env.JOBBER_MCP_URL || 'https://spark-jobber-server.onrender.com/mcp';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withThrottle(fn) {
  let last;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (!/throttl/i.test(String(err?.message || err)) || attempt === 6) throw err;
      await sleep(15000 * attempt);
    }
  }
  throw last;
}

async function mcp(actions) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'jobber_batch', arguments: { actions } },
    }),
  });
  const raw = await res.text();
  const line = raw.split('\n').filter((entry) => entry.startsWith('data: ')).at(-1);
  if (!line) throw new Error(raw.slice(0, 500) || `MCP HTTP ${res.status}`);
  const payload = JSON.parse(line.slice(6));
  const block = payload.result || payload.error;
  if (payload.error) throw new Error(payload.error.message || 'MCP error');
  if (block?.isError) {
    throw new Error(block.content?.[0]?.text || 'MCP tool error');
  }
  const text = block?.content?.[0]?.text;
  if (!text) throw new Error('MCP returned no content');
  return JSON.parse(text);
}

let viaMcp = false;

async function loadProducts() {
  try {
    return await listProducts();
  } catch (err) {
    if (!/not connected/i.test(err.message)) throw err;
    viaMcp = true;
    const batch = await withThrottle(() => mcp([{ op: 'list_products' }]));
    const row = batch.results?.[0];
    if (!row?.ok) throw new Error(row?.error || 'list_products failed');
    return row.data.products || [];
  }
}

async function editOne(input) {
  if (!viaMcp) {
    try {
      return await withThrottle(() => editProduct(input));
    } catch (err) {
      if (!/not connected/i.test(err.message)) throw err;
      viaMcp = true;
    }
  }
  const batch = await withThrottle(() =>
    mcp([
      {
        op: 'edit_product',
        productId: input.productId,
        unitPrice: input.unitPrice,
        ...(input.markup == null ? {} : { markup: input.markup }),
      },
    ])
  );
  const row = batch.results?.[0];
  if (!row?.ok) throw new Error(row?.error || 'edit_product failed');
  return row.data;
}

const products = await loadProducts();
const edits = planPriceBookEdits(products);
console.log(viaMcp ? `Catalog read from ${mcpUrl}` : 'Catalog read with the local Jobber token');

for (const row of edits) {
  const markup = row.markup == null ? '' : `  markup ${row.markup}%`;
  const state = row.samePrice ? ' (price already matches)' : '';
  console.log(`${row.name}: $${row.currentPrice} -> $${row.unitPrice}${markup}${state}`);
}

if (!apply) {
  console.log(`Dry run. ${edits.length} catalog items. Re-run with --apply to save them in Jobber.`);
  process.exit(0);
}

for (const row of edits) {
  const saved = await applyPriceEdit(editOne, row);
  const note = saved.corrected ? ' (price reset after markup rounding)' : '';
  console.log(`saved ${saved.name} at $${saved.unitPrice}${note}`);
}

console.log(`Saved ${edits.length} catalog prices.`);

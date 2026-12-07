/**
 * Catalog price edits: Jobber input shape and the confirmed 1.5 price list.
 * Run: node src/services/priceBookUpdate.test.js
 */
import { buildProductEditInput, editProduct } from '../../jobber/client.js';
import {
  MARKUP_15,
  PRICE_BOOK_UPDATES,
  applyPriceEdit,
  planPriceBookEdits,
} from './priceBookUpdate.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

{
  const input = buildProductEditInput({ unitPrice: 65.4, markup: 50 });
  assert(input.defaultUnitCost === 65.4, 'selling price maps to defaultUnitCost');
  assert(input.markup === 50, 'markup is a percentage');
  assert(!('internalUnitCost' in input), 'unit cost is not part of a price edit');
}

{
  const input = buildProductEditInput({ unitPrice: 65 });
  assert(input.defaultUnitCost === 65 && !('markup' in input), 'labor price has no markup');
}

{
  let threw = false;
  try {
    buildProductEditInput({ unitPrice: -1 });
  } catch (err) {
    threw = /non-negative/.test(err.message);
  }
  assert(threw, 'negative price is rejected');
}

{
  let threw = false;
  try {
    buildProductEditInput({});
  } catch (err) {
    threw = /unitPrice or markup/.test(err.message);
  }
  assert(threw, 'empty edit is rejected');
}

{
  let query = '';
  let variables = null;
  const saved = await editProduct({
    productId: 'prod-1',
    unitPrice: 86,
    markup: 50,
    graphql: async (q, vars) => {
      query = q;
      variables = vars;
      return {
        productsAndServicesEdit: {
          productOrService: { id: 'prod-1', name: 'Emerald Interior - Matte', defaultUnitCost: 86, markup: 50 },
          userErrors: [],
        },
      };
    },
  });
  assert(query.includes('productsAndServicesEdit'), 'uses the product edit mutation');
  assert(!query.includes('internalUnitCost'), 'edit query does not touch unit cost');
  assert(variables.productId === 'prod-1', 'product id');
  assert(variables.input.defaultUnitCost === 86 && variables.input.markup === 50, 'edit variables');
  assert(saved.unitPrice === 86 && saved.markup === 50 && saved.name === 'Emerald Interior - Matte', 'mapped result');
}

{
  let threw = false;
  try {
    await editProduct({
      productId: 'prod-1',
      unitPrice: 65,
      graphql: async () => ({
        productsAndServicesEdit: { userErrors: [{ message: 'not found', path: ['id'] }] },
      }),
    });
  } catch (err) {
    threw = err.message === 'not found';
  }
  assert(threw, 'userErrors fail the edit');
}

{
  let threw = false;
  try {
    await editProduct({ unitPrice: 65, graphql: async () => ({}) });
  } catch (err) {
    threw = /productId is required/.test(err.message);
  }
  assert(threw, 'product id is required');
}

const expected = new Map([
  ['1 Labor', 65],
  ['Cashmere - Egg-Shel', 65.4],
  ['Cashmere - Flat', 62.4],
  ['Cashmere - Low Lustre', 65.4],
  ['Cashmere - Med Lustre', 71.4],
  ['CHB - Flat', 34.49],
  ['Duration Exterior - Flat', 82.02],
  ['Duration Home - Flat', 76.43],
  ['Duration Home - Satin', 80.93],
  ['Duration Home - Semi-Gloss', 85.43],
  ['Emerald Exterior - Flat', 92.4],
  ['Emerald Exterior - Satin', 95.4],
  ['Emerald Interior - Matte', 86],
  ['Emerald Interior - Satin', 89],
  ['Emerald Urethane Trim Enamel - Gloss', 98.55],
  ['Emerald Urethane Trim Enamel Satin', 92.55],
  ['Emerald Urethane Trim Enamel Semi-Gloss', 95.55],
  ['Exterior Oil-Based Primer', 56.18],
  ['ProClassic - Satin', 77.04],
  ['ProClassic - Semi-Gloss', 80.04],
  ['PVA Drywall Primer', 20.96],
  ['Rymar', 210],
  ['Sher-Cryl Semi-Gloss', 94.41],
  ['SuperPaint Exterior - Flat', 68.93],
  ['SuperPaint Exterior - Satin', 71.93],
  ['SuperPaint Interior - Flat', 63.9],
  ['SuperPaint Interior - Satin', 66.9],
  ['SuperPaint Interior Semi-gloss', 69.9],
  ['Symmetry Satin', 112.28],
]);

assert(PRICE_BOOK_UPDATES.length === 29, '29 confirmed updates');
assert(MARKUP_15 === 50, '1.5 multiplier is a 50 percent markup');
for (const row of PRICE_BOOK_UPDATES) {
  assert(expected.get(row.name) === row.unitPrice, `${row.name} price`);
  if (row.name === '1 Labor') assert(row.markup == null, 'labor has no markup');
  else assert(row.markup === 50, `${row.name} markup is 50`);
}
for (const stay of ['ProMar 400 Low Sheen', 'Trash Disposal', 'TZ 50 Lift', 'Duration Exterior - Satin']) {
  assert(!PRICE_BOOK_UPDATES.some((row) => row.name === stay), `${stay} stays unchanged`);
}

{
  const products = [
    ...PRICE_BOOK_UPDATES.map((row, i) => ({ id: `id-${i}`, name: row.name, unitPrice: 1 })),
    { id: 'keep', name: 'ProMar 400 Low Sheen', unitPrice: 58.44 },
    { id: 'trash', name: 'Trash Disposal', unitPrice: 250 },
  ];
  const plan = planPriceBookEdits(products);
  assert(plan.length === 29, 'plan is only the confirmed rows');
  assert(plan[0].productId === 'id-0' && plan[0].name === '1 Labor' && plan[0].markup == null, 'labor plan');
  assert(!plan.some((row) => row.name === 'ProMar 400 Low Sheen' || row.name === 'Trash Disposal'), 'kept items are not edited');
  const matte = plan.find((row) => row.name === 'Emerald Interior - Matte');
  assert(matte.unitPrice === 86 && matte.markup === 50 && matte.samePrice === false, 'matte plan');
}

{
  let threw = false;
  try {
    planPriceBookEdits([{ id: 'x', name: '1 Labor', unitPrice: 55 }]);
  } catch (err) {
    threw = /Catalog is missing: Cashmere - Egg-Shel/.test(err.message);
  }
  assert(threw, 'missing catalog names abort the plan');
}

{
  let threw = false;
  try {
    planPriceBookEdits([
      { id: 'a', name: '1 Labor', unitPrice: 55 },
      { id: 'b', name: '1 Labor', unitPrice: 55 },
    ]);
  } catch (err) {
    threw = /Duplicate catalog name "1 Labor"/.test(err.message);
  }
  assert(threw, 'duplicate names abort the plan');
}

{
  const calls = [];
  const saved = await applyPriceEdit(
    async (input) => {
      calls.push(input);
      if (calls.length === 1) return { id: 'p', name: 'Rymar', unitPrice: 210.01, markup: 50 };
      return { id: 'p', name: 'Rymar', unitPrice: 210, markup: 50 };
    },
    { productId: 'p', name: 'Rymar', unitPrice: 210, markup: 50 }
  );
  assert(calls.length === 2, 'retries when markup moves the price');
  assert(calls[1].markup == null && calls[1].unitPrice === 210, 'retry is price only');
  assert(saved.corrected === true && saved.unitPrice === 210, 'corrected price');
}

{
  let threw = false;
  try {
    await applyPriceEdit(
      async () => ({ id: 'p', name: '1 Labor', unitPrice: 55 }),
      { productId: 'p', name: '1 Labor', unitPrice: 65 }
    );
  } catch (err) {
    threw = /saved at 55, expected 65/.test(err.message);
  }
  assert(threw, 'a price that does not stick is an error');
}

console.log('priceBookUpdate.test.js: all assertions passed');

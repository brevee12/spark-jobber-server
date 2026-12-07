/**
 * Confirmed catalog price updates from the December 7, 2026 price book export.
 * Selling price is cost × 1.5, rounded to the cent, when that is higher than
 * the current price. 1 Labor is set to $65 with no markup (its cost is 0).
 * Items already above 1.5, flat rates, and items with no cost are not listed.
 */

/** Jobber markup percentage for a 1.5 multiplier (price = cost × 1.5). */
export const MARKUP_15 = 50;

export const PRICE_BOOK_UPDATES = [
  { name: '1 Labor', unitPrice: 65 },
  { name: 'Cashmere - Egg-Shel', unitPrice: 65.4, markup: MARKUP_15 },
  { name: 'Cashmere - Flat', unitPrice: 62.4, markup: MARKUP_15 },
  { name: 'Cashmere - Low Lustre', unitPrice: 65.4, markup: MARKUP_15 },
  { name: 'Cashmere - Med Lustre', unitPrice: 71.4, markup: MARKUP_15 },
  { name: 'CHB - Flat', unitPrice: 34.49, markup: MARKUP_15 },
  { name: 'Duration Exterior - Flat', unitPrice: 82.02, markup: MARKUP_15 },
  { name: 'Duration Home - Flat', unitPrice: 76.43, markup: MARKUP_15 },
  { name: 'Duration Home - Satin', unitPrice: 80.93, markup: MARKUP_15 },
  { name: 'Duration Home - Semi-Gloss', unitPrice: 85.43, markup: MARKUP_15 },
  { name: 'Emerald Exterior - Flat', unitPrice: 92.4, markup: MARKUP_15 },
  { name: 'Emerald Exterior - Satin', unitPrice: 95.4, markup: MARKUP_15 },
  { name: 'Emerald Interior - Matte', unitPrice: 86, markup: MARKUP_15 },
  { name: 'Emerald Interior - Satin', unitPrice: 89, markup: MARKUP_15 },
  { name: 'Emerald Urethane Trim Enamel - Gloss', unitPrice: 98.55, markup: MARKUP_15 },
  { name: 'Emerald Urethane Trim Enamel Satin', unitPrice: 92.55, markup: MARKUP_15 },
  { name: 'Emerald Urethane Trim Enamel Semi-Gloss', unitPrice: 95.55, markup: MARKUP_15 },
  { name: 'Exterior Oil-Based Primer', unitPrice: 56.18, markup: MARKUP_15 },
  { name: 'ProClassic - Satin', unitPrice: 77.04, markup: MARKUP_15 },
  { name: 'ProClassic - Semi-Gloss', unitPrice: 80.04, markup: MARKUP_15 },
  { name: 'PVA Drywall Primer', unitPrice: 20.96, markup: MARKUP_15 },
  { name: 'Rymar', unitPrice: 210, markup: MARKUP_15 },
  { name: 'Sher-Cryl Semi-Gloss', unitPrice: 94.41, markup: MARKUP_15 },
  { name: 'SuperPaint Exterior - Flat', unitPrice: 68.93, markup: MARKUP_15 },
  { name: 'SuperPaint Exterior - Satin', unitPrice: 71.93, markup: MARKUP_15 },
  { name: 'SuperPaint Interior - Flat', unitPrice: 63.9, markup: MARKUP_15 },
  { name: 'SuperPaint Interior - Satin', unitPrice: 66.9, markup: MARKUP_15 },
  { name: 'SuperPaint Interior Semi-gloss', unitPrice: 69.9, markup: MARKUP_15 },
  { name: 'Symmetry Satin', unitPrice: 112.28, markup: MARKUP_15 },
];

export function pricesMatch(actual, expected) {
  return Math.abs(Number(actual) - Number(expected)) <= 0.001;
}

/**
 * Match confirmed updates to catalog rows by exact name.
 * Throws if a name is missing or duplicated so a partial write cannot start.
 */
export function planPriceBookEdits(products, updates = PRICE_BOOK_UPDATES) {
  const byName = new Map();
  for (const product of products || []) {
    if (byName.has(product.name)) {
      throw new Error(`Duplicate catalog name "${product.name}"`);
    }
    byName.set(product.name, product);
  }

  const missing = [];
  const edits = [];
  for (const update of updates) {
    const product = byName.get(update.name);
    if (!product?.id) {
      missing.push(update.name);
      continue;
    }
    const current = Number(product.unitPrice);
    edits.push({
      productId: product.id,
      name: product.name,
      unitPrice: update.unitPrice,
      markup: update.markup,
      currentPrice: Number.isFinite(current) ? current : null,
      samePrice: Number.isFinite(current) && pricesMatch(current, update.unitPrice),
    });
  }
  if (missing.length) {
    throw new Error(`Catalog is missing: ${missing.join(', ')}`);
  }
  return edits;
}

/**
 * Save one planned edit. If Jobber recomputes the price from markup and misses
 * the rounded selling price, save the selling price again on its own.
 */
export async function applyPriceEdit(edit, planned) {
  const first = await edit({
    productId: planned.productId,
    unitPrice: planned.unitPrice,
    markup: planned.markup,
  });
  if (pricesMatch(first?.unitPrice, planned.unitPrice)) {
    return { ...first, corrected: false };
  }
  if (planned.markup == null) {
    throw new Error(`${planned.name} saved at ${first?.unitPrice}, expected ${planned.unitPrice}`);
  }
  const second = await edit({
    productId: planned.productId,
    unitPrice: planned.unitPrice,
  });
  if (!pricesMatch(second?.unitPrice, planned.unitPrice)) {
    throw new Error(`${planned.name} saved at ${second?.unitPrice}, expected ${planned.unitPrice}`);
  }
  return { ...second, corrected: true };
}

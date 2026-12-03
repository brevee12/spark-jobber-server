/**
 * Parse the text of a Sherwin-Williams invoice packet.
 * Quantity and can size are on these invoices. QuickBooks does not store them.
 * On these invoices the QTY column is already gallons for a GALLON or 5 GAL
 * line. "5 GAL" is the package, not a multiplier: qty 10 of a 5 GAL item is
 * 10 gallons. A quart is a quarter gallon. A negative price is a return.
 * Brushes, pails, and tubes are not gallons.
 * A line that starts with "Color:" is the color of the gallon above it.
 * The tint formula under that line is not a color and not a product.
 */

const PAINT_SIZES = [
  ['5 GAL', 1],
  ['GALLON', 1],
  ['QUART', 0.25],
  ['PINT', 0.125],
];

export function parseProductLine(line) {
  const match = String(line || '').match(
    /^(\d{3,4}-\d{3,5})\s+(.+?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)$/
  );
  if (!match) return null;
  const rest = match[2];
  const size = PAINT_SIZES.find(([label]) => rest.startsWith(`${label} `));
  const qty = Number(match[3]);
  const value = Number(match[5]);
  const sign = value < 0 ? -1 : 1;
  const body = size ? rest.slice(size[0].length).trim() : rest;
  const productMatch = body.match(/^(\S+)\s+(.+)$/);
  const gallons = size ? Math.round(sign * Math.abs(qty) * size[1] * 100) / 100 : null;
  return {
    salesNumber: match[1],
    size: size ? size[0] : null,
    product: productMatch?.[1] || null,
    description: productMatch?.[2] || body,
    qty: sign * Math.abs(qty),
    gallons,
    value,
  };
}

function invoiceGallons(lines) {
  const paint = lines.filter((line) => line.gallons != null);
  if (!paint.length) return lines.length ? 0 : null;
  return Math.round(paint.reduce((sum, line) => sum + line.gallons, 0) * 100) / 100;
}

/** The color name on a Sherwin line. The tint formula under it is not the color. */
export function colorFromLine(line) {
  const text = String(line || '').trim();
  const labeled = text.match(/^(?:Color|Custom):\s*(.+)$/i);
  if (labeled) {
    const color = labeled[1]
      .split(/\b(?:Location:|CCE\*|BAC Blend|Sher-Color|Thank You|SUBTOTAL)/i)[0]
      .replace(/\s+/g, ' ')
      .trim();
    return color || null;
  }
  return null;
}

/** A return often prints the color name alone on the next line. */
function bareReturnColor(line) {
  const text = String(line || '').trim();
  if (!/^[A-Za-z][A-Za-z ]{2,40}$/.test(text)) return null;
  if (/^(thank you|original|page|sales|invoice|account|charge|cash|subtotal|receipt)$/i.test(text)) {
    return null;
  }
  return text;
}

function productLines(part) {
  const parsed = [];
  let pending = null;
  for (const raw of String(part || '').split('\n')) {
    const text = raw.trim();
    if (!text) continue;
    const inline = text.match(/^(.*\s-?\d+\.\d{2})\s+((?:Color|Custom):.+)$/i);
    const product = parseProductLine(inline ? inline[1].trim() : text);
    if (product) {
      if (inline) product.color = colorFromLine(inline[2]);
      pending = product;
      parsed.push(product);
      continue;
    }
    const color = colorFromLine(text);
    if (color && pending && !pending.color) pending.color = color;
    else if (pending && !pending.color && pending.value < 0) {
      const named = bareReturnColor(text);
      if (named) pending.color = named;
    }
  }
  return parsed;
}

function sameProduct(a, b) {
  return (
    a.salesNumber === b.salesNumber &&
    a.qty === b.qty &&
    a.value === b.value &&
    a.description === b.description
  );
}

export function parseSherwinInvoiceText(text) {
  const parts = String(text || '').split(/(?=ACCOUNT:)/);
  const byDoc = new Map();

  for (const part of parts) {
    const docNumber = part.match(/No\.\s+(\d{10,})/)?.[1];
    if (!docNumber) continue;
    const po = part.match(/PO#[ \t]*([A-Za-z0-9-]+)/)?.[1] || null;
    const jobNumber = po && /^\d{4,6}$/.test(po) ? po : null;
    const dateMatch = part.match(/DATE:[ \t]*(\d{2})\/(\d{2})\/(\d{4})/);
    const date = dateMatch ? `${dateMatch[3]}-${dateMatch[1]}-${dateMatch[2]}` : null;
    const amountMatch = part.match(/(?:CHARGE|CASH)[ \t]+\$([0-9,]+\.\d{2})/);
    const amount = amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : null;
    const lines = productLines(part);

    const prev = byDoc.get(docNumber);
    if (!prev) {
      byDoc.set(docNumber, { docNumber, po, jobNumber, date, amount, lines });
      continue;
    }
    for (const line of lines) {
      const existing = prev.lines.find((item) => sameProduct(item, line));
      if (!existing) prev.lines.push(line);
      else if (!existing.color && line.color) existing.color = line.color;
    }
    if (prev.amount == null) prev.amount = amount;
    if (!prev.jobNumber && jobNumber) {
      prev.jobNumber = jobNumber;
      prev.po = po;
    }
  }

  return [...byDoc.values()].map((invoice) => ({
    ...invoice,
    gallons: invoiceGallons(invoice.lines),
  }));
}

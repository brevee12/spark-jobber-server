/**
 * Run: node src/services/sherwinInvoices.test.js
 */
import { parseSherwinInvoiceText } from './sherwinInvoices.js';

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const text = `
ACCOUNT: 4206-8703-0
INVOICE
No. 02424154851026
PO# 26095
DATE: 10/01/2026
6502-05669 5 GAL B42B81 WB DF FL BLACK 10 24.45 244.50
CHARGE $261.62
ACCOUNT: 4206-8703-0
INVOICE
No. 11111111111111
PO# SHOP
DATE: 09/01/2026
6508-93746 EACH EASY SAND 5 3LB BAG 1 10.99 10.99
CHARGE $11.76
ACCOUNT: 4206-8703-0
INVOICE
No. 22222222222222
PO#
DATE: 08/01/2026
6501-32764 GALLON B28W8111 PREM W&W PRM WHITE 2 -42.95 -85.90
104-0351 GALLON A15T5 WDSCPS ST EXT STN 1 48.45 48.45
6513-52916 QUART K37T3754 EMERALD UTE SA UD 1 32.45 32.45
CASH $10.00
ACCOUNT: 4206-8703-0
INVOICE
No. 02424154851026
PO# 26095
DATE: 10/01/2026
02 of 02
`;

const maasdam = `
ACCOUNT: 1
INVOICE
No. 10000000000001
PO# 26095
DATE: 10/01/2026
6502-05669 5 GAL B42B81 WB DF FL BLACK 10 24.45 244.50
CHARGE $261.62
ACCOUNT: 1
INVOICE
No. 10000000000002
PO# 26095
DATE: 10/05/2026
6502-05669 5 GAL B42B81 WB DF FL BLACK 5 24.45 122.25
CHARGE $130.81
ACCOUNT: 1
INVOICE
No. 10000000000003
PO# 26095
DATE: 09/29/2026
6512-87252 GALLON A87W1351 SPR INT SA EXTRA 4 47.93 191.72
6512-52579 5 GAL B28W8030 PVA INT PRMR WHITE 5 14.34 71.70
CHARGE $281.86
`;
const maasdamInvoices = parseSherwinInvoiceText(maasdam);
const dryfall = maasdamInvoices
  .flatMap((invoice) => invoice.lines)
  .filter((line) => /DF FL/.test(line.description))
  .reduce((sum, line) => sum + line.gallons, 0);
const superpaint = maasdamInvoices
  .flatMap((invoice) => invoice.lines)
  .filter((line) => /SPR INT/.test(line.description))
  .reduce((sum, line) => sum + line.gallons, 0);
assertEq(dryfall, 15, 'Maasdam dryfall is 15 gallons');
assertEq(superpaint, 4, 'Maasdam superpaint is 4 gallons');

const invoices = parseSherwinInvoiceText(text);
assertEq(invoices.length, 3, 'three invoices');
const job = invoices.find((invoice) => invoice.docNumber === '02424154851026');
assertEq(job.jobNumber, '26095', 'po is the job');
assertEq(job.gallons, 10, 'qty on a 5 GAL line is already gallons');
assertEq(job.date, '2026-10-01', 'date');
assertEq(job.amount, 261.62, 'charge');
assertEq(job.lines.length, 1, 'page 2 adds no lines');
const shop = invoices.find((invoice) => invoice.docNumber === '11111111111111');
assertEq(shop.jobNumber, null, 'SHOP is not a job');
assertEq(shop.gallons, 0, 'a bag is not gallons');
const returned = invoices.find((invoice) => invoice.docNumber === '22222222222222');
assertEq(returned.gallons, -0.75, 'return 2 gallons, keep 1 quart and 1 gallon');

const colored = `
ACCOUNT: 4206-8703-0
INVOICE
No. 09619154851226
PO# 26124
DATE: 12/02/2026
6514-25514 GALLON K36W1051 EMERALD IN MT EW 1 60.45 60.45
Color: SW6164 SVELTE SAGE
CCE*Color Cast OZ 32 64 128
Sher-Color Formula
CHARGE $64.68
`;
const gumm = parseSherwinInvoiceText(colored)[0];
assertEq(gumm.lines[0].color, 'SW6164 SVELTE SAGE', 'the color under a gallon is kept');
assertEq(gumm.lines.length, 1, 'the tint formula is not another product');
assertEq(gumm.gallons, 1, 'the colored line is one gallon');

const stuck = parseSherwinInvoiceText(`
ACCOUNT: 4206-8703-0
No. 09619154851226
PO# 26124
DATE: 12/02/2026
6514-25514 GALLON K36W1051 EMERALD IN MT EW 1 60.45 60.45 Color: SW6164 SVELTE SAGE Location: 212-C3
CHARGE $64.68
`);
assertEq(stuck[0].lines[0].color, 'SW6164 SVELTE SAGE', 'a color stuck on the product line is kept');
assertEq(stuck[0].lines[0].description, 'EMERALD IN MT EW', 'the color is not part of the product name');

const custom = parseSherwinInvoiceText(`
ACCOUNT: 4206-8703-0
No. 09952112821126
PO# 26122
DATE: 11/12/2026
6513-96483 GALLON B71T554 FORTE UR SA UD 1 139.49 139.49
Custom: QR MATCH RED BROWN
CCE*Color Cast OZ 32 64 128
5012-51375 QUART S64T50 SHWD STN CLR TN BS 1 35.45 35.45
Custom: MANUAL CLASSIC FRUITWOOD
CHARGE $200.00
`);
assertEq(custom[0].lines[0].color, 'QR MATCH RED BROWN', 'a custom match is the color');
assertEq(custom[0].lines[1].color, 'MANUAL CLASSIC FRUITWOOD', 'a custom stain color is kept');

const returnedColor = parseSherwinInvoiceText(`
ACCOUNT: 4206-8703-0
No. 13954112821126
PO# 26105
DATE: 11/27/2026
6514-25589 GALLON K37W1051 EMERALD IN SA EW 1 -60.45 -60.45
MODERNE WHITE
.
ORIGINAL
`);
assertEq(returnedColor[0].lines[0].color, 'MODERNE WHITE', 'a return names the color on the next line');

console.log('sherwinInvoices.test.js: all assertions passed');

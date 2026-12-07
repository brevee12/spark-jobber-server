/**
 * Run: node src/services/jobLaborExport.test.js
 */
import {
  buildLaborExport,
  classifyLine,
  expenseBucket,
  loadJobLabor,
  sanityReport,
  toCsv,
} from './jobLaborExport.js';

function assert(condition, label) {
  if (!condition) throw new Error(label);
}

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

assertEq(classifyLine({ name: '1 Labor', quantity: 32, unitPrice: 65, totalPrice: 2080, category: 'SERVICE' }), 'labor', 'hourly labor');
assertEq(classifyLine({ name: '1 Labor', quantity: 1, unitPrice: 65, totalPrice: 65 }), 'labor', 'one hour at a wage');
assertEq(classifyLine({ name: '1 Labor', quantity: 1, unitPrice: 3028.11, totalPrice: 3028.11 }), 'flat', 'lump labor bid');
assertEq(classifyLine({ name: '1 Labor', quantity: 1000, unitPrice: 5.75, totalPrice: 5750 }), 'flat', 'square-foot price is not hours');
assertEq(classifyLine({ name: '1 Labor', quantity: -10, unitPrice: 60, totalPrice: -600 }), 'labor', 'hourly credit');
assertEq(classifyLine({ name: 'CHB - Flat', quantity: 15, unitPrice: 31.14, totalPrice: 467.1 }), 'materials', 'paint sheen');
assertEq(classifyLine({ name: 'TZ 50 Lift', quantity: 1, unitPrice: 350, totalPrice: 350 }), 'materials', 'lift');
assertEq(classifyLine({ name: 'Drywall Materials', quantity: 1, unitPrice: 1150, totalPrice: 1150 }), 'materials', 'drywall materials');
assertEq(classifyLine({ name: 'Wall Painting', quantity: 1, unitPrice: 2500, totalPrice: 2500 }), 'flat', 'painting bid');
assertEq(classifyLine({ name: 'Drywall', quantity: 1, unitPrice: 4500, totalPrice: 4500 }), 'flat', 'drywall bid');
assertEq(classifyLine({ name: 'Emerald Interior - Matte', quantity: 5, unitPrice: 77.29, totalPrice: 386.45, category: 'PRODUCT' }), 'materials', 'paint');
assertEq(classifyLine({ name: 'Misc. Supplies', quantity: 1, unitPrice: 75, totalPrice: 75 }), 'materials', 'supplies');
assertEq(classifyLine({ name: 'Boom lift rental', quantity: 1, unitPrice: 350, totalPrice: 350 }), 'materials', 'lift');
assertEq(expenseBucket({ title: 'Arturo drywall', description: '' }), 'sub', 'subcontractor');
assertEq(expenseBucket({ title: 'Sherwin paint', description: 'gallons' }), 'materials', 'paint expense');

const report = buildLaborExport({
  from: '2026-01-01',
  to: '2026-12-06',
  rates: { 'sean dougherty': 31.1 },
  jobs: [
    {
      jobNumber: 26100,
      clientName: 'Ada Walls',
      jobTitle: 'Basement',
      jobStatus: 'archived',
      createdAt: '2026-02-01T15:00:00Z',
      invoicedTotal: 1000,
      lineItems: [
        { name: '1 Labor', quantity: 10, unitPrice: 65, totalPrice: 650 },
        { name: 'Drywall', quantity: 1, unitPrice: 200, totalPrice: 200 },
        { name: 'Emerald', quantity: 2, unitPrice: 75, totalPrice: 150 },
      ],
      entries: [
        { user: 'Brennan Veenstra', seconds: 3600, startAt: '2026-02-02T15:00:00Z', labourRate: 40 },
        { user: 'Sean Dougherty', seconds: 7200, startAt: '2026-02-02T15:00:00Z', labourRate: 31.1 },
        { user: 'Sean Dougherty', seconds: 3600, startAt: '2025-12-01T15:00:00Z', labourRate: 30 },
      ],
      labourCostAll: 999,
    },
    {
      jobNumber: 26101,
      clientName: 'Draft Only',
      jobTitle: '',
      jobStatus: 'late',
      createdAt: '2026-03-01T15:00:00Z',
      invoicedTotal: 2080,
      entries: [
        { user: 'Jeremy Tapps', seconds: 10 * 3600, startAt: '2026-03-02T15:00:00Z', labourRate: 29.57 },
      ],
    },
    {
      jobNumber: 25000,
      clientName: 'Last Year',
      jobTitle: '',
      jobStatus: 'archived',
      createdAt: '2025-04-01T15:00:00Z',
      entries: [
        { user: 'Sean Dougherty', seconds: 3600, startAt: '2025-06-01T15:00:00Z', labourRate: 31.1 },
      ],
    },
  ],
  invoices: [
    {
      id: 'paid',
      invoiceNumber: '100',
      status: 'paid',
      issuedDate: '2026-02-15T18:00:00Z',
      createdAt: '2026-02-15T18:00:00Z',
      subtotal: 1000,
      clientName: 'Ada Walls',
      jobNumbers: [26100],
      lines: [
        { name: '1 Labor', quantity: 10, unitPrice: 65, totalPrice: 650 },
        { name: 'Drywall', quantity: 1, unitPrice: 200, totalPrice: 200 },
        { name: 'Emerald', quantity: 2, unitPrice: 75, totalPrice: 150 },
      ],
    },
    {
      id: 'draft',
      invoiceNumber: '101',
      status: 'draft',
      issuedDate: null,
      createdAt: '2026-03-02T15:00:00Z',
      subtotal: 2080,
      clientName: 'Draft Only',
      jobNumbers: [26101],
      lines: [{ name: '1 Labor', quantity: 32, unitPrice: 65, totalPrice: 2080 }],
    },
    {
      id: 'void',
      invoiceNumber: '102',
      status: 'void',
      issuedDate: '2026-02-20T18:00:00Z',
      subtotal: 500,
      clientName: 'Ada Walls',
      jobNumbers: [26100],
      lines: [{ name: '1 Labor', quantity: 5, unitPrice: 100, totalPrice: 500 }],
    },
  ],
  unassigned: [
    { user: 'Sean Dougherty', seconds: 1800, startAt: '2026-02-03T15:00:00Z', labourRate: 31.1 },
  ],
  expenses: [
    { jobNumber: 26100, title: 'Arturo', description: 'drywall hang', total: 100 },
    { jobNumber: 26100, title: 'SW paint', description: 'Sherwin', total: 40 },
  ],
});

const ada = report.jobs.find((row) => row.jobNumber === 26100);
assert(ada, 'ada row');
assertEq(ada.billedLaborHours, '10.00', 'billed hours');
assertEq(ada.billedLaborDollars, '650.00', 'billed labor dollars');
assertEq(ada.billedServicesFlatDollars, '200.00', 'flat dollars');
assertEq(ada.billedMaterialsDollars, '150.00', 'material dollars');
assertEq(ada.totalInvoicedDollars, '1000.00', 'subtotal excludes void and tax');
assertEq(ada.actualJobHours, '3.00', '2026 hours only');
assertEq(ada.ownerHours, '1.00', 'owner hours');
assertEq(ada.crewHours, '2.00', 'crew hours');
assertEq(ada.actualLaborCost, '102.20', 'hours times each rate, ignoring the prior-year entry');
assertEq(ada.jobExpensesSubcontractors, '100.00', 'sub expense');
assertEq(ada.jobExpensesMaterials, '40.00', 'material expense');
assertEq(ada.realizedDollarsPerHour, '216.67', 'labor dollars per hour');
assertEq(ada.allInDollarsPerHour, '250.00', 'flat bid minus the sub');
assertEq(ada.hoursVariance, '-7.00', 'logged minus billed');
assertEq(ada.invoiceDate, '2026-02-15', 'invoice date');
assertEq(ada.hasDraftInvoice, 'false', 'paid job');

const draft = report.jobs.find((row) => row.jobNumber === 26101);
assertEq(draft.billedLaborDollars, '0.00', 'draft dollars stay out');
assertEq(draft.totalInvoicedDollars, '0.00', 'draft total stays out');
assertEq(draft.hasDraftInvoice, 'true', 'draft flag');
assertEq(draft.realizedDollarsPerHour, '0.00', 'nothing billed yet');
assert(!report.jobs.some((row) => row.jobNumber === 25000), '2025 job stays out');

const seanFeb = report.monthly.find((row) => row.workerName === 'Sean Dougherty' && row.month === '2026-02');
assertEq(seanFeb.jobHours, '2.00', 'monthly job hours');
assertEq(seanFeb.unassignedHours, '0.50', 'shop hours');
assertEq(seanFeb.totalHours, '2.50', 'monthly total');
assertEq(seanFeb.labourRate, '31.10', 'monthly rate');
assertEq(report.monthly.filter((row) => row.workerName === 'Sean Dougherty').length, 12, 'all twelve months');

const csv = toCsv(report.columns.jobs, report.jobs);
assert(csv.startsWith('jobNumber,clientName,jobTitle,'), 'csv header');
assert(csv.includes('Ada Walls'), 'csv client');
const text = sanityReport(report.jobs, report.monthly);
assert(text.includes('Billed labor dollars: 650.00'), 'sanity labor');
assert(text.includes('Actual job hours: 13.00'), 'sanity hours');
assert(text.includes('Unassigned hours: 0.50'), 'sanity unassigned');
assert(text.includes('#26101 Draft Only'), 'sanity outlier uses jobs with at least 10 hours');

const queries = [];
const graphql = async (query, variables) => {
  queries.push({ query, variables });
  if (query.includes('timeSheetEntries')) {
    return {
      timeSheetEntries: {
        nodes: variables.after ? [] : [{
          id: 't1',
          startAt: '2026-05-04T15:00:00Z',
          finalDuration: 7200,
          labourRate: 31.1,
          user: { name: { full: 'Sean Dougherty' } },
          job: { jobNumber: 26040, title: 'Hall', jobStatus: 'archived', client: { name: 'Lynn' } },
        }],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    };
  }
  if (query.includes('expenses')) {
    return { expenses: { nodes: [], pageInfo: { hasNextPage: false } } };
  }
  return { invoices: { nodes: [], pageInfo: { hasNextPage: false } } };
};

const loaded = await loadJobLabor(graphql, { from: '2026-01-01', to: '2026-12-06' });
assert(queries.every((call) => /^\s*query\b/.test(call.query)), 'graphql stays read-only');
assert(!queries.some((call) => /\bmutation\b/i.test(call.query)), 'no mutations');
assertEq(loaded.jobs[0].jobNumber, 26040, 'timesheet job');
assertEq(loaded.jobs[0].entries[0].seconds, 7200, 'timesheet seconds');
assertEq(loaded.expensesLoaded, true, 'expenses were requested');
assertEq(loaded.unassignedLoaded, true, 'unassigned hours were requested');

const quoted = toCsv(['clientName'], [{ clientName: 'Doug & Diane, "Gumm"' }]);
assertEq(quoted.split('\n')[1], '"Doug & Diane, ""Gumm"""', 'csv quoting');

console.log('jobLaborExport.test.js: all assertions passed');

/**
 * 2026 job-level labor performance.
 * Read-only: classifies invoice lines and timesheets. Never writes to Jobber or QuickBooks.
 */

const OWNERS = new Set(['kevin veenstra', 'brennan veenstra']);
const HOURLY_RATE_MIN = 20;
const HOURLY_RATE_MAX = 150;

export function chicagoDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function chicagoToday(now = new Date()) {
  return chicagoDate(now.toISOString());
}

function shiftDate(isoDate, days) {
  const [year, month, day] = String(isoDate).slice(0, 10).split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function roundHours(seconds) {
  return Math.round((Number(seconds) / 3600) * 100) / 100;
}

function num(value, digits = 2) {
  if (value == null || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(digits);
}

function person(name) {
  return String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function inRange(iso, from, to) {
  const day = chicagoDate(iso);
  return Boolean(day) && day >= from && day <= to;
}

function isMaterialName(name, category) {
  if (String(category || '').toUpperCase() === 'PRODUCT') return true;
  return /misc\.?\s*supplies|\bsupplies\b|\bsupply\b|\bpaint\b|emerald|duration|primer|\bgallon\b|\blift\b|\brental\b|sherwin|caulk|\bmud\b/i.test(String(name || ''));
}

function isServiceName(name) {
  return /\b(drywall|painting|wallpaper|repair|removal|footage|square foot|cabinet|allowance|patching|service)\b/i.test(name)
    && !/drywall materials/i.test(name);
}

/**
 * Hourly labor stays separate from lump-sum bids and from paint, supplies, and lifts.
 * A labor line counts as hours only when the unit price is a wage ($20–$150).
 * Quantity 1 at a bid price, or a $5-per-foot line named labor, stays in the flat bucket.
 */
export function classifyLine(line) {
  const name = String(line?.name || '');
  const category = String(line?.category || '').toUpperCase();
  const unit = Number(line?.unitPrice) || 0;
  const laborName = /\b(labor|labour)\b/i.test(name);

  if (laborName) {
    if (unit >= HOURLY_RATE_MIN && unit <= HOURLY_RATE_MAX) return 'labor';
    return 'flat';
  }
  if (/drywall materials|\bmaterials\b|misc\.?\s*supplies|\bsupplies\b|\bsupply\b|\bpaint\b|\blift\b|\brental\b/i.test(name)
    && !/\bpainting\b/i.test(name)) {
    return 'materials';
  }
  if (isServiceName(name)) return 'flat';
  if (category === 'SERVICE') return 'flat';
  if (category === 'PRODUCT' || isMaterialName(name, category)) return 'materials';
  return 'materials';
}

function lineDollars(line) {
  if (line?.totalPrice != null && line.totalPrice !== '') return Number(line.totalPrice) || 0;
  return (Number(line?.quantity) || 0) * (Number(line?.unitPrice) || 0);
}

export function expenseBucket(expense) {
  const text = `${expense?.title || ''} ${expense?.description || ''}`;
  if (/arturo|russ|subcontract|sub-contract|\bsub\b|\b1099\b/i.test(text)) return 'sub';
  if (/paint|sherwin|supplies|supply|\blift\b|rental|material|emerald|caulk/i.test(text)) return 'materials';
  return '';
}

function countsAsBilled(status) {
  const value = String(status || '').toLowerCase();
  return Boolean(value) && value !== 'draft' && value !== 'void' && value !== 'voided';
}

function lineScore(job, invoice) {
  let score = 0;
  const subtotal = Number(invoice.subtotal) || 0;
  if (subtotal > 0 && Math.abs(subtotal - (Number(job.invoicedTotal) || 0)) < 0.02) score += 10;
  const names = new Set((job.lineItems || []).map((line) => String(line.name || '').toLowerCase()).filter(Boolean));
  for (const line of invoice.lines || []) {
    if (names.has(String(line.name || '').toLowerCase())) score += 3;
  }
  return score;
}

function splitInvoice(invoice, parts) {
  const n = parts.length;
  return parts.map((jobNumber, index) => {
    const share = (amount) => {
      const cents = Math.round((Number(amount) || 0) * 100);
      const base = Math.trunc(cents / n);
      const extra = index === 0 ? cents - base * n : 0;
      return (base + extra) / 100;
    };
    return {
      ...invoice,
      id: `${invoice.id}#${jobNumber}`,
      subtotal: share(invoice.subtotal),
      jobNumbers: [String(jobNumber)],
      lines: (invoice.lines || []).map((line) => ({
        ...line,
        quantity: share(line.quantity),
        totalPrice: share(lineDollars(line)),
      })),
    };
  });
}

function ensureJob(jobsByNumber, summary) {
  const key = String(summary.jobNumber);
  if (!jobsByNumber.has(key)) {
    jobsByNumber.set(key, {
      jobNumber: summary.jobNumber,
      clientName: summary.clientName || '',
      jobTitle: summary.jobTitle || '',
      jobStatus: summary.jobStatus || '',
      createdAt: summary.createdAt || null,
      invoicedTotal: summary.invoicedTotal ?? null,
      lineItems: summary.lineItems || [],
      entries: [],
      timeSheetsTruncated: false,
      labourCostAll: null,
    });
  }
  return jobsByNumber.get(key);
}

/**
 * Attach each invoice to one job. Exact job links win. Otherwise the client's
 * job with the closest line items and subtotal wins. One invoice is never billed twice.
 */
export function linkInvoices(jobs, invoices) {
  const jobsByNumber = new Map(jobs.map((job) => [String(job.jobNumber), job]));
  for (const invoice of invoices) {
    for (const summary of invoice.jobs || []) {
      if (summary?.jobNumber == null) continue;
      ensureJob(jobsByNumber, summary);
    }
  }

  const links = new Map();
  const used = new Set();
  const notes = [];

  function add(job, invoice) {
    const key = String(job.jobNumber);
    if (!links.has(key)) links.set(key, []);
    links.get(key).push(invoice);
    used.add(invoice.id);
  }

  for (const invoice of invoices) {
    const numbers = [...new Set((invoice.jobNumbers || []).map(String))].filter((key) => jobsByNumber.has(key));
    if (numbers.length === 1) {
      add(jobsByNumber.get(numbers[0]), invoice);
    } else if (numbers.length > 1) {
      const pieces = splitInvoice(invoice, numbers);
      numbers.forEach((key, index) => add(jobsByNumber.get(key), pieces[index]));
      notes.push(`Invoice ${invoice.invoiceNumber || invoice.id} is on ${numbers.length} jobs; its dollars are split evenly.`);
      used.add(invoice.id);
    }
  }

  const leftovers = invoices.filter((invoice) => !used.has(String(invoice.id)) && !used.has(invoice.id));
  const byClient = new Map();
  for (const job of jobsByNumber.values()) {
    const client = person(job.clientName);
    if (!byClient.has(client)) byClient.set(client, []);
    byClient.get(client).push(job);
  }

  for (const invoice of leftovers) {
    const candidates = byClient.get(person(invoice.clientName)) || [];
    let best = null;
    let bestScore = 0;
    for (const job of candidates) {
      const score = lineScore(job, invoice);
      if (score > bestScore) {
        best = job;
        bestScore = score;
      }
    }
    if (!best && candidates.length === 1) best = candidates[0];
    if (best && (bestScore > 0 || candidates.length === 1)) {
      add(best, invoice);
    } else {
      notes.push(`Invoice ${invoice.invoiceNumber || invoice.id} for ${invoice.clientName || 'a client'} (${money(invoice.subtotal)}) did not match a job.`);
    }
  }

  return { jobs: [...jobsByNumber.values()], links, notes };
}

function rateFor(entry, rates) {
  if (entry.labourRate != null && entry.labourRate !== '') return Number(entry.labourRate);
  const mapped = rates[person(entry.user)];
  return mapped == null || mapped === '' ? null : Number(mapped);
}

function sumBucket(lines, bucket) {
  return lines
    .filter((line) => classifyLine(line) === bucket)
    .reduce((sum, line) => ({
      hours: sum.hours + (bucket === 'labor' ? (Number(line.quantity) || 0) : 0),
      dollars: sum.dollars + lineDollars(line),
    }), { hours: 0, dollars: 0 });
}

const JOB_COLUMNS = [
  'jobNumber',
  'clientName',
  'jobTitle',
  'jobStatus',
  'invoiceDate',
  'billedLaborHours',
  'billedLaborDollars',
  'billedServicesFlatDollars',
  'billedMaterialsDollars',
  'totalInvoicedDollars',
  'actualJobHours',
  'ownerHours',
  'crewHours',
  'actualLaborCost',
  'jobExpensesSubcontractors',
  'jobExpensesMaterials',
  'realizedDollarsPerHour',
  'allInDollarsPerHour',
  'hoursVariance',
  'hasDraftInvoice',
];

const MONTH_COLUMNS = [
  'month',
  'workerName',
  'labourRate',
  'jobHours',
  'unassignedHours',
  'totalHours',
];

export function buildLaborExport({
  jobs = [],
  invoices = [],
  unassigned = [],
  expenses = [],
  rates = {},
  from = '2026-01-01',
  to = chicagoToday(),
  expensesLoaded = true,
  unassignedLoaded = true,
} = {}) {
  const datedInvoices = invoices.filter((invoice) => {
    if (String(invoice.status || '').toLowerCase() === 'draft') {
      return inRange(invoice.createdAt, from, to) || inRange(invoice.issuedDate, from, to) || !invoice.createdAt;
    }
    return inRange(invoice.issuedDate, from, to);
  });
  const { jobs: allJobs, links, notes } = linkInvoices(jobs, datedInvoices);
  const expensesByJob = new Map();
  for (const expense of expenses) {
    if (expense?.jobNumber == null) continue;
    const key = String(expense.jobNumber);
    if (!expensesByJob.has(key)) expensesByJob.set(key, []);
    expensesByJob.get(key).push(expense);
  }

  const rows = [];
  for (const job of allJobs) {
    const yearEntries = (job.entries || []).filter((entry) => inRange(entry.startAt, from, to));
    const linked = links.get(String(job.jobNumber)) || [];
    const billedInvoices = linked.filter((invoice) => countsAsBilled(invoice.status));
    const drafts = linked.filter((invoice) => String(invoice.status || '').toLowerCase() === 'draft');
    const createdInRange = inRange(job.createdAt, from, to);
    if (!yearEntries.length && !billedInvoices.length && !(drafts.length && createdInRange)) continue;

    const lines = billedInvoices.flatMap((invoice) => invoice.lines || []);
    const labor = sumBucket(lines, 'labor');
    const flat = sumBucket(lines, 'flat');
    const materials = sumBucket(lines, 'materials');
    let ownerSeconds = 0;
    let crewSeconds = 0;
    let cost = 0;
    let missingRate = false;
    for (const entry of yearEntries) {
      const seconds = Number(entry.seconds) || 0;
      if (isOwner(entry.user)) ownerSeconds += seconds;
      else crewSeconds += seconds;
      const rate = rateFor(entry, rates);
      if (rate == null || !Number.isFinite(rate)) {
        missingRate = true;
        continue;
      }
      cost += (seconds / 3600) * rate;
    }
    const fullyInYear = (job.entries || []).length > 0
      && (job.entries || []).every((entry) => inRange(entry.startAt, from, to));
    const allSeconds = (job.entries || []).reduce((sum, entry) => sum + (Number(entry.seconds) || 0), 0);
    const yearSeconds = yearEntries.reduce((sum, entry) => sum + (Number(entry.seconds) || 0), 0);
    if (!job.timeSheetsTruncated && job.labourCostAll != null && allSeconds > 0 && (fullyInYear || missingRate)) {
      cost = (Number(job.labourCostAll) || 0) * (yearSeconds / allSeconds);
      missingRate = false;
    }

    const ownerHours = roundHours(ownerSeconds);
    const crewHours = roundHours(crewSeconds);
    const actualHours = money(ownerHours + crewHours);
    const outsideSeconds = (job.entries || [])
      .filter((entry) => !inRange(entry.startAt, from, to))
      .reduce((sum, entry) => sum + (Number(entry.seconds) || 0), 0);
    const laborHours = money(labor.hours);
    const laborDollars = money(labor.dollars);
    const flatDollars = money(flat.dollars);
    const dates = billedInvoices.map((invoice) => chicagoDate(invoice.issuedDate)).filter(Boolean).sort();
    const invoiceDate = !dates.length ? '' : (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]}..${dates[dates.length - 1]}`);
    const jobExpenses = expensesByJob.get(String(job.jobNumber)) || [];
    const subs = money(jobExpenses.filter((expense) => expenseBucket(expense) === 'sub').reduce((sum, expense) => sum + (Number(expense.total) || 0), 0));
    const materialExpenses = money(jobExpenses.filter((expense) => expenseBucket(expense) === 'materials').reduce((sum, expense) => sum + (Number(expense.total) || 0), 0));
    const rateKnown = !job.timeSheetsTruncated;
    const realized = rateKnown && actualHours > 0 && laborDollars != null ? money(laborDollars / actualHours) : null;
    const allIn = rateKnown && actualHours > 0 && laborDollars != null
      ? money((laborDollars + (flatDollars || 0) - (expensesLoaded ? subs : 0)) / actualHours)
      : null;

    if (job.timeSheetsTruncated) {
      notes.push(`Job ${job.jobNumber} has more than 100 timesheet entries, so its hourly rate is blank.`);
    }

    rows.push({
      jobNumber: job.jobNumber,
      clientName: job.clientName || '',
      jobTitle: job.jobTitle || '',
      jobStatus: job.jobStatus || '',
      invoiceDate,
      billedLaborHours: num(labor.hours),
      billedLaborDollars: num(labor.dollars),
      billedServicesFlatDollars: num(flat.dollars),
      billedMaterialsDollars: num(materials.dollars),
      totalInvoicedDollars: num(billedInvoices.reduce((sum, invoice) => sum + (Number(invoice.subtotal) || 0), 0)),
      actualJobHours: num(actualHours),
      ownerHours: num(ownerHours),
      crewHours: num(crewHours),
      actualLaborCost: missingRate || job.timeSheetsTruncated ? '' : num(cost),
      jobExpensesSubcontractors: expensesLoaded ? num(subs) : '',
      jobExpensesMaterials: expensesLoaded ? num(materialExpenses) : '',
      realizedDollarsPerHour: realized == null ? '' : num(realized),
      allInDollarsPerHour: allIn == null ? '' : num(allIn),
      hoursVariance: num(money(actualHours - laborHours)),
      hasDraftInvoice: drafts.length > 0 && billedInvoices.length === 0 ? 'true' : 'false',
      hoursOutside2026: num(roundHours(outsideSeconds)),
    });
  }

  rows.sort((a, b) => Number(a.jobNumber) - Number(b.jobNumber));

  const monthly = buildMonthly({ jobs: allJobs, unassigned, rates, from, to, unassignedLoaded });
  return { jobs: rows, monthly, notes, columns: { jobs: JOB_COLUMNS, monthly: MONTH_COLUMNS } };
}

function isOwner(name) {
  return OWNERS.has(person(name));
}

function buildMonthly({ jobs, unassigned, rates, from, to, unassignedLoaded }) {
  const workers = new Map();
  function bucket(name) {
    const key = person(name) || 'unknown';
    if (!workers.has(key)) workers.set(key, { name: name || 'Unknown', months: new Map() });
    return workers.get(key);
  }
  function cell(worker, month) {
    if (!worker.months.has(month)) worker.months.set(month, { jobSeconds: 0, unassignedSeconds: 0, rates: new Map() });
    return worker.months.get(month);
  }
  function addRate(cellRow, entry) {
    const rate = rateFor(entry, rates);
    if (rate == null || !Number.isFinite(rate)) return;
    const key = num(rate);
    cellRow.rates.set(key, (cellRow.rates.get(key) || 0) + (Number(entry.seconds) || 0));
  }

  for (const job of jobs) {
    for (const entry of job.entries || []) {
      if (!inRange(entry.startAt, from, to) || !entry.user) continue;
      const worker = bucket(entry.user);
      const month = chicagoDate(entry.startAt).slice(0, 7);
      const row = cell(worker, month);
      row.jobSeconds += Number(entry.seconds) || 0;
      addRate(row, entry);
    }
  }
  for (const entry of unassigned) {
    if (!inRange(entry.startAt, from, to) || !entry.user) continue;
    const worker = bucket(entry.user);
    const month = chicagoDate(entry.startAt).slice(0, 7);
    const row = cell(worker, month);
    row.unassignedSeconds += Number(entry.seconds) || 0;
    addRate(row, entry);
  }

  const rows = [];
  const year = from.slice(0, 4);
  for (const worker of [...workers.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    for (let month = 1; month <= 12; month += 1) {
      const key = `${year}-${String(month).padStart(2, '0')}`;
      const data = worker.months.get(key) || { jobSeconds: 0, unassignedSeconds: 0, rates: new Map() };
      let labourRate = '';
      let best = -1;
      for (const [rate, seconds] of data.rates) {
        if (seconds > best) {
          best = seconds;
          labourRate = rate;
        }
      }
      if (!labourRate && rates[person(worker.name)] != null) labourRate = num(rates[person(worker.name)]);
      const jobHours = roundHours(data.jobSeconds);
      const unassignedHours = unassignedLoaded ? roundHours(data.unassignedSeconds) : null;
      rows.push({
        month: key,
        workerName: worker.name,
        labourRate,
        jobHours: num(jobHours),
        unassignedHours: unassignedHours == null ? '' : num(unassignedHours),
        totalHours: unassignedHours == null ? '' : num(money(jobHours + unassignedHours)),
      });
    }
  }
  return rows;
}

export function toCsv(columns, rows) {
  const escape = (value) => {
    const text = value == null ? '' : String(value);
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((column) => escape(row[column])).join(','));
  return `${lines.join('\n')}\n`;
}

export function sanityReport(jobs, monthly) {
  const laborDollars = money(jobs.reduce((sum, row) => sum + (Number(row.billedLaborDollars) || 0), 0));
  const jobHours = money(jobs.reduce((sum, row) => sum + (Number(row.actualJobHours) || 0), 0));
  const unassignedKnown = monthly.some((row) => row.unassignedHours !== '');
  const unassignedHours = unassignedKnown
    ? money(monthly.reduce((sum, row) => sum + (Number(row.unassignedHours) || 0), 0))
    : null;
  const ranked = jobs
    .filter((row) => Number(row.actualJobHours) >= 10 && row.realizedDollarsPerHour !== '')
    .map((row) => ({
      jobNumber: row.jobNumber,
      clientName: row.clientName,
      jobTitle: row.jobTitle,
      actualJobHours: row.actualJobHours,
      realizedDollarsPerHour: row.realizedDollarsPerHour,
      allInDollarsPerHour: row.allInDollarsPerHour,
      billedLaborDollars: row.billedLaborDollars,
      billedServicesFlatDollars: row.billedServicesFlatDollars,
      hasDraftInvoice: row.hasDraftInvoice,
      hoursOutside2026: row.hoursOutside2026,
    }))
    .sort((a, b) => Number(b.realizedDollarsPerHour) - Number(a.realizedDollarsPerHour));

  const format = (row) => {
    const outside = Number(row.hoursOutside2026) > 0 ? `, ${row.hoursOutside2026} hrs on this job fall outside 2026` : '';
    const draft = row.hasDraftInvoice === 'true' ? ', draft invoice only' : '';
    const flat = Number(row.billedServicesFlatDollars) > 0 ? `, flat $${row.billedServicesFlatDollars}` : '';
    return `#${row.jobNumber} ${row.clientName}${row.jobTitle ? ` — ${row.jobTitle}` : ''}: `
      + `$${row.realizedDollarsPerHour}/hr hourly, $${row.allInDollarsPerHour || 'n/a'}/hr all-in, `
      + `${row.actualJobHours} hrs (labor $${row.billedLaborDollars}${flat}${draft}${outside})`;
  };
  const priced = ranked.filter((row) => Number(row.billedLaborDollars) > 0);

  return [
    `Billed labor dollars: ${laborDollars.toFixed(2)}`,
    `Actual job hours: ${jobHours.toFixed(2)}`,
    `Unassigned hours: ${unassignedHours == null ? 'not available' : unassignedHours.toFixed(2)}`,
    'Highest realized $/hr (at least 10 logged hours):',
    ...(ranked.slice(0, 5).map(format).length ? ranked.slice(0, 5).map(format) : ['none']),
    'Lowest realized $/hr (at least 10 logged hours):',
    ...(ranked.slice(-5).reverse().map(format).length ? ranked.slice(-5).reverse().map(format) : ['none']),
    'Highest realized $/hr among jobs with hourly labor billed:',
    ...(priced.slice(0, 5).map(format).length ? priced.slice(0, 5).map(format) : ['none']),
    'Lowest realized $/hr among jobs with hourly labor billed:',
    ...(priced.slice(-5).reverse().map(format).length ? priced.slice(-5).reverse().map(format) : ['none']),
  ].join('\n');
}

async function pageAll(graphql, query, connection, variables) {
  const rows = [];
  let after = null;
  for (let page = 0; page < 200; page += 1) {
    const data = await graphql(query, { ...variables, after });
    const conn = data?.[connection];
    rows.push(...(conn?.nodes || []));
    if (!conn?.pageInfo?.hasNextPage) return rows;
    if (!conn.pageInfo.endCursor) throw new Error(`${connection} did not return a page cursor`);
    after = conn.pageInfo.endCursor;
  }
  throw new Error(`${connection} still has more pages after 200`);
}

const TIMESHEET_QUERY = `
  query LaborTimesheets($first: Int!, $after: String, $filter: TimeSheetEntriesFilterAttributes) {
    timeSheetEntries(first: $first, after: $after, filter: $filter) {
      nodes {
        id
        startAt
        finalDuration
        labourRate
        user { name { full } }
        job { id jobNumber title jobStatus client { name } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const INVOICE_QUERY = `
  query LaborInvoices($first: Int!, $after: String, $filter: InvoiceFilterAttributes) {
    invoices(first: $first, after: $after, filter: $filter) {
      nodes {
        id
        invoiceNumber
        invoiceStatus
        issuedDate
        createdAt
        amounts { subtotal }
        client { name }
        jobs(first: 10) {
          nodes { id jobNumber title jobStatus client { name } }
        }
        lineItems(first: 100) {
          nodes { name description quantity unitPrice totalPrice category }
          pageInfo { hasNextPage }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const EXPENSE_QUERY = `
  query LaborExpenses($first: Int!, $after: String, $filter: ExpenseFilterAttributes) {
    expenses(first: $first, after: $after, filter: $filter) {
      nodes {
        id
        title
        description
        total
        date
        linkedJob { id jobNumber }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

function mapInvoice(node) {
  return {
    id: node.id,
    invoiceNumber: node.invoiceNumber,
    status: node.invoiceStatus,
    issuedDate: node.issuedDate,
    createdAt: node.createdAt,
    subtotal: node.amounts?.subtotal ?? 0,
    clientName: node.client?.name || node.jobs?.nodes?.[0]?.client?.name || '',
    jobNumbers: (node.jobs?.nodes || []).map((job) => job.jobNumber).filter((value) => value != null),
    jobs: (node.jobs?.nodes || []).map((job) => ({
      jobNumber: job.jobNumber,
      clientName: job.client?.name || node.client?.name || '',
      jobTitle: job.title || '',
      jobStatus: job.jobStatus || '',
    })),
    lines: node.lineItems?.nodes || [],
    linesTruncated: Boolean(node.lineItems?.pageInfo?.hasNextPage),
  };
}

/**
 * Page 2026 timesheets, invoices, and expenses through a read-only GraphQL function.
 * The queries are queries only.
 */
export async function loadJobLabor(graphql, { from = '2026-01-01', to = chicagoToday() } = {}) {
  if (typeof graphql !== 'function') throw new Error('A read-only Jobber GraphQL function is required');
  const window = {
    after: `${shiftDate(from, -1)}T00:00:00Z`,
    before: `${shiftDate(to, 2)}T00:00:00Z`,
  };
  const [sheets, issued, drafts, expenseNodes] = await Promise.all([
    pageAll(graphql, TIMESHEET_QUERY, 'timeSheetEntries', {
      first: 100,
      filter: { startAt: window },
    }),
    pageAll(graphql, INVOICE_QUERY, 'invoices', {
      first: 50,
      filter: { issuedDate: window },
    }),
    pageAll(graphql, INVOICE_QUERY, 'invoices', {
      first: 50,
      filter: { status: 'draft', createdAt: { after: window.after, before: window.before } },
    }),
    pageAll(graphql, EXPENSE_QUERY, 'expenses', {
      first: 50,
      filter: { date: { after: '2025-01-01T00:00:00Z', before: window.before } },
    }),
  ]);

  const jobs = new Map();
  const unassigned = [];
  const seen = new Set();
  for (const entry of sheets) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const mapped = {
      user: entry.user?.name?.full || '',
      seconds: Number(entry.finalDuration) || 0,
      startAt: entry.startAt,
      labourRate: entry.labourRate == null ? null : Number(entry.labourRate),
    };
    if (!entry.job?.jobNumber) {
      unassigned.push(mapped);
      continue;
    }
    const key = String(entry.job.jobNumber);
    if (!jobs.has(key)) {
      jobs.set(key, {
        jobNumber: entry.job.jobNumber,
        clientName: entry.job.client?.name || '',
        jobTitle: entry.job.title || '',
        jobStatus: entry.job.jobStatus || '',
        createdAt: null,
        invoicedTotal: null,
        lineItems: [],
        entries: [],
        timeSheetsTruncated: false,
        labourCostAll: null,
      });
    }
    jobs.get(key).entries.push(mapped);
  }

  const invoices = [];
  const invoiceIds = new Set();
  for (const node of [...issued, ...drafts]) {
    if (invoiceIds.has(node.id)) continue;
    invoiceIds.add(node.id);
    invoices.push(mapInvoice(node));
  }

  return {
    jobs: [...jobs.values()],
    invoices,
    unassigned,
    expenses: expenseNodes
      .filter((expense) => expense.linkedJob?.jobNumber != null)
      .map((expense) => ({
        jobNumber: expense.linkedJob.jobNumber,
        title: expense.title || '',
        description: expense.description || '',
        total: expense.total,
        date: expense.date,
      })),
    rates: {},
    from,
    to,
    expensesLoaded: true,
    unassignedLoaded: true,
  };
}

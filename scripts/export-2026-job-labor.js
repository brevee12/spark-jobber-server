/**
 * Read-only 2026 labor export.
 *
 *   node scripts/export-2026-job-labor.js
 *
 * Uses the Jobber GraphQL connection when this machine has a token.
 * Otherwise reads through the Jobber MCP server (also read-only).
 * Writes exports/2026_job_labor_detail.csv and exports/2026_monthly_and_unassigned_hours.csv.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildLaborExport,
  chicagoDate,
  chicagoToday,
  loadJobLabor,
  sanityReport,
  toCsv,
} from '../src/services/jobLaborExport.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'exports');
const mcpUrl = process.env.JOBBER_MCP_URL || 'https://spark-jobber-server.onrender.com/mcp';
const fromNumber = Number(process.env.JOB_NUMBER_FROM || 24900);
const toNumber = Number(process.env.JOB_NUMBER_TO || 26500);

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? '' : (process.argv[index + 1] || '');
}

async function loadDirect(range) {
  const { loadTokens } = await import('../jobber/tokenStore.js');
  if (!loadTokens()?.accessToken && !loadTokens()?.refreshToken) return null;
  const { jobberGraphql } = await import('../jobber/client.js');
  console.error('Reading Jobber GraphQL.');
  return loadJobLabor(jobberGraphql, range);
}

function parseMcp(raw) {
  const lines = raw.split('\n').filter((line) => line.startsWith('data: '));
  if (!lines.length) throw new Error(raw.slice(0, 400));
  const payload = JSON.parse(lines.at(-1).slice(6));
  if (payload.error) throw new Error(JSON.stringify(payload.error));
  const text = payload.result?.content?.[0]?.text;
  if (!text) throw new Error('Jobber MCP returned no data');
  return JSON.parse(text);
}

async function mcp(name, args, attempt = 0) {
  try {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const raw = await res.text();
    if (/throttl/i.test(raw)) {
      const err = new Error('Throttled');
      err.throttled = true;
      throw err;
    }
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${raw.slice(0, 200)}`);
    return parseMcp(raw);
  } catch (err) {
    if (attempt >= 6) throw err;
    const wait = err.throttled ? 15000 * (attempt + 1) : 1000 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, wait));
    return mcp(name, args, attempt + 1);
  }
}

async function batch(actions) {
  const data = await mcp('jobber_batch', { actions });
  return data.results || [];
}

async function loadViaMcp(range) {
  console.error(`Reading Jobber through ${mcpUrl}. No records will be changed.`);
  const users = await mcp('jobber_batch', { actions: [{ op: 'list_users' }] });
  const people = users.results?.[0]?.data?.users || [];
  const rates = {};
  for (const person of people) {
    try {
      const wages = await mcp('worker_wages', { name: person.name, start: range.from });
      if (wages.labourRate != null) rates[person.name.toLowerCase()] = Number(wages.labourRate);
      else console.error(`No payable labour rate for ${person.name}.`);
    } catch (err) {
      console.error(`No labour rate for ${person.name}: ${err.message}`);
    }
  }
  console.error(`Labour rates: ${Object.entries(rates).map(([name, rate]) => `${name} ${rate}`).join(', ') || 'none'}`);

  const hits = [];
  for (let number = fromNumber; number <= toNumber; number += 25) {
    const slice = [];
    for (let step = 0; step < 25 && number + step <= toNumber; step += 1) slice.push(number + step);
    const results = await batch(slice.map((jobNumber) => ({ op: 'search_jobs', jobNumber: String(jobNumber) })));
    for (let index = 0; index < slice.length; index += 1) {
      const row = results[index];
      if (!row?.ok) continue;
      const hit = (row.data?.jobs || []).find((job) => Number(job.jobNumber) === slice[index]);
      if (hit?.jobId) hits.push(hit);
    }
    if ((number - fromNumber) % 500 < 25) {
      console.error(`Scanned job numbers through ${slice.at(-1)}. Found ${hits.length}.`);
    }
  }
  console.error(`Found ${hits.length} jobs. Reading each job's timesheets and lines.`);

  const jobs = [];
  for (let index = 0; index < hits.length; index += 5) {
    const slice = hits.slice(index, index + 5);
    const results = await batch(slice.map((hit) => ({ op: 'get_job', jobId: hit.jobId })));
    for (const row of results) {
      if (!row?.ok) {
        console.error(`Skipped a job: ${row?.error || 'unknown error'}`);
        continue;
      }
      const job = row.data;
      jobs.push({
        jobNumber: job.jobNumber,
        clientName: job.client?.name || '',
        jobTitle: job.title || '',
        jobStatus: job.jobStatus || '',
        createdAt: job.createdAt || null,
        invoicedTotal: job.invoicedTotal,
        lineItems: job.lineItems || [],
        entries: (job.timeSheets || []).map((entry) => ({
          user: entry.user,
          seconds: entry.seconds,
          startAt: entry.startAt,
          labourRate: null,
        })),
        timeSheetsTruncated: Boolean(job.timeSheetsTruncated),
        labourCostAll: job.jobCosting?.labourCost ?? null,
      });
    }
    if (index % 50 === 0) console.error(`Read ${Math.min(index + slice.length, hits.length)} of ${hits.length} jobs.`);
  }

  const clients = [...new Set(jobs.map((job) => job.clientName).filter(Boolean))];
  console.error(`Reading invoices for ${clients.length} clients.`);
  const listed = [];
  const cappedClients = [];
  for (let index = 0; index < clients.length; index += 10) {
    const slice = clients.slice(index, index + 10);
    const results = await batch(slice.map((clientName) => ({ op: 'search_invoices', clientName, limit: 50 })));
    for (let item = 0; item < slice.length; item += 1) {
      const row = results[item];
      if (!row?.ok) {
        console.error(`Invoice search failed for ${slice[item]}: ${row?.error || 'unknown error'}`);
        continue;
      }
      const invoices = row.data?.invoices || [];
      if (Number(row.data?.totalCount) > invoices.length) cappedClients.push(`${slice[item]} (${row.data.totalCount})`);
      listed.push(...invoices);
    }
  }

  const wanted = [];
  const seen = new Set();
  for (const invoice of listed) {
    if (!invoice?.id || seen.has(invoice.id)) continue;
    const day = chicagoDate(invoice.issuedDate);
    const draft = String(invoice.invoiceStatus || '').toLowerCase() === 'draft' || !invoice.issuedDate;
    if (!draft && (day < range.from || day > range.to)) continue;
    seen.add(invoice.id);
    wanted.push(invoice);
  }
  console.error(`Reading ${wanted.length} invoice line items.`);

  const invoices = [];
  for (let index = 0; index < wanted.length; index += 8) {
    const slice = wanted.slice(index, index + 8);
    const results = await batch(slice.map((invoice) => ({ op: 'get_invoice', invoiceId: invoice.id })));
    for (let item = 0; item < slice.length; item += 1) {
      const row = results[item];
      const summary = slice[item];
      if (!row?.ok) {
        console.error(`Invoice ${summary.invoiceNumber || summary.id} failed: ${row?.error || 'unknown error'}`);
        continue;
      }
      const invoice = row.data;
      invoices.push({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.invoiceStatus,
        issuedDate: invoice.issuedDate,
        createdAt: null,
        subtotal: invoice.amounts?.subtotal ?? summary.amounts?.subtotal ?? 0,
        clientName: invoice.client?.name || summary.clientName || '',
        jobNumbers: [],
        lines: invoice.lineItems?.nodes || [],
      });
    }
  }

  return {
    jobs,
    invoices,
    unassigned: [],
    expenses: [],
    rates,
    from: range.from,
    to: range.to,
    expensesLoaded: false,
    unassignedLoaded: false,
    notes: [
      'Labour cost uses Jobber\'s own job labour cost when every timesheet on the job is in 2026, and a 2026 share of that cost when a former crew member has no current rate. Otherwise it is logged hours times the worker\'s latest labour rate.',
      'Hours that are not on a job (shop, drive, admin) are not in this export. The live job feed only returns timesheets attached to a job.',
      'Job expenses were not in the job feed, so subcontractor and material expense columns are blank. All-in $/hr does not subtract subcontractors.',
      cappedClients.length ? `Invoice search returned at most 50 invoices for: ${cappedClients.join('; ')}.` : '',
    ].filter(Boolean),
  };
}

function writeExport(built, extraNotes = []) {
  fs.mkdirSync(outDir, { recursive: true });
  const detailPath = path.join(outDir, '2026_job_labor_detail.csv');
  const monthPath = path.join(outDir, '2026_monthly_and_unassigned_hours.csv');
  fs.writeFileSync(detailPath, toCsv(built.columns.jobs, built.jobs));
  fs.writeFileSync(monthPath, toCsv(built.columns.monthly, built.monthly));
  console.log(sanityReport(built.jobs, built.monthly));
  const notes = [...extraNotes, ...built.notes];
  if (notes.length) {
    console.log('');
    console.log(`Notes (${notes.length}):`);
    for (const note of notes.slice(0, 40)) console.log(`- ${note}`);
    if (notes.length > 40) console.log(`- ${notes.length - 40} more`);
  }
  console.log('');
  console.log(`${built.jobs.length} jobs -> ${detailPath}`);
  console.log(`${built.monthly.length} monthly rows -> ${monthPath}`);
}

try {
  await import('dotenv/config');
} catch {
  // The Jobber token file is read directly when dotenv is not installed.
}

const range = { from: '2026-01-01', to: chicagoToday() };
const rawPath = arg('--from-raw');
let source;
if (rawPath) {
  source = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
} else {
  try {
    source = await loadDirect(range);
  } catch (err) {
    console.error(`Direct Jobber read failed: ${err.message}`);
    source = null;
  }
  if (!source) source = await loadViaMcp(range);
  const cache = '/tmp/job-labor-raw.json';
  fs.writeFileSync(cache, JSON.stringify(source));
  console.error(`Saved the read-only pull to ${cache}.`);
}

const extra = source.notes || [];
delete source.notes;
writeExport(buildLaborExport(source), extra);

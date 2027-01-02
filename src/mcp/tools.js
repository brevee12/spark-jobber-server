import {
  getInvoice,
  createExpense,
  deleteExpense,
  searchJobs,
  createClient,
  getClient,
  createProperty,
  createClientNote,
  createQuote,
  createVisit,
  getJob,
  searchInvoices,
  getQuote,
  introspectJobberSchema,
  listProducts,
  editProduct,
  createProduct,
  listTaxRates,
  listUsers,
  listVisitsForDay,
  setVisitCrew,
  rescheduleVisit,
  getRequest,
  createRequest,
  createAssessment,
  editAssessment,
  searchClients,
  searchQuotes,
  searchRequests,
  editQuote,
  createJob,
  createInvoice,
  deleteJobLineItems,
  listJobNotes,
  createJobNote,
  editJobNote,
  listExpenses,
} from '../../jobber/client.js';
import {
  fetchSimpleFinTransactions,
  getSimpleFinCacheInfo,
  markTransactionsProcessed,
  markTransactionsProcessedDurable,
  listProcessedTransactionIds,
} from '../services/simplefin.js';
import { buildStagingReport } from '../services/bankStaging.js';
import { filterOutstandingAgainstQbo } from '../services/qboPostedMatch.js';
import {
  loadSuggestionContext,
  suggestQboAccounts,
} from '../services/qboCategorySuggest.js';
import { runBookkeepingNotify } from '../services/bookkeepingNotify.js';
import { runQuoteMeeting } from './quoteMeeting.js';
import { runCrewSchedule } from './crewSchedule.js';
import { applySherwinInvoiceGallons, postPaintJobExpenses } from '../services/paintJobExpenses.js';
import { clearQboInvoiceTax } from '../services/qboInvoiceTax.js';
import { recordSubcontractorCheck } from '../services/subcontractorCheck.js';
import { workerWages } from '../services/workerWages.js';
import { importSherwinEmails } from '../services/sherwinEmailImport.js';
import { askArchive } from '../services/archiveSearch.js';
import { openArchive } from '../services/jobArchive.js';
import { archiveEmailInvoices } from '../http/archiveRoutes.js';
import {
  getSherwinWilliamsBills,
  postQboExpense,
  postQboCreditCardCredit,
  postQboDeposit,
  postQboTransfer,
  postQboUnpaidBill,
  postQboVendorCredit,
  deleteQboTransaction,
  getQboTransaction,
  getQboAccounts,
  getQboTaxSettings,
  getQboCashSummary,
  getQboProfitAndLoss,
} from '../services/qbo.js';

function ok(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function fail(err) {
  return {
    content: [{ type: 'text', text: `Error: ${err.message}` }],
    isError: true,
  };
}

const JOBBER_OPS = [
  'search_jobs',
  'search_invoices',
  'search_clients',
  'search_quotes',
  'search_requests',
  'get_job',
  'get_invoice',
  'get_quote',
  'create_client',
  'get_client',
  'create_property',
  'create_client_note',
  'create_quote',
  'update_quote',
  'create_expense',
  'list_expenses',
  'delete_expense',
  'schedule_visit',
  'list_products',
  'edit_product',
  'create_product',
  'list_tax_rates',
  'list_users',
  'day_schedule',
  'set_visit_crew',
  'reschedule_visit',
  'get_request',
  'create_request',
  'create_assessment',
  'edit_assessment',
  'create_job',
  'delete_job_line_items',
  'list_job_notes',
  'create_job_note',
  'edit_job_note',
  'create_invoice',
  'schema',
];

/**
 * Run one Jobber op. Throws on failure (caller records per-action errors).
 */
async function runJobberAction(action = {}) {
  const op = String(action.op || action.action || '').trim();
  if (!op) throw new Error('Each action needs op');

  switch (op) {
    case 'search_jobs': {
      const jobs = await searchJobs({
        jobNumber: action.jobNumber,
        query: action.query,
        limit: action.limit,
      });
      return { count: jobs.length, jobs };
    }
    case 'search_invoices': {
      return searchInvoices({
        clientName: action.clientName,
        status: action.status,
        invoiceNumber: action.invoiceNumber,
        query: action.query,
        limit: action.limit,
      });
    }
    case 'search_clients': {
      return searchClients({
        query: action.query || action.clientName || action.name,
        limit: action.limit,
      });
    }
    case 'search_quotes': {
      return searchQuotes({
        query: action.query || action.clientName,
        clientId: action.clientId,
        status: action.status,
        limit: action.limit,
      });
    }
    case 'search_requests': {
      return searchRequests({
        query: action.query || action.clientName,
        status: action.status,
        limit: action.limit,
      });
    }
    case 'get_job': {
      const jobId = action.jobId || action.id;
      return getJob(jobId);
    }
    case 'get_invoice': {
      const invoiceId = action.invoiceId || action.invoice_id || action.id;
      return getInvoice(invoiceId);
    }
    case 'get_quote': {
      const quoteId = action.quoteId || action.id;
      return getQuote(quoteId);
    }
    case 'create_client': {
      return createClient({
        firstName: action.firstName,
        lastName: action.lastName,
        companyName: action.companyName,
        isCompany: action.isCompany,
        email: action.email,
        phone: action.phone,
        billingAddress: action.billingAddress,
        properties: action.properties,
      });
    }
    case 'get_client': {
      return getClient(action.clientId || action.id);
    }
    case 'create_property': {
      return createProperty({
        clientId: action.clientId,
        name: action.name,
        address: action.address || action.propertyAddress,
        properties: action.properties,
      });
    }
    case 'create_client_note': {
      return createClientNote({
        clientId: action.clientId,
        message: action.message || action.note,
        pinned: action.pinned,
      });
    }
    case 'create_quote': {
      return createQuote({
        clientId: action.clientId,
        title: action.title,
        message: action.message,
        depositAmount: action.depositAmount,
        propertyId: action.propertyId,
        requestId: action.requestId,
        lineItems: action.lineItems,
      });
    }
    case 'update_quote': {
      return editQuote({
        quoteId: action.quoteId || action.id,
        title: action.title,
        message: action.message,
        depositAmount: action.depositAmount,
        lineItems: action.lineItems,
        replaceLineItems: Boolean(action.replaceLineItems),
      });
    }
    case 'list_expenses': {
      const expenses = await listExpenses({
        searchTerm: action.query || action.searchTerm || action.payee,
        limit: action.limit,
      });
      return { count: expenses.length, expenses };
    }
    case 'create_expense': {
      return createExpense({
        amount: action.amount,
        description: action.description,
        title: action.title,
        date: action.date,
        linkedJobId: action.linkedJobId || action.linked_job_id,
      });
    }
    case 'delete_expense': {
      return deleteExpense(action.expenseId || action.id);
    }
    case 'schedule_visit': {
      return createVisit({
        jobId: action.jobId,
        startAt: action.startAt,
        endAt: action.endAt,
        title: action.title,
        instructions: action.instructions,
        assignedUserIds: action.assignedUserIds,
        allDay: action.allDay,
      });
    }
    case 'list_tax_rates': {
      const rates = await listTaxRates();
      return { count: rates.length, rates };
    }
    case 'list_products': {
      const products = await listProducts({ searchTerm: action.query });
      return { count: products.length, products };
    }
    case 'edit_product': {
      return editProduct({
        productId: action.productId || action.id,
        unitPrice: action.unitPrice,
        markup: action.markup,
      });
    }
    case 'create_product': {
      return createProduct({
        name: action.name,
        unitPrice: action.unitPrice,
        internalUnitCost: action.internalUnitCost,
        markup: action.markup,
        category: action.category,
        taxable: action.taxable,
        description: action.description,
      });
    }
    case 'list_users': {
      const users = await listUsers();
      return { count: users.length, users };
    }
    case 'day_schedule': {
      return listVisitsForDay({ date: action.date });
    }
    case 'set_visit_crew': {
      return setVisitCrew({
        visitId: action.visitId || action.id,
        assignedUserIds: action.assignedUserIds || [],
      });
    }
    case 'reschedule_visit': {
      return rescheduleVisit({
        visitId: action.visitId || action.id,
        date: action.date,
        startTime: action.startTime,
        endDate: action.endDate,
        endTime: action.endTime,
      });
    }
    case 'get_request': {
      return getRequest(action.requestId || action.id);
    }
    case 'create_request': {
      return createRequest({
        clientId: action.clientId,
        propertyId: action.propertyId,
        title: action.title,
        details: action.details || action.message,
        message: action.message,
      });
    }
    case 'create_assessment': {
      return createAssessment({
        requestId: action.requestId || action.id,
        date: action.date,
        startTime: action.startTime,
        endTime: action.endTime,
        endDate: action.endDate,
        assignedUserIds: action.assignedUserIds,
        instructions: action.instructions,
      });
    }
    case 'edit_assessment': {
      return editAssessment({
        assessmentId: action.assessmentId || action.id,
        date: action.date,
        startTime: action.startTime,
        endTime: action.endTime,
        endDate: action.endDate,
        assignedUserIds: action.assignedUserIds,
        title: action.title,
        instructions: action.instructions,
      });
    }
    case 'create_job': {
      return createJob({
        propertyId: action.propertyId,
        requestId: action.requestId,
        quoteId: action.quoteId,
        title: action.title,
        lineItems: action.lineItems,
        notes: action.notes,
        invoicingType: action.invoicingType,
        invoicingSchedule: action.invoicingSchedule || 'NEVER',
        createVisits: action.createVisits,
      });
    }
    case 'delete_job_line_items': {
      return deleteJobLineItems({
        jobId: action.jobId || action.id,
        lineItemIds: action.lineItemIds,
      });
    }
    case 'list_job_notes': {
      const notes = await listJobNotes(action.jobId || action.id);
      return { count: notes.length, notes };
    }
    case 'create_job_note': {
      return createJobNote({
        jobId: action.jobId || action.id,
        message: action.message,
        pinned: action.pinned,
      });
    }
    case 'edit_job_note': {
      return editJobNote({
        noteId: action.noteId || action.id,
        message: action.message,
        pinned: action.pinned,
      });
    }
    case 'create_invoice': {
      return createInvoice({
        clientId: action.clientId,
        propertyId: action.propertyId,
        jobId: action.jobId,
        subject: action.subject || action.title,
        lineItems: action.lineItems,
        markSent: action.markSent,
        invoiceNet: action.invoiceNet,
        issuedDate: action.issuedDate,
      });
    }
    case 'schema': {
      return introspectJobberSchema({
        typeName: action.typeName,
        root: action.root,
        filter: action.filter,
      });
    }
    default:
      throw new Error(
        `Unknown Jobber op "${op}". Use one of: ${JOBBER_OPS.join(', ')}`
      );
  }
}

/**
 * Execute many Jobber actions under a single MCP Allow.
 * Continues after per-action failures so one bad row doesn't abort the batch.
 */
async function runJobberBatch(actions = []) {
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new Error('Provide actions: [{ op, ...params }, ...]');
  }
  if (actions.length > 25) {
    throw new Error('Max 25 Jobber actions per batch');
  }

  const results = [];
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i] || {};
    const op = action.op || action.action || null;
    try {
      const data = await runJobberAction(action);
      results.push({ index: i, op, ok: true, data });
    } catch (err) {
      results.push({ index: i, op, ok: false, error: err.message });
    }
  }

  return {
    count: results.length,
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

/**
 * Read-only bookkeeping snapshot for scheduled CFO reviews.
 * Does NOT write to QuickBooks (QBO writes stay on separate tools).
 */
export async function runBookkeepingReview(args = {}) {
  const out = {
    generatedAt: new Date().toISOString(),
    bankFeed: null,
    qbo: {},
    jobber: {},
    errors: [],
  };

  const wantBank = args.includeBankFeed !== false;
  const wantCash = args.includeCashBalances !== false;
  const wantAccounts = Boolean(args.includeAccounts);
  const wantSherwin = args.includeSherwinBills !== false;
  const wantPnl = Boolean(args.includeProfitAndLoss);
  const jobberActions = Array.isArray(args.jobberActions)
    ? args.jobberActions
    : [];

  if (wantBank) {
    try {
      let txs = await fetchSimpleFinTransactions({
        startDate: args.startDate,
        accountId: args.accountId,
        includeProcessed: Boolean(args.includeProcessed),
      });
      // Default: drop rows already booked in QBO (Purchase/Deposit/Transfer).
      // Without this, "outstanding" = entire SimpleFIN history minus a tiny seen list.
      const excludeBookedInQbo = args.excludeBookedInQbo !== false;
      let qboMatchSummary = null;
      let feedLines = txs;
      if (excludeBookedInQbo && txs.length) {
        const filtered = await filterOutstandingAgainstQbo(txs, {
          startDate: args.startDate,
          endDate: args.endDate,
          onlyOutstanding: true,
        });
        feedLines = [...filtered.outstanding, ...filtered.matched];
        txs = filtered.transactions;
        qboMatchSummary = filtered.summary;
      }
      if (args.markSeen && txs.length) {
        markTransactionsProcessed(txs.map((t) => t.id));
      }
      // Staging annotations tell Spark how to clear each row (esp. CC refunds).
      const staging = buildStagingReport(txs);
      let transactions = staging.transactions;
      let accounts = staging.accounts;
      let coaSuggestions = null;
      if (args.suggestQboAccounts !== false && transactions.length) {
        try {
          const ctx = await loadSuggestionContext();
          transactions = suggestQboAccounts(transactions, { ...ctx, feedLines });
          const byId = new Map(transactions.map((t) => [t.id, t]));
          accounts = accounts.map((a) => ({
            ...a,
            transactions: a.transactions.map((t) => byId.get(t.id) || t),
          }));
          coaSuggestions = {
            coaAccounts: ctx.accounts.length,
            historyPurchases: ctx.history.length,
            historyError: ctx.historyError,
          };
        } catch (err) {
          out.errors.push({ section: 'bankFeed.coaSuggestions', error: err.message });
        }
      }
      out.bankFeed = {
        count: staging.transactionCount,
        policy: staging.policy,
        accounts,
        transactions,
        qboMatch: qboMatchSummary,
        coaSuggestions,
        simplefin: getSimpleFinCacheInfo(),
        ...(args.includeMatched
          ? {
              matched: feedLines
                .filter((t) => t.alreadyInQbo)
                .map((t) => ({
                  id: t.id,
                  accountName: t.accountName,
                  date: t.date,
                  amount: t.amount,
                  description: t.description,
                  qboMatch: t.qboMatch,
                })),
            }
          : {}),
      };
    } catch (err) {
      out.errors.push({ section: 'bankFeed', error: err.message });
    }
  }

  if (wantCash) {
    try {
      out.qbo.cashBalances = await getQboCashSummary();
    } catch (err) {
      out.errors.push({ section: 'qbo.cashBalances', error: err.message });
    }
  }

  if (wantAccounts) {
    try {
      const accounts = await getQboAccounts({
        filter: args.accountFilter,
        accountType: args.accountType,
      });
      out.qbo.accounts = { count: accounts.length, accounts };
    } catch (err) {
      out.errors.push({ section: 'qbo.accounts', error: err.message });
    }
  }

  if (wantSherwin) {
    try {
      const bills = await getSherwinWilliamsBills({
        maxResults: args.sherwinLimit ?? 15,
      });
      out.qbo.sherwinBills = { count: bills.length, bills };
    } catch (err) {
      out.errors.push({ section: 'qbo.sherwinBills', error: err.message });
    }
  }

  if (wantPnl) {
    try {
      out.qbo.profitAndLoss = await getQboProfitAndLoss({
        startDate: args.pnlStartDate || args.startDate,
        endDate: args.pnlEndDate || args.endDate,
      });
    } catch (err) {
      out.errors.push({ section: 'qbo.profitAndLoss', error: err.message });
    }
  }

  if (jobberActions.length) {
    try {
      out.jobber = await runJobberBatch(jobberActions);
    } catch (err) {
      out.errors.push({ section: 'jobber', error: err.message });
    }
  }

  return out;
}

/** MCP tool descriptors for ListTools — slim surface to minimize Spark Allows */
export const toolDefinitions = [
  {
    name: 'jobber_batch',
    description:
      'PREFERRED Jobber tool. ONE Allow for many ops: search_clients, search_quotes, search_requests, search_jobs, search_invoices, get_job/invoice/quote, create_client, create_request, create_quote, update_quote, create_job, create_invoice (draft unless markSent), create/delete expense, schedule_visit, list_products (price book), edit_product (selling price and markup percentage only; does not change unit cost or prices already on quotes, jobs, or invoices), create_product (one new catalog item, including unit cost), list_users (crew), day_schedule, set_visit_crew, reschedule_visit. For day-of crew changes prefer crew_schedule. For voice quote meetings prefer quote_meeting (plans client+quote create/update). create_client, create_request, and create_quote ARE supported — do not claim they are missing. create_request needs an existing client id; client create stays separate. Job, quote, request, and invoice numbers are separate sequences; search_jobs jobNumber matches Job.jobNumber only. Does NOT write to QuickBooks.',
    inputSchema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          description: `Jobber operations to run in order. op must be one of: ${JOBBER_OPS.join(', ')}`,
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                description: `Operation name: ${JOBBER_OPS.join(' | ')}`,
              },
              // Common fields (validated per-op at runtime)
              jobNumber: { type: 'string' },
              query: { type: 'string' },
              limit: { type: 'number' },
              clientName: { type: 'string' },
              name: { type: 'string' },
              status: { type: 'string' },
              invoiceNumber: { type: 'string' },
              jobId: { type: 'string' },
              invoiceId: { type: 'string' },
              quoteId: { type: 'string' },
              expenseId: { type: 'string' },
              clientId: { type: 'string' },
              firstName: { type: 'string' },
              lastName: { type: 'string' },
              companyName: { type: 'string' },
              isCompany: { type: 'boolean' },
              isLead: { type: 'boolean' },
              email: { type: 'string' },
              phone: { type: 'string' },
              note: { type: 'string' },
              billingAddress: { type: 'object' },
              properties: {
                type: 'array',
                description: 'Service properties: [{ street1, city, province, postalCode, country, name }]',
              },
              address: { type: 'object', description: 'create_property address' },
              propertyAddress: { type: 'object' },
              pinned: { type: 'boolean' },
              city: { type: 'string' },
              province: { type: 'string' },
              postalCode: { type: 'string' },
              country: { type: 'string' },
              street1: { type: 'string' },
              title: { type: 'string' },
              message: { type: 'string' },
              details: {
                type: 'string',
                description: 'create_request: the lead details or webform message',
              },
              depositAmount: { type: 'number' },
              propertyId: { type: 'string' },
              requestId: { type: 'string' },
              lineItems: { type: 'array' },
              replaceLineItems: { type: 'boolean' },
              amount: { type: 'number' },
              description: { type: 'string' },
              date: { type: 'string' },
              linkedJobId: { type: 'string' },
              startAt: { type: 'string' },
              endAt: { type: 'string' },
              instructions: { type: 'string' },
              assignedUserIds: {
                type: 'array',
                items: { type: 'string' },
              },
              allDay: { type: 'boolean' },
              visitId: { type: 'string' },
              startTime: { type: 'string', description: 'HH:MM (reschedule_visit)' },
              endDate: { type: 'string' },
              endTime: { type: 'string' },
              assessmentId: { type: 'string' },
              typeName: { type: 'string', description: 'schema op: GraphQL type to describe' },
              root: { type: 'string', description: "schema op: 'query' or 'mutation' to list root fields" },
              filter: { type: 'string', description: 'schema op: regex on field names' },
              productId: {
                type: 'string',
                description: 'edit_product: catalog item id from list_products',
              },
              unitPrice: {
                type: 'number',
                description:
                  'edit_product: selling price (Jobber defaultUnitCost). Does not change the unit cost.',
              },
              markup: {
                type: 'number',
                description:
                  'edit_product or create_product: markup percentage added to cost. 50 means the price is 1.5 times cost.',
              },
              internalUnitCost: {
                type: 'number',
                description: 'create_product: what the company pays per unit. edit_product cannot set this.',
              },
              category: {
                type: 'string',
                description: 'create_product: PRODUCT or SERVICE',
              },
              taxable: {
                type: 'boolean',
                description: 'create_product: whether the item is taxable',
              },
            },
            required: ['op'],
          },
        },
      },
      required: ['actions'],
    },
  },
  {
    name: 'quote_meeting',
    description:
      'PREFERRED after summarizing a client quote-meeting voice recording. ONE Allow: search clients/quotes/requests, decide whether to create or reuse a client and whether to update an existing draft quote or create a new one, then optionally write the Jobber draft (apply:true) so it is ready to review/send. Pass clientName/street/phone/email/title/message/lineItems from the transcript. Dry-run with apply:false first if unsure. House style (docs/skills/jobber-quote-style.md): short scope title ("Exterior Repaint"), lines from Products & Services ("1 Labor" hours at the $60 house rate with "To …" scope lines and *exclusions, paint gallons, "Misc. Supplies", "TZ 50 Lift" days), message usually empty, 20% deposit only when mentioned.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: {
          type: 'boolean',
          description:
            'false (default) = plan only; true = create/update client+quote in Jobber',
        },
        clientId: { type: 'string', description: 'Force use this client id' },
        quoteId: { type: 'string', description: 'Force update this quote id' },
        requestId: {
          type: 'string',
          description:
            'Jobber request id (EncodedId or numeric, e.g. 34791561) to convert into the quote',
        },
        clientName: {
          type: 'string',
          description: 'Full name from transcript (e.g. Tim Urbanski)',
        },
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        companyName: { type: 'string' },
        isCompany: { type: 'boolean' },
        isLead: { type: 'boolean' },
        email: { type: 'string' },
        phone: { type: 'string' },
        street: {
          type: 'string',
          description: 'Job site street (e.g. Fountain View Drive)',
        },
        billingAddress: { type: 'object' },
        propertyAddress: { type: 'object' },
        propertyId: { type: 'string' },
        title: { type: 'string' },
        message: { type: 'string' },
        meetingNotes: {
          type: 'string',
          description: 'Short Gemini summary of the recording',
        },
        depositAmount: { type: 'number' },
        lineItems: {
          type: 'array',
          description:
            'Quote lines: [{ name, description, quantity, unitPrice?, taxable?, optional? }]. name must be a Jobber Products & Services item (e.g. "1 Labor", "Emerald Exterior - Satin", "Misc. Supplies", "TZ 50 Lift"); price/taxable default from the catalog. See docs/skills/jobber-quote-style.md.',
          items: { type: 'object' },
        },
        replaceLineItems: {
          type: 'boolean',
          description:
            'When updating a quote, replace existing lines (default true if lineItems provided)',
        },
        allowCustomLineItems: {
          type: 'boolean',
          description:
            'Allow lines that are not in Products & Services (default false — apply refuses them)',
        },
      },
    },
  },
  {
    name: 'crew_schedule',
    description:
      'Jobber crew/schedule for a day. No changes = show that day\'s visits with crew + the team list. With changes = plan (apply:false) or make (apply:true) day-of crew edits and reschedules. Nothing is written if any person or job is ambiguous. Use for "put Kevin and Tom on Urbanski today", "take Ryan off Blom", "move Thomason to Friday".',
    inputSchema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description: "today (default) | tomorrow | weekday name | YYYY-MM-DD (America/Chicago)",
        },
        apply: { type: 'boolean', description: 'false (default) = plan only; true = write to Jobber' },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              job: {
                type: 'string',
                description: 'Client name, job number (e.g. 26097), job title, or visit id — must match one visit that day',
              },
              people: {
                type: 'array',
                items: { type: 'string' },
                description: 'Team member names (first name ok if unique)',
              },
              mode: {
                type: 'string',
                description: 'add (default) | set (replace crew) | remove',
              },
              exclusive: {
                type: 'boolean',
                description: 'Also take these people off their other visits that day',
              },
              moveTo: {
                type: 'string',
                description: 'Reschedule this visit to another day (today/tomorrow/weekday/YYYY-MM-DD)',
              },
              startTime: { type: 'string', description: 'HH:MM for moveTo (optional)' },
              endTime: { type: 'string', description: 'HH:MM for moveTo (optional)' },
              createVisitIfMissing: {
                type: 'boolean',
                description: 'If the job has no visit that day, add an all-day visit with these people',
              },
            },
            required: ['job'],
          },
        },
      },
    },
  },
  {
    name: 'bookkeeping_review',
    description:
      'PREFERRED read-only CFO snapshot for scheduled reports. ONE Allow fetches bank feed (SimpleFIN) with staging Notes & Treatment per transaction, QBO cash balances, optional accounts/P&L/Sherwin bills, and optional Jobber lookups via jobberActions. Credit-card refunds/credits are annotated qboWriteTool qbo_create_cc_credit (original expense account). Does NOT create/edit/delete anything in QuickBooks — use qbo_create_* / qbo_delete_transaction for writes (separate Allow).',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: {
          type: 'string',
          description: 'Bank feed / P&L lower bound YYYY-MM-DD',
        },
        endDate: {
          type: 'string',
          description: 'Optional P&L end date YYYY-MM-DD',
        },
        accountId: {
          type: 'string',
          description: 'Optional SimpleFIN account id filter',
        },
        includeProcessed: {
          type: 'boolean',
          description:
            'Include email-seen bank txs (SIMPLEFIN_PROCESSED_IDS; default false)',
        },
        excludeBookedInQbo: {
          type: 'boolean',
          description:
            'Exclude SimpleFIN rows that already match a QBO Purchase/Deposit/Transfer (default true). This is the real outstanding filter.',
        },
        includeMatched: {
          type: 'boolean',
          description:
            'Also return bankFeed.matched: feed lines already in QBO with the QBO record they matched (duplicate audit)',
        },
        suggestQboAccounts: {
          type: 'boolean',
          description:
            'Map each line to an existing QBO COA account via payee history (default true)',
        },
        markSeen: {
          type: 'boolean',
          description: 'Mark returned bank txs as processed (default false)',
        },
        includeBankFeed: {
          type: 'boolean',
          description: 'Include SimpleFIN bank feed (default true)',
        },
        includeCashBalances: {
          type: 'boolean',
          description: 'Include QBO cash/LOC/CC balances (default true)',
        },
        includeAccounts: {
          type: 'boolean',
          description: 'Include QBO account list (default false)',
        },
        accountFilter: {
          type: 'string',
          description: 'Optional account name substring when includeAccounts',
        },
        accountType: {
          type: 'string',
          description: 'Optional AccountType filter when includeAccounts',
        },
        includeSherwinBills: {
          type: 'boolean',
          description: 'Include Sherwin-Williams bills (default true)',
        },
        sherwinLimit: {
          type: 'number',
          description: 'Max Sherwin bills (default 15)',
        },
        includeProfitAndLoss: {
          type: 'boolean',
          description: 'Include QBO P&L (default false)',
        },
        pnlStartDate: { type: 'string' },
        pnlEndDate: { type: 'string' },
        jobberActions: {
          type: 'array',
          description:
            'Optional Jobber ops to include in this same Allow (same shape as jobber_batch.actions)',
          items: { type: 'object' },
        },
      },
    },
  },
  {
    name: 'worker_wages',
    description:
      'Read one worker’s gross pay. Uses QuickBooks payroll journals when the employee is named on them, and Jobber payable hours times the labour rate otherwise. Does not change anything.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Worker name, for example Sean Dougherty' },
        start: { type: 'string', description: 'First date to include, YYYY-MM-DD. Default 2025-01-01' },
      },
      required: ['name'],
    },
  },
  {
    name: 'record_subcontractor_check',
    description:
      'Record a handwritten subcontractor check. QuickBooks gets a check to that vendor, using the same category as earlier checks to them, so it stays on the 1099. Jobber gets an expense only when a job number is given and that job exists. Refuses a duplicate check number or the same vendor, amount, and date. apply:false shows the plan and the earlier checks. apply:true writes.',
    inputSchema: {
      type: 'object',
      properties: {
        payee: { type: 'string', description: 'Name on the check, matching the QuickBooks vendor' },
        amount: { type: 'number' },
        checkNumber: { type: 'string', description: 'Check number printed on the check' },
        txnDate: { type: 'string', description: 'Date written on the check, YYYY-MM-DD' },
        jobNumber: { type: 'string', description: 'Jobber job number, when the check names one' },
        memo: { type: 'string' },
        apply: { type: 'boolean', description: 'false (default) = plan only; true = write the check' },
      },
      required: ['payee', 'amount', 'checkNumber', 'txnDate'],
    },
  },
  {
    name: 'qbo_create_expense',
    description:
      'WRITE to QuickBooks: create a Purchase (check/CC charge only — positive expense amounts). Never use for credit-card refunds/credits (positive amounts on a CC account) — use qbo_create_cc_credit. Requires its own Allow — do not batch with Jobber.',
    inputSchema: {
      type: 'object',
      properties: {
        paymentAccountId: {
          type: 'string',
          description: 'QBO bank or credit-card Account Id used to pay',
        },
        categoryAccountId: {
          type: 'string',
          description: 'QBO expense Account Id for categorization',
        },
        amount: { type: 'number', description: 'Expense amount' },
        txnDate: { type: 'string', description: 'YYYY-MM-DD (optional)' },
        payeeName: { type: 'string', description: 'Vendor / payee name' },
        memo: { type: 'string', description: 'Memo / private note' },
        paymentType: {
          type: 'string',
          description: "Optional: 'Check' or 'CreditCard' (auto-inferred if omitted)",
        },
      },
      required: ['paymentAccountId', 'categoryAccountId', 'amount'],
    },
  },
  {
    name: 'qbo_create_cc_credit',
    description:
      'WRITE to QuickBooks: create a Credit Card Credit (refund/return on a credit card) booked back to the original expense account. Refuses if the card already has a same-amount record within ±1 day (returns status skipped_duplicate). After posting, the Banking feed line should be MATCHED, not added. Requires its own Allow.',
    inputSchema: {
      type: 'object',
      properties: {
        creditCardAccountId: {
          type: 'string',
          description: 'QBO Credit Card Account Id that received the refund',
        },
        categoryAccountId: {
          type: 'string',
          description: 'QBO expense Account Id of the original purchase (refund offsets it)',
        },
        amount: { type: 'number', description: 'Refund amount (positive)' },
        txnDate: { type: 'string', description: 'YYYY-MM-DD (optional)' },
        payeeName: { type: 'string', description: 'Vendor / payee name (optional)' },
        memo: { type: 'string', description: 'Memo / private note' },
        allowDuplicate: {
          type: 'boolean',
          description: 'Skip the ±1 day duplicate check (default false)',
        },
      },
      required: ['creditCardAccountId', 'categoryAccountId', 'amount'],
    },
  },
  {
    name: 'qbo_create_deposit',
    description:
      'WRITE to QuickBooks: create a Bank Deposit into a checking/bank account (owner loans, non-invoice income). Never use for credit-card refunds — CC credits are not bank deposits; use qbo_create_cc_credit. Requires its own Allow — do not batch with Jobber.',
    inputSchema: {
      type: 'object',
      properties: {
        depositAccountId: {
          type: 'string',
          description: 'QBO bank/checking Account Id receiving the deposit',
        },
        sourceAccountId: {
          type: 'string',
          description:
            'QBO source Account Id (e.g. Loan from Shareholder, Other Income)',
        },
        amount: { type: 'number', description: 'Deposit amount' },
        txnDate: { type: 'string', description: 'YYYY-MM-DD (optional)' },
        payeeName: {
          type: 'string',
          description: 'Optional received-from name (Vendor or Customer)',
        },
        memo: { type: 'string', description: 'Memo / private note' },
      },
      required: ['depositAccountId', 'sourceAccountId', 'amount'],
    },
  },
  {
    name: 'qbo_create_transfer',
    description:
      'WRITE to QuickBooks: transfer between accounts (CC autopay Checking→Capital One, LOC draw/paydown). Preferred API write for credit-card payments. Requires its own Allow.',
    inputSchema: {
      type: 'object',
      properties: {
        fromAccountId: {
          type: 'string',
          description: 'QBO Account Id money leaves',
        },
        toAccountId: {
          type: 'string',
          description: 'QBO Account Id money enters',
        },
        amount: { type: 'number', description: 'Transfer amount' },
        txnDate: { type: 'string', description: 'YYYY-MM-DD (optional)' },
        memo: { type: 'string', description: 'Memo / private note' },
      },
      required: ['fromAccountId', 'toAccountId', 'amount'],
    },
  },
  {
    name: 'qbo_create_bill',
    description:
      'WRITE to QuickBooks: create an unpaid Bill (accounts payable) for an existing vendor. Default vendor is Reimbursement Brennan (id 12). Leaves the bill unpaid — do not use this to mark Brennan reimbursed, and do not follow with a BillPayment unless he has actually been paid. Never use qbo_create_expense for owner-reimbursable amounts (that records a paid Purchase). Does not create vendors or accounts. Requires its own Allow — do not batch with Jobber.',
    inputSchema: {
      type: 'object',
      properties: {
        vendorId: {
          type: 'string',
          description: 'Existing QBO Vendor Id. Defaults to 12 (Reimbursement Brennan).',
        },
        vendorName: {
          type: 'string',
          description: 'Existing vendor DisplayName if vendorId is omitted.',
        },
        txnDate: {
          type: 'string',
          description: 'YYYY-MM-DD used when a line omits date',
        },
        dueDate: { type: 'string', description: 'Optional due date YYYY-MM-DD' },
        memo: { type: 'string', description: 'Private note' },
        lines: {
          type: 'array',
          description:
            'Bill lines. Each needs amount (positive), expenseAccountId, description, and date (YYYY-MM-DD). Lines on different dates become separate unpaid bills.',
          items: {
            type: 'object',
            properties: {
              amount: { type: 'number' },
              expenseAccountId: { type: 'string', description: 'Existing QBO expense Account Id' },
              description: { type: 'string' },
              date: { type: 'string', description: 'YYYY-MM-DD' },
            },
            required: ['amount', 'expenseAccountId', 'description'],
          },
        },
      },
      required: ['lines'],
    },
  },
  {
    name: 'qbo_create_vendor_credit',
    description:
      'WRITE to QuickBooks: create a VendorCredit against an existing vendor (default Reimbursement Brennan, id 12). Use for a credit owed by that vendor, including a negative reimbursement line. Does not pay a bill and does not create a BillPayment. Does not create vendors or accounts. Requires its own Allow — do not batch with Jobber.',
    inputSchema: {
      type: 'object',
      properties: {
        vendorId: {
          type: 'string',
          description: 'Existing QBO Vendor Id. Defaults to 12 (Reimbursement Brennan).',
        },
        vendorName: {
          type: 'string',
          description: 'Existing vendor DisplayName if vendorId is omitted.',
        },
        txnDate: {
          type: 'string',
          description: 'YYYY-MM-DD used when a line omits date',
        },
        memo: { type: 'string', description: 'Private note' },
        lines: {
          type: 'array',
          description:
            'Credit lines. Each needs amount (positive or negative), expenseAccountId, description, and date (YYYY-MM-DD). Negative amounts are stored as a positive vendor credit.',
          items: {
            type: 'object',
            properties: {
              amount: { type: 'number' },
              expenseAccountId: { type: 'string', description: 'Existing QBO expense Account Id' },
              description: { type: 'string' },
              date: { type: 'string', description: 'YYYY-MM-DD' },
            },
            required: ['amount', 'expenseAccountId', 'description'],
          },
        },
      },
      required: ['lines'],
    },
  },
  {
    name: 'qbo_get_transaction',
    description:
      'Read one QuickBooks Purchase, Deposit, Bill, or VendorCredit by Id. Does not change the books. Use this to confirm a record before qbo_delete_transaction.',
    inputSchema: {
      type: 'object',
      properties: {
        transactionId: {
          type: 'string',
          description: 'QBO transaction Id',
        },
        transactionType: {
          type: 'string',
          description: "'purchase', 'deposit', 'bill', or 'vendorcredit'",
        },
      },
      required: ['transactionId', 'transactionType'],
    },
  },
  {
    name: 'qbo_delete_transaction',
    description:
      'WRITE to QuickBooks: delete a Purchase, Deposit, Bill, or VendorCredit. Read the record first and confirm the Id and amount. Requires its own Allow.',
    inputSchema: {
      type: 'object',
      properties: {
        transactionId: {
          type: 'string',
          description: 'QBO transaction Id',
        },
        transactionType: {
          type: 'string',
          description: "'purchase', 'deposit', 'bill', or 'vendorcredit'",
        },
      },
      required: ['transactionId', 'transactionType'],
    },
  },
  {
    name: 'bookkeeping_mark_seen',
    description:
      'After Brennan approves/skips numbered staging lines in Cursor chat: mark those SimpleFIN transaction ids as processed so the next morning brief does not re-list them. Does NOT write to QuickBooks. Use durable:true to persist ids across Render deploys. For feed-only lines (doNotPostViaApi), approve means clear in the QBO Banking feed — do not also call qbo_create_* (that would duplicate).',
    inputSchema: {
      type: 'object',
      properties: {
        transactionIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'SimpleFIN transaction ids (TRN-...) from the brief',
        },
        durable: {
          type: 'boolean',
          description:
            'Persist SIMPLEFIN_PROCESSED_IDS to Render env (default true)',
        },
      },
      required: ['transactionIds'],
    },
  },
  {
    name: 'email_bookkeeping_brief',
    description:
      'STAGE-ONLY: run bookkeeping_review (bank staging + cash, no QBO writes), email a numbered §1/§2/§3 brief to BOOKKEEPING_NOTIFY_EMAIL (bootstrap: brevee12@gmail.com via Resend onboarding@resend.dev). Includes CURSOR_AGENT_URL for approve-by-number in Cursor chat — not Slack. Health-gated when SimpleFIN/QBO/Resend missing. Use dryRun to preview without sending.',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description:
            'Override recipient (default BOOKKEEPING_NOTIFY_EMAIL / brevee12@gmail.com)',
        },
        startDate: {
          type: 'string',
          description:
            'Bank feed lower bound YYYY-MM-DD (default: last 45 days — current feed window)',
        },
        includeProcessed: {
          type: 'boolean',
          description:
            'Include email-seen bank txs (default false — morning stage-only)',
        },
        excludeBookedInQbo: {
          type: 'boolean',
          description:
            'Exclude rows already booked in QBO (default true)',
        },
        includeSherwinBills: {
          type: 'boolean',
          description: 'Include Sherwin bills sample (default true)',
        },
        maxItems: {
          type: 'number',
          description: 'Max numbered staging lines in the email (default 80)',
        },
        agentUrl: {
          type: 'string',
          description:
            'Cursor agent/chat URL for approve-by-number (default CURSOR_AGENT_URL)',
        },
        dryRun: {
          type: 'boolean',
          description: 'Format brief only; do not call Resend (default false)',
        },
        skipHealthGate: {
          type: 'boolean',
          description: 'Skip SimpleFIN/QBO/Resend preflight (default false)',
        },
      },
    },
  },
  {
    name: 'apply_sherwin_invoice_gallons',
    description:
      'Write gallon counts from Sherwin invoice text onto the matching Jobber jobs. Each invoice needs docNumber, jobNumber (the PO), date, amount, gallons, and lines (qty, size, description, gallons). A PO that is not a 4–6 digit job number is skipped. An invoice already on the job is updated. A pinned job note shows the total gallons. apply:false plans; apply:true writes.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: {
          type: 'boolean',
          description: 'false (default) = plan only; true = update Jobber expenses and the job note',
        },
        invoices: {
          type: 'array',
          description: 'Parsed Sherwin invoices with docNumber, jobNumber, date, amount, gallons, and lines',
        },
      },
    },
  },
  {
    name: 'import_sherwin_emails',
    description:
      'Read Sherwin-Williams invoice emails from the Resend inbox (Gmail forwards veenstrapainting@gmail.com there) and put each one on the Jobber job in PO#. Gallons come from the invoice. apply:false plans. apply:true writes expenses and remembers the email so it is not posted again. A PO that is not a 4–6 digit job number is skipped. An invoice already on the job is updated.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: {
          type: 'boolean',
          description: 'false (default) = plan only; true = write Jobber expenses and mark the emails seen',
        },
        limit: {
          type: 'number',
          description: 'How many recent inbox emails to consider (default 30)',
        },
        includeSeen: {
          type: 'boolean',
          description: 'Include emails already imported (default false)',
        },
      },
    },
  },
  {
    name: 'ask_archive',
    description:
      'Answer a plain-language question from the Sherwin invoice and job archive (product, color, job number, month). The answer is only rows on file. A misspelled product is matched to a real name. Does not post to Jobber or QuickBooks.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'For example: When did we last use Cashmere? What jobs did we do last March?',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'qbo_tax_settings',
    description: 'Read QuickBooks sales tax preferences, including whether Automated Sales Tax is on. Does not change anything.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'clear_qbo_invoice_tax',
    description:
      'Remove QuickBooks sales tax that Jobber did not charge. Jobber is the source of truth. A QuickBooks invoice is changed only when its extra amount is the sales tax and the customer has not already paid more than the Jobber total. apply:false shows the plan. apply:true updates those invoices and marks the lines non-taxable.',
    inputSchema: {
      type: 'object',
      properties: {
        docNumbers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Jobber invoice numbers, which QuickBooks stores as DocNumber',
        },
        apply: {
          type: 'boolean',
          description: 'false (default) = plan only; true = remove the tax in QuickBooks',
        },
      },
      required: ['docNumbers'],
    },
  },
  {
    name: 'post_paint_job_expenses',
    description:
      'Post Sherwin-Williams QBO bills as Jobber expenses on the job whose job number is the PO# (for example 26086). Each expense notes how many gallons were bought, and a pinned job note shows the total gallons. A count is recorded only when the same product has an exact one-gallon price on another line; 5-gallon prices are not guessed. Jobber numbers jobs, quotes, requests, and invoices separately, so the PO is matched only to Job.jobNumber. POs like SHOP or a client name are skipped. apply:false shows the plan; apply:true writes the expenses and the gallon notes.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: {
          type: 'boolean',
          description: 'false (default) = plan only; true = create the Jobber expenses',
        },
        maxResults: {
          type: 'number',
          description: 'How many recent Sherwin bills to consider (default 100)',
        },
      },
    },
  },
];

/** Dispatch a tool call by name */
export async function callTool(name, args = {}) {
  try {
    switch (name) {
      case 'jobber_batch': {
        const batch = await runJobberBatch(args.actions);
        return ok(batch);
      }

      case 'crew_schedule': {
        return ok(await runCrewSchedule(args));
      }

      case 'quote_meeting': {
        const meeting = await runQuoteMeeting(args);
        return ok(meeting);
      }

      case 'qbo_tax_settings': {
        return ok(await getQboTaxSettings());
      }

      case 'clear_qbo_invoice_tax': {
        const docs = Array.isArray(args.docNumbers) ? args.docNumbers : [];
        if (!docs.length) throw new Error('docNumbers required');
        return ok(await clearQboInvoiceTax({
          docNumbers: docs,
          apply: Boolean(args.apply),
        }));
      }

      case 'post_paint_job_expenses': {
        return ok(await postPaintJobExpenses({
          maxResults: args.maxResults,
          apply: Boolean(args.apply),
        }));
      }

      case 'apply_sherwin_invoice_gallons': {
        return ok(await applySherwinInvoiceGallons({
          invoices: args.invoices,
          apply: Boolean(args.apply),
        }));
      }

      case 'import_sherwin_emails': {
        return ok(await importSherwinEmails({
          apply: Boolean(args.apply),
          limit: args.limit,
          includeSeen: Boolean(args.includeSeen),
          onInvoices: args.apply ? archiveEmailInvoices : undefined,
        }));
      }

      case 'ask_archive': {
        const db = openArchive();
        const result = await askArchive(db, args.question || args.q || '');
        return ok({
          answer: result.answer,
          interpreted: result.interpreted,
          rows: result.rows,
          jobs: result.jobs,
        });
      }

      case 'bookkeeping_review': {
        const review = await runBookkeepingReview(args);
        return ok(review);
      }

      case 'email_bookkeeping_brief': {
        const result = await runBookkeepingNotify({
          runReview: runBookkeepingReview,
          to: args.to,
          agentUrl: args.agentUrl,
          dryRun: Boolean(args.dryRun),
          skipHealthGate: Boolean(args.skipHealthGate),
          maxItems: args.maxItems,
          reviewArgs: {
            startDate: args.startDate,
            includeProcessed: Boolean(args.includeProcessed),
            excludeBookedInQbo: args.excludeBookedInQbo,
            includeSherwinBills: args.includeSherwinBills,
          },
        });
        return ok(result);
      }

      case 'bookkeeping_mark_seen': {
        const ids = Array.isArray(args.transactionIds)
          ? args.transactionIds
          : [];
        if (!ids.length) {
          throw new Error('transactionIds required');
        }
        const durable = args.durable !== false;
        const result = durable
          ? await markTransactionsProcessedDurable(ids)
          : {
              count: markTransactionsProcessed(ids),
              added: ids.length,
              ids: listProcessedTransactionIds(),
              durable: null,
            };
        return ok({
          ...result,
          marked: ids.map(String),
          note: 'Marked seen for email dedupe only — no QuickBooks writes.',
        });
      }

      // --- QBO writes (separate Allows) ---
      case 'worker_wages': {
        if (!args.name) throw new Error('name is required');
        return ok(await workerWages({ name: args.name, start: args.start }));
      }

      case 'record_subcontractor_check': {
        if (!args.payee || args.amount == null || !args.checkNumber || !args.txnDate) {
          throw new Error('payee, amount, checkNumber, and txnDate are required');
        }
        return ok(await recordSubcontractorCheck({
          payee: args.payee,
          amount: args.amount,
          checkNumber: args.checkNumber,
          txnDate: args.txnDate,
          jobNumber: args.jobNumber,
          memo: args.memo,
          apply: Boolean(args.apply),
        }));
      }

      case 'qbo_create_expense': {
        const created = await postQboExpense({
          paymentAccountId: args.paymentAccountId,
          categoryAccountId: args.categoryAccountId,
          amount: args.amount,
          txnDate: args.txnDate,
          payeeName: args.payeeName,
          memo: args.memo,
          paymentType: args.paymentType,
        });
        return ok(created);
      }

      case 'qbo_create_cc_credit': {
        const credit = await postQboCreditCardCredit({
          creditCardAccountId: args.creditCardAccountId,
          categoryAccountId: args.categoryAccountId,
          amount: args.amount,
          txnDate: args.txnDate,
          payeeName: args.payeeName,
          memo: args.memo,
          allowDuplicate: Boolean(args.allowDuplicate),
        });
        return ok(credit);
      }

      case 'qbo_create_deposit': {
        const deposit = await postQboDeposit({
          depositAccountId: args.depositAccountId,
          sourceAccountId: args.sourceAccountId,
          amount: args.amount,
          txnDate: args.txnDate,
          payeeName: args.payeeName,
          memo: args.memo,
        });
        return ok(deposit);
      }

      case 'qbo_create_transfer': {
        const transfer = await postQboTransfer({
          fromAccountId: args.fromAccountId,
          toAccountId: args.toAccountId,
          amount: args.amount,
          txnDate: args.txnDate,
          memo: args.memo,
        });
        return ok(transfer);
      }

      case 'qbo_create_bill': {
        if (!Array.isArray(args.lines) || args.lines.length === 0) {
          throw new Error('lines are required');
        }
        return ok(
          await postQboUnpaidBill({
            vendorId: args.vendorId,
            vendorName: args.vendorName,
            txnDate: args.txnDate,
            dueDate: args.dueDate,
            memo: args.memo,
            lines: args.lines,
          })
        );
      }

      case 'qbo_create_vendor_credit': {
        if (!Array.isArray(args.lines) || args.lines.length === 0) {
          throw new Error('lines are required');
        }
        return ok(
          await postQboVendorCredit({
            vendorId: args.vendorId,
            vendorName: args.vendorName,
            txnDate: args.txnDate,
            memo: args.memo,
            lines: args.lines,
          })
        );
      }

      case 'qbo_get_transaction': {
        return ok(
          await getQboTransaction({
            transactionId: args.transactionId,
            transactionType: args.transactionType,
          })
        );
      }

      case 'qbo_delete_transaction': {
        const deleted = await deleteQboTransaction({
          transactionId: args.transactionId,
          transactionType: args.transactionType,
        });
        return ok(deleted);
      }

      // --- Legacy aliases (hidden from ListTools; still work if Spark caches old names) ---
      case 'get_jobber_invoice':
        return ok(await getInvoice(args.invoice_id));
      case 'create_jobber_expense':
        return ok(
          await createExpense({
            amount: args.amount,
            description: args.description,
            title: args.title,
            date: args.date,
            linkedJobId: args.linked_job_id,
          })
        );
      case 'jobber_search_jobs': {
        const jobs = await searchJobs({
          jobNumber: args.jobNumber,
          query: args.query,
          limit: args.limit,
        });
        return ok({ count: jobs.length, jobs });
      }
      case 'jobber_create_client':
        return ok(
          await createClient({
            firstName: args.firstName,
            lastName: args.lastName,
            companyName: args.companyName,
            isCompany: args.isCompany,
            isLead: args.isLead,
            email: args.email,
            phone: args.phone,
            note: args.note,
            billingAddress: args.billingAddress,
          })
        );
      case 'jobber_create_quote':
        return ok(
          await createQuote({
            clientId: args.clientId,
            title: args.title,
            message: args.message,
            depositAmount: args.depositAmount,
            propertyId: args.propertyId,
            lineItems: args.lineItems,
          })
        );
      case 'jobber_delete_expense':
        return ok(await deleteExpense(args.expenseId));
      case 'jobber_schedule_visit':
        return ok(
          await createVisit({
            jobId: args.jobId,
            startAt: args.startAt,
            endAt: args.endAt,
            title: args.title,
            instructions: args.instructions,
            assignedUserIds: args.assignedUserIds,
            allDay: args.allDay,
          })
        );
      case 'jobber_get_job':
        return ok(await getJob(args.jobId));
      case 'jobber_search_invoices':
        return ok(
          await searchInvoices({
            clientName: args.clientName,
            status: args.status,
            invoiceNumber: args.invoiceNumber,
            query: args.query,
            limit: args.limit,
          })
        );
      case 'jobber_get_quote':
        return ok(await getQuote(args.quoteId));
      case 'bank_feed_fetch': {
        const txs = await fetchSimpleFinTransactions({
          startDate: args.startDate,
          accountId: args.accountId,
          includeProcessed: Boolean(args.includeProcessed),
        });
        if (args.markSeen && txs.length) {
          markTransactionsProcessed(txs.map((t) => t.id));
        }
        return ok({ count: txs.length, transactions: txs });
      }
      case 'qbo_get_sherwin_bills': {
        const bills = await getSherwinWilliamsBills({
          maxResults: args.limit ?? 15,
        });
        return ok({ count: bills.length, bills });
      }
      case 'qbo_get_accounts': {
        const accounts = await getQboAccounts({
          filter: args.filter,
          accountType: args.accountType,
        });
        return ok({ count: accounts.length, accounts });
      }
      case 'qbo_get_cash_balances':
        return ok(await getQboCashSummary());
      case 'qbo_get_profit_and_loss':
        return ok(
          await getQboProfitAndLoss({
            startDate: args.startDate,
            endDate: args.endDate,
          })
        );

      default:
        throw new Error(`Tool not found: ${name}`);
    }
  } catch (err) {
    return fail(err);
  }
}

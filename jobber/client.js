import { loadTokens } from './tokenStore.js';
import { refreshAccessToken } from './oauth.js';
import { jobsWithExactNumber } from '../src/mcp/jobberNumbers.js';

const GRAPHQL_URL = 'https://api.getjobber.com/api/graphql';

function apiVersion() {
  return process.env.JOBBER_GRAPHQL_VERSION || '2025-04-16';
}

async function rawRequest(accessToken, query, variables = {}) {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-JOBBER-GRAPHQL-VERSION': apiVersion(),
    },
    body: JSON.stringify({ query, variables }),
  });

  const payload = await res.json().catch(() => ({}));

  if (res.status === 401) {
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }

  if (!res.ok) {
    throw new Error(`Jobber GraphQL HTTP ${res.status}: ${JSON.stringify(payload)}`);
  }

  if (payload.errors?.length) {
    throw new Error(payload.errors.map((e) => e.message).join('; '));
  }

  return payload.data;
}

/**
 * Execute a Jobber GraphQL operation, refreshing the access token once on 401.
 */
export async function jobberGraphql(query, variables = {}) {
  let tokens = loadTokens();
  if (!tokens?.accessToken) {
    throw new Error('Jobber is not connected. Open /oauth/start to authorize.');
  }

  try {
    return await rawRequest(tokens.accessToken, query, variables);
  } catch (err) {
    if (err.status !== 401 || !tokens.refreshToken) throw err;

    tokens = await refreshAccessToken();
    return rawRequest(tokens.accessToken, query, variables);
  }
}

export const GET_INVOICE = `
  query GetInvoice($id: EncodedId!) {
    invoice(id: $id) {
      id
      invoiceNumber
      subject
      invoiceStatus
      issuedDate
      dueDate
      amounts {
        subtotal
        taxAmount
        total
        paymentsTotal
        invoiceBalance
      }
      client {
        id
        name
      }
      taxCalculationMethod
      taxRate { id name label tax default qboTaxType }
      taxDetails { totalTaxAmount totalTaxRate { name label tax qboTaxType } }
      lineItems(first: 50) {
        nodes {
          id
          name
          description
          quantity
          unitPrice
          totalPrice
          taxable
        }
      }
    }
  }
`;

// Jobber's current schema uses expenseCreate(input: ...) — not the older `expense:` arg
export const CREATE_EXPENSE = `
  mutation CreateExpense($input: ExpenseCreateInput!) {
    expenseCreate(input: $input) {
      expense {
        id
        title
        description
        total
        date
        createdAt
      }
      userErrors {
        message
        path
      }
    }
  }
`;

export async function getInvoice(invoiceId) {
  const data = await jobberGraphql(GET_INVOICE, { id: invoiceId });
  if (!data?.invoice) {
    throw new Error(`Invoice not found: ${invoiceId}`);
  }
  const invoice = data.invoice;
  if (invoice.amounts) {
    invoice.amounts = {
      ...invoice.amounts,
      balance: invoice.amounts.invoiceBalance ?? null,
    };
  }
  return invoice;
}

export async function createExpense({ amount, description, title, date, linkedJobId }) {
  const input = {
    title: title || description.slice(0, 80),
    description,
    total: amount,
    date: date || new Date().toISOString(),
  };

  if (linkedJobId) input.linkedJobId = linkedJobId;

  const data = await jobberGraphql(CREATE_EXPENSE, { input });
  const result = data?.expenseCreate;

  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }

  return result.expense;
}

const LIST_EXPENSES = `
  query Expenses($first: Int!, $searchTerm: String) {
    expenses(first: $first, searchTerm: $searchTerm) {
      nodes {
        id
        title
        description
        total
        date
        linkedJob { id jobNumber }
      }
    }
  }
`;

export async function listExpenses({ searchTerm, limit = 20 } = {}) {
  const first = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const data = await jobberGraphql(LIST_EXPENSES, {
    first,
    searchTerm: searchTerm ? String(searchTerm) : null,
  });
  return (data?.expenses?.nodes || []).map((e) => ({
    id: e.id,
    title: e.title,
    description: e.description || '',
    total: e.total,
    date: e.date,
    jobId: e.linkedJob?.id || null,
    jobNumber: e.linkedJob?.jobNumber || null,
  }));
}

const JOB_EXPENSES = `
  query JobExpenses($id: EncodedId!, $first: Int!, $after: String) {
    job(id: $id) {
      expenses(first: $first, after: $after) {
        nodes { id title description total }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

/** Sherwin expenses already on a job, so a new invoice can add to the gallon note. */
export async function listJobExpenses(jobId) {
  if (!jobId) return [];
  const out = [];
  let after = null;
  for (let page = 0; page < 10; page += 1) {
    const data = await jobberGraphql(JOB_EXPENSES, {
      id: String(jobId),
      first: 50,
      after,
    });
    const conn = data?.job?.expenses;
    const nodes = conn?.nodes || [];
    out.push(
      ...nodes.map((expense) => ({
        id: expense.id,
        title: expense.title,
        description: expense.description || '',
        total: expense.total,
      }))
    );
    if (!conn?.pageInfo?.hasNextPage || !nodes.length) break;
    const next = conn.pageInfo.endCursor;
    if (!next || next === after) break;
    after = next;
  }
  return out;
}

const EDIT_EXPENSE = `
  mutation EditExpense($expenseId: EncodedId!, $input: ExpenseEditInput!) {
    expenseEdit(expenseId: $expenseId, input: $input) {
      expense { id title description total date }
      userErrors { message path }
    }
  }
`;

export async function editExpense({ expenseId, title, description }) {
  if (!expenseId) throw new Error('expenseId is required');
  const input = {};
  if (title != null) input.title = title;
  if (description != null) input.description = description;
  const data = await jobberGraphql(EDIT_EXPENSE, { expenseId: String(expenseId), input });
  const result = data?.expenseEdit;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return result?.expense || null;
}

const JOB_NOTES = `
  query JobNotes($id: EncodedId!) {
    job(id: $id) {
      notes(first: 30) {
        nodes {
          __typename
          ... on JobNote { id message pinned }
        }
      }
    }
  }
`;

export async function listJobNotes(jobId) {
  const data = await jobberGraphql(JOB_NOTES, { id: String(jobId) });
  return (data?.job?.notes?.nodes || [])
    .filter((note) => note?.id)
    .map((note) => ({
      id: note.id,
      message: note.message || '',
      pinned: Boolean(note.pinned),
    }));
}

const CREATE_JOB_NOTE = `
  mutation CreateJobNote($jobId: EncodedId!, $input: JobCreateNoteInput!) {
    jobCreateNote(jobId: $jobId, input: $input) {
      jobNote { id message pinned }
      userErrors { message path }
    }
  }
`;

export async function createJobNote({ jobId, message, pinned = true }) {
  const data = await jobberGraphql(CREATE_JOB_NOTE, {
    jobId: String(jobId),
    input: { message, pinned },
  });
  const result = data?.jobCreateNote;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return result?.jobNote || null;
}

const EDIT_JOB_NOTE = `
  mutation EditJobNote($input: JobEditNoteInput!) {
    jobEditNote(input: $input) {
      jobNote { id message pinned }
      userErrors { message path }
    }
  }
`;

export async function editJobNote({ noteId, message, pinned = true }) {
  const data = await jobberGraphql(EDIT_JOB_NOTE, {
    input: { noteId: String(noteId), message, pinned },
  });
  const result = data?.jobEditNote;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return result?.jobNote || null;
}

const SEARCH_JOBS = `
  query SearchJobs($first: Int!, $searchTerm: String) {
    jobs(first: $first, searchTerm: $searchTerm) {
      nodes {
        id
        jobNumber
        title
        jobStatus
        client {
          id
          name
        }
      }
    }
  }
`;

/**
 * Search Jobber jobs by jobNumber or free-text query.
 * jobNumber matches Job.jobNumber exactly. Quote, request, and invoice
 * numbers are separate sequences and are not job matches.
 */
export async function searchJobs({ jobNumber, query, limit = 25 } = {}) {
  const byNumber = jobNumber != null && String(jobNumber).trim() !== '';
  const searchTerm = byNumber
    ? String(jobNumber).trim().replace(/^#/, '')
    : (query || '').trim();

  if (!searchTerm) {
    throw new Error('Provide jobNumber or query to search Jobber jobs');
  }

  const first = byNumber ? 50 : Math.min(Math.max(Number(limit) || 25, 1), 50);
  const data = await jobberGraphql(SEARCH_JOBS, { first, searchTerm });
  const nodes = data?.jobs?.nodes || [];

  let jobs = nodes.map((j) => ({
    jobId: j.id,
    jobNumber: j.jobNumber,
    title: j.title,
    clientName: j.client?.name || null,
    status: j.jobStatus,
  }));

  if (byNumber) jobs = jobsWithExactNumber(jobs, searchTerm);

  return jobs;
}

const PROPERTY_FIELDS = `
  id
  name
  address { street1 city province postalCode }
`;

const CREATE_CLIENT = `
  mutation CreateClient($input: ClientCreateInput!) {
    clientCreate(input: $input) {
      client {
        id
        firstName
        lastName
        companyName
        name
        isLead
        jobberWebUri
        createdAt
        clientProperties(first: 10) {
          nodes { ${PROPERTY_FIELDS} }
        }
      }
      userErrors {
        message
        path
      }
    }
  }
`;

const GET_CLIENT = `
  query GetClient($id: EncodedId!) {
    client(id: $id) {
      id
      name
      firstName
      lastName
      companyName
      isLead
      isCompany
      jobberWebUri
      emails { address primary }
      phones { number primary }
      billingAddress { street1 street2 city province postalCode country }
      clientProperties(first: 20) {
        nodes { ${PROPERTY_FIELDS} }
      }
    }
  }
`;

const CREATE_PROPERTY = `
  mutation CreateProperty($clientId: EncodedId!, $input: PropertyCreateInput!) {
    propertyCreate(clientId: $clientId, input: $input) {
      properties { ${PROPERTY_FIELDS} }
      userErrors { message path }
    }
  }
`;

const CREATE_CLIENT_NOTE = `
  mutation CreateClientNote($clientId: EncodedId!, $input: ClientCreateNoteInput!) {
    clientCreateNote(clientId: $clientId, input: $input) {
      clientNote { id message pinned }
      userErrors { message path }
    }
  }
`;

const CREATE_QUOTE = `
  mutation CreateQuote($attributes: QuoteCreateAttributes!) {
    quoteCreate(attributes: $attributes) {
      quote {
        id
        quoteNumber
        quoteStatus
        title
        message
        amounts {
          subtotal
          total
          depositAmount
        }
        client {
          id
          name
        }
        property {
          id
        }
        createdAt
        jobberWebUri
      }
      userErrors {
        message
        path
      }
    }
  }
`;

/** Some Jobber versions accept quoteCreate(input: ...) instead of attributes */
const CREATE_QUOTE_INPUT = `
  mutation CreateQuoteInput($input: QuoteCreateInput!) {
    quoteCreate(input: $input) {
      quote {
        id
        quoteNumber
        quoteStatus
        title
        message
        amounts {
          subtotal
          total
          depositAmount
        }
        client {
          id
          name
        }
        property {
          id
        }
        createdAt
        jobberWebUri
      }
      userErrors {
        message
        path
      }
    }
  }
`;

const CREATE_QUOTE_LINE_ITEMS = `
  mutation AddQuoteLineItems($quoteId: EncodedId!, $lineItems: [QuoteCreateLineItemAttributes!]!) {
    quoteCreateLineItems(quoteId: $quoteId, lineItems: $lineItems) {
      quote {
        id
        quoteNumber
        lineItems(first: 50) {
          nodes {
            id
            name
            description
            quantity
            unitPrice
            totalPrice
            taxable
          }
        }
      }
      userErrors {
        message
        path
      }
    }
  }
`;

/**
 * One Jobber property. Accepts { street1, city, ... } or { address, name }.
 * AddressAttributes has no `name`; that belongs on the property.
 */
export function propertyAttributes(property = {}) {
  if (!property || typeof property !== 'object') return null;
  const address =
    property.address && typeof property.address === 'object' ? property.address : property;
  const street1 = address.street1 || address.street || '';
  if (!street1 && !address.city) return null;
  const addr = {};
  if (street1) addr.street1 = String(street1);
  if (address.street2) addr.street2 = String(address.street2);
  if (address.city) addr.city = String(address.city);
  if (address.province || address.state) addr.province = String(address.province || address.state);
  if (address.postalCode || address.zip) {
    addr.postalCode = String(address.postalCode || address.zip);
  }
  if (address.country) addr.country = String(address.country);
  const row = { address: addr };
  if (property.name) row.name = String(property.name);
  return row;
}

/**
 * ClientCreateInput. isLead and note are not fields on this input — sending
 * them makes Jobber reject the whole create. Notes use clientCreateNote.
 */
export function buildClientCreateInput({
  firstName,
  lastName,
  companyName,
  isCompany,
  email,
  phone,
  billingAddress,
  properties,
} = {}) {
  const input = {};

  if (firstName) input.firstName = firstName;
  if (lastName) input.lastName = lastName;
  if (companyName) input.companyName = companyName;
  if (typeof isCompany === 'boolean') input.isCompany = isCompany;
  else if (companyName && !firstName && !lastName) input.isCompany = true;

  if (email) {
    input.emails = [{ address: String(email), primary: true, description: 'MAIN' }];
  }

  if (phone) {
    input.phones = [{ number: String(phone), primary: true, description: 'MAIN' }];
  }

  if (billingAddress && typeof billingAddress === 'object') {
    input.billingAddress = billingAddress;
  }

  const props = (Array.isArray(properties) ? properties : [])
    .map(propertyAttributes)
    .filter(Boolean);
  if (props.length) input.properties = props;

  if (!input.firstName && !input.lastName && !input.companyName) {
    throw new Error('Provide at least firstName/lastName or companyName');
  }

  return input;
}

function mapProperties(nodes) {
  return (nodes || []).map((p) => ({
    id: p.id,
    name: p.name || null,
    address: p.address || null,
  }));
}

/**
 * Create a Jobber client (person or company).
 * properties: job-site addresses, separate from billingAddress.
 */
export async function createClient({
  firstName,
  lastName,
  companyName,
  isCompany,
  email,
  phone,
  billingAddress,
  properties,
} = {}) {
  const input = buildClientCreateInput({
    firstName,
    lastName,
    companyName,
    isCompany,
    email,
    phone,
    billingAddress,
    properties,
  });

  const data = await jobberGraphql(CREATE_CLIENT, { input });
  const result = data?.clientCreate;

  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }

  const client = result.client;
  return {
    ...client,
    properties: mapProperties(client?.clientProperties?.nodes),
  };
}

/** Client plus service properties (quotes require a property id). */
export async function getClient(clientId) {
  const id = toJobberEncodedId('Client', clientId);
  if (!id) throw new Error('clientId is required');
  const data = await jobberGraphql(GET_CLIENT, { id });
  const c = data?.client;
  if (!c) throw new Error('Client not found');
  const phones = Array.isArray(c.phones) ? c.phones : [];
  const emails = Array.isArray(c.emails) ? c.emails : [];
  return {
    id: c.id,
    name: c.name,
    firstName: c.firstName,
    lastName: c.lastName,
    companyName: c.companyName,
    isLead: c.isLead,
    isCompany: c.isCompany,
    jobberWebUri: c.jobberWebUri,
    billingAddress: c.billingAddress || null,
    phone: phones.find((p) => p.primary)?.number || phones[0]?.number || null,
    email: emails.find((e) => e.primary)?.address || emails[0]?.address || null,
    properties: mapProperties(c.clientProperties?.nodes),
  };
}

/**
 * Add a service property on an existing client.
 * address: { street1, city, province, postalCode, country }
 */
export async function createProperty({ clientId, address, name, properties } = {}) {
  const encodedClientId = toJobberEncodedId('Client', clientId);
  if (!encodedClientId) throw new Error('clientId is required');

  const list = Array.isArray(properties) && properties.length
    ? properties
    : [{ ...(address || {}), name }];
  const rows = list.map(propertyAttributes).filter(Boolean);
  if (!rows.length) throw new Error('Provide an address with street1');

  const data = await jobberGraphql(CREATE_PROPERTY, {
    clientId: encodedClientId,
    input: { properties: rows },
  });
  const result = data?.propertyCreate;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return { properties: mapProperties(result?.properties) };
}

/** Internal note on the client. Not shown on the quote. */
export async function createClientNote({ clientId, message, pinned = false } = {}) {
  const encodedClientId = toJobberEncodedId('Client', clientId);
  if (!encodedClientId) throw new Error('clientId is required');
  const text = String(message || '').trim();
  if (!text) throw new Error('message is required');

  const data = await jobberGraphql(CREATE_CLIENT_NOTE, {
    clientId: encodedClientId,
    input: { message: text, pinned: Boolean(pinned) },
  });
  const result = data?.clientCreateNote;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return result?.clientNote || { message: text };
}

/**
 * Jobber UI ids are numeric; GraphQL needs base64 EncodedId (gid://Jobber/Type/n).
 */
export function toJobberEncodedId(type, id) {
  if (id == null || id === '') return null;
  const s = String(id).trim();
  if (!s) return null;
  // Already an EncodedId
  if (s.startsWith('Z2lkOi8v') || s.startsWith('gid://')) {
    if (s.startsWith('gid://')) {
      return Buffer.from(s, 'utf8').toString('base64');
    }
    return s;
  }
  if (/^\d+$/.test(s)) {
    if (!type) {
      throw new Error(
        `Numeric Jobber id ${s} needs a type (Client, Quote, Property, Request, …)`
      );
    }
    return Buffer.from(`gid://Jobber/${type}/${s}`, 'utf8').toString('base64');
  }
  return s;
}

function normalizeQuoteLineItems(lineItems = []) {
  return (Array.isArray(lineItems) ? lineItems : [])
    .filter(Boolean)
    .map((item) => {
      const row = {
        name: item.name || item.description || 'Line item',
        quantity: item.quantity != null ? Number(item.quantity) : 1,
        unitPrice: Number(item.unitPrice ?? item.price ?? 0),
        // Required non-null on QuoteCreateLineItemAttributes
        saveToProductsAndServices:
          typeof item.saveToProductsAndServices === 'boolean'
            ? item.saveToProductsAndServices
            : false,
      };
      if (item.description) row.description = item.description;
      if (typeof item.taxable === 'boolean') row.taxable = item.taxable;
      if (item.productOrServiceId) row.productOrServiceId = String(item.productOrServiceId);
      if (item.category) row.category = String(item.category).toUpperCase();
      if (typeof item.optional === 'boolean') row.optional = item.optional;
      if (typeof item.textOnly === 'boolean') row.textOnly = item.textOnly;
      return row;
    });
}

/**
 * Create a Jobber quote for a client; optionally add line items.
 * Jobber rejects QuoteCreateAttributes when propertyId/lineItems are explicit null —
 * only send defined keys. Prefer embedding lineItems on create; fall back to
 * quoteCreateLineItems afterward.
 */
export async function createQuote({
  clientId,
  title,
  message,
  depositAmount,
  propertyId,
  requestId,
  lineItems = [],
} = {}) {
  const encodedClientId = toJobberEncodedId('Client', clientId);
  if (!encodedClientId) throw new Error('clientId is required');

  const normalizedLines = normalizeQuoteLineItems(lineItems);

  const baseAttributes = { clientId: encodedClientId };
  if (title) baseAttributes.title = String(title);
  if (message) baseAttributes.message = String(message);
  if (depositAmount != null && depositAmount !== '') {
    baseAttributes.depositAmount = Number(depositAmount);
  }

  const encodedPropertyId = toJobberEncodedId('Property', propertyId);
  if (!encodedPropertyId) {
    throw new Error(
      'propertyId is required. Jobber will not create a quote until the client has a property.'
    );
  }
  baseAttributes.propertyId = encodedPropertyId;

  const encodedRequestId = toJobberEncodedId('Request', requestId);
  if (encodedRequestId) baseAttributes.requestId = encodedRequestId;

  async function attemptCreate(attributes, { useInputArg = false } = {}) {
    const data = useInputArg
      ? await jobberGraphql(CREATE_QUOTE_INPUT, { input: attributes })
      : await jobberGraphql(CREATE_QUOTE, { attributes });
    const result = data?.quoteCreate;
    if (result?.userErrors?.length) {
      throw new Error(result.userErrors.map((e) => e.message).join('; '));
    }
    if (!result?.quote?.id) throw new Error('quoteCreate returned no quote');
    return result.quote;
  }

  let quote = null;
  let embeddedLines = false;
  const errors = [];

  // Jobber requires attributes.lineItems to be a non-null array of
  // QuoteCreateLineItemAttributes (with saveToProductsAndServices set).
  const linesForCreate =
    normalizedLines.length > 0
      ? normalizedLines
      : [
          {
            name: title || 'Quote line',
            quantity: 1,
            unitPrice: 0,
            saveToProductsAndServices: false,
          },
        ];

  try {
    quote = await attemptCreate({
      ...baseAttributes,
      lineItems: linesForCreate,
    });
    embeddedLines = true;
  } catch (err) {
    errors.push(`attributes+lines: ${err.message}`);
    // Last resort: create with a stub line, then replace via quoteCreateLineItems
    try {
      quote = await attemptCreate({
        ...baseAttributes,
        lineItems: [
          {
            name: title || 'Quote line',
            quantity: 1,
            unitPrice: 0,
            saveToProductsAndServices: false,
          },
        ],
      });
      embeddedLines = false;
    } catch (err2) {
      errors.push(`attributes+stub: ${err2.message}`);
      throw new Error(`quoteCreate failed: ${errors.join(' | ')}`);
    }
  }

  let createdLineItems = [];
  if (normalizedLines.length && !embeddedLines) {
    const lineData = await jobberGraphql(CREATE_QUOTE_LINE_ITEMS, {
      quoteId: quote.id,
      lineItems: normalizedLines,
    });
    const lineResult = lineData?.quoteCreateLineItems;
    if (lineResult?.userErrors?.length) {
      throw new Error(
        `Quote created (${quote.id}) but line items failed: ` +
          lineResult.userErrors.map((e) => e.message).join('; ')
      );
    }
    createdLineItems =
      lineResult?.quote?.lineItems?.nodes || normalizedLines;
  } else if (embeddedLines) {
    createdLineItems = normalizedLines;
  }

  try {
    const fresh = await getQuote(quote.id);
    return {
      ...quote,
      ...fresh,
      lineItems: fresh.lineItems?.length ? fresh.lineItems : createdLineItems,
    };
  } catch {
    return { ...quote, lineItems: createdLineItems };
  }
}

const DELETE_EXPENSE = `
  mutation DeleteExpense($expenseId: EncodedId!) {
    expenseDelete(expenseId: $expenseId) {
      deletedExpense {
        id
      }
      userErrors {
        message
        path
      }
    }
  }
`;

/**
 * Delete a Jobber expense by EncodedId (cleanup of test/duplicate entries).
 */
export async function deleteExpense(expenseId) {
  if (!expenseId) throw new Error('expenseId is required');

  const data = await jobberGraphql(DELETE_EXPENSE, {
    expenseId: String(expenseId),
  });
  const result = data?.expenseDelete;

  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }

  return {
    deleted: true,
    expense: result?.deletedExpense || { id: String(expenseId) },
  };
}

const CREATE_VISIT = `
  mutation CreateVisit($jobId: EncodedId!, $input: VisitCreateInput!) {
    visitCreate(jobId: $jobId, input: $input) {
      createdVisits {
        id
        title
        startAt
        endAt
        instructions
        visitStatus
        isComplete
        allDay
        assignedUsers(first: 25) {
          nodes {
            id
            name {
              full
            }
          }
        }
      }
      userErrors {
        message
        path
      }
    }
  }
`;

/**
 * Jobber schedule points are a local date (+ optional time) and a timezone.
 * A date-only value, or allDay, omits the time.
 */
function toSchedulePoint(value, { time, allDay, tz }) {
  if (value == null || value === '') return null;
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const at = { date: raw, timezone: tz };
    if (time && !allDay) at.time = /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
    return at;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date/time: ${value}`);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
  if (allDay) return { date, timezone: tz };
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  return { date, time: clock, timezone: tz };
}

/**
 * Schedule a visit on an existing Jobber job (date/time, instructions, crew).
 * startAt may be YYYY-MM-DD or an ISO timestamp; `date` is YYYY-MM-DD.
 */
export async function createVisit({
  jobId,
  startAt,
  endAt,
  date,
  startTime,
  endDate,
  endTime,
  title,
  instructions,
  assignedUserIds = [],
  allDay,
} = {}) {
  if (!jobId) throw new Error('jobId is required');
  const tz = process.env.JOBBER_TIMEZONE || 'America/Chicago';
  const start = toSchedulePoint(date || startAt, { time: startTime, allDay, tz });
  if (!start) throw new Error('startAt or date is required');

  const schedule = { startAt: start };
  const end = toSchedulePoint(endDate || endAt, { time: endTime, allDay, tz });
  if (end) schedule.endAt = end;
  if (Array.isArray(assignedUserIds) && assignedUserIds.length > 0) {
    schedule.teamMemberIdsToAssign = assignedUserIds.map(String);
  }

  const visitAttributes = { schedule };
  if (title) visitAttributes.title = title;
  if (instructions) visitAttributes.instructions = instructions;

  const data = await jobberGraphql(CREATE_VISIT, {
    jobId: String(jobId),
    input: { visits: [visitAttributes] },
  });
  const result = data?.visitCreate;

  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }

  const visits = result?.createdVisits || [];
  const visit = visits[0];
  if (!visit) throw new Error('Visit create returned no visits');

  const normalize = (v) => ({
    ...v,
    assignedUsers: (v.assignedUsers?.nodes || []).map((u) => ({
      id: u.id,
      name: u.name?.full || null,
    })),
  });

  if (visits.length === 1) return normalize(visit);
  return visits.map(normalize);
}

const GET_JOB = `
  query GetJob($id: EncodedId!) {
    job(id: $id) {
      id
      jobNumber
      title
      jobStatus
      jobType
      instructions
      total
      invoicedTotal
      uninvoicedTotal
      startAt
      endAt
      completedAt
      createdAt
      updatedAt
      jobberWebUri
      client {
        id
        name
        firstName
        lastName
        companyName
        emails {
          address
          primary
        }
        phones {
          number
          primary
        }
      }
      property {
        id
        address {
          street1
          street2
          city
          province
          postalCode
          country
        }
      }
      lineItems(first: 50) {
        nodes {
          id
          name
          description
          quantity
          unitPrice
          totalPrice
          taxable
        }
      }
      jobCosting {
        labourDuration
        labourCost
        totalRevenue
      }
      timeSheetEntries(first: 100) {
        nodes {
          id
          finalDuration
          startAt
          endAt
          user {
            name {
              full
            }
          }
        }
        pageInfo {
          hasNextPage
        }
      }
      visits(first: 50) {
        nodes {
          id
          title
          startAt
          endAt
          instructions
          visitStatus
          isComplete
          allDay
          assignedUsers(first: 10) {
            nodes {
              id
              name {
                full
              }
            }
          }
        }
      }
    }
  }
`;

/**
 * Fetch a full Jobber job record (line items, property, client, visits).
 */
export async function getJob(jobId) {
  if (!jobId) throw new Error('jobId is required');

  const data = await jobberGraphql(GET_JOB, { id: String(jobId) });
  const job = data?.job;
  if (!job) throw new Error(`Job not found: ${jobId}`);

  return {
    id: job.id,
    jobNumber: job.jobNumber,
    title: job.title,
    jobStatus: job.jobStatus,
    jobType: job.jobType,
    instructions: job.instructions,
    total: job.total,
    invoicedTotal: job.invoicedTotal,
    uninvoicedTotal: job.uninvoicedTotal,
    startAt: job.startAt,
    endAt: job.endAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    jobberWebUri: job.jobberWebUri,
    client: job.client
      ? {
          id: job.client.id,
          name: job.client.name,
          firstName: job.client.firstName,
          lastName: job.client.lastName,
          companyName: job.client.companyName,
          emails: job.client.emails || [],
          phones: job.client.phones || [],
        }
      : null,
    property: job.property
      ? {
          id: job.property.id,
          address: job.property.address || null,
        }
      : null,
    lineItems: job.lineItems?.nodes || [],
    jobCosting: job.jobCosting
      ? {
          labourSeconds: job.jobCosting.labourDuration,
          labourHours: Math.round((job.jobCosting.labourDuration / 3600) * 100) / 100,
          labourCost: job.jobCosting.labourCost,
          totalRevenue: job.jobCosting.totalRevenue,
        }
      : null,
    timeSheets: (job.timeSheetEntries?.nodes || []).map((t) => ({
      id: t.id,
      seconds: t.finalDuration,
      hours: Math.round((t.finalDuration / 3600) * 100) / 100,
      startAt: t.startAt,
      endAt: t.endAt,
      user: t.user?.name?.full || null,
    })),
    timeSheetsTruncated: Boolean(job.timeSheetEntries?.pageInfo?.hasNextPage),
    visits: (job.visits?.nodes || []).map((v) => ({
      id: v.id,
      title: v.title,
      startAt: v.startAt,
      endAt: v.endAt,
      instructions: v.instructions,
      visitStatus: v.visitStatus,
      isComplete: v.isComplete,
      allDay: v.allDay,
      assignedUsers: (v.assignedUsers?.nodes || []).map((u) => ({
        id: u.id,
        name: u.name?.full || null,
      })),
    })),
  };
}

const SEARCH_CLIENTS = `
  query SearchClients($first: Int!, $searchTerm: String!) {
    clients(first: $first, searchTerm: $searchTerm) {
      nodes {
        id
        name
        firstName
        lastName
        companyName
        isLead
        isCompany
        emails {
          address
          primary
        }
        phones {
          number
          primary
        }
        billingAddress {
          street1
          street2
          city
          province
          postalCode
        }
        jobberWebUri
        createdAt
        updatedAt
      }
      totalCount
    }
  }
`;

/**
 * Search Jobber clients by name / company / contact text.
 */
export async function searchClients({ query, limit = 15 } = {}) {
  const searchTerm = String(query || '').trim();
  if (!searchTerm) throw new Error('Provide query to search clients');

  const first = Math.min(Math.max(Number(limit) || 15, 1), 50);
  const data = await jobberGraphql(SEARCH_CLIENTS, { first, searchTerm });
  const nodes = data?.clients?.nodes || [];

  const clients = nodes.map((c) => ({
    id: c.id,
    name: c.name,
    firstName: c.firstName,
    lastName: c.lastName,
    companyName: c.companyName,
    isLead: c.isLead,
    isCompany: c.isCompany,
    email:
      (c.emails || []).find((e) => e.primary)?.address ||
      c.emails?.[0]?.address ||
      null,
    phone:
      (c.phones || []).find((p) => p.primary)?.number ||
      c.phones?.[0]?.number ||
      null,
    billingAddress: c.billingAddress || null,
    jobberWebUri: c.jobberWebUri,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));

  return {
    count: clients.length,
    totalCount: data?.clients?.totalCount ?? clients.length,
    clients,
  };
}

const SEARCH_QUOTES = `
  query SearchQuotes($first: Int!, $filter: QuoteFilterAttributes, $searchTerm: String) {
    quotes(first: $first, filter: $filter, searchTerm: $searchTerm) {
      nodes {
        id
        quoteNumber
        quoteStatus
        title
        message
        amounts {
          subtotal
          total
          depositAmount
        }
        client {
          id
          name
        }
        property {
          id
          address {
            street1
            city
            province
            postalCode
          }
        }
        createdAt
        updatedAt
        sentAt
        jobberWebUri
      }
      totalCount
    }
  }
`;

const SEARCH_QUOTES_NO_SEARCHTERM = `
  query SearchQuotesNoTerm($first: Int!, $filter: QuoteFilterAttributes) {
    quotes(first: $first, filter: $filter) {
      nodes {
        id
        quoteNumber
        quoteStatus
        title
        message
        amounts {
          subtotal
          total
          depositAmount
        }
        client {
          id
          name
        }
        property {
          id
          address {
            street1
            city
            province
            postalCode
          }
        }
        createdAt
        updatedAt
        sentAt
        jobberWebUri
      }
      totalCount
    }
  }
`;

function mapQuoteNode(q) {
  return {
    id: q.id,
    quoteNumber: q.quoteNumber,
    quoteStatus: q.quoteStatus,
    title: q.title,
    message: q.message,
    amounts: q.amounts || null,
    clientId: q.client?.id || null,
    clientName: q.client?.name || null,
    property: q.property
      ? { id: q.property.id, address: q.property.address || null }
      : null,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    sentAt: q.sentAt,
    jobberWebUri: q.jobberWebUri,
  };
}

/**
 * Search Jobber quotes (open drafts / by client / by text).
 */
export async function searchQuotes({
  query,
  clientId,
  status,
  limit = 20,
} = {}) {
  const first = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const filter = {};
  if (clientId) filter.clientId = String(clientId);
  if (status) {
    const statuses = Array.isArray(status) ? status : [status];
    filter.quoteStatus = statuses.map((s) => String(s).trim()).filter(Boolean);
  }

  const searchTerm = query != null && String(query).trim() ? String(query).trim() : null;
  const variables = { first };
  if (Object.keys(filter).length) variables.filter = filter;

  let data;
  try {
    if (searchTerm) {
      variables.searchTerm = searchTerm;
      data = await jobberGraphql(SEARCH_QUOTES, variables);
    } else {
      data = await jobberGraphql(SEARCH_QUOTES_NO_SEARCHTERM, variables);
    }
  } catch (err) {
    // Older schema may not accept searchTerm on quotes — retry without it
    if (searchTerm && /searchTerm|Unknown argument/i.test(err.message || '')) {
      data = await jobberGraphql(SEARCH_QUOTES_NO_SEARCHTERM, {
        first,
        filter: Object.keys(filter).length ? filter : undefined,
      });
      let nodes = (data?.quotes?.nodes || []).map(mapQuoteNode);
      const needle = searchTerm.toLowerCase();
      nodes = nodes.filter(
        (q) =>
          String(q.clientName || '').toLowerCase().includes(needle) ||
          String(q.title || '').toLowerCase().includes(needle) ||
          String(q.quoteNumber || '').toLowerCase().includes(needle) ||
          String(q.property?.address?.street1 || '')
            .toLowerCase()
            .includes(needle)
      );
      return { count: nodes.length, totalCount: nodes.length, quotes: nodes };
    }
    throw err;
  }

  let quotes = (data?.quotes?.nodes || []).map(mapQuoteNode);

  if (searchTerm && !variables.searchTerm) {
    const needle = searchTerm.toLowerCase();
    quotes = quotes.filter(
      (q) =>
        String(q.clientName || '').toLowerCase().includes(needle) ||
        String(q.title || '').toLowerCase().includes(needle) ||
        String(q.quoteNumber || '').toLowerCase().includes(needle)
    );
  }

  return {
    count: quotes.length,
    totalCount: data?.quotes?.totalCount ?? quotes.length,
    quotes,
  };
}

const SEARCH_REQUESTS = `
  query SearchRequests($first: Int!, $filter: RequestFilterAttributes) {
    requests(first: $first, filter: $filter) {
      nodes {
        id
        title
        requestStatus
        source
        contactName
        companyName
        email
        phone
        client {
          id
          name
          isLead
        }
        property {
          id
          address {
            street1
            city
            province
            postalCode
          }
        }
        createdAt
        updatedAt
        jobberWebUri
      }
      totalCount
    }
  }
`;

/**
 * List/filter Jobber work requests (inbound quote leads).
 */
export async function searchRequests({
  status,
  query,
  limit = 25,
} = {}) {
  const first = Math.min(Math.max(Number(limit) || 25, 1), 50);
  const filter = {};
  if (status) {
    const statuses = Array.isArray(status) ? status : [status];
    filter.requestStatus = statuses.map((s) => String(s).trim()).filter(Boolean);
  }

  const data = await jobberGraphql(SEARCH_REQUESTS, {
    first,
    filter: Object.keys(filter).length ? filter : undefined,
  });

  let requests = (data?.requests?.nodes || []).map((r) => ({
    id: r.id,
    title: r.title,
    requestStatus: r.requestStatus,
    source: r.source,
    contactName: r.contactName,
    companyName: r.companyName,
    email: r.email,
    phone: r.phone,
    clientId: r.client?.id || null,
    clientName: r.client?.name || null,
    isLead: r.client?.isLead ?? null,
    property: r.property
      ? { id: r.property.id, address: r.property.address || null }
      : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    jobberWebUri: r.jobberWebUri,
  }));

  if (query && String(query).trim()) {
    const needle = String(query).trim().toLowerCase();
    requests = requests.filter(
      (r) =>
        String(r.contactName || '').toLowerCase().includes(needle) ||
        String(r.companyName || '').toLowerCase().includes(needle) ||
        String(r.clientName || '').toLowerCase().includes(needle) ||
        String(r.title || '').toLowerCase().includes(needle) ||
        String(r.email || '').toLowerCase().includes(needle) ||
        String(r.property?.address?.street1 || '')
          .toLowerCase()
          .includes(needle)
    );
  }

  return {
    count: requests.length,
    totalCount: data?.requests?.totalCount ?? requests.length,
    requests,
  };
}

const EDIT_QUOTE = `
  mutation EditQuote($quoteId: EncodedId!, $attributes: QuoteEditAttributes!) {
    quoteEdit(quoteId: $quoteId, attributes: $attributes) {
      quote {
        id
        quoteNumber
        quoteStatus
        title
        message
        amounts {
          subtotal
          total
          depositAmount
        }
        client {
          id
          name
        }
        updatedAt
        jobberWebUri
      }
      userErrors {
        message
        path
      }
    }
  }
`;

const DELETE_QUOTE_LINE_ITEMS = `
  mutation DeleteQuoteLineItems($quoteId: EncodedId!, $lineItemIds: [EncodedId!]!) {
    quoteDeleteLineItems(quoteId: $quoteId, lineItemIds: $lineItemIds) {
      quote {
        id
      }
      userErrors {
        message
        path
      }
    }
  }
`;

/**
 * Edit an existing Jobber quote (title/message/deposit) and optionally replace line items.
 */
export async function editQuote({
  quoteId,
  title,
  message,
  depositAmount,
  lineItems,
  replaceLineItems = false,
} = {}) {
  if (!quoteId) throw new Error('quoteId is required');

  const attributes = {};
  if (title != null) attributes.title = title;
  if (message != null) attributes.message = message;
  if (depositAmount != null) attributes.depositAmount = Number(depositAmount);

  let quote = null;
  if (Object.keys(attributes).length) {
    const data = await jobberGraphql(EDIT_QUOTE, {
      quoteId: String(quoteId),
      attributes,
    });
    const result = data?.quoteEdit;
    if (result?.userErrors?.length) {
      throw new Error(result.userErrors.map((e) => e.message).join('; '));
    }
    quote = result?.quote || null;
  }

  let createdLineItems = [];
  if (Array.isArray(lineItems) && lineItems.length) {
    const existing = await getQuote(quoteId);
    const oldIds = (existing.lineItems || []).map((li) => li.id).filter(Boolean);
    const normalized = normalizeQuoteLineItems(lineItems);

    // Add new lines FIRST — Jobber rejects quotes with zero line items, so we
    // must not delete-all before create when replaceLineItems is set.
    const lineData = await jobberGraphql(CREATE_QUOTE_LINE_ITEMS, {
      quoteId: String(quoteId),
      lineItems: normalized,
    });
    const lineResult = lineData?.quoteCreateLineItems;
    if (lineResult?.userErrors?.length) {
      throw new Error(
        `Quote updated (${quoteId}) but line items failed: ` +
          lineResult.userErrors.map((e) => e.message).join('; ')
      );
    }
    createdLineItems = lineResult?.quote?.lineItems?.nodes || normalized;

    if (replaceLineItems && oldIds.length) {
      try {
        const del = await jobberGraphql(DELETE_QUOTE_LINE_ITEMS, {
          quoteId: String(quoteId),
          lineItemIds: oldIds,
        });
        const delResult = del?.quoteDeleteLineItems;
        if (delResult?.userErrors?.length) {
          throw new Error(
            delResult.userErrors.map((e) => e.message).join('; ')
          );
        }
      } catch (err) {
        if (/lineItemIds|Unknown argument/i.test(err.message || '')) {
          const ALT_DELETE = `
            mutation DeleteQuoteLineItemsAlt($quoteId: EncodedId!, $lineItems: QuoteDeleteLineItemsAttributes!) {
              quoteDeleteLineItems(quoteId: $quoteId, lineItems: $lineItems) {
                quote { id }
                userErrors { message path }
              }
            }
          `;
          const del = await jobberGraphql(ALT_DELETE, {
            quoteId: String(quoteId),
            lineItems: { lineItemIds: oldIds },
          });
          const delResult = del?.quoteDeleteLineItems;
          if (delResult?.userErrors?.length) {
            throw new Error(
              delResult.userErrors.map((e) => e.message).join('; ')
            );
          }
        } else {
          throw err;
        }
      }
      // Refresh after delete so returned lines are only the new set
      const refreshed = await getQuote(quoteId);
      createdLineItems = refreshed.lineItems || createdLineItems;
    }
  }

  const fresh = await getQuote(quoteId);
  return {
    ...(quote || {}),
    ...fresh,
    lineItems: createdLineItems.length ? createdLineItems : fresh.lineItems,
  };
}

const SEARCH_INVOICES = `
  query SearchInvoices($first: Int!, $filter: InvoiceFilterAttributes) {
    invoices(first: $first, filter: $filter) {
      nodes {
        id
        invoiceNumber
        subject
        invoiceStatus
        issuedDate
        dueDate
        amounts {
          subtotal
          taxAmount
          total
          paymentsTotal
          invoiceBalance
        }
        client {
          id
          name
        }
      }
      totalCount
    }
  }
`;

/**
 * Search/filter Jobber invoices for A/R reconciliation.
 * Filters by client name, status, and/or invoice number.
 */
export async function searchInvoices({
  clientName,
  status,
  invoiceNumber,
  query,
  limit = 25,
} = {}) {
  const first = Math.min(Math.max(Number(limit) || 25, 1), 50);

  const filter = {};
  if (status) {
    const statuses = Array.isArray(status) ? status : [status];
    filter.invoiceStatus = statuses.map((s) => String(s).trim()).filter(Boolean);
  }

  // Resolve client name → clientId via clients(searchTerm) (invoices have no searchTerm)
  const nameQuery = (clientName || query || '').trim();
  if (nameQuery && !invoiceNumber) {
    const clientData = await jobberGraphql(SEARCH_CLIENTS, {
      first: 5,
      searchTerm: nameQuery,
    });
    const clients = clientData?.clients?.nodes || [];
    if (clients.length === 1) {
      filter.clientId = clients[0].id;
    } else if (clients.length > 1) {
      // Prefer exact / closer name match
      const needle = nameQuery.toLowerCase();
      const exact = clients.find(
        (c) => String(c.name || '').toLowerCase() === needle
      );
      filter.clientId = (exact || clients[0]).id;
    }
  }

  const variables = { first };
  if (Object.keys(filter).length) variables.filter = filter;

  // When searching by invoice number only, pull a wider page then filter locally
  if (invoiceNumber != null && String(invoiceNumber).trim() !== '' && !filter.clientId) {
    variables.first = Math.min(50, Math.max(first, 50));
  }

  const data = await jobberGraphql(SEARCH_INVOICES, variables);
  let nodes = data?.invoices?.nodes || [];

  if (invoiceNumber != null && String(invoiceNumber).trim() !== '') {
    const target = String(invoiceNumber).trim().toLowerCase();
    nodes = nodes
      .filter(
        (inv) =>
          String(inv.invoiceNumber || '').toLowerCase() === target ||
          String(inv.invoiceNumber || '').toLowerCase().includes(target)
      )
      .sort((a, b) => {
        const aExact =
          String(a.invoiceNumber || '').toLowerCase() === target ? 0 : 1;
        const bExact =
          String(b.invoiceNumber || '').toLowerCase() === target ? 0 : 1;
        return aExact - bExact;
      });
  }

  if (clientName && String(clientName).trim() && !filter.clientId) {
    const needle = String(clientName).trim().toLowerCase();
    nodes = nodes.filter((inv) =>
      String(inv.client?.name || '').toLowerCase().includes(needle)
    );
  }

  if (query && String(query).trim() && !filter.clientId && !invoiceNumber) {
    const needle = String(query).trim().toLowerCase();
    nodes = nodes.filter(
      (inv) =>
        String(inv.client?.name || '').toLowerCase().includes(needle) ||
        String(inv.invoiceNumber || '').toLowerCase().includes(needle) ||
        String(inv.subject || '').toLowerCase().includes(needle)
    );
  }

  nodes = nodes.slice(0, first);

  const invoices = nodes.map((inv) => {
    const balance = inv.amounts?.invoiceBalance ?? null;
    return {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      subject: inv.subject,
      invoiceStatus: inv.invoiceStatus,
      issuedDate: inv.issuedDate,
      dueDate: inv.dueDate,
      clientId: inv.client?.id || null,
      clientName: inv.client?.name || null,
      amounts: inv.amounts
        ? {
            ...inv.amounts,
            balance,
          }
        : null,
      balance,
      total: inv.amounts?.total ?? null,
      paymentsTotal: inv.amounts?.paymentsTotal ?? null,
    };
  });

  return {
    count: invoices.length,
    totalCount: data?.invoices?.totalCount ?? invoices.length,
    invoices,
  };
}

const GET_QUOTE = `
  query GetQuote($id: EncodedId!) {
    quote(id: $id) {
      id
      quoteNumber
      quoteStatus
      title
      message
      amounts {
        subtotal
        taxAmount
        total
        depositAmount
        discountAmount
        outstandingDepositAmount
      }
      depositAmountUnallocated
      client {
        id
        name
      }
      property {
        id
        address {
          street1
          street2
          city
          province
          postalCode
          country
        }
      }
      lineItems(first: 50) {
        nodes {
          id
          name
          description
          quantity
          unitPrice
          totalPrice
          taxable
          optional
        }
      }
      jobs(first: 10) {
        nodes {
          id
          jobNumber
          title
          jobStatus
        }
      }
      createdAt
      updatedAt
      sentAt
      transitionedAt
      jobberWebUri
    }
  }
`;

/**
 * Fetch a Jobber quote with line items and deposit amounts.
 */
export async function getQuote(quoteId) {
  if (!quoteId) throw new Error('quoteId is required');

  const data = await jobberGraphql(GET_QUOTE, { id: String(quoteId) });
  const quote = data?.quote;
  if (!quote) throw new Error(`Quote not found: ${quoteId}`);

  return {
    id: quote.id,
    quoteNumber: quote.quoteNumber,
    quoteStatus: quote.quoteStatus,
    title: quote.title,
    message: quote.message,
    amounts: quote.amounts || null,
    depositAmount: quote.amounts?.depositAmount ?? null,
    outstandingDepositAmount: quote.amounts?.outstandingDepositAmount ?? null,
    depositAmountUnallocated: quote.depositAmountUnallocated ?? null,
    client: quote.client || null,
    property: quote.property
      ? {
          id: quote.property.id,
          address: quote.property.address || null,
        }
      : null,
    lineItems: quote.lineItems?.nodes || [],
    jobs: quote.jobs?.nodes || [],
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
    sentAt: quote.sentAt,
    transitionedAt: quote.transitionedAt,
    jobberWebUri: quote.jobberWebUri,
  };
}

const TYPE_REF = `kind name ofType { kind name ofType { kind name ofType { kind name } } }`;

function typeName(t) {
  if (!t) return null;
  if (t.kind === 'NON_NULL') return `${typeName(t.ofType)}!`;
  if (t.kind === 'LIST') return `[${typeName(t.ofType)}]`;
  return t.name;
}

/**
 * Schema-only introspection (no account data): fields/args of one type, or
 * root query/mutation names matching a filter. Used to build new ops safely.
 */
export async function introspectJobberSchema({ typeName: name, root, filter } = {}) {
  if (root) {
    const field = root === 'mutation' ? 'mutationType' : 'queryType';
    const data = await jobberGraphql(
      `query { __schema { ${field} { fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } } } } }`
    );
    const re = filter ? new RegExp(filter, 'i') : null;
    return (data.__schema[field]?.fields || [])
      .filter((f) => !re || re.test(f.name))
      .map((f) => ({
        name: f.name,
        returns: typeName(f.type),
        args: f.args.map((a) => `${a.name}: ${typeName(a.type)}`),
      }));
  }
  if (!name) throw new Error('Provide typeName or root');
  const data = await jobberGraphql(
    `query($n: String!) { __type(name: $n) { name kind
      fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } }
      inputFields { name type { ${TYPE_REF} } }
      enumValues { name } } }`,
    { n: String(name) }
  );
  const t = data.__type;
  if (!t) throw new Error(`Unknown type ${name}`);
  const re = filter ? new RegExp(filter, 'i') : null;
  const keep = (f) => !re || re.test(f.name);
  return {
    name: t.name,
    kind: t.kind,
    fields: (t.fields || []).filter(keep).map((f) => ({
      name: f.name,
      type: typeName(f.type),
      args: f.args.map((a) => `${a.name}: ${typeName(a.type)}`),
    })),
    inputFields: (t.inputFields || []).filter(keep).map((f) => `${f.name}: ${typeName(f.type)}`),
    enumValues: (t.enumValues || []).map((e) => e.name),
  };
}

const BUSINESS_TZ = () => process.env.JOBBER_TIMEZONE || 'America/Chicago';

const LIST_PRODUCTS = `
  query Products($first: Int!, $after: String, $searchTerm: String) {
    products(first: $first, after: $after, searchTerm: $searchTerm) {
      nodes { id name description category defaultUnitCost internalUnitCost markup taxable visible }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const LIST_TAX_RATES = `
  query TaxRates($first: Int!) {
    taxRates(first: $first) {
      nodes { id name label tax default description qboTaxType }
    }
  }
`;

/** Tax rates configured in Jobber, including which one is the default. */
export async function listTaxRates() {
  const data = await jobberGraphql(LIST_TAX_RATES, { first: 50 });
  return data?.taxRates?.nodes || [];
}

/** Jobber Products & Services price book (all pages). */
export async function listProducts({ searchTerm } = {}) {
  const out = [];
  let after = null;
  for (let page = 0; page < 20; page += 1) {
    const data = await jobberGraphql(LIST_PRODUCTS, {
      first: 100,
      after,
      searchTerm: searchTerm || null,
    });
    const conn = data?.products;
    out.push(
      ...(conn?.nodes || []).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description || null,
        category: p.category,
        unitPrice: p.defaultUnitCost,
        unitCost: p.internalUnitCost ?? null,
        markup: p.markup ?? null,
        taxable: p.taxable,
        visible: p.visible,
      }))
    );
    if (!conn?.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

function moneyAmount(value) {
  return Math.round(Number(value) * 100) / 100;
}

/**
 * Selling price and/or markup for productsAndServicesEdit.
 * unitPrice maps to Jobber defaultUnitCost (the customer price).
 * markup is a percentage: 50 means the price is 1.5 times cost.
 * This never sets internalUnitCost.
 */
export function buildProductEditInput({ unitPrice, markup } = {}) {
  const input = {};
  if (unitPrice != null && unitPrice !== '') {
    const price = Number(unitPrice);
    if (!Number.isFinite(price) || price < 0) {
      throw new Error('unitPrice must be a non-negative number');
    }
    input.defaultUnitCost = moneyAmount(price);
  }
  if (markup != null && markup !== '') {
    const pct = Number(markup);
    if (!Number.isFinite(pct) || pct < 0) {
      throw new Error('markup must be a non-negative percentage');
    }
    input.markup = moneyAmount(pct);
  }
  if (!('defaultUnitCost' in input) && !('markup' in input)) {
    throw new Error('Provide unitPrice or markup');
  }
  return input;
}

const EDIT_PRODUCT = `
  mutation EditProduct($productId: EncodedId!, $input: ProductsAndServicesEditInput!) {
    productsAndServicesEdit(productOrServiceId: $productId, input: $input) {
      productOrService { id name defaultUnitCost markup }
      userErrors { message path }
    }
  }
`;

/**
 * Update a catalog item's selling price and optional markup percentage.
 * Does not change the unit cost, and does not change prices already on quotes, jobs, or invoices.
 */
export async function editProduct({ productId, unitPrice, markup, graphql = jobberGraphql } = {}) {
  if (!productId) throw new Error('productId is required');
  const input = buildProductEditInput({ unitPrice, markup });
  const data = await graphql(EDIT_PRODUCT, { productId: String(productId), input });
  const result = data?.productsAndServicesEdit;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  const product = result?.productOrService;
  if (!product?.id) throw new Error('Jobber did not return the updated product');
  return {
    id: product.id,
    name: product.name,
    unitPrice: product.defaultUnitCost,
    markup: product.markup ?? null,
  };
}

const PRODUCT_CATEGORIES = new Set(['PRODUCT', 'SERVICE']);

/**
 * Input for productsAndServicesCreate.
 * unitPrice is the selling price (Jobber defaultUnitCost).
 * internalUnitCost is what the company pays. markup is a percentage.
 */
export function buildProductCreateInput({
  name,
  unitPrice,
  internalUnitCost,
  markup,
  category = 'PRODUCT',
  taxable,
  description,
} = {}) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw new Error('name is required');
  if (unitPrice == null || unitPrice === '') throw new Error('unitPrice is required');
  const price = Number(unitPrice);
  if (!Number.isFinite(price) || price < 0) {
    throw new Error('unitPrice must be a non-negative number');
  }
  const cat = String(category || 'PRODUCT').trim().toUpperCase();
  if (!PRODUCT_CATEGORIES.has(cat)) throw new Error('category must be PRODUCT or SERVICE');
  const input = {
    name: trimmed,
    defaultUnitCost: moneyAmount(price),
    category: cat,
  };
  if (typeof taxable === 'boolean') input.taxable = taxable;
  if (markup != null && markup !== '') {
    const pct = Number(markup);
    if (!Number.isFinite(pct) || pct < 0) {
      throw new Error('markup must be a non-negative percentage');
    }
    input.markup = moneyAmount(pct);
  }
  if (internalUnitCost != null && internalUnitCost !== '') {
    const cost = Number(internalUnitCost);
    if (!Number.isFinite(cost) || cost < 0) {
      throw new Error('internalUnitCost must be a non-negative number');
    }
    input.internalUnitCost = moneyAmount(cost);
  }
  if (description) input.description = String(description);
  return input;
}

const CREATE_PRODUCT = `
  mutation CreateProduct($input: ProductsAndServicesInput!) {
    productsAndServicesCreate(input: $input) {
      productOrService {
        id name description category defaultUnitCost internalUnitCost markup taxable visible
      }
      userErrors { message path }
    }
  }
`;

function mapProduct(product) {
  return {
    id: product.id,
    name: product.name,
    description: product.description || null,
    category: product.category,
    unitPrice: product.defaultUnitCost,
    unitCost: product.internalUnitCost ?? null,
    markup: product.markup ?? null,
    taxable: product.taxable,
    visible: product.visible,
  };
}

/**
 * Add one Products & Services item. Does not change any other catalog row.
 */
export async function createProduct({
  name,
  unitPrice,
  internalUnitCost,
  markup,
  category,
  taxable,
  description,
  graphql = jobberGraphql,
} = {}) {
  const input = buildProductCreateInput({
    name,
    unitPrice,
    internalUnitCost,
    markup,
    category,
    taxable,
    description,
  });
  const data = await graphql(CREATE_PRODUCT, { input });
  const result = data?.productsAndServicesCreate;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  const product = result?.productOrService;
  if (!product?.id) throw new Error('Jobber did not return the new product');
  return mapProduct(product);
}

const LIST_USERS = `
  query Users($first: Int!) {
    users(first: $first, filter: { status: ACTIVATED }) {
      nodes { id name { first last full } email { raw } }
    }
  }
`;

const USER_TIMESHEETS = `
  query UserTimesheets($first: Int!, $after: String, $filter: TimeSheetEntriesFilterAttributes) {
    timeSheetEntries(first: $first, after: $after, filter: $filter) {
      nodes { id startAt finalDuration labourRate payable }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

/** Payable and non-payable timesheet rows for one user. */
export async function listUserTimesheets({ userId, start, end } = {}) {
  if (!userId) throw new Error('userId is required');
  const filter = { assignedTo: String(userId) };
  if (start || end) {
    filter.startAt = {};
    if (start) filter.startAt.after = `${String(start).slice(0, 10)}T00:00:00Z`;
    if (end) filter.startAt.before = `${String(end).slice(0, 10)}T23:59:59Z`;
  }
  const out = [];
  let after = null;
  for (let page = 0; page < 40; page += 1) {
    const data = await jobberGraphql(USER_TIMESHEETS, { first: 100, after, filter });
    const conn = data?.timeSheetEntries;
    for (const row of conn?.nodes || []) {
      const seconds = Number(row.finalDuration) || 0;
      out.push({
        id: row.id,
        startAt: row.startAt,
        hours: Math.round((seconds / 3600) * 100) / 100,
        labourRate: row.labourRate == null ? null : Number(row.labourRate),
        payable: row.payable === true,
      });
    }
    if (!conn?.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

/** Active Jobber team members (crew). */
export async function listUsers() {
  const data = await jobberGraphql(LIST_USERS, { first: 100 });
  return (data?.users?.nodes || []).map((u) => ({
    id: u.id,
    name: u.name?.full || [u.name?.first, u.name?.last].filter(Boolean).join(' '),
    firstName: u.name?.first || null,
    lastName: u.name?.last || null,
    email: u.email?.raw || null,
  }));
}

const VISITS_IN_RANGE = `
  query Visits($first: Int!, $after: String, $filter: VisitFilterAttributes, $timezone: Timezone) {
    visits(first: $first, after: $after, filter: $filter, timezone: $timezone) {
      nodes {
        id title startAt endAt allDay visitStatus isComplete instructions
        job { id jobNumber title }
        client { id name }
        property { address { street1 city } }
        assignedUsers(first: 25) { nodes { id name { full } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

function dayBoundsUtc(date, tz) {
  // Widen by a day each side, then filter on the local date string — avoids
  // DST offset math while still catching all-day and late-evening visits.
  const d = new Date(`${date}T12:00:00Z`);
  const before = new Date(d.getTime() + 36 * 3600 * 1000).toISOString();
  const after = new Date(d.getTime() - 36 * 3600 * 1000).toISOString();
  return { after, before, tz };
}

export function localDate(iso, tz = BUSINESS_TZ()) {
  if (!iso) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function todayLocal(tz = BUSINESS_TZ()) {
  return localDate(new Date().toISOString(), tz);
}

/**
 * Visits on one local calendar day (America/Chicago by default), incl. crew.
 */
export async function listVisitsForDay({ date } = {}) {
  const tz = BUSINESS_TZ();
  const day = date || todayLocal(tz);
  const { after, before } = dayBoundsUtc(day, tz);
  const out = [];
  let cursor = null;
  for (let page = 0; page < 10; page += 1) {
    const data = await jobberGraphql(VISITS_IN_RANGE, {
      first: 50,
      after: cursor,
      filter: { startAt: { after, before } },
      timezone: tz,
    });
    const conn = data?.visits;
    for (const v of conn?.nodes || []) {
      if (localDate(v.startAt, tz) !== day) continue;
      out.push({
        id: v.id,
        title: v.title,
        startAt: v.startAt,
        endAt: v.endAt,
        allDay: v.allDay,
        status: v.visitStatus,
        isComplete: v.isComplete,
        jobId: v.job?.id || null,
        jobNumber: v.job?.jobNumber || null,
        jobTitle: v.job?.title || null,
        clientName: v.client?.name || null,
        address: [v.property?.address?.street1, v.property?.address?.city].filter(Boolean).join(', '),
        crew: (v.assignedUsers?.nodes || []).map((u) => ({ id: u.id, name: u.name?.full || null })),
      });
    }
    if (!conn?.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  out.sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)));
  return { date: day, timezone: tz, count: out.length, visits: out };
}

const EDIT_VISIT_CREW = `
  mutation EditCrew($visitId: EncodedId!, $input: VisitEditAssignedUsersInput!) {
    visitEditAssignedUsers(visitId: $visitId, input: $input) {
      visit { id assignedUsers(first: 25) { nodes { id name { full } } } }
      userErrors { message path }
    }
  }
`;

/** Replace the crew on a visit (full list of user ids). */
export async function setVisitCrew({ visitId, assignedUserIds = [] } = {}) {
  if (!visitId) throw new Error('visitId is required');
  const data = await jobberGraphql(EDIT_VISIT_CREW, {
    visitId: String(visitId),
    input: { assignedUserIds: assignedUserIds.map(String) },
  });
  const result = data?.visitEditAssignedUsers;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return {
    visitId: result?.visit?.id || visitId,
    crew: (result?.visit?.assignedUsers?.nodes || []).map((u) => ({ id: u.id, name: u.name?.full || null })),
  };
}

const EDIT_VISIT_SCHEDULE = `
  mutation EditSchedule($id: EncodedId!, $input: VisitEditScheduleInput!) {
    visitEditSchedule(id: $id, input: $input) {
      visit { id startAt endAt allDay }
      userErrors { message path }
    }
  }
`;

/** Move a visit to another local date (and optional HH:MM times). */
export async function rescheduleVisit({ visitId, date, startTime, endDate, endTime } = {}) {
  if (!visitId) throw new Error('visitId is required');
  if (!date) throw new Error('date (YYYY-MM-DD) is required');
  const tz = BUSINESS_TZ();
  const at = (d, t) => ({
    date: d,
    timezone: tz,
    ...(t ? { time: /^\d{2}:\d{2}$/.test(t) ? `${t}:00` : t } : {}),
  });
  const input = { startAt: at(date, startTime) };
  if (endDate || endTime) input.endAt = at(endDate || date, endTime);
  const data = await jobberGraphql(EDIT_VISIT_SCHEDULE, { id: String(visitId), input });
  const result = data?.visitEditSchedule;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return result?.visit || { id: visitId };
}

const GET_REQUEST = `
  query GetRequest($id: EncodedId!) {
    request(id: $id) {
      id
      title
      requestStatus
      client { id name }
      assessment {
        id
        title
        startAt
        endAt
        allDay
        assignedUsers(first: 15) { nodes { id name { full } } }
      }
    }
  }
`;

function mapAssessment(a) {
  if (!a) return null;
  return {
    id: a.id,
    title: a.title,
    startAt: a.startAt,
    endAt: a.endAt,
    allDay: a.allDay,
    crew: (a.assignedUsers?.nodes || []).map((u) => ({ id: u.id, name: u.name?.full || null })),
  };
}

export async function getRequest(requestId) {
  if (!requestId) throw new Error('requestId is required');
  const data = await jobberGraphql(GET_REQUEST, { id: String(requestId) });
  const request = data?.request;
  if (!request) throw new Error(`Request not found: ${requestId}`);
  return {
    id: request.id,
    title: request.title,
    requestStatus: request.requestStatus,
    client: request.client ? { id: request.client.id, name: request.client.name } : null,
    assessment: mapAssessment(request.assessment),
  };
}

/**
 * RequestCreateInput for this Jobber version. clientId is the only required
 * field. propertyId is optional; Jobber uses the client's last property when
 * it is omitted. title and the lead's details/message are optional.
 * Client create stays a separate write.
 */
export function buildRequestCreateInput({
  clientId,
  propertyId,
  title,
  details,
  message,
} = {}) {
  const encodedClientId = toJobberEncodedId('Client', clientId);
  if (!encodedClientId) throw new Error('clientId is required');

  const input = { clientId: encodedClientId };
  const encodedPropertyId = toJobberEncodedId('Property', propertyId);
  if (encodedPropertyId) input.propertyId = encodedPropertyId;
  if (title != null && String(title).trim()) input.title = String(title).trim();

  const text = String(details || message || '').trim();
  if (text) {
    input.requestDetails = {
      form: {
        sections: [
          {
            label: 'Details',
            items: [{ label: 'Message', answerText: text }],
          },
        ],
      },
    };
  }
  return input;
}

const CREATE_REQUEST = `
  mutation CreateRequest($input: RequestCreateInput!) {
    requestCreate(input: $input) {
      request {
        id
        title
        requestStatus
        source
        contactName
        companyName
        email
        phone
        client { id name }
        property {
          id
          address { street1 city province postalCode }
        }
        createdAt
        jobberWebUri
      }
      userErrors { message path }
    }
  }
`;

function mapCreatedRequest(request) {
  return {
    id: request.id,
    title: request.title || null,
    requestStatus: request.requestStatus,
    source: request.source || null,
    contactName: request.contactName || null,
    companyName: request.companyName || null,
    email: request.email || null,
    phone: request.phone || null,
    clientId: request.client?.id || null,
    clientName: request.client?.name || null,
    property: request.property
      ? { id: request.property.id, address: request.property.address || null }
      : null,
    createdAt: request.createdAt || null,
    jobberWebUri: request.jobberWebUri || null,
  };
}

/**
 * Open a Jobber work request for an existing client.
 * Does not create the client, a property, or an assessment.
 */
export async function createRequest({
  clientId,
  propertyId,
  title,
  details,
  message,
  graphql = jobberGraphql,
} = {}) {
  const input = buildRequestCreateInput({
    clientId,
    propertyId,
    title,
    details,
    message,
  });
  const data = await graphql(CREATE_REQUEST, { input });
  const result = data?.requestCreate;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  const request = result?.request;
  if (!request?.id) throw new Error('requestCreate returned no request');
  return mapCreatedRequest(request);
}

const ASSESSMENT_FIELDS = `
  id
  title
  startAt
  endAt
  allDay
  assignedUsers(first: 15) { nodes { id name { full } } }
`;

const CREATE_ASSESSMENT = `
  mutation CreateAssessment($requestId: EncodedId!, $input: AssessmentCreateInput!) {
    assessmentCreate(requestId: $requestId, input: $input) {
      assessment { ${ASSESSMENT_FIELDS} }
      userErrors { message path }
    }
  }
`;

const EDIT_ASSESSMENT = `
  mutation EditAssessment($assessmentId: EncodedId!, $input: AssessmentEditInput!) {
    assessmentEdit(assessmentId: $assessmentId, input: $input) {
      assessment { ${ASSESSMENT_FIELDS} }
      userErrors { message path }
    }
  }
`;

function assessmentSchedule({ date, startTime, endTime, endDate, assignedUserIds }) {
  const tz = BUSINESS_TZ();
  const at = (d, t) => ({
    date: d,
    timezone: tz,
    time: /^\d{2}:\d{2}$/.test(t) ? `${t}:00` : t,
  });
  if (!date || !startTime) throw new Error('date and startTime are required');
  const schedule = { startAt: at(date, startTime) };
  if (endTime) schedule.endAt = at(endDate || date, endTime);
  if (Array.isArray(assignedUserIds) && assignedUserIds.length) {
    schedule.teamMemberIdsToAssign = assignedUserIds.map(String);
  }
  return schedule;
}

/** On-site meeting for a request. One assessment per request. */
export async function createAssessment({
  requestId,
  date,
  startTime,
  endTime,
  endDate,
  assignedUserIds,
  instructions,
} = {}) {
  if (!requestId) throw new Error('requestId is required');
  const input = {
    schedule: assessmentSchedule({ date, startTime, endTime, endDate, assignedUserIds }),
  };
  if (instructions) input.instructions = instructions;
  const data = await jobberGraphql(CREATE_ASSESSMENT, { requestId: String(requestId), input });
  const result = data?.assessmentCreate;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return mapAssessment(result?.assessment);
}

export async function editAssessment({
  assessmentId,
  date,
  startTime,
  endTime,
  endDate,
  assignedUserIds,
  title,
  instructions,
} = {}) {
  if (!assessmentId) throw new Error('assessmentId is required');
  const input = {};
  if (date && startTime) {
    input.schedule = assessmentSchedule({ date, startTime, endTime, endDate, assignedUserIds });
  }
  if (title) input.title = title;
  if (instructions) input.instructions = instructions;
  const data = await jobberGraphql(EDIT_ASSESSMENT, { assessmentId: String(assessmentId), input });
  const result = data?.assessmentEdit;
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  return mapAssessment(result?.assessment);
}

function mutationError(result, label) {
  if (result?.userErrors?.length) {
    throw new Error(result.userErrors.map((e) => e.message).join('; '));
  }
  if (!result) throw new Error(`${label} returned nothing`);
  return result;
}

/**
 * One invoice line. Taxable defaults off so a "no tax" line stays at its price.
 */
export function buildInvoiceLine({
  name = '1 Labor',
  description,
  quantity = 1,
  unitPrice,
  taxable = false,
  productOrServiceId,
} = {}) {
  if (unitPrice == null || unitPrice === '') throw new Error('unitPrice is required');
  const price = Number(unitPrice);
  if (!Number.isFinite(price)) throw new Error('unitPrice must be a number');
  const row = {
    name: String(name || '1 Labor'),
    quantity: quantity != null ? Number(quantity) : 1,
    unitPrice: price,
    taxable: Boolean(taxable),
  };
  if (description) row.description = String(description);
  if (productOrServiceId) row.productOrServiceId = String(productOrServiceId);
  return row;
}

/** InvoiceCreateInput. markSent stays false unless the caller is sending it. */
export function buildInvoiceCreateInput({
  clientId,
  propertyId,
  jobId,
  subject,
  lineItems = [],
  markSent = false,
  invoiceNet = 0,
  issuedDate,
} = {}) {
  const encodedClientId = toJobberEncodedId('Client', clientId);
  if (!encodedClientId) throw new Error('clientId is required');
  const lines = (Array.isArray(lineItems) ? lineItems : []).filter(Boolean).map((item) =>
    item.name && item.unitPrice != null && item.quantity != null && typeof item.taxable === 'boolean'
      ? item
      : buildInvoiceLine(item)
  );
  if (!lines.length) throw new Error('At least one line item is required');

  const input = {
    clientId: encodedClientId,
    markSent: Boolean(markSent),
    dueDetails: { invoiceNet: Number(invoiceNet) },
    tax: { taxCalculationMethod: 'EXCLUSIVE' },
    lineItems: lines,
  };
  if (subject) input.subject = String(subject);
  if (issuedDate) input.issuedDate = issuedDate;
  const encodedPropertyId = toJobberEncodedId('Property', propertyId);
  if (encodedPropertyId) input.propertyId = encodedPropertyId;
  const encodedJobId = toJobberEncodedId('Job', jobId);
  if (encodedJobId) input.jobId = encodedJobId;
  return input;
}

const CREATE_JOB = `
  mutation CreateJob($input: JobCreateAttributes!) {
    jobCreate(input: $input) {
      job {
        id
        jobNumber
        jobStatus
        title
        request { id requestStatus }
        quote { id quoteNumber quoteStatus }
        lineItems(first: 30) {
          nodes { id name description quantity unitPrice totalPrice taxable }
        }
      }
      userErrors { message path }
    }
  }
`;

const DELETE_JOB_LINE_ITEMS = `
  mutation DeleteJobLineItems($jobId: EncodedId!, $input: JobDeleteLineItemsInput!) {
    jobDeleteLineItems(jobId: $jobId, input: $input) {
      job { id }
      userErrors { message path }
    }
  }
`;

const CREATE_INVOICE = `
  mutation CreateInvoice($input: InvoiceCreateInput!) {
    invoiceCreate(input: $input) {
      invoice {
        id
        invoiceNumber
        invoiceStatus
        subject
        issuedDate
        dueDate
        jobberWebUri
        amounts { subtotal taxAmount total invoiceBalance }
        lineItems(first: 20) {
          nodes { name description quantity unitPrice totalPrice taxable }
        }
        client { id name }
        jobs(first: 5) { nodes { id jobNumber } }
      }
      userErrors { message path }
    }
  }
`;

function mapInvoice(invoice) {
  if (!invoice) return null;
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    invoiceStatus: invoice.invoiceStatus,
    subject: invoice.subject,
    issuedDate: invoice.issuedDate,
    dueDate: invoice.dueDate,
    jobberWebUri: invoice.jobberWebUri,
    amounts: invoice.amounts || null,
    client: invoice.client || null,
    jobs: invoice.jobs?.nodes || [],
    lineItems: invoice.lineItems?.nodes || [],
  };
}

/**
 * Job create payload. Passing quoteId converts that quote onto this job.
 * Invoicing defaults to NEVER so Jobber does not generate its own invoice.
 */
export function buildJobCreateInput({
  propertyId,
  requestId,
  quoteId,
  title,
  lineItems = [],
  notes,
  invoicingType = 'FIXED_PRICE',
  invoicingSchedule = 'NEVER',
  createVisits = false,
} = {}) {
  const encodedPropertyId = toJobberEncodedId('Property', propertyId);
  if (!encodedPropertyId) throw new Error('propertyId is required');

  const lines = (Array.isArray(lineItems) ? lineItems : []).filter(Boolean).map((item) => {
    const row = {
      name: item.name || '1 Labor',
      quantity: item.quantity != null ? Number(item.quantity) : 1,
      unitPrice: Number(item.unitPrice),
      taxable: typeof item.taxable === 'boolean' ? item.taxable : false,
      saveToProductsAndServices: false,
    };
    if (item.description) row.description = String(item.description);
    if (item.productOrServiceId) row.productOrServiceId = String(item.productOrServiceId);
    if (item.quoteLineItemId) row.quoteLineItemId = String(item.quoteLineItemId);
    if (item.category) row.category = String(item.category);
    return row;
  });

  const input = {
    propertyId: encodedPropertyId,
    invoicing: {
      invoicingType,
      invoicingSchedule,
    },
    scheduling: {
      createVisits: Boolean(createVisits),
      notifyTeam: false,
    },
  };
  if (title) input.title = String(title);
  if (lines.length) input.lineItems = lines;
  const encodedRequestId = toJobberEncodedId('Request', requestId);
  if (encodedRequestId) input.requestId = encodedRequestId;
  const encodedQuoteId = toJobberEncodedId('Quote', quoteId);
  if (encodedQuoteId) input.quoteId = encodedQuoteId;
  if (Array.isArray(notes) && notes.length) {
    input.notes = notes.filter((n) => n && n.message).map((n) => ({
      message: String(n.message),
      pinned: n.pinned !== false,
    }));
  }
  return input;
}

export async function createJob(args = {}) {
  const input = buildJobCreateInput(args);
  const data = await jobberGraphql(CREATE_JOB, { input });
  const result = mutationError(data?.jobCreate, 'jobCreate');
  if (!result.job?.id) throw new Error('jobCreate returned no job');
  return {
    id: result.job.id,
    jobNumber: result.job.jobNumber,
    jobStatus: result.job.jobStatus,
    title: result.job.title,
    request: result.job.request || null,
    quote: result.job.quote || null,
    lineItems: result.job.lineItems?.nodes || [],
  };
}

export async function deleteJobLineItems({ jobId, lineItemIds } = {}) {
  if (!jobId) throw new Error('jobId is required');
  const ids = (Array.isArray(lineItemIds) ? lineItemIds : []).filter(Boolean).map(String);
  if (!ids.length) throw new Error('lineItemIds is required');
  const data = await jobberGraphql(DELETE_JOB_LINE_ITEMS, {
    jobId: String(jobId),
    input: { lineItemIds: ids },
  });
  const result = mutationError(data?.jobDeleteLineItems, 'jobDeleteLineItems');
  return { jobId: result.job?.id || jobId, deleted: ids };
}

/**
 * Create an invoice and leave it a draft unless markSent is true.
 */
export async function createInvoice(args = {}) {
  const input = buildInvoiceCreateInput(args);
  const data = await jobberGraphql(CREATE_INVOICE, { input });
  const result = mutationError(data?.invoiceCreate, 'invoiceCreate');
  const invoice = mapInvoice(result.invoice);
  if (!invoice?.id) throw new Error('invoiceCreate returned no invoice');
  return invoice;
}

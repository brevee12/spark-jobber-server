/**
 * Request create input and mutation mapping. No live Jobber call.
 * Run: node jobber/requestCreate.test.js
 */
import { buildRequestCreateInput, createRequest, toJobberEncodedId } from './client.js';
import { toolDefinitions } from '../src/mcp/tools.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const CLIENT = 'Z2lkOi8vSm9iYmVyL0NsaWVudC8x';
const PROPERTY = 'Z2lkOi8vSm9iYmVyL1Byb3BlcnR5LzE=';

{
  const input = buildRequestCreateInput({
    clientId: CLIENT,
    propertyId: PROPERTY,
    title: ' Exterior repaint ',
    details: 'Peeling paint on the south wall.',
  });
  assert(input.clientId === CLIENT, 'client id is kept');
  assert(input.propertyId === PROPERTY, 'property id is kept');
  assert(input.title === 'Exterior repaint', 'title is trimmed');
  assert(input.requestDetails.form.sections[0].items[0].answerText === 'Peeling paint on the south wall.', 'details go on the request form');
  assert(!('assessment' in input), 'assessment is not invented');
  assert(!('leadSource' in input), 'lead source is not invented');
}

{
  const input = buildRequestCreateInput({
    clientId: '42',
    message: 'Need a quote for the garage.',
  });
  assert(input.clientId === toJobberEncodedId('Client', '42'), 'numeric client id is encoded');
  assert(!('propertyId' in input), 'property id stays optional');
  assert(!('title' in input), 'blank title is omitted');
  assert(input.requestDetails.form.sections[0].items[0].answerText === 'Need a quote for the garage.', 'message is used when details is omitted');
}

{
  let failed = false;
  try {
    buildRequestCreateInput({ title: 'No client' });
  } catch (err) {
    failed = /clientId is required/.test(err.message);
  }
  assert(failed, 'clientId is required');
}

{
  let query = null;
  let variables = null;
  const created = await createRequest({
    clientId: CLIENT,
    propertyId: PROPERTY,
    title: 'Exterior repaint',
    details: 'Peeling paint on the south wall.',
    graphql: async (q, vars) => {
      query = q;
      variables = vars;
      return {
        requestCreate: {
          request: {
            id: 'REQ1',
            title: 'Exterior repaint',
            requestStatus: 'new',
            source: 'api',
            contactName: 'Pat',
            companyName: null,
            email: 'pat@example.com',
            phone: null,
            client: { id: CLIENT, name: 'Pat' },
            property: { id: PROPERTY, address: { street1: '1 Main', city: 'Oskaloosa' } },
            createdAt: '2027-01-02T00:00:00Z',
            jobberWebUri: 'https://secure.getjobber.com/requests/1',
          },
          userErrors: [],
        },
      };
    },
  });
  assert(/requestCreate/.test(query), 'uses the create mutation');
  assert(variables.input.clientId === CLIENT, 'sends the client id');
  assert(variables.input.propertyId === PROPERTY, 'sends the property id');
  assert(variables.input.title === 'Exterior repaint', 'sends the title');
  assert(created.id === 'REQ1' && created.clientName === 'Pat', 'maps the new request');
  assert(created.property.id === PROPERTY, 'maps the property');
}

{
  let failed = false;
  try {
    await createRequest({
      clientId: CLIENT,
      title: 'Exterior repaint',
      graphql: async () => ({
        requestCreate: { userErrors: [{ message: 'Client not found' }] },
      }),
    });
  } catch (err) {
    failed = /Client not found/.test(err.message);
  }
  assert(failed, 'user errors stop the create');
}

{
  const jobber = toolDefinitions.find((t) => t.name === 'jobber_batch');
  assert(/create_request/.test(jobber.inputSchema.properties.actions.description), 'jobber_batch lists create_request');
  assert(jobber.inputSchema.properties.actions.items.properties.details, 'jobber_batch accepts details');
}

console.log('requestCreate.test.js: all assertions passed');

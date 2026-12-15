/**
 * Product create input and mutation mapping. No live Jobber call.
 * Run: node jobber/productCreate.test.js
 */
import { buildProductCreateInput, createProduct } from './client.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

{
  const input = buildProductCreateInput({
    name: ' Quick Dry Oil-Based Primer ',
    unitPrice: 53.985,
    internalUnitCost: 35.99,
    markup: 50,
    category: 'product',
    taxable: false,
  });
  assert(input.name === 'Quick Dry Oil-Based Primer', 'name is trimmed');
  assert(input.defaultUnitCost === 53.99, 'selling price rounds half-up to the cent');
  assert(input.internalUnitCost === 35.99, 'unit cost is kept');
  assert(input.markup === 50, 'markup is 50 percent');
  assert(input.category === 'PRODUCT', 'category is PRODUCT');
  assert(input.taxable === false, 'taxable false is kept');
  assert(!('description' in input), 'blank description is omitted');
}

{
  let failed = false;
  try {
    buildProductCreateInput({ unitPrice: 1 });
  } catch (err) {
    failed = /name is required/.test(err.message);
  }
  assert(failed, 'name is required');
}

{
  let query = null;
  let variables = null;
  const created = await createProduct({
    name: 'Quick Dry Oil-Based Primer',
    unitPrice: 53.99,
    internalUnitCost: 35.99,
    markup: 50,
    category: 'PRODUCT',
    taxable: false,
    graphql: async (q, vars) => {
      query = q;
      variables = vars;
      return {
        productsAndServicesCreate: {
          productOrService: {
            id: 'NEW',
            name: 'Quick Dry Oil-Based Primer',
            description: null,
            category: 'PRODUCT',
            defaultUnitCost: 53.99,
            internalUnitCost: 35.99,
            markup: 50,
            taxable: false,
            visible: true,
          },
          userErrors: [],
        },
      };
    },
  });
  assert(/productsAndServicesCreate/.test(query), 'uses the create mutation');
  assert(variables.input.internalUnitCost === 35.99, 'sends the unit cost');
  assert(variables.input.defaultUnitCost === 53.99, 'sends the selling price');
  assert(created.id === 'NEW' && created.unitCost === 35.99 && created.markup === 50, 'maps the new product');
}

{
  let failed = false;
  try {
    await createProduct({
      name: 'Quick Dry Oil-Based Primer',
      unitPrice: 53.99,
      graphql: async () => ({
        productsAndServicesCreate: { userErrors: [{ message: 'Name has already been taken' }] },
      }),
    });
  } catch (err) {
    failed = /already been taken/.test(err.message);
  }
  assert(failed, 'user errors stop the create');
}

console.log('productCreate.test.js ok');

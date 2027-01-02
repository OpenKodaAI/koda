import * as z from 'zod';
import { operation, positive } from './operation';
import { post, type Client } from './request';
import { extra, label, page, parse } from './validation';
import { invalid } from './auth';
const endpoint = '/admin/api/2026-07/graphql.json';
function gid(type: string) {
  return z.string().regex(new RegExp('^gid://shopify/' + type + '/[0-9]{1,32}$'));
}
async function graphql(c: Client, query: string, variables: object = {}) {
  const result = await c.json(endpoint, post({ query, variables }));
  if ((result.headers.get('x-shopify-api-version') ?? '2026-07') !== '2026-07') return invalid();
  return parse(
    z.object({
      errors: z.array(z.unknown()).max(0).optional(),
      data: z.record(z.string(), z.unknown()),
    }),
    result.data,
  ).data;
}
export async function shopIdentity(c: Client) {
  const response = await graphql(
    c,
    'query { shop { id name myshopifyDomain } currentAppInstallation { accessScopes { handle } } }',
  );
  const shop = parse(
    z.object({ id: gid('Shop'), name: label, myshopifyDomain: label }),
    response.shop,
  );
  if (c.origin !== 'https://' + shop.myshopifyDomain) return invalid();
  const app = parse(
    z.object({ accessScopes: z.array(z.object({ handle: label })) }),
    response.currentAppInstallation,
  );
  return {
    externalId: shop.id,
    name: shop.name,
    handle: shop.myshopifyDomain,
    scopes: app.accessScopes.map((s) => s.handle),
  };
}
const cursor = z.string().min(1).max(4096);
const pageInfo = z
  .object({ hasNextPage: z.boolean(), endCursor: cursor.nullable() })
  .refine((p) => !p.hasNextPage || p.endCursor !== null);
const product = z.object({ id: gid('Product'), title: label });
const money = z.object({ amount: label, currencyCode: label });
/** A product as a list shows it. Changing one sends back its id and title alone. */
const listed = product.extend({
  status: extra(label),
  totalInventory: extra(z.int()),
  onlineStoreUrl: extra(page),
  updatedAt: extra(label),
  featuredMedia: extra(z.object({ preview: z.object({ image: z.object({ url: page }) }) })),
  priceRangeV2: extra(z.object({ minVariantPrice: money })),
});
const order = gid('Order');
const entity = { id: gid('InventoryItem'), sku: label.nullable() };
function list<T>(name: string, fields: string, item: z.ZodType<T>) {
  return operation(
    z.strictObject({ after: cursor.optional(), query: label.optional() }),
    z.object({ nodes: z.array(item), pageInfo }),
    async (c, a) => {
      const response = await graphql(
        c,
        'query($after:String,$query:String){ ' +
          name +
          '(first:50,after:$after,query:$query){nodes{' +
          fields +
          '} pageInfo{hasNextPage endCursor}}}',
        a,
      );
      return response[name];
    },
  );
}
async function mutate(
  c: Client,
  name: string,
  type: string,
  field: string,
  input: object,
  key?: string,
) {
  const directive = key ? ' @idempotent(key:$key)' : '';
  const response = await graphql(
    c,
    'mutation($input:' +
      type +
      '!' +
      (key ? ',$key:String!' : '') +
      '){' +
      name +
      '(' +
      (name === 'fulfillmentCreate'
        ? 'fulfillment'
        : name === 'productUpdate'
          ? 'product'
          : 'input') +
      ':$input)' +
      directive +
      '{' +
      field +
      ' userErrors{message}}}',
    { input, key },
  );
  const result = response[name];
  parse(z.object({ userErrors: z.array(z.unknown()).max(0) }), result);
  return parse(z.record(z.string(), z.unknown()), result);
}
const key = z.uuid();
const changes = {
  inventoryItemId: gid('InventoryItem'),
  locationId: gid('Location'),
  delta: z
    .int()
    .min(-1000000)
    .max(1000000)
    .refine((n) => n !== 0),
  changeFromQuantity: z.int(),
};
export const shopifyTools = {
  list_products: list(
    'products',
    'id title status totalInventory onlineStoreUrl updatedAt ' +
      'featuredMedia{preview{image{url}}} priceRangeV2{minVariantPrice{amount currencyCode}}',
    listed,
  ),
  list_orders: list(
    'orders',
    'id name createdAt updatedAt displayFinancialStatus displayFulfillmentStatus ' +
      'totalPriceSet{shopMoney{amount currencyCode}}',
    z.object({
      id: order,
      name: label,
      updatedAt: label,
      createdAt: extra(label),
      displayFinancialStatus: extra(label),
      displayFulfillmentStatus: extra(label),
      totalPriceSet: extra(z.object({ shopMoney: money })),
    }),
  ),
  list_customers: list(
    'customers',
    'id displayName',
    z.object({ id: gid('Customer'), displayName: label }),
  ),
  list_inventory: list(
    'inventoryItems',
    'id sku inventoryLevels(first:50){nodes{location{id} quantities(names:["available"]){quantity}} pageInfo{hasNextPage endCursor}}',
    z.object({
      ...entity,
      inventoryLevels: z.object({
        nodes: z.array(
          z.object({
            location: z.object({ id: gid('Location') }),
            quantities: z.array(z.object({ quantity: z.int() })),
          }),
        ),
        pageInfo,
      }),
    }),
  ),
  update_product: operation(
    product.strict(),
    product,
    async (c, a) => {
      const result = await mutate(c, 'productUpdate', 'ProductUpdateInput', 'product{id title}', a);
      return parse(product.extend({ id: z.literal(a.id) }), result.product);
    },
    (d) => d.id,
  ),
  update_inventory: operation(
    z.strictObject({ ...changes, key }),
    z.object({ createdAt: label, changes: z.array(z.object({ delta: z.int() })).min(1) }),
    async (c, { key, ...change }) => {
      const result = await mutate(
        c,
        'inventoryAdjustQuantities',
        'InventoryAdjustQuantitiesInput',
        'inventoryAdjustmentGroup{createdAt changes{delta}}',
        { name: 'available', reason: 'correction', changes: [change] },
        key,
      );
      return result.inventoryAdjustmentGroup;
    },
  ),
  fulfil_order: operation(
    z.strictObject({
      fulfillmentOrderId: gid('FulfillmentOrder'),
      id: gid('FulfillmentOrderLineItem'),
      quantity: positive,
    }),
    z.object({ id: gid('Fulfillment') }),
    async (c, { fulfillmentOrderId, id, quantity }) => {
      const input = {
        notifyCustomer: false,
        lineItemsByFulfillmentOrder: [
          { fulfillmentOrderId, fulfillmentOrderLineItems: [{ id, quantity }] },
        ],
      };
      return (await mutate(c, 'fulfillmentCreate', 'FulfillmentInput', 'fulfillment{id}', input))
        .fulfillment;
    },
    (d) => d.id,
  ),
  refund: operation(
    z.strictObject({
      orderId: order,
      parentId: gid('OrderTransaction'),
      amount: z.string().regex(/^(?!0(?:\.0+)?$)(?:0|[1-9]\d{0,9})(?:\.\d{1,3})?$/),
      currency: z.string().regex(/^[A-Z]{3}$/),
      gateway: label,
      key,
    }),
    z.object({ id: gid('Refund') }),
    async (c, { orderId, parentId, amount, currency, gateway, key }) => {
      const input = {
        orderId,
        currency,
        notify: false,
        transactions: [{ orderId, parentId, amount, gateway, kind: 'REFUND' }],
      };
      return (await mutate(c, 'refundCreate', 'RefundInput', 'refund{id}', input, key)).refund;
    },
    (d) => d.id,
  ),
};

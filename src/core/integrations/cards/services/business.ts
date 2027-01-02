import type { CardRule, ServiceCards } from '../ports';

/** Money, shops, customers and data. */

const invoice: CardRule = {
  kind: 'payment',
  cents: true,
  paths: {
    ref: ['id'],
    title: ['number', 'description', 'id'],
    amount: ['amount_due', 'total'],
    url: ['hosted_invoice_url'],
    at: ['created'],
  },
  page: ({ ref }) => `https://dashboard.stripe.com/invoices/${ref}`,
};
const price: CardRule = {
  kind: 'payment',
  cents: true,
  paths: {
    ref: ['id'],
    title: ['nickname', 'product.name', 'id'],
    amount: ['unit_amount'],
    at: ['created'],
  },
  page: ({ ref }) => `https://dashboard.stripe.com/prices/${ref}`,
};
const coupon: CardRule = {
  kind: 'payment',
  cents: true,
  paths: { ref: ['id'], title: ['name', 'id'], amount: ['amount_off'], at: ['created'] },
  page: ({ ref }) => `https://dashboard.stripe.com/coupons/${ref}`,
};

const product: CardRule = {
  kind: 'product',
  paths: {
    image: ['featuredMedia.preview.image.url'],
    amount: ['priceRangeV2.minVariantPrice.amount'],
    currency: ['priceRangeV2.minVariantPrice.currencyCode'],
    url: ['onlineStoreUrl'],
  },
};
const crm: CardRule = {
  kind: 'contact',
  paths: {
    title: [
      'properties.firstname+properties.lastname',
      'properties.name',
      'properties.dealname',
      'properties.subject',
      'properties.email',
      'id',
    ],
    state: ['properties.dealstage', 'properties.lifecyclestage', 'properties.hs_lead_status'],
    at: ['updatedAt', 'properties.hs_lastmodifieddate'],
  },
};

const rows = (title: readonly string[], place: readonly string[] = []): CardRule => ({
  kind: 'rows',
  rows: true,
  args: { title, place },
});

export const business: Readonly<Record<string, ServiceCards>> = {
  stripe: {
    pages: ['dashboard.stripe.com'],
    tools: {
      list_invoices: invoice,
      list_prices: price,
      list_coupons: coupon,
      create_coupon: { ...coupon, outcome: 'created' },
      expire_coupon: { ...coupon, outcome: 'changed' },
      list_customers: {
        kind: 'contact',
        paths: { title: ['name', 'email', 'id'], at: ['created'] },
        page: ({ ref }) => `https://dashboard.stripe.com/customers/${ref}`,
      },
    },
  },
  shopify: {
    pictures: ['cdn.shopify.com'],
    tools: {
      list_products: product,
      update_product: { ...product, outcome: 'changed' },
      list_orders: {
        kind: 'payment',
        paths: {
          state: ['displayFulfillmentStatus', 'displayFinancialStatus'],
          amount: ['totalPriceSet.shopMoney.amount'],
          currency: ['totalPriceSet.shopMoney.currencyCode'],
          at: ['createdAt', 'updatedAt'],
        },
      },
      list_customers: { kind: 'contact', paths: { title: ['displayName'] } },
      refund: {
        kind: 'payment',
        outcome: 'created',
        args: { title: ['orderId'], amount: ['amount'], currency: ['currency'] },
      },
    },
  },
  hubspot: {
    pages: ['.hubspot.com'],
    tools: {
      search_crm_objects: crm,
      get_crm_objects: crm,
      create_crm_object: { ...crm, outcome: 'created' },
      update_crm_object: { ...crm, outcome: 'changed' },
    },
  },
  airtable: {
    pictures: ['.airtableusercontent.com'],
    tools: {
      list_bases: {
        kind: 'resource',
        list: ['bases'],
        page: ({ ref }) => `https://airtable.com/${ref}`,
      },
      list_records: rows(['tableName', 'tableId', 'table'], ['baseId']),
      get_record: rows(['tableName', 'tableId', 'table'], ['baseId']),
      create_record: { ...rows(['tableName', 'tableId', 'table'], ['baseId']), outcome: 'created' },
      update_records: {
        ...rows(['tableName', 'tableId', 'table'], ['baseId']),
        outcome: 'changed',
      },
    },
  },
  postgres: {
    tools: {
      query: rows(['sql']),
      describe_table: rows(['table'], ['schema']),
      list_tables: rows(['schema']),
    },
  },
  supabase: {
    pages: ['supabase.com'],
    tools: {
      execute_sql: rows(['query'], ['project_id']),
      list_tables: { kind: 'resource', list: ['tables'], paths: { place: ['schema'] } },
      list_migrations: { kind: 'resource', list: ['migrations'], paths: { ref: ['version'] } },
      apply_migration: { kind: 'resource', outcome: 'changed', args: { title: ['name'] } },
    },
  },
  mongodb: {
    tools: {
      find: rows(['collection'], ['database']),
      'list-databases': { kind: 'resource', list: ['databases'] },
      'list-collections': { kind: 'resource', list: ['collections'] },
    },
  },
  redis: {
    tools: {
      get: {
        kind: 'resource',
        prose: true,
        args: { title: ['key', 'name'], ref: ['key', 'name'] },
      },
      hget: { kind: 'resource', prose: true, args: { title: ['key', 'name'], ref: ['name'] } },
      set: {
        kind: 'resource',
        outcome: 'changed',
        prose: true,
        args: { title: ['key', 'name'] },
      },
      hset: { kind: 'resource', outcome: 'changed', prose: true, args: { title: ['name', 'key'] } },
      del: { kind: 'resource', outcome: 'deleted', prose: true, args: { title: ['key', 'name'] } },
    },
  },
  zapier: {
    pages: ['zapier.com'],
    tools: {
      list_zaps: { kind: 'resource', list: ['zaps'], paths: { at: ['modified_at', 'updated_at'] } },
      get_zap: { kind: 'resource' },
      trigger_zap: {
        kind: 'resource',
        outcome: 'sent',
        prose: true,
        args: { title: ['name', 'zap_id', 'id'] },
      },
    },
  },
};

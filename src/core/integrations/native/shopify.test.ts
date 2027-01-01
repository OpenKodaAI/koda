import { expect, it } from 'vitest';
import { fixture, github } from './fixture';
const ctx = { ...github, integrationId: 'shopify', configuredOrigin: 'https://test.myshopify.com' };
const shop = { id: 'gid://shopify/Shop/1', name: 'Store', myshopifyDomain: 'test.myshopify.com' };
it('L16 AC 27 binds Shopify app grants and checks access scopes on the same store', async () => {
  const { native, requests } = fixture([
    Response.json({ access_token: 'short-lived', expires_in: 86399 }),
    Response.json({
      data: { shop, currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }] } },
    }),
  ]);
  expect(
    await native.identity({
      ...ctx,
      methodIndex: 0,
      fields: { clientId: 'app', clientSecret: 'fake-only' },
    }),
  ).toMatchObject({ externalId: shop.id, scopes: ['read_orders'] });
  expect(requests.map((r) => r.url)).toEqual([
    ctx.configuredOrigin + '/admin/oauth/access_token',
    ctx.configuredOrigin + '/admin/api/2026-07/graphql.json',
  ]);
  expect(requests[1]?.headers.get('X-Shopify-Access-Token')).toBe('short-lived');
  await expect(
    native.identity({ ...ctx, configuredOrigin: 'https://test.myshopify.com.invalid' }),
  ).rejects.toMatchObject({ code: 'integrations.host_not_allowed' });
});
const input = { id: 'gid://shopify/Product/1', title: 'title' };
it.each([
  { errors: [{}], data: { productUpdate: { product: input, userErrors: [] } } },
  { data: { productUpdate: { product: input, userErrors: [{}] } } },
  { data: { productUpdate: { product: null, userErrors: [] } } },
])('L16 AC 27 rejects partial Shopify receipts %# without retrying', async (reply) => {
  const { native, requests } = fixture([Response.json(reply)]);
  await expect(native.execute(ctx, 'update_product', input)).rejects.toBeDefined();
  expect(requests).toHaveLength(1);
});

import { it, expect } from 'vitest';
import { knowledgeDesktop } from './m5-knowledge-fixture';
import { chunks, settled } from './m4-knowledge-fixture';
const brand = 'notion';
const page = { id: 'first', title: 'Postal atlas' };
it('L13 AC 16: an independently probed Notion credential browses and indexes through REST only', async () => {
  const { k, t, agentId, state, send, add, tokenForm, probeApi, callInternal } =
    await knowledgeDesktop();
  const accountId = add(brand, ['notion-search']);
  expect((await k.sources({})).find((x) => x.brand === brand)).toMatchObject({
    mode: 'api',
    needs: 'api-credential',
  });
  const { requestId, synthetic } = await tokenForm(brand);
  probeApi.mockResolvedValue({
    externalId: accountId,
    scopes: ['read_content'],
    allowedOrigins: ['https://api.notion.com'],
  });
  await state.policy.setApiCredential(
    { id: brand, accountId, secretFormId: requestId },
    { principal: 'local-desktop', clientId: 'desk' },
  );
  send.mockImplementation(async (request, policy) => {
    const url = new URL(request.url);
    if (
      url.origin !== 'https://api.notion.com' ||
      request.headers.get('authorization') !== 'Bearer ' + synthetic ||
      policy.kind !== 'integration'
    )
      return new Response(null, { status: 401 });
    if (request.headers.get('Notion-Version') !== '2026-12-01')
      return new Response(null, { status: 400 });
    if (
      url.pathname === '/v1/search' &&
      ((await request.json()) as { filter: { value: string } }).filter.value === 'page'
    )
      return Response.json({
        results: [
          {
            id: page.id,
            properties: { Name: { type: 'title', title: [{ plain_text: page.title }] } },
          },
        ],
        has_more: false,
      });
    if (url.pathname === '/v1/blocks/first/children')
      return Response.json({
        results: [
          {
            id: 'part',
            type: 'paragraph',
            has_children: false,
            paragraph: { rich_text: [{ plain_text: 'Postal history' }] },
          },
        ],
        has_more: false,
      });
    return new Response(null, { status: 404 });
  });
  await expect(k.sourceBrowse({ brand, accountId, parentId: synthetic })).rejects.toBeDefined();
  expect(send).not.toHaveBeenCalled();
  const { entries } = await k.sourceBrowse({ brand, accountId });
  expect(entries).toEqual([{ externalId: page.id, kind: 'page', name: page.title }]);
  const {
    value: { id },
  } = await k.connect({
    agentId,
    brand,
    accountId,
    selection: [{ externalId: page.id, name: page.title }],
  });
  expect((await settled(t, id)).status).toBe('indexed');
  expect((await k.chunk({ itemId: id, chunk: Number(chunks(t, id)[0]) })).text).toContain(
    'Postal history',
  );
  send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await k.syncNow({ id });
  const failed = await settled(t, id);
  expect(failed).toMatchObject({
    status: 'failed',
    error: { key: 'integrations.account_expired' },
  });
  expect(state.accounts.account(brand, accountId).status).toBe('connected');
  expect(callInternal).not.toHaveBeenCalled();
  t.db.exec("update integration_accounts set api_scopes='read_content_extra'");
  await expect(k.sourceBrowse({ brand, accountId })).rejects.toBeDefined();
  expect(send).toHaveBeenCalledTimes(3);
});

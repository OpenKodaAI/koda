import { expect, it, vi } from 'vitest';
import { knowledgeDesktop, local } from './m5-knowledge-fixture';
import * as engines from './engine';
import type { InboxService } from '../../inbox';
import { KodaError } from '../../kernel';
import { accountNotices } from './m5-account-notices';

it('L16 AC 37 and L25 AC 17: one token warning, an independent account error and no unreachable notice', async () => {
  const search = vi.spyOn(engines, 'buildSearch');
  const { state, notify, tokenForm, t } = await knowledgeDesktop();
  const inbox: InboxService | undefined = search.mock.results[0]?.value?.inbox;
  search.mockRestore();
  if (!inbox) throw new Error('missing inbox');
  const { accounts, k, native } = state;
  notify.mockImplementation(accountNotices(k, () => inbox));
  const id = 'github';
  const who = {
    externalId: '77',
    name: 'Ada',
    handle: 'private',
    expiresAt: k.clock.now() + 6 * 86400000,
  };
  const identity = vi.spyOn(native, 'identity').mockResolvedValue(who);
  const { requestId, synthetic } = await tokenForm(id);
  const {
    value: { flowId },
  } = await accounts.startConnect(
    { id, method: 'token', mode: { kind: 'add' }, input: { secretFormId: requestId } },
    local,
  );
  for await (const frame of await accounts.connectFlow({ flowId }, local)) {
    if (frame.type === 'items' && frame.items.some((e) => e.state === 'completed')) break;
  }
  const accountId = String(
    t.db.prepare('select id from integration_accounts where integration_id=?').pluck().get(id),
  );
  const check = () => accounts.checkAccount({ id, accountId }, local);
  const items = () => inbox.list({ filter: 'all', showRead: false }).items;
  await check();
  expect(items()).toMatchObject([
    {
      count: 1,
      kind: 'notice',
      title: { key: 'inbox.token_expiring' },
      href: '/integrations?integration=github&account=' + accountId,
    },
  ]);
  identity.mockRejectedValueOnce(
    new KodaError('integrations.account_expired', {
      params: { reason: 'sso_required' },
      detail: synthetic,
    }),
  );
  await check();
  identity.mockRejectedValue(new KodaError('net.unreachable'));
  await check();
  await check();
  await check();
  expect(accounts.account(id, accountId).statusReason?.key).toBe('integrations.unreachable');
  expect(items()).toHaveLength(2);
  expect(items().filter((i) => i.kind === 'failed')).toMatchObject([
    { count: 1, title: { key: 'inbox.account_error' } },
  ]);
  identity.mockRejectedValueOnce(new KodaError('integrations.account_expired'));
  await check();
  expect(items().filter((i) => i.kind === 'failed')).toMatchObject([
    { count: 2, title: { key: 'inbox.account_expired' } },
  ]);
  expect(JSON.stringify(items())).not.toContain(synthetic);
});

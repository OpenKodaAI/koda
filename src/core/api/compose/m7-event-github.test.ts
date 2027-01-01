import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { MINUTE } from './m7-events-fixture';
import { gitHubDesktop, issue, pull } from './m7-github-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L18 AC 15: a new issue of GitHub starts one run, and an unchanged list starts none', async () => {
  const x = await gitHubDesktop(desktop);
  const jobs = () =>
    x.t.db
      .prepare("select target_id, state from sync_jobs where kind = 'integration-events'")
      .all();
  const { state } = x.gitHub;
  expect(jobs()).toEqual([]);
  const id = await x.watch(x.agent.id, x.trigger('issues.opened'));
  await x.unchanged();
  expect(x.received()).toEqual([]);
  expect(jobs()).toMatchObject([{ target_id: x.accountId }]);

  const at = new Date(x.t.clock.now()).toISOString();
  state.issues = [issue(2, { created_at: at, updated_at: at }), issue(1)];
  await x.t.load([done]);
  await x.ended(id);
  await x.unchanged();
  await x.unchanged();
  expect(x.received()).toMatchObject([{ source: 'github', name: 'issues.opened' }]);
  expect(x.runs(id)).toHaveLength(1);

  await x.t.client.automations.setEnabled({ id: id as never, enabled: false });
  await x.pass(MINUTE);
  expect(jobs()).toEqual([]);
});

it('L20 AC 37: a merged pull request arrives by webhook, is told once, and the next poll is silent', async () => {
  const x = await gitHubDesktop(desktop);
  const id = await x.watch(x.agent.id, x.trigger('pull_request.merged'));
  await x.unchanged();
  // The token may not make webhooks. Nothing of the attempt stays, and polling goes on.
  x.gitHub.state.hookStatus = 403;
  await expect(x.webhook()).rejects.toMatchObject({ code: 'forge.hook_permission' });
  expect(await x.t.client.eventSubscriptions.list({})).toEqual([]);
  x.gitHub.state.hookStatus = 201;
  const { deliver } = await x.webhook();

  const at = new Date(x.t.clock.now()).toISOString();
  const merged = pull({ state: 'closed', merged: true, merged_at: at, updated_at: at });
  x.gitHub.state.pulls = [merged];
  await x.t.load([done]);
  expect(
    await deliver('pull_request', { action: 'closed', number: 3, pull_request: merged }, 'd1'),
  ).toBe(202);
  await x.ended(id);
  const domain = () =>
    x.t.db.prepare("select count(*) from events where name = 'pr.merged'").pluck().get();
  expect(domain()).toBe(1);
  // Now verified, the repository is read every 30 minutes only.
  await x.unchanged(300_000, 500);
  expect(domain()).toBe(1);
  expect(x.received()).toMatchObject([{ name: 'pull_request.merged', via: 'webhook' }]);
  expect(x.runs(id)).toHaveLength(1);
});

it('L18 AC 80: a wipe removes the webhooks at the vendor before it gives up the accounts', async () => {
  const x = await gitHubDesktop(desktop);
  await x.watch(x.agent.id, x.trigger('issues.opened'));
  const { id } = await x.webhook();
  // A host that receives for this desktop comes with M10. Its row and its webhook exist already.
  x.gitHub.state.hooks.push({
    id: 2,
    config: { url: 'https://host.example/events/h', secret: '' },
  });
  const copy = x.t.db.prepare(
    `insert into event_subscriptions (id, source, account_id, resource, receiver, token, scheme,
       registration, vendor_hook_id, reachability, created_at)
     select ?, source, account_id, resource, ?, ?, scheme, ?, ?, 'host', created_at
       from event_subscriptions where id = ?`,
  );
  const row = (last: string, registration: string, hookId: string | null) =>
    copy.run(
      `evs_01KDVDNA0047C4FEZDQK8YZGK${last}`,
      `host:hst_01KDVDNA0047C4FEZDQK8YZGK${last}`,
      last.repeat(43),
      registration,
      hookId,
      id,
    );
  x.t.dialogs.confirmed = true;
  row('A', 'koda', '2');
  row('B', 'manual', null);
  const { value } = await x.t.client.storage.wipe({ confirm: 'delete-all' });
  expect(x.gitHub.state.hooks).toEqual([]);
  const { results } = value;
  const hooks = results.filter(({ step }) => step === 'revoke');
  expect(hooks.map(({ ok }) => ok).sort()).toEqual([false, true, true]);
  expect(hooks.find(({ ok }) => !ok)).toMatchObject({
    integrationId: 'github',
    errorKey: 'storage.wipe.hook_left',
  });
  // GitHub answers 401 without the token, so the account was still there when they went.
  expect(results.some(({ step }) => step === 'integrations')).toBe(true);
});

it('L18 AC 80: a vendor that does not answer is written down and does not stop the wipe', async () => {
  const x = await gitHubDesktop(desktop);
  await x.watch(x.agent.id, x.trigger('issues.opened'));
  await x.webhook();
  x.gitHub.state.hang = true;
  x.t.dialogs.confirmed = true;
  let results: { step: string; ok: boolean; errorKey?: string | undefined }[] | undefined;
  const wiped = x.t.client.storage.wipe({ confirm: 'delete-all' }).then(({ value }) => {
    results = value.results;
  });
  await x.until(() => results);
  await wiped;
  expect(results?.find(({ step }) => step === 'revoke')).toMatchObject({
    ok: false,
    errorKey: 'storage.wipe.hook_left',
  });
  expect(results?.some(({ step }) => step === 'integrations')).toBe(true);
});

it('L18 §5.16: a webhook that Koda made is removed later when the vendor did not confirm it', async () => {
  const x = await gitHubDesktop(desktop);
  const { state } = x.gitHub;
  await x.watch(x.agent.id, x.trigger('pull_request.merged'));
  await x.unchanged();
  const { id } = await x.webhook();
  expect(state.hooks).toHaveLength(1);
  // The vendor has a bad minute while the person removes the subscription.
  state.hookStatus = 503;
  await x.t.client.eventSubscriptions.remove({ id });
  expect(await x.t.client.eventSubscriptions.list({})).toEqual([]);
  await x.pass(5 * MINUTE);
  expect(state.hooks).toHaveLength(1);
  state.hookStatus = 201;
  await x.until(() => state.hooks.length === 0, MINUTE, 500);
  // Gone for good: nothing about it is asked again.
  const asked = x.requests.length;
  await x.pass(5 * MINUTE);
  expect(x.requests.slice(asked).filter((line) => line.includes('/hooks'))).toEqual([]);
});

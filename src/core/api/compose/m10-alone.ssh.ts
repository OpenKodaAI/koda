import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { hasHostBundle } from '../../../../test/fixtures/host-bundle';
import { placesOf } from '../../../../test/fixtures/m10-canary-scan';
import { everyFiveFrom, HOME, NODE, PATIENCE, realHost } from './m10-real-host-fixture';

/** What a real host does while its desktop is off, and with its boot service (L24b §5.33). */

describe.runIf(hasHostBundle)('a real host on its own', { timeout: 600_000 }, () => {
  const host = realHost(() => startFakeProviderServer([...defaultRoutes]));
  const { lines, cores, serveModel, rowsOfVault, open } = host;

  it('L24b AC 57: three schedules of a real host fire with the desktop off, and each run is here once afterwards', async () => {
    const h = await open([2, 3, 4].map(everyFiveFrom));
    const { container } = host;
    container.link.cut({ refuse: true });
    await lines(`rm -f ${HOME}/asked`);
    await expect
      .poll(() => lines(`cat ${HOME}/asked 2> /dev/null`).then(({ length }) => length), {
        ...{ timeout: 420_000, interval: 500 },
      })
      .toBeGreaterThanOrEqual(3);
    const keys = new Set(await lines(`cat ${HOME}/asked`));
    expect(keys).toEqual(new Set([createHash('sha256').update(h.key).digest('hex')]));
    expect((await placesOf(container, NODE, [h.key])).found).toEqual([]);
    expect(await lines(`stat -c %a ${HOME}/.koda/n/*/vault.key`)).toEqual(['600']);

    await h.t.restart(false, { offlineMs: h.away() });
    container.link.restore();
    await h.t.client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    const runs = h.t.db.prepare(
      `select a.automation_id as id, a.occurrence_key as key, a.origin, r.status, u.input_tokens as tokens
         from automation_runs a join runs r on r.id = a.run_id
         left join usage_events u on u.run_id = r.id
`,
    );
    const rows = () => runs.all() as Record<string, string | number>[];
    await h
      .until(() => rows().filter(({ status }) => status === 'completed').length)
      .toBeGreaterThan(2);
    const done = rows().filter(({ status }) => status === 'completed');
    expect(new Set(done.map(({ key }) => key)).size).toBe(done.length);
    expect(new Set(done.map(({ id }) => id))).toEqual(new Set(h.automationIds));
    expect(done).toEqual(
      done.map(({ id, key }) => ({ id, key, origin: 'host', status: 'completed', tokens: 5 })),
    );
  });

  it('S17: a schedule and a signed delivery run with the desktop off, and are here once with what they cost', async () => {
    const h = await open([everyFiveFrom(3)]);
    const { container } = host;
    const { automations, hosts } = h.t.client;
    await hosts.setAutonomy({ id: h.id, enabled: true, webhookBase: 'https://studio.example.com' });
    const { value: hook } = await automations.create({
      ...{ name: 'Hook', agentId: h.agentId, prompt: 'Read {{event}}' },
      ...{ trigger: { kind: 'webhook' }, destination: { kind: 'none', label: '' } },
    });
    h.t.dialogs.confirmed = true;
    const { secret } = (await automations.revealWebhookSecret({ id: hook.id })).value;
    await automations.installOnHost({ id: hook.id, hostId: h.id });
    const address = () =>
      h.t.db.prepare("select count(*) from host_installs where state = 'installed'").pluck().get();
    await h.until(address).toBe(2);
    let url = '';
    await expect
      .poll(async () => {
        h.t.clock.advance(50);
        return (url = (await automations.get({ id: hook.id })).webhook?.url ?? '');
      }, PATIENCE)
      .toMatch(/^https:\/\/studio\.example\.com\//);
    container.link.cut({ refuse: true });

    // The sender reaches the port of the host as the person's own tunnel would.
    const deliver = `
      const {createHmac}=require('node:crypto');const [url,secret]=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
      const text='{"delivery":"d1"}',at=String(Math.floor(Date.now()/1000));
      fetch('http://127.0.0.1:47823'+new URL(url).pathname,{method:'POST',body:text,headers:{
        'content-type':'application/json','koda-delivery':'d1',
        'koda-signature':'t='+at+',v1='+createHmac('sha256',secret).update(at+'.'+text).digest('hex')}})
        .then((answer)=>console.log(answer.status));`;
    const input = JSON.stringify([url, secret]);
    const post = () => container.run([NODE, '-e', deliver], { user: 'dev', input });
    expect((await post()).trim()).toBe('202');
    await expect
      .poll(() => lines(`cat ${HOME}/asked 2> /dev/null`).then(({ length }) => length), {
        ...{ timeout: 420_000, interval: 500 },
      })
      .toBeGreaterThanOrEqual(2);
    await h.t.restart(false, { offlineMs: h.away() });
    container.link.restore();
    await h.t.client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    const paid = h.t.db.prepare(
      `select a.automation_id as id, a.origin, count(u.id) as rows, count(distinct r.id) as runs
         from automation_runs a join runs r on r.id = a.run_id
         join usage_events u on u.run_id = r.id
        where r.status = 'completed' group by 1, 2`,
    );
    const rows = () => paid.all() as { id: string; origin: string; rows: number; runs: number }[];
    await h
      .until(() =>
        rows()
          .map(({ id }) => id)
          .sort(),
      )
      .toEqual([...h.automationIds, hook.id].sort());
    for (const row of rows()) expect(row).toMatchObject({ origin: 'host', rows: row.runs });
    expect(rows().find(({ id }) => id === hook.id)).toMatchObject({ runs: 1 });
  });

  it('L24b AC 60: its Core runs after a restart before any desktop came, and turning it off takes everything away', async () => {
    const h = await open(['0 0 1 1 *']);
    const { client } = h.t;
    const unit = () =>
      lines(
        `ls ${HOME}/.config/systemd/user/*.service ${HOME}/.config/systemd/user/*/*.service 2> /dev/null`,
      );
    expect(await unit()).toHaveLength(2);
    expect((await client.hosts.autonomyStatus({ id: h.id })).boot).toMatchObject({
      startsAt: 'boot',
    });
    expect(await cores()).toHaveLength(1);
    expect(await rowsOfVault()).toBe(1);

    // Nobody moves the clock of the desktop, so it does not connect.
    await host.reboot();
    await expect.poll(() => cores().then(({ length }) => length), PATIENCE).toBe(1);
    const [now] = await cores();
    const socket = `${HOME}/.koda/n/*/run/core.sock`;
    await expect.poll(async () => (await lines(`ls ${socket}`)).length, PATIENCE).toBe(1);
    expect(await cores()).toEqual([now]);

    await serveModel();
    await h.until(h.link).not.toBe('linked');
    await client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    // The link took the Core that was there.
    expect(await cores()).toEqual([now]);
    await client.hosts.setAutonomy({ id: h.id, enabled: false });
    await h.until(h.boot).toBe('none');
    await h.until(h.index).toEqual([]);
    expect(await unit()).toEqual([]);
    expect(
      await lines(`ls ${HOME}/.koda/n/*/vault.key ${HOME}/.koda/n/*/boot 2> /dev/null`),
    ).toEqual([]);
    expect(await rowsOfVault()).toBe(0);
  });
});

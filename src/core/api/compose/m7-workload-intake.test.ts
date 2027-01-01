import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sample } from '../../../../test/fixtures/timing';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { MINUTE } from './m7-events-fixture';

/**
 * Run with KODA_WORK_BENCH=local. The budgets of L18 §8 for what comes in: a schedule that fires,
 * a webhook of 256 KiB and a request that is refused.
 */

const local = process.env['KODA_WORK_BENCH'] === 'local';
const LARGE = 256 * 1024;
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const say = (name: string, facts: object) => {
  console.warn(`[work] ${name}`, JSON.stringify(facts));
};
const filled = (text: string) => ' '.repeat(LARGE - Buffer.byteLength(text)) + text;

describe.runIf(local)('the budgets of what comes in (L18 §8)', () => {
  it('a schedule and a webhook', { timeout: 60_000 }, async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    await t.load(Array.from({ length: 80 }, () => done));
    const create = async (trigger: object) => {
      const { value } = await t.client.automations.create({
        name: 'Digest',
        agentId: agent.id,
        prompt: 'Write the digest',
        destination: { kind: 'none', label: '' },
        ...trigger,
      } as never);
      return value.id;
    };
    const rows = (id: string, status = '%') =>
      t.db
        .prepare('select count(*) from automation_runs where automation_id = ? and status like ?')
        .pluck()
        .get(id, status) as number;

    const minutely = await create({
      trigger: { kind: 'schedule', cron: '*/5 * * * *', tz: 'UTC' },
    });
    let fired = 0;
    const fire = await sample(
      20,
      () => t.clock.advance(5 * MINUTE),
      // A run that is left alone while the clock moves times out, and five of them pause it.
      async () => {
        fired += 1;
        await expect.poll(() => (t.clock.advance(0), rows(minutely, 'success')), POLL).toBe(fired);
      },
    );
    say('a schedule from its time to its stored run', fire);
    await t.client.automations.setEnabled({ id: minutely, enabled: false });

    const id = await create({ trigger: { kind: 'webhook' } });
    t.dialogs.confirmed = true;
    const { value: key } = await t.client.automations.revealWebhookSecret({ id });
    const address = async () => (await t.client.automations.get({ id })).webhook?.url ?? '';
    await expect.poll(address, POLL).toMatch(/^http:/);
    const url = await address();
    const send = async (to: string, body: string, delivery: string) => {
      const at = String(Math.floor(t.clock.now() / 1000));
      const v1 = createHmac('sha256', key.secret).update(`${at}.${body}`).digest('hex');
      // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
      const answer = await fetch(to, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'koda-signature': `t=${at},v1=${v1}`,
          'koda-delivery': delivery,
        },
        body,
      });
      await answer.arrayBuffer();
      return answer.status;
    };
    let n = 0;
    const statuses = new Set<number>();
    const accepted = await sample(40, async () => {
      n += 1;
      statuses.add(await send(url, filled(`{"n":${String(n)}}`), `d${String(n)}`));
    });
    say('a webhook of 256 KiB', accepted);
    expect([...statuses]).toEqual([202]);
    expect(rows(id)).toBe(41);

    statuses.clear();
    const unknown = url.slice(0, url.lastIndexOf('/') + 1) + 'x'.repeat(43);
    const missing = await sample(40, async () => void statuses.add(await send(unknown, '{}', 'x')));
    say('an unknown address', missing);
    expect([...statuses]).toEqual([404]);
    // A delivery that starts no run is answered 200, and it counts towards the limit too.
    while ((await send(url, '{}', `e${String((n += 1))}`)) !== 429);
    statuses.clear();
    const refused = await sample(40, async () => void statuses.add(await send(url, '{}', 'y')));
    say('one request too many', refused);
    expect([...statuses]).toEqual([429]);

    // The clock also runs every other job that is due in those minutes.
    expect(fire.median).toBeLessThanOrEqual(10);
    expect(accepted.p95).toBeLessThanOrEqual(50);
    // The numbers hold the client and the loopback too.
    expect(missing.median).toBeLessThanOrEqual(2);
    expect(refused.median).toBeLessThanOrEqual(2);
  });
});

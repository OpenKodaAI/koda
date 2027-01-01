import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { hooked } from './m7-host-webhook-fixture';

/** A webhook automation on a host (L18 §5.13.3): one sender, two addresses, one run. */

const MINUTE = 60_000;
const provider = () => startFakeProviderServer([...defaultRoutes]);

it('L18 AC 67: a delivery that the host took is a repeat here, and a new one runs once', async () => {
  const d = await hooked(provider);
  const { id, host, send, post } = d;
  expect(await send('d0')).toMatchObject({ status: 202 });
  await d.together(MINUTE, MINUTE);
  await d.install(id);
  await host.link();
  // While the host has it, this address knows nothing of it.
  expect((await send('d1')).status).toBe(404);
  expect((await post('d1')).status).toBe(202);
  // What was accepted here before is known there.
  expect((await post('d0')).status).toBe(200);
  await d.together(MINUTE, MINUTE);
  await d.uninstall(id);
  await host.link();
  expect(await send('d1')).toEqual({ status: 200, body: { duplicate: true } });
  expect(d.firedHere(id)).toHaveLength(1);
  expect(await send('d2')).toMatchObject({ status: 202 });
  expect(await send('d2')).toMatchObject({ status: 200 });
  await d.together(MINUTE, MINUTE);
  expect(d.firedHere(id)).toHaveLength(2);
  expect(host.core.fired(id)).toHaveLength(1);
});

it.each([
  ['on time', 0],
  ['ahead by 4 minutes', 4 * MINUTE],
  ['behind by 4 minutes', -4 * MINUTE],
])(
  'L18 AC 39: a webhook automation runs each delivery once over three cycles, host %s',
  async (_name, skew) => {
    const d = await hooked(provider, skew);
    const { id, host, send, post } = d;
    let made = 0;
    const accepted: string[] = [];
    /** The sender tries both addresses, twice. */
    async function live() {
      const delivery = `d${String((made += 1))}`;
      for (const answer of [
        await send(delivery),
        await post(delivery),
        await send(delivery),
        await post(delivery),
      ])
        if (answer.status === 202) accepted.push(delivery);
      await d.together(2 * MINUTE, MINUTE);
    }
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await live();
      await d.install(id);
      await live();
      await host.link();
      await live();
      host.cut();
      await live();
      await d.uninstall(id);
      await live();
      await host.link();
      await live();
    }
    const all = Array.from({ length: made }, (_, i) => `d${String(i + 1)}`);
    // Nobody takes a delivery while the hand-over is under way, and the sender is told so.
    const nobody = all.filter((delivery) => !accepted.includes(delivery));
    expect(new Set(accepted).size).toBe(accepted.length);
    expect(accepted.length).toBeGreaterThan(9);
    expect(d.firedHere(id).length + host.core.fired(id).length).toBe(accepted.length);
    for (const delivery of nobody) expect((await send(delivery)).status).toBe(202);
  },
  60_000,
);

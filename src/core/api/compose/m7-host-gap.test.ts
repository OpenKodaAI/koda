import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { teamDesktop } from './m7-channels-fixture';
import { watchedDesktop } from './m7-host-events-fixture';
import { hostDesktop } from './m7-host-fixture';

/** What happens between two computers that each think the other one fires (L18 §5.13.3). */

const MINUTE = 60_000;
const start = () => startFakeProviderServer([...defaultRoutes]);
const items = (keys: readonly string[]) =>
  keys.map((key) => Number(/issue:i(\d+):/.exec(key)?.[1])).sort((a, b) => a - b);

it.each([
  ['a host that never had it', false],
  ['a host that had stopped looking', true],
])(
  'L18 AC 39: an issue that nobody fired starts the automation when it is back from %s',
  { timeout: 60_000 },
  async (_name, confirmed) => {
    const d = await watchedDesktop(start);
    const { host, api } = d;
    const ada = await d.agent('Ada');
    const id = await d.on('issue.created', ada);
    // Another automation keeps the intake of this computer awake.
    const other = await d.on('issue.created', ada, { name: 'Other' });
    await d.together(5 * MINUTE);
    if (confirmed) {
      await d.install(id);
      await host.link();
      host.cut();
    } else {
      host.cut();
      await d.install(id);
    }
    api.add(1);
    // The clock of the host stands still: that machine is off.
    await expect
      .poll(async () => {
        await d.pass(MINUTE, MINUTE);
        return items(d.firedHere(other));
      })
      .toEqual([1]);
    expect(d.firedHere(id)).toEqual([]);
    await d.uninstall(id);
    await host.link();
    await d.together(10 * MINUTE, MINUTE);
    expect(items(d.firedHere(id))).toEqual([1]);
    expect(host.core.fired(id)).toEqual([]);
  },
);

it('L18 §5.9: under the kill switch a person starts nothing on a host either', async () => {
  const d = await hostDesktop(teamDesktop(start));
  const { client } = d.t;
  const id = await d.schedule(await d.agent('Ada'));
  await d.install(id);
  await d.host.link();
  await client.guardrails.engageKillSwitch({});
  for (const run of [client.automations.runNow, client.automations.test])
    await expect(run({ id: id as never })).rejects.toMatchObject({ code: 'guardrail.killed' });
  await d.host.core.pass(MINUTE);
  expect(d.host.core.fired(id)).toEqual([]);
});

import { connect } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { WebSocket } from 'ws';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  fire,
  firedBy,
  give,
  HOUR,
  install,
  installRow,
  optIn,
  pass,
  runsHere,
  type Pair,
} from './m10-autonomy-fixture';
import { quiet, startedBy } from './m10-alone-fixture';
import { webhookPair } from './m10-installs-events-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import type { CoreOverrides } from './types';

/** A host whose desktop has another version (L24b §5.22). */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const OLD = '9.9.8-test';
const start = () => startFakeProviderServer([...defaultRoutes]);
const pair = mirrorPair(start);
type Speaks = NonNullable<CoreOverrides['speaks']>;

/** The host speaks as `says` tells from the next link on, and the Core after it as this desktop. */
function speaking() {
  const says: Speaks = {};
  let made = 0;
  const host = () => ({ overrides: { speaks: (made += 1) === 1 ? says : {} } });
  return { says, host };
}
const isQuiesced = (h: Pair) =>
  h.host.prepare("select value from autonomy_state where key = 'quiesced'").pluck().get() === '1';
/** The desktop asks from time to time whether the work there is over. */
const later = <T>(h: Pair, ask: () => T) =>
  expect.poll(
    () => {
      h.t.clock.advance(1_000);
      h.p.host.clock.advance(1_000);
      return ask();
    },
    { timeout: 30_000 },
  );
const found = async (h: Pair, state: string) => {
  h.p.server.link.restore();
  await h.t.client.hosts.connect({ id: h.p.id });
  await h.until(() => h.p.core().state).toBe(state);
};

describe.skipIf(process.platform === 'win32')('a host with another version', TIME, () => {
  it('L24b AC 76: another contract fires nothing new, answers 503, and is told everything before it fires again', async () => {
    const { says, host } = speaking();
    const { h, id: hook, url, there, listen, send } = await webhookPair(start, { host });
    const gone = await give(h, { name: 'Leaves' });
    const { id } = await give(h, { name: 'Stays', cron: '55 * * * *' });
    await install(h, hook);
    await h.until(url).toMatch(/^https:\/\/host\.example\.com\//);
    const its = await url();
    await h.load([said('Slowly', { delayMs: 9 * MINUTE })]);
    await h.away();
    await pass(h, 58 * MINUTE);
    await h.until(() => firedBy(h, id)).toMatchObject([{ run: 'running' }]);
    await h.t.client.automations.uninstallFromHost({ id: gone.id as never });
    Object.assign(says, { coreVersion: OLD, contractVersion: '9.0.0' });
    // The sender signs with the time of now. No connection is open that such a jump would end.
    const together = () => h.t.clock.sleep(h.p.host.clock.now() - h.t.clock.now());
    together();
    await found(h, 'incompatible');
    expect(isQuiesced(h)).toBe(true);
    expect(await h.t.client.hosts.autonomyStatus({ id: h.p.id })).toMatchObject({ quiesced: true });
    await quiet(h, gone.id, 4 * MINUTE);
    expect(firedBy(h, id)).toHaveLength(1);
    expect(await send(there, its, 'd1')).toMatchObject({ status: 503 });
    expect(firedBy(h, hook)).toEqual([]);

    // Its run ends, and the desktop brings its own version. The old one is asked nothing more.
    const before = h.p.host;
    await pass(h, 6 * MINUTE);
    await h.until(() => firedBy(h, id)).toMatchObject([{ run: 'completed' }]);
    // A whole Core is brought there, which takes its time.
    await later(h, () => h.p.versions()).toHaveLength(2);
    await later(h, () => h.p.link().state).toBe('linked');
    await h.p.cores().current(h.p.id)!.ready;
    expect(h.p.host).not.toBe(before);
    const calls = h.linkCalls();
    const at = (name: string) => calls.indexOf(`hostlink.${name}`);
    expect(at('hello')).toBeLessThan(at('autonomy.set'));
    expect(at('autonomy.set')).toBeGreaterThan(0);
    expect(at('automations.reconcile')).toBeGreaterThan(at('autonomy.set'));
    await h.until(() => installRow(h, gone.id)).toBeUndefined();
    expect(isQuiesced(h)).toBe(false);
    expect(await h.t.client.hosts.autonomyStatus({ id: h.p.id })).toMatchObject({
      quiesced: false,
    });
    await listen();
    // It goes on with the next hour, and what was taken off does not.
    await h.load(Array.from({ length: 4 }, () => said('Again')));
    await h.away();
    await fire(h, id, 2);
    expect(startedBy(h, gone.id)).toEqual([]);
    together();
    expect(await send(there, its, 'd1')).toMatchObject({ status: 202 });
  });

  it('L24b AC 76: a desktop with an older schema stops it the same way until it is updated', async () => {
    const { says, host } = speaking();
    const h = await pair({ host });
    await optIn(h);
    const { id } = await give(h);
    await h.away();
    Object.assign(says, { schemaVersion: '20991231000000_later' });
    await found(h, 'newer_on_host');
    expect(isQuiesced(h)).toBe(true);
    await h.away();
    await quiet(h, id, 3 * HOUR);
    expect(h.p.starts()).toHaveLength(1);
    // This computer has the new version now, and the host is the same Core as before.
    delete says.schemaVersion;
    await h.back();
    await h.until(() => isQuiesced(h)).toBe(false);
    await h.load([said('Again')]);
    await h.away();
    await fire(h, id, 1);
    expect(runsHere(h, id)).toEqual([]);
  });

  it('L24b AC 76: who does not prove the key of the host quiesces nothing', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.away();
    const liar = new WebSocket('ws://koda.invalid/', {
      createConnection: () => connect(h.p.socket),
    });
    onTestFinished(() => liar.terminate());
    await new Promise((resolve) => liar.once('open', resolve));
    const answered = new Promise((resolve) => liar.once('message', resolve));
    const meta = { contractMajor: 999, schemaVersion: '20990101000000_later' };
    liar.send(JSON.stringify({ v: 1, role: 'client', nonceC: 'A'.repeat(43), meta }));
    await answered;
    const closed = new Promise((resolve) => liar.once('close', resolve));
    liar.send(JSON.stringify({ v: 1, proofD: 'A'.repeat(43) }));
    await closed;
    expect(isQuiesced(h)).toBe(false);
    await h.load([said('As ever')]);
    await fire(h, id, 1);
  });
});

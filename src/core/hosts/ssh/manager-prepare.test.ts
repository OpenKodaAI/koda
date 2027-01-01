import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { hostRig, type HostRig } from '../registry/testing';

const DAY = 24 * 3_600_000;

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** The time between the login and the link that everybody may use (L24b §4.1, §5.23). */
describe('a link whose first work still runs', () => {
  let t: MigratedTestDb;
  let rig: HostRig;
  let fake: FakeSsh;
  beforeEach(async () => {
    t = migratedTestDb();
    rig = hostRig(t);
    fake = await startFakeSsh({ users: rig.users });
  });
  afterEach(async () => {
    rig.links.stop();
    await fake.close();
    t.close();
  });

  const add = (name: string, more = {}) => {
    const id = rig.add(name, { address: fake.host, port: fake.port, ...more });
    rig.trust(id, fake);
    return id;
  };
  const state = (id: string) => rig.links.status(id).state;
  /** The first work of the first link waits for the test. */
  function held() {
    const at = deferred<void>();
    const go = deferred<void>();
    let calls = 0;
    rig.state.prepare = async () => {
      if ((calls += 1) > 1) return;
      at.resolve();
      await go.promise;
    };
    return { reached: at.promise, go: go.resolve };
  }
  /** Every timer has fired, and what it began had time to reach the server. */
  async function later(): Promise<void> {
    t.clock.advance(DAY);
    const other = add('other');
    await rig.links.need(other);
    rig.links.disconnect(other);
  }

  it('R5347: a disconnect stays one, also for a host that is kept connected', async () => {
    const id = add('box', { keep_connected: true });
    const work = held();
    const first = rig.links.need(id);
    const ended = expect(first).rejects.toMatchObject({ code: 'host.offline' });
    await work.reached;
    rig.links.disconnect(id);
    expect(state(id)).toBe('idle');
    work.go();
    await ended;
    await later();
    expect([state(id), rig.links.current(id), fake.link.total()]).toEqual(['idle', undefined, 2]);
  });

  it('R5347: an edit and a new need leave one link, and its end leaves none', async () => {
    const id = add('box');
    const hold = rig.links.hold(id);
    const work = held();
    const first = rig.links.need(id);
    const ended = expect(first).rejects.toMatchObject({ code: 'host.offline' });
    await work.reached;
    rig.links.edited(id);
    const second = rig.links.need(id);
    work.go();
    const link = await second;
    await ended;
    await later();
    expect(state(id)).toBe('online');
    expect(rig.links.current(id)).toBe(link);
    hold.release();
    rig.links.disconnect(id);
    await expect.poll(() => fake.link.open()).toBe(0);
    expect(fake.link.total()).toBe(3);
  });

  it('R5347: work that fails by itself is tried again', async () => {
    const id = add('box', { keep_connected: true });
    let calls = 0;
    rig.state.prepare = () => ((calls += 1) > 1 ? Promise.resolve() : Promise.reject(new Error()));
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.unreachable' });
    expect(state(id)).toBe('backoff');
    t.clock.advance(DAY);
    await expect.poll(() => state(id)).toBe('online');
  });
});

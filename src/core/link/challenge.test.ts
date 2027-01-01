import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../kernel';
import { challengeDesktop, challengeHost } from './challenge';
import { relay, sideOf, wirePair, type WirePair } from './testing';

const open: WirePair[] = [];
afterEach(() => {
  for (const pair of open.splice(0)) pair.close();
});
async function pair(clock = new FakeClock(1_000)) {
  const made = await wirePair({ desktop: clock, host: clock });
  open.push(made);
  return { ...made, clock };
}

describe('the challenge of a link', () => {
  it('L24b §5.14: each side learns what the other one says about itself', async () => {
    const { desktop, host, clock } = await pair();
    const mine = { contractMajor: 11, schemaVersion: '20270101000100_newer' };
    const [far, near] = await Promise.all([
      challengeHost(desktop, sideOf(clock, { meta: mine })),
      challengeDesktop(host, sideOf(clock)),
    ]);
    expect(far).toEqual(sideOf(clock).meta);
    expect(near).toEqual({ ok: true, value: mine });
  });

  it('L24b AC 78: a listener without the key gets a random number and nothing else', async () => {
    const { desktop, host, said, clock } = await pair();
    const { key } = sideOf(clock);
    // It knows the protocol and answers with a proof of another key.
    void challengeDesktop(host, sideOf(clock, { key: Buffer.alloc(32, 7) }));
    await expect(challengeHost(desktop, sideOf(clock))).rejects.toMatchObject({
      code: 'host.link_auth_failed',
    });

    const frames = said('desktop').map((text) => JSON.parse(text) as object);
    expect(frames).toHaveLength(1);
    expect(Object.keys(frames[0]!).sort()).toEqual(['meta', 'nonceC', 'role', 'v']);
    for (const form of ['hex', 'base64', 'base64url'] as const)
      expect(said('desktop').join()).not.toContain(Buffer.from(key).toString(form));
  });

  it('L24b AC 78: the answers of an earlier challenge are worth nothing', async () => {
    const first = await pair();
    await Promise.all([
      challengeHost(first.desktop, sideOf(first.clock)),
      challengeDesktop(first.host, sideOf(first.clock)),
    ]);
    const [hello, proof] = first.said('desktop');
    const [answer] = first.said('host');

    // A listener that repeats what the real host said once.
    const second = await pair();
    void second.host.next().then(() => second.host.send(answer!));
    await expect(challengeHost(second.desktop, sideOf(second.clock))).rejects.toMatchObject({
      code: 'host.link_auth_failed',
    });

    // A client that repeats what the real desktop said once.
    const third = await pair();
    third.desktop.send(hello!);
    void third.desktop.next().then(() => third.desktop.send(proof!));
    expect(await challengeDesktop(third.host, sideOf(third.clock))).toEqual({
      ok: false,
      end: 'proof',
    });
    expect(await third.desktop.closed).toBe(4401);
  });

  it.each([
    ['desktop', '"contractMajor":11', '"contractMajor":12'],
    ['host', '20261231000400_host_side', '20261231000400_host_sid2'],
  ])('L24b AC 98: metadata of the %s that was changed on its way', async (who, from, to) => {
    const near = await pair();
    const far = await pair();
    const change = (text: string) => text.replace(from, to);
    relay(near.host, far.desktop, who === 'desktop' ? change : undefined);
    relay(far.desktop, near.host, who === 'host' ? change : undefined);
    const host = challengeDesktop(far.host, sideOf(far.clock));
    await expect(challengeHost(near.desktop, sideOf(near.clock))).rejects.toMatchObject({
      code: 'host.link_auth_failed',
    });
    far.desktop.cut();
    // The host never saw a proof, so it learned nothing that it may act on.
    expect(await host).toEqual({ ok: false, end: 'gone' });
  });

  it('L24b §5.14: a client that starts and stops is closed after 5 s', async () => {
    const { desktop, host, clock } = await pair();
    desktop.send(
      JSON.stringify({ v: 1, role: 'client', nonceC: 'A'.repeat(43), meta: sideOf(clock).meta }),
    );
    const result = challengeDesktop(host, sideOf(clock));
    await desktop.next();
    clock.advance(4_999);
    clock.advance(1);
    expect(await result).toEqual({ ok: false, end: 'late' });
    expect(await desktop.closed).toBe(4401);
  });

  it('L24b §5.14: a listener that says nothing is not taken for a false one', async () => {
    const { desktop, host, clock } = await pair();
    const asked = challengeHost(desktop, sideOf(clock));
    await host.next();
    clock.advance(5_000);
    await expect(asked).rejects.toMatchObject({ code: 'host.offline' });
  });

  it('L24b §5.14: a host that has no key does not count as one that is away', async () => {
    const { desktop, host, clock } = await pair();
    const asked = challengeHost(desktop, sideOf(clock));
    await host.next();
    host.close(4401);
    await expect(asked).rejects.toMatchObject({ code: 'host.link_auth_failed' });
    const later = await pair();
    const again = challengeHost(later.desktop, sideOf(later.clock));
    later.host.close(4503);
    await expect(again).rejects.toMatchObject({ code: 'host.offline' });
  });
});

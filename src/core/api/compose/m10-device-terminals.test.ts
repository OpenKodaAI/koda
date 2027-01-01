import { expect, it } from 'vitest';
import type { Approval } from '@koda/contracts/entities/approval';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { fakeShells } from '../../../../test/fixtures/m10-shells';
import { localCheckout } from './m6-checkout-fixture';
import { POLL, remoteOf } from './m10-remote-fixture';
import { answer, asked, pass, refusal, trusted, waiting } from './m10-trust-fixture';

/** Terminals of this computer from a phone (L24 §3.4, L20 §5.13.2), through its real channel. */

const size = { cols: 80, rows: 24 };
const HOUR = 3_600_000;

async function open() {
  const shells = fakeShells();
  const t = await desktopFixture(
    () => startFakeProviderServer([...defaultRoutes]),
    undefined,
    undefined,
    undefined,
    () => ({ outside: () => ({ pty: shells.bridge() }) }),
  )();
  const { worktreeId } = await localCheckout(t, 'sha1');
  const remote = await remoteOf(t);
  const phone = await trusted(t, remote);
  const { value: terminal } = await t.client.code.createTerminal({ ...size, worktreeId });
  const { id } = terminal;
  const type = (data: string) => phone.client.code.writeTerminal({ id, data });
  /** The phone writes, the person here says yes, and the write is done. */
  async function granted(line: string) {
    const write = type(line);
    const one = await asked(t, 'code.writeTerminal');
    await answer(t, one);
    await write;
    return one;
  }
  /** What the person sees when the grant is over: the next write is a question again. */
  async function asksAgain() {
    const write = refusal(type('no'));
    const one = await asked(t, 'code.writeTerminal');
    await answer(t, one, 'deny');
    expect(await write).toMatchObject({ code: 'remote.call_denied' });
  }
  const typists = async () => (await t.client.code.listTerminals({}))[0]?.remoteInput ?? [];
  return {
    t,
    remote,
    phone,
    id,
    worktreeId,
    type,
    granted,
    asksAgain,
    typed: shells.typed,
    typists,
  };
}
const desktopOnly = { code: 'remote.desktop_confirm_only' };
const running = async (x: Awaited<ReturnType<typeof open>>) =>
  (await x.t.client.code.listTerminals({})).find(({ id }) => id === x.id)?.state;

it('L24 AC 14, AC 36, L09 AC 19: only the desktop lets a phone type, whatever its finger says', async () => {
  const x = await open();
  const { t, phone } = x;
  const { value: before } = await (async () => {
    await pass(t, phone.client, 16 * 60_000);
    return phone.unlock();
  })();
  const write = x.type('phone');
  const one = await asked(t, 'code.writeTerminal');
  expect(one).toMatchObject({ answerableBy: 'local-desktop', kind: 'remote_call' });
  // The fresh finger opened the lock, and it answers this question no more than an old one.
  expect(Date.parse(before.verifiedUntil)).toBeGreaterThan(t.clock.now());
  expect(await phone.challengeOf(one.id)).toBeUndefined();
  await expect(phone.answer(one.id)).rejects.toMatchObject(desktopOnly);
  const other = await x.remote.device(['read', 'chat', 'approve', 'manage']);
  await expect(
    other.client.approvals.answer({ approvalId: one.id, answer: 'allow-once' }),
  ).rejects.toMatchObject(desktopOnly);
  expect((await waiting(t)).map(({ id }) => id)).toEqual([one.id]);
  expect(x.typed()).toBe('');
  await answer(t, one);
  await write;
  expect(x.typed()).toBe('phone');
});

it('L24 AC 14: an assertion that is right for another call does not open a terminal', async () => {
  const { t, phone, type } = await open();
  const { value } = await t.client.workflow.addLabel({ name: 'one', hue: 1 });
  const label = value.labels.find(({ name }) => name === 'one');
  if (!label) throw new Error('no label');
  const call = phone.client.workflow.removeLabel({ id: label.id });
  const own = await asked(t, 'workflow.removeLabel');
  const write = refusal(type('no'));
  const one = await asked(t, 'code.writeTerminal');
  const proof = await phone.proof(own.id);
  await expect(phone.answer(one.id, proof)).rejects.toMatchObject(desktopOnly);
  await phone.answer(own.id, proof);
  await call;
  await answer(t, one, 'deny');
  expect(await write).toMatchObject({ code: 'remote.call_denied' });
});

it('L24 AC 36, L20 AC 29: a yes holds for eight hours, and for this phone and terminal', async () => {
  const x = await open();
  const { t, phone, id } = x;
  await x.granted('one ');
  await x.type('two');
  expect(x.typed()).toBe('one two');
  expect(await waiting(t)).toEqual([]);
  // The desktop sees who can type.
  expect(await x.typists()).toMatchObject([{ deviceId: phone.id }]);

  const tablet = await x.remote.device(['read', 'chat', 'approve', 'manage']);
  const foreign = refusal(tablet.client.code.writeTerminal({ id, data: 'no' }));
  await answer(t, await asked(t, 'code.writeTerminal'), 'deny');
  expect(await foreign).toMatchObject({ code: 'remote.call_denied' });

  // Its commands keep the phone unlocked: only the eight hours count here.
  for (let passed = 0; passed < 8 * HOUR - 600_000; passed += 600_000) {
    await pass(t, phone.client, 600_000);
    await x.type(' ');
  }
  expect(await waiting(t)).toEqual([]);
  await pass(t, phone.client, 600_000);
  await x.asksAgain();
}, 60_000);

it('L24 AC 36: "Stop remote input" ends it', async () => {
  const x = await open();
  await x.granted('a');
  const { value } = await x.t.client.remote.endInputGrant({ terminalId: x.id });
  expect(value).toEqual({ ended: 1 });
  await x.asksAgain();
  expect((await x.t.client.remote.endInputGrant({ terminalId: x.id })).value).toEqual({ ended: 0 }); // prettier-ignore
  expect(await refusal(x.phone.client.remote.endInputGrant({ terminalId: x.id }))).toMatchObject({
    code: 'rpc.forbidden',
  });
});

it('L24 AC 36: a new shell in the terminal ends it', async () => {
  const x = await open();
  await x.granted('a');
  await x.t.client.code.killTerminal({ id: x.id });
  await expect.poll(() => running(x), POLL).toBe('exited');
  await x.t.client.code.restartTerminal({ id: x.id });
  await x.asksAgain();
});

it('L24 AC 36: a phone that leaves, or loses its place, ends it', async () => {
  const x = await open();
  await x.granted('a');
  x.phone.phone.ws.terminate();
  await expect.poll(x.typists, POLL).toEqual([]);
  await x.phone.reconnect();
  await x.asksAgain();

  await x.granted('a');
  await x.t.client.remote.devices.revoke({ id: x.phone.id });
  expect(await x.typists()).toEqual([]);
  const again = await x.remote.device(['read', 'chat', 'approve', 'manage']);
  const write = refusal(again.client.code.writeTerminal({ id: x.id, data: 'no' }));
  await answer(x.t, await asked(x.t, 'code.writeTerminal'), 'deny');
  expect(await write).toMatchObject({ code: 'remote.call_denied' });
});

it('L24 AC 36: the kill switch ends it', async () => {
  const x = await open();
  await x.granted('a');
  await x.t.client.guardrails.engageKillSwitch({});
  expect(await x.typists()).toEqual([]);
});

it('L24 AC 36: a new Core has no grant', async () => {
  const x = await open();
  await x.granted('a');
  await x.t.restart();
  await expect.poll(async () => (await x.t.client.remote.status({})).state, POLL).toBe('listening');
  await x.phone.reconnect();
  await x.phone.unlock();
  await x.t.client.code.restartTerminal({ id: x.id });
  await x.asksAgain();
});

it('L01 AC 25, L24 AC 36: to open, start again or end a terminal asks each time', async () => {
  const x = await open();
  const { t, phone, id, worktreeId } = x;
  const { code } = phone.client;
  const each: [string, () => Promise<unknown>][] = [
    ['code.createTerminal', () => code.createTerminal({ ...size, worktreeId })],
    ['code.killTerminal', () => code.killTerminal({ id })],
    ['code.closeTerminal', () => code.closeTerminal({ id })],
    ['code.writeTerminal', () => code.writeTerminal({ id, data: 'x' })],
  ];
  const all = [] as Approval[];
  for (const [path, call] of each) {
    for (const _ of path.startsWith('code.c') ? [1, 2] : [1]) {
      const end = refusal(call());
      const one = await asked(t, path);
      expect(await waiting(t), path).toEqual([one]);
      if (path !== 'code.closeTerminal' && path !== 'code.killTerminal')
        await expect(phone.answer(one.id), path).rejects.toMatchObject(desktopOnly);
      await answer(t, one, 'deny');
      expect(await end, path).toMatchObject({ code: 'remote.call_denied' });
      all.push(one);
    }
  }
  expect(new Set(all.map((one) => one.id)).size).toBe(all.length);
  expect(await running(x)).toBe('running');

  await t.client.code.killTerminal({ id });
  await expect.poll(() => running(x), POLL).toBe('exited');
  for (const say of ['deny', 'deny', 'allow-once'] as const) {
    const again = refusal(code.restartTerminal({ id }));
    const one = await asked(t, 'code.restartTerminal');
    await expect(phone.answer(one.id)).rejects.toMatchObject(desktopOnly);
    await answer(t, one, say);
    expect((await again)?.code).toBe(say === 'deny' ? 'remote.call_denied' : undefined);
  }
  await expect.poll(() => running(x), POLL).toBe('running');

  const start = code.createTerminal({ ...size, worktreeId });
  await answer(t, await asked(t, 'code.createTerminal'));
  const { value } = await start;
  expect(value.state).toBe('running');
  // A terminal that has ended is only a row.
  await t.client.code.killTerminal({ id });
  await expect.poll(() => running(x), POLL).toBe('exited');
  await code.closeTerminal({ id });
  expect(await waiting(t)).toEqual([]);
});

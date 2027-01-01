import { describe, expect, it } from 'vitest';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import { newKeyPair } from '@koda/noise';
import { connect, openSocket, random } from '../../../../test/fixtures/m10-remote-phone';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { KIND_SPECS } from '../../guardrails';
import { firedBy, give, HOUR, optIn, pass, type Pair } from './m10-autonomy-fixture';
import { mirrorPair } from './m10-mirror-fixture';
import { ended, openRoom, roomOf, ROOMS, soon } from './m10-room-fixture';
import { remoteOf } from './m10-remote-fixture';

/** Paired devices answer a host while its desktop is away (L24b §5.18.1, L09 §5.8). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const roomPair = () => pair(ROOMS);
const TIME = { timeout: 30_000 };
type Apr = `apr_${string}`;
const pending = (h: Pair) =>
  h.host
    .prepare("select id, kind, expires_at from approvals where state = 'pending' order by rowid")
    .all() as { id: Apr; kind: string; expires_at: number }[];
const approval = (h: Pair, id: string) =>
  h.host.prepare('select state, answer, answered_by from approvals where id = ?').get(id);
const code = (call: Promise<unknown>) =>
  call.then(
    () => 'ok',
    (error: { data?: { code?: string } }) => error.data?.code,
  );
const engaged = (h: Pair) =>
  h.host.prepare('select kill_engaged from guardrail_state').pluck().get() === 1;
const hostDevices = (h: Pair) =>
  h.host.prepare('select id from remote_devices order by id').pluck().all();

/** The automation fires on the host and waits for a person. */
async function question(h: Pair, automationId: string) {
  await h.load(RUN_FIXTURES.writeNeedsApproval.turns);
  const known = pending(h).length;
  await pass(h, HOUR);
  await h.until(() => pending(h).length).toBe(known + 1);
  expect(firedBy(h, automationId).at(-1)).toMatchObject({ run: 'waiting_approval' });
  return pending(h).at(-1)!;
}

describe.skipIf(process.platform === 'win32')('the room of a host', TIME, () => {
  it('L09 AC 55: an approval waits on the host, a device with approve answers it, and one that nobody answers holds the run', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const one = await give(h);
    const { id: deviceId, key } = await room.device();
    await h.away();

    const { id, kind } = await question(h, one.id);
    expect(kind).toBe('tool');
    const phone = await room.again(key);
    const { items } = await phone.client.approvals.list({ state: 'pending' });
    expect(items.map((item) => item.id)).toEqual([id]);
    await phone.client.approvals.answer({ approvalId: id, answer: 'allow-once' });
    await h.until(() => firedBy(h, one.id)).toMatchObject([{ run: 'completed' }]);
    expect(approval(h, id)).toMatchObject({ state: 'answered', answered_by: `device:${deviceId}` });
    const event = h.host
      .prepare(
        "select principal from events where name = 'approval.resolved' order by seq desc limit 1",
      )
      .pluck();
    expect(event.get()).toBe(`device:${deviceId}`);
    // The first answer counts, also when this desktop gives another one later.
    expect(await code(phone.client.approvals.answer({ approvalId: id, answer: 'deny' }))).toBe(
      'approval.already_resolved',
    );

    const late = await question(h, one.id);
    // What nobody knows the outcome of is a question for the desktop, whatever the scopes are.
    expect(KIND_SPECS.outcome_unknown.answerableBy).toBe('local-desktop');
    const columns = h.host.prepare('select * from approvals where id = ?').get(late.id) as Record<
      string,
      unknown
    >;
    const unknown = {
      ...columns,
      ...{ id: 'apr_01ARZ3NDEKTSV4RRFFQ69G5FAV', kind: 'outcome_unknown' },
      ...{ answerable_by: 'local-desktop', options: '["happened","run_again","skip"]' },
      ...{ step_id: null, blocking: 0 },
    };
    const names = Object.keys(unknown);
    h.host
      .prepare(
        `insert into approvals (${names.join()}) values (${names.map((n) => `@${n}`).join()})`,
      )
      .run(unknown);
    const again = await room.again(key);
    for (const answer of ['happened', 'skip'] as const)
      expect(
        await code(again.client.approvals.answer({ approvalId: unknown.id as Apr, answer })),
      ).toBe('approval.forbidden_principal');
    expect(approval(h, unknown.id)).toMatchObject({ state: 'pending' });

    await pass(h, late.expires_at - h.p.host.clock.now() + 60_000, HOUR / 2);
    await h
      .until(() => firedBy(h, one.id)[1])
      .toMatchObject({
        ...{ run: 'held', hold_reason: 'approval-expired' },
      });
    expect(approval(h, late.id)).toMatchObject({ state: 'expired' });
  });

  it('L09 AC 55: the desktop that is back has copies, says itself who may answer, and hears what ended', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const { id: automationId } = await give(h);
    const { id: deviceId, key } = await room.device();
    const copy = (id: string) =>
      h.t.db
        .prepare(
          'select kind, state, answer, answerable_by, answered_by from approvals where id = ?',
        )
        .get(id);
    await h.load(RUN_FIXTURES.writeNeedsApproval.turns);
    for (let step = 0; step < 4; step += 1) {
      h.t.clock.advance(HOUR / 4);
      await pass(h, HOUR / 4, HOUR / 4);
    }
    await h.until(() => pending(h).length).toBe(1);
    const first = pending(h)[0]!.id;
    await h.until(() => copy(first)).toMatchObject({ state: 'pending', answerable_by: 'any' });

    await h.away();
    const phone = await room.again(key);
    await phone.client.approvals.answer({ approvalId: first, answer: 'allow-once' });
    await h.until(() => firedBy(h, automationId)).toMatchObject([{ run: 'completed' }]);
    // The host says that anybody may answer this one, which its kind does not allow.
    const { id: second } = await question(h, automationId);
    h.host
      .prepare(
        "update approvals set kind = 'outcome_unknown', answerable_by = 'any', options = ? where id = ?",
      )
      .run('["happened","run_again","skip"]', second);
    await h.back();
    await h
      .until(() => copy(second))
      .toEqual({
        ...{ kind: 'outcome_unknown', state: 'pending', answer: null, answered_by: null },
        answerable_by: 'local-desktop',
      });
    expect(copy(first)).toEqual({
      ...{ kind: 'tool', state: 'answered', answer: 'allow-once', answerable_by: 'any' },
      answered_by: `device:${deviceId}`,
    });
  });

  it('a device has the runs, the approvals and the stop of this host, and nothing else', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const reader = await room.device(['read']);
    const phone = await room.device();
    const { client } = phone;
    expect(await code(client.runs.listActive({}))).toBe('ok');
    const refused: (() => Promise<unknown>)[] = [
      () => client.agents.list({}),
      () => client.sessions.list({} as never),
      () => client.remote.status({}),
      () => client.remote.devices.revoke({ id: reader.id as never }),
      () => client.settings.all({}),
      () => client.guardrails.releaseKillSwitch({ confirm: true }),
      () => client.automations.list({}),
      () => client.hosts.list({}),
    ];
    for (const call of refused) expect(await code(call())).toBe('rpc.forbidden');
    const answer = { approvalId: 'apr_01ARZ3NDEKTSV4RRFFQ69G5FAV', answer: 'deny' } as const;
    expect(await code(reader.client.approvals.answer(answer))).toBe('rpc.forbidden');
    expect(await code(reader.client.guardrails.engageKillSwitch({}))).toBe('rpc.forbidden');
    expect(await code(client.guardrails.engageKillSwitch({}))).toBe('ok');
    expect(engaged(h)).toBe(true);
    expect(await code(client.guardrails.releaseKillSwitch({ confirm: true }))).toBe(
      'rpc.forbidden',
    );

    // A scope that means nothing there is refused here, before and after the pairing.
    const { pairing, devices } = h.t.client.remote;
    const more: DeviceScope[] = ['read', 'chat'];
    expect(await code(pairing.start({ scopes: more, hostId: h.p.id }))).toBe('rpc.invalid_input');
    expect(await code(devices.update({ id: phone.id as never, scopes: ['manage'] }))).toBe(
      'rpc.invalid_input',
    );
  });

  it('a device of a host is a stranger to this computer', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const { id, key } = await room.device();
    const here = await remoteOf(h.t);
    await here.pair();
    expect(await connect(here.options(key))).toMatchObject({ code: 4401 });
    // A code for the host lets nobody in here either.
    await room.code(['read']);
    expect(await connect(here.options(newKeyPair(random)))).toMatchObject({ code: 4401 });
    const scopes = h.t.core.guards.scopes.scopesOf(`device:${id}`);
    expect(scopes).toEqual([]);
  });

  it('a revocation reaches the host at once, and first of all after it was away', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const first = await room.device();
    const second = await room.device();
    expect(hostDevices(h)).toEqual([first.id, second.id].sort());
    await h.t.client.remote.devices.revoke({ id: first.id });
    await h.until(() => hostDevices(h)).toEqual([second.id]);
    expect(await ended(h, first.phone)).toBe(4401);

    await h.away();
    await h.t.client.remote.devices.revoke({ id: second.id });
    expect(hostDevices(h)).toEqual([second.id]);
    const before = h.linkCalls().length;
    await h.back();
    const calls = h.linkCalls().slice(before);
    expect(calls.indexOf('hostlink.deviceRoom.set')).toBeGreaterThan(-1);
    expect(calls.indexOf('hostlink.deviceRoom.set')).toBeLessThan(
      calls.indexOf('hostlink.autonomy.set'),
    );
    expect(hostDevices(h)).toEqual([]);
    expect(await room.refused(second.key)).toBe(4401);
  });

  it('an older list brings nobody back, and a desktop that went back in time forgets its devices', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const { id, key } = await room.device();
    const { deviceRoom } = h.p.cores().current(h.p.id)!.call.hostlink;
    const listed = {
      ...{ deviceId: id as `dev_${string}`, name: 'Phone', scopes: ['read' as const] },
      publicKey: Buffer.from(key.publicKey).toString('base64url'),
      expiresAt: h.t.clock.now() + HOUR,
    };
    const { relayUrl } = await h.t.client.remote.status({}).then(({ relay }) => ({
      relayUrl: relay?.url ?? '',
    }));
    const told = h.t.db.prepare(`select value from kernel_meta where key = ?`).pluck();
    const at = `hosts.room.${h.p.id}`;
    const old = told.get(at) as string;
    await h.t.client.remote.devices.revoke({ id });
    await h.until(() => hostDevices(h)).toEqual([]);
    const { rev } = JSON.parse(told.get(at) as string) as { rev: number };
    for (const older of [1, rev - 1, rev]) {
      const answer = await deviceRoom.set({
        ...{ enabled: true, rev: older, relayUrl, devices: [listed] },
      });
      expect(answer.rev).toBeGreaterThanOrEqual(rev);
      expect(hostDevices(h)).toEqual([]);
    }

    // The database of this computer is an older one: the device is active in it again.
    await h.away();
    h.t.db.prepare('update kernel_meta set value = ? where key = ?').run(old, at);
    h.t.db
      .prepare("update remote_devices set state = 'active', revoked_at = null where id = ?")
      .run(id);
    await h.back();
    expect(hostDevices(h)).toEqual([]);
    expect(h.t.db.prepare('select state from remote_devices where id = ?').pluck().get(id)).toBe(
      'revoked',
    );
    // And it can say something new again.
    const fresh = await room.device();
    expect(hostDevices(h)).toEqual([fresh.id]);
  });

  it('a relay that says everything again changes nothing', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const { key } = await room.device(['read', 'approve']);
    const sent: Buffer[] = [];
    const recorded = await room.open(key);
    const { ws } = recorded.phone;
    const send = ws.send.bind(ws);
    ws.send = ((data: Buffer) => {
      sent.push(Buffer.from(data));
      send(data);
    }) as typeof ws.send;
    await recorded.client.guardrails.engageKillSwitch({});
    const { call } = h.p.cores().current(h.p.id)!;
    // The device engaged it on the host, so the release says up to where it was seen (R5616).
    await call.hostlink.killSwitch({ engaged: false, seen: 1 });
    expect(engaged(h)).toBe(false);
    expect(sent.length).toBeGreaterThan(0);
    // On the same connection, and as a new stream.
    for (const frame of sent) send(frame);
    expect(await recorded.phone.ended).toMatchObject({ code: expect.any(Number) as number });
    const other = openSocket({ port: room.port, origin: room.origin, ca: room.relay.ca });
    expect(await other.opened).toBe(true);
    for (const frame of sent) other.ws.send(frame);
    await other.ended;
    expect(engaged(h)).toBe(false);
  });

  it('ends a device by the clock of the host, at most with the lease', async () => {
    const h = await roomPair();
    const room = await openRoom(h, { maxOfflineDays: 2 });
    const { key } = await room.device();
    const until = h.host.prepare('select expires_at from remote_devices').pluck();
    expect(Number(until.get()) - h.t.clock.now()).toBeLessThanOrEqual(48 * HOUR);
    await h.away();
    await pass(h, 47 * HOUR, HOUR);
    await room.again(key);
    await pass(h, 2 * HOUR, HOUR);
    expect(await room.refused(key)).toBe(4401);
  });

  it('keeps the keys sealed, comes back after a restart, and forgets everything with the switch', async () => {
    const h = await roomPair();
    const room = await openRoom(h);
    const { key } = await room.device();
    h.p.kill();
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    await h.until(() => h.p.link().state).toBe('linked');
    expect(await roomOf(h)).toMatchObject({ id: room.id });
    await room.again(key);

    await optIn(h, { devicePath: false });
    expect(await roomOf(h)).toBeNull();
    expect(hostDevices(h)).toEqual([]);
    expect(
      h.host.prepare("select count(*) from host_vault where ref like '#%'").pluck().get(),
    ).toBe(0);
    const { items } = { items: await h.t.client.remote.devices.list({}) };
    expect(items.map(({ state }) => state)).toEqual(['revoked']);
    // The next room is another one, with other keys.
    await optIn(h, { devicePath: true });
    await (await soon(h, () => roomOf(h))).not.toBeNull();
    expect((await roomOf(h))?.id).not.toBe(room.id);
  });
});

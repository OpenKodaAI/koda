import { expect, it, onTestFinished } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { createInProcessClient, openTestCore } from '../api/testing';
import { migratedTestDb } from '../db/testing';
import { toIso } from '../kernel';
import { owner, sessionFixture } from '../../../test/fixtures/m6-terminal-session';
import {
  size,
  deviceId,
  phone,
  tablet,
  yes,
  no,
  biometric,
  denied,
  forbidden,
  hours,
  paired,
} from '../../../test/fixtures/m6-terminal-remote';
it('L20 AC 29: the real RPC guard refuses the local-only calls', async () => {
  const t = openTestCore({}, undefined, {
    guards: { scopes: { scopesOf: () => ['read', 'manage'] } },
  });
  onTestFinished(() => t.close());
  const code = createInProcessClient(t.core, phone.principal).code;
  const localOnly = { code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } };
  for (const call of [
    code.addProject({ path: 'g'.repeat(22) }),
    code.trustProject({ repoId: t.ids.next('rep'), reviewHash: 'a'.repeat(64) }),
    code.openInEditor({ worktreeId: t.ids.next('wtr'), path: 'file.txt' }),
  ])
    expect(await call.catch(toKodaError)).toMatchObject(localOnly);
});
it('L20 AC 29: refuses an unbound device without creating, writing, closing or killing', async () => {
  const f = sessionFixture(migratedTestDb());
  const {
    value: { id },
  } = await f.service.createTerminal(size, owner);
  const before = f.feed.head();
  for (const call of [
    () => f.service.createTerminal(size, phone),
    () => f.service.writeTerminal({ id, data: 'x' }, phone),
    () => f.service.killTerminal({ id }, phone),
    () => f.service.closeTerminal({ id }, phone),
  ])
    await expect(Promise.resolve().then(async () => call())).rejects.toMatchObject(forbidden);
  expect(f.spawn).toHaveBeenCalledOnce();
  expect(f.write).not.toHaveBeenCalled();
  expect(f.sessions.current(id)?.state).toBe('running');
  expect(f.feed.head()).toBe(before);
});
it('L20 AC 29: each create and restart needs its own desktop answer even after biometric verification', async () => {
  const f = paired(migratedTestDb());
  const create = f.service.createTerminal(size, phone);
  const first = f.latest();
  expect(first).toMatchObject({
    path: 'code.createTerminal',
    desktopApprovalOnly: true,
    principal: phone.principal,
  });
  expect(first.answer(biometric)).toBe('remote.desktop_confirm_only');
  expect(f.spawn).not.toHaveBeenCalled();
  expect(first.answer(yes)).toBe('accepted');
  const {
    value: { id },
  } = await create;
  expect(first.answer(yes)).toBe('closed');
  const next = f.service.createTerminal(size, phone);
  f.latest().answer(no);
  await expect(next).rejects.toMatchObject(denied);
  await f.service.killTerminal({ id }, owner);
  const restart = f.service.restartTerminal({ id }, phone);
  expect(f.latest().path).toBe('code.restartTerminal');
  expect(f.latest().answer(biometric)).toBe('remote.desktop_confirm_only');
  expect(f.spawn).toHaveBeenCalledOnce();
  f.latest().answer(yes);
  expect((await restart).value.remoteInput).toBeUndefined();
  expect(f.requests).toHaveLength(3);
  expect(f.spawn).toHaveBeenCalledTimes(2);
});
it('L20 AC 29: input binds to one device and live PTY until exactly eight hours after approval', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start(),
    other = await f.start();
  const first = f.send(id);
  expect(f.latest()).toMatchObject({ path: 'code.writeTerminal', id, desktopApprovalOnly: true });
  expect(f.latest().answer(biometric)).toBe('remote.desktop_confirm_only');
  expect(f.write).not.toHaveBeenCalled();
  f.clock.advance(1234);
  f.latest().answer(yes);
  await first;
  const until = toIso(f.clock.now() + 8 * hours);
  const view = [{ deviceId, deviceName: 'Phone', until }];
  expect(f.sessions.current(id)?.remoteInput).toEqual(view);
  expect((await f.service.listTerminals({}, owner)).find((x) => x.id === id)?.remoteInput).toEqual(
    view,
  );
  expect(f.input().grantFor(deviceId, id)).toEqual({ until });
  for (const attempt of [() => f.send(other), () => f.send(id, tablet)]) {
    const pending = attempt();
    f.latest().answer(no);
    await expect(pending).rejects.toMatchObject(denied);
  }
  f.clock.advance(8 * hours - 1);
  await f.send(id);
  expect(f.requests).toHaveLength(3);
  expect(f.input().listForTerminal(id)).toEqual(view);
  f.clock.advance(1);
  expect(f.sessions.current(id)?.remoteInput).toBeUndefined();
  const expired = f.send(id);
  expect(f.requests).toHaveLength(4);
  f.latest().answer(no);
  await expect(expired).rejects.toMatchObject(denied);
  expect(f.write.mock.calls).toEqual([
    [Buffer.from('typed-fixture')],
    [Buffer.from('typed-fixture')],
  ]);
  expect(f.put).not.toHaveBeenCalled();
  expect(
    JSON.stringify([
      f.requests,
      f.sink.records,
      f.feed.read(0),
      f.db.conn.prepare('select * from terminals').all(),
    ]),
  ).not.toContain('typed-fixture');
  expect(f.db.conn.prepare('select count(*) from approvals').pluck().get()).toBe(0);
});
it('L20 AC 29: binds immutable input and identities to one call even if a caller object is reused', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const spec = { id, data: 'original' };
  const caller = { principal: phone.principal, clientId: String(phone.clientId) };
  const active = f.service.writeTerminal(spec, caller);
  spec.id = await f.start();
  spec.data = 'changed';
  caller.clientId = 'other-window';
  const applied = f.latest();
  expect(applied).toMatchObject({ id, bytes: 8, clientId: 'phone' });
  expect(applied.answer({ ...biometric, answeredBy: tablet.principal })).toBe(
    'remote.desktop_confirm_only',
  );
  expect(applied.answer(yes)).toBe('accepted');
  await active;
  expect(f.write.mock.calls).toEqual([[Buffer.from('original')]]);
  expect(f.sessions.current(spec.id)?.remoteInput).toBeUndefined();
  expect(f.sessions.current(id)?.remoteInput?.[0]?.deviceId).toBe(deviceId);
  await expect(
    f.service.createTerminal(size, { ...phone, principal: 'device:bad-id' }),
  ).rejects.toMatchObject(forbidden);
  expect(f.requests).toHaveLength(1);
});
it('L20 AC 29: a failed first PTY write cannot leave a grant', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  f.write.mockImplementationOnce(() => {
    throw new Error('disconnected');
  });
  const failed = f.send(id);
  f.latest().answer(yes);
  await expect(failed).rejects.toThrow();
  expect(f.input().grantFor(deviceId, id)).toBeNull();
  const next = f.send(id);
  expect(f.requests).toHaveLength(2);
  f.latest().answer(no);
  await expect(next).rejects.toMatchObject(denied);
});

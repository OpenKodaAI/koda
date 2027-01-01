import { expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { owner } from '../../../test/fixtures/m6-terminal-session';
import { deferred } from './bridge';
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
  late,
  paired,
} from '../../../test/fixtures/m6-terminal-remote';

it('L20 AC 29: overlapping decisions cannot extend an existing grant or survive a desktop stop', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const a = f.send(id);
  const first = f.latest();
  const b = f.send(id);
  const second = f.latest();
  expect(second).not.toBe(first);
  second.answer(yes);
  await b;
  const original = f.input().grantFor(deviceId, id);
  f.clock.advance(1200);
  first.answer(yes);
  await a;
  expect(f.input().grantFor(deviceId, id)).toEqual(original);
  const other = f.send(id, tablet);
  f.latest().answer(yes);
  await other;
  expect(f.input().listForTerminal(id)).toHaveLength(2);
  expect(() => f.input().endInputGrant(phone, id)).toThrow();
  expect(f.input().endInputGrant(owner, id, deviceId)).toBe(1);
  expect(f.input().grantFor(deviceId, id)).toBeNull();
  await f.send(id, tablet);
  const waiting = f.send(id);
  expect(f.input().endInputGrant(owner, id)).toBe(1);
  expect(f.latest().answer(yes)).toBe('closed');
  await expect(waiting).rejects.toMatchObject(denied);
  expect(f.write).toHaveBeenCalledTimes(4);
  expect(f.input().listForTerminal(id)).toEqual([]);
  const fresh = f.send(id);
  expect(f.requests).toHaveLength(5);
  expect(f.input().endInputGrant(owner, id)).toBe(0);
  await expect(fresh).rejects.toMatchObject(denied);
});
it('L20 AC 29: device expiry, revocation and replacement cancel live and delayed access', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start(),
    other = await f.start();
  const sent = f.send(id);
  f.latest().answer(yes);
  await sent;
  const pending = f.send(other);
  f.initial.abort();
  await expect(pending).rejects.toMatchObject(denied);
  expect(f.latest().answer(yes)).toBe('closed');
  expect(f.sessions.current(id)?.remoteInput).toBeUndefined();
  await expect(f.send(id)).rejects.toMatchObject(forbidden);
  f.add(deviceId, 'New phone', 1000);
  const again = f.send(id);
  expect(f.requests).toHaveLength(3);
  f.latest().answer(yes);
  await again;
  const delayed = f.send(other);
  f.clock.advance(1000);
  await expect(delayed).rejects.toMatchObject(late);
  expect(f.input().listForTerminal(id)).toEqual([]);
  f.add(deviceId, 'New phone');
  const replaced = f.send(id);
  f.add(deviceId, 'Replacement');
  f.latest().answer(yes);
  await expect(replaced).rejects.toMatchObject(denied);
  expect(f.write).toHaveBeenCalledTimes(2);
});
it('L20 AC 29: an unanswered, aborted or denied write never types or grants access', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const head = f.feed.head();
  const expired = f.send(id);
  f.clock.advance(600_000);
  await expect(expired).rejects.toMatchObject(late);
  expect(f.latest().answer(yes)).toBe('closed');
  const controller = new AbortController();
  const cancelled = f.service.writeTerminal(
    { id, data: 'x' },
    { ...phone, signal: controller.signal },
  );
  controller.abort();
  await expect(cancelled).rejects.toMatchObject(denied);
  const refused = f.send(id);
  f.latest().answer(no);
  await expect(refused).rejects.toMatchObject(denied);
  expect(f.feed.head()).toBe(head);
  expect(f.write).not.toHaveBeenCalled();
  expect(f.input().listForTerminal(id)).toEqual([]);
});
it('L20 AC 29: process exit invalidates grants before the final snapshot and restart never reuses them', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const sent = f.send(id);
  f.latest().answer(yes);
  await sent;
  const pending = f.send(id, tablet);
  const snapshot = deferred<{ seq: number; data: string }>();
  f.snapshot.mockReturnValueOnce(snapshot.promise);
  f.children[0]?.finish(0);
  await Promise.resolve();
  try {
    expect(f.input().listForTerminal(id)).toEqual([]);
    await expect(pending).rejects.toMatchObject(denied);
    expect(f.latest().answer(yes)).toBe('closed');
    await expect(f.send(id)).rejects.toMatchObject({ code: 'terminal.exited' });
  } finally {
    snapshot.resolve({ seq: 0, data: '' });
  }
  await f.service.killTerminal({ id }, owner);
  const { value } = await f.service.restartTerminal({ id }, owner);
  const next = f.send(id);
  expect(f.latest().generation).toBe(value.generation);
  f.latest().answer(no);
  await expect(next).rejects.toMatchObject(denied);
  expect(f.write).toHaveBeenCalledOnce();
});
it('L20 AC 29: live close needs a separate decision, exited close is immediate and stale decisions cannot kill a replacement', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const first = f.send(id);
  f.latest().answer(yes);
  await first;
  const attempt = f.service.closeTerminal({ id }, phone);
  expect(f.latest()).toMatchObject({ path: 'code.closeTerminal', desktopApprovalOnly: false });
  f.latest().answer(no);
  await expect(attempt).rejects.toMatchObject(denied);
  expect(f.sessions.current(id)?.state).toBe('running');
  const stale = f.service.closeTerminal({ id }, phone);
  const rejected = expect(stale).rejects.toMatchObject(denied);
  await f.service.killTerminal({ id }, owner);
  await rejected;
  const delayed = f.service.restartTerminal({ id }, phone);
  const restartRefused = expect(delayed).rejects.toMatchObject(denied);
  await f.service.restartTerminal({ id }, owner);
  expect(f.latest().answer(yes)).toBe('closed');
  await restartRefused;
  expect(f.sessions.current(id)?.state).toBe('running');
  const kill = f.service.killTerminal({ id }, phone);
  expect(f.latest().path).toBe('code.killTerminal');
  f.latest().answer(yes);
  await kill;
  expect(f.sessions.current(id)?.state).toBe('exited');
  await f.service.closeTerminal({ id }, phone);
  expect(f.requests).toHaveLength(5);
  expect(f.sessions.current(id)).toBeUndefined();
  const second = await f.start();
  const close = f.service.closeTerminal({ id: second }, phone);
  f.latest().answer(biometric);
  await close;
  expect(f.sessions.current(second)).toBeUndefined();
});
it('L20 AC 29: shutdown discards grants and delayed writes before reopening the same database', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const sent = f.send(id);
  f.latest().answer(yes);
  await sent;
  const pending = f.send(id, tablet);
  const rejected = expect(pending).rejects.toMatchObject(denied);
  const old = f.input();
  const reopened = await f.reopen();
  await rejected;
  expect(old.grantFor(deviceId, id)).toBeNull();
  expect(f.latest().answer(yes)).toBe('closed');
  await reopened.service.restartTerminal({ id }, owner);
  const write = reopened.service.writeTerminal({ id, data: 'a' }, phone);
  expect(f.requests).toHaveLength(3);
  f.latest().answer(no);
  await expect(write).rejects.toMatchObject(denied);
  expect(f.write).toHaveBeenCalledOnce();
});
it('L20 AC 29: rechecks revocation after resolving the directory before reserving or spawning', async () => {
  const f = paired(migratedTestDb());
  const cwd = deferred<string>();
  f.realpath.mockReturnValueOnce(cwd.promise);
  const launch = f.service.createTerminal(size, phone);
  f.latest().answer(yes);
  await Promise.resolve();
  expect(f.realpath).toHaveBeenCalled();
  f.initial.abort();
  cwd.resolve('/fixture');
  await expect(launch).rejects.toMatchObject(forbidden);
  expect(f.spawn).not.toHaveBeenCalled();
  expect(await f.service.listTerminals({}, owner)).toEqual([]);
});
it('L20 AC 29: stopping during the decision callback also cancels dispatch before the next turn', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  const request = f.send(id);
  f.latest().answer(yes);
  expect(f.input().endInputGrant(owner, id, deviceId)).toBe(0);
  await expect(request).rejects.toMatchObject(denied);
  expect(f.write).not.toHaveBeenCalled();
  expect(f.input().grantFor(deviceId, id)).toBeNull();
});
it('L20 AC 29: a concurrent restart cannot claim a second decision for the previous shell', async () => {
  const f = paired(migratedTestDb());
  const id = await f.start();
  await f.service.killTerminal({ id }, owner);
  const first = f.service.restartTerminal({ id }, phone);
  const one = f.latest();
  const second = f.service.restartTerminal({ id }, tablet);
  const two = f.latest();
  one.answer(yes);
  two.answer(yes);
  const results = await Promise.allSettled([first, second]);
  expect(results).toMatchObject([{ status: 'fulfilled' }, { status: 'rejected', reason: denied }]);
  expect(f.spawn).toHaveBeenCalledTimes(2);
});

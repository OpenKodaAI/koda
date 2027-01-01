import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { attachmentCases } from './m6-runtime-attachment-fixture';

const setup = attachmentCases(() => startFakeProviderServer([...defaultRoutes]));

it('L14 §5.4: the current scope gates dispatch and removal, and a replacement folder survives recovery', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('staged')]);
  let valid = true;
  f.opts.valid = () => valid;
  const { lease, paths } = await f.begin();
  valid = false;
  expect(lease.valid()).toBe(false);
  expect(() => lease.attachments(f.runId)).toThrow();
  await expect(lease.afterTurn(f.runId)).rejects.toMatchObject({ code: 'guardrail.scope_race' });
  await lease.release();
  expect(existsSync(paths[0]!)).toBe(true);
  const dir = dirname(paths[0]!);
  renameSync(dir, dir + '.previous');
  mkdirSync(dir);
  writeFileSync(paths[0]!, 'staged');
  f.complete();
  await f.t.restart(false, { locked: true });
  await f.t.unlock();
  await f.current().runtimeFiles.recovered();
  expect(readFileSync(paths[0]!, 'utf8')).toBe('staged');
});
it('L14 §5.4: rechecks the message membership immediately before dispatch', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('staged')]);
  const { lease, paths } = await f.begin();
  f.k.db.write((tx) => f.source.release(tx, f.messageId));
  expect(lease.valid()).toBe(false);
  expect(() => lease.attachments(f.runId)).toThrow();
  await lease.afterTurn(f.runId);
  expect(existsSync(paths[0]!)).toBe(false);
});
it('L14 §5.4: only an engine-confirmed handoff can reuse the predecessor message', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('retained')]);
  f.complete();
  await f.t.client.sessions.clear({ conversationId: f.conversationId });
  const next = await f.turn();
  expect(next.sessionId).not.toBe(f.sessionId);
  f.t.db.prepare('update runs set input_message_id=? where id=?').run(f.messageId, next.runId);
  const initial = next.start();
  await expect(initial.beforeTurn(next.runId, new AbortController().signal)).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  await initial.release();
  f.handoff((session, message) =>
    session === next.sessionId && message === f.messageId ? f.sessionId : undefined,
  );
  const lease = next.start();
  await lease.beforeTurn(next.runId, new AbortController().signal);
  const copy = join(next.cwd, lease.attachments(next.runId)[0]!);
  expect(readFileSync(copy, 'utf8')).toBe('retained');
  f.handoff(() => undefined);
  expect(lease.valid()).toBe(false);
  expect(() => lease.attachments(next.runId)).toThrow();
  await lease.afterTurn(next.runId);
  expect(existsSync(copy)).toBe(false);
});
it.each(['sender', 'reader'] as const)(
  'L14 §5.4: refuses an unauthorized %s before reading an upload',
  async (who) => {
    const f = await setup();
    await f.add(['report.txt', Buffer.from('private')]);
    const unknown = 'agent:' + f.k.ids.next('agt');
    if (who === 'sender')
      f.t.db
        .prepare(
          "update session_events set principal=? where message_id=? and type='message.created'",
        )
        .run(unknown, f.messageId);
    else f.t.db.prepare('update runs set initiating_principal=? where id=?').run(unknown, f.runId);
    const parts = vi.spyOn(f.source, 'parts');
    const lease = f.start();
    await expect(lease.beforeTurn(f.runId, new AbortController().signal)).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(parts).not.toHaveBeenCalled();
    expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
  },
);
it('L14 §5.4: rechecks the effective model after staging and withholds a stale adaptation', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('subject')]);
  const { lease, paths } = await f.begin();
  expect(lease.valid()).toBe(true);
  f.profile({ input: ['text', 'image'] });
  expect(lease.valid()).toBe(false);
  expect(() => lease.attachments(f.runId)).toThrow();
  await lease.afterTurn(f.runId);
  expect(existsSync(paths[0]!)).toBe(false);
});
it.each([2, 3])(
  'L14 §5.4: cancellation at signed copy checkpoint %i cannot strand an incomplete copy',
  async (checkpoint) => {
    const f = await setup();
    await f.add(['report.txt', Buffer.from('body for a cancelled request')]);
    const abort = new AbortController();
    const bound = f.d.secrets.bound;
    const seal = bound.seal;
    let receipts = 0;
    vi.spyOn(bound, 'seal').mockImplementation((purpose, ...rest) => {
      const token = seal(purpose, ...rest);
      if (purpose === 'runtime-attachment-v1' && ++receipts === checkpoint) abort.abort();
      return token;
    });
    const lease = f.start();
    await expect(lease.beforeTurn(f.runId, abort.signal)).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    await lease.afterTurn(f.runId);
    expect(receipts).toBeGreaterThanOrEqual(checkpoint);
    expect(readdirSync(join(f.cwd, '.koda', 'attachments'))).toEqual([]);
    expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
  },
);

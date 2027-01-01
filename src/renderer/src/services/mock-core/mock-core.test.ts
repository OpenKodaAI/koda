import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProcedurePath, PROCEDURE_PATHS } from '../procedures';
import { KodaError } from '@koda/contracts/errors';
import {
  KODA_MOCK_CORE_SENTINEL,
  MOCK_PATHS,
  createMockCore,
  createMockTransport,
  fixtureId,
  mockCapabilities,
} from '.';

const nova = fixtureId('agt', 'nova');
const KEY = '01JM0CK0000000000000000042';
const core = (search = 'live=off') => createMockCore({ params: new URLSearchParams(search) });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function failure(promise: Promise<unknown>): Promise<KodaError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof KodaError)) throw new Error('expected a KodaError');
  return error;
}

describe('mock Core (L30 §5.2)', () => {
  it('carries the sentinel and advertises exactly the implemented procedures', async () => {
    expect(KODA_MOCK_CORE_SENTINEL).toMatch(/^KODA_MOCK_CORE_SENTINEL/);
    const hello = await core().client.system.hello({
      contractVersion: '0.3.0',
      client: { kind: 'dev', version: '0' },
    });
    expect(hello.capabilities).toEqual(mockCapabilities());
    expect(hello.capabilities).toHaveLength(MOCK_PATHS.length);
  });

  it('L28 AC 12: the normal web target omits the test namespace entirely', () => {
    expect(mockCapabilities().some((path) => path.startsWith('test.'))).toBe(false);
    expect(PROCEDURE_PATHS.some((path) => path.startsWith('test.'))).toBe(false);
    const mock = core();
    try {
      expect('test' in mock.client).toBe(false);
      for (const path of ['test.crash', 'test.fakeModel.load', 'test.fakeModel.calls'])
        expect(isProcedurePath(path)).toBe(false);
    } finally {
      mock.dispose();
    }
  });

  it('honours idempotency keys: a repeat returns the stored result and applies nothing', async () => {
    const mock = core();
    const first = await mock.client.agents.pause({ id: nova, idempotencyKey: KEY });
    const second = await mock.client.agents.pause({ id: nova, idempotencyKey: KEY });
    expect(second).toEqual(first);
    expect(mock.kernel.changesAfter(0)).toHaveLength(1);
  });

  it('rejects a stale rev with db.conflict', async () => {
    const mock = core();
    const agent = await mock.client.agents.get({ id: nova });
    await mock.client.agents.update({ id: nova, rev: agent.rev, patch: { description: 'one' } });
    const error = await failure(
      mock.client.agents.update({ id: nova, rev: agent.rev, patch: { description: 'two' } }),
    );
    expect(error.code).toBe('db.conflict');
  });

  it('structured-clones inputs and outputs', async () => {
    const mock = core();
    const agent = await mock.client.agents.get({ id: nova });
    agent.name = 'Mutated';
    expect((await mock.client.agents.get({ id: nova })).name).toBe('Nova');
  });

  it('writes feed items with the Core topics', async () => {
    const mock = core();
    await mock.client.agents.pause({ id: nova });
    await mock.client.settings.set({ key: 'theme', value: 'light' });
    await mock.client.profile.update({ name: 'Ana Lima' });
    await mock.client.conversations.markRead({ id: fixtureId('cnv', 'dm-nova') });
    expect(mock.kernel.changesAfter(0).map(({ topic, entityId }) => [topic, entityId])).toEqual([
      ['agents', nova],
      ['settings', 'theme'],
      ['profile', 'usr_local'],
      ['conversations', fixtureId('cnv', 'dm-nova')],
    ]);
  });

  it('L26 AC 22 removes only reviewed settings successfully written or reset', async () => {
    const mock = core();
    const { settings } = mock.client;
    await settings.importLegacy({
      settings: {
        permissionMode: 'full-access',
        worktreePath: '/review/git',
        workspaceFolder: '/review/workspace',
      },
    });
    expect(await settings.legacyReview({})).toHaveLength(3);
    await expect(settings.set({ key: 'workspaceFolder', value: false })).rejects.toMatchObject({
      code: 'settings.invalid_value',
    });
    await settings.set({ key: 'permissionMode', value: 'full-access' });
    expect(await settings.legacyReview({})).toHaveLength(2);
    await settings.reset({ keys: ['git.worktreePath'] });
    expect(await settings.legacyReview({})).toEqual([
      { key: 'workspaceFolder', value: '/review/workspace' },
    ]);
    mock.dispose();
  });

  it('?seed=empty starts with no agents or conversations, as a first run', async () => {
    const boot = await core('seed=empty').client.system.boot({});
    expect(boot.sidebar.agents.items).toEqual([]);
    expect(boot.sidebar.conversations.items).toEqual([]);
    expect(boot.onboarding.firstRun).toBe(true);
  });

  it('?live=off freezes the mock clock', async () => {
    const mock = core('live=off');
    const before = (await mock.client.system.ping({})).at;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await mock.client.system.ping({})).at).toBe(before);
    const live = core('live=on');
    const start = (await live.client.system.ping({})).at;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await live.client.system.ping({})).at).not.toBe(start);
  });

  it('?latency delays results; ?fail=<path> fails core.unavailable', async () => {
    const slow = core('latency=300');
    let done = false;
    void slow.client.system.ping({}).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(299);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    const error = await failure(core('fail=agents.get').client.agents.get({ id: nova }));
    expect(error.code).toBe('core.unavailable');
    expect(error.retryable).toBe(true);
  });

  it('?fail=core keeps the transport closed', () => {
    expect(createMockTransport({ params: new URLSearchParams('fail=core') }).isOpen()).toBe(false);
    expect(createMockTransport({ params: new URLSearchParams('') }).isOpen()).toBe(true);
  });

  it('?theme and ?lang are written into the mock settings', async () => {
    const all = await core('theme=light&lang=pt-BR').client.settings.all({});
    expect(all.device['theme']).toBe('light');
    expect(all.device['locale']).toBe('pt-BR');
  });

  it('feed.changes resumes after a position and sends resync for a pruned one', async () => {
    const mock = core();
    await mock.client.agents.pause({ id: nova });
    await mock.client.agents.resume({ id: nova });
    const feed = await mock.client.feed.changes({ after: 1, streamId: 'feed-test-1' });
    const first = await feed.next();
    expect(first.value).toMatchObject({ type: 'items', cursor: 2 });
    await feed.return(undefined);
    mock.kernel.prune(2);
    const pruned = await mock.client.feed.changes({ after: 1, streamId: 'feed-test-2' });
    expect((await pruned.next()).value).toEqual({ type: 'resync', head: 2 });
  });

  it('feed.changes sends a heartbeat after 15 s of quiet', async () => {
    const mock = core();
    const feed = await mock.client.feed.changes({ after: 0, streamId: 'feed-test-3' });
    const next = feed.next();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await next).value).toMatchObject({ type: 'heartbeat' });
    await feed.return(undefined);
  });

  it('onboarding.complete lands on the lead DM and is idempotent', async () => {
    const mock = core('seed=default');
    const first = await mock.client.onboarding.complete({ skipped: false, idempotencyKey: KEY });
    const again = await mock.client.onboarding.complete({ skipped: false, idempotencyKey: KEY });
    expect(first.value.landing).toEqual({ kind: 'conversation', id: fixtureId('cnv', 'dm-nova') });
    expect(again).toEqual(first);
  });
});

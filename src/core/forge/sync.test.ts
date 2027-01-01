import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { createSyncStatus } from '../status';
import { setup } from './fixture';

const fixture = setup(migratedTestDb, seedToolRun);

it.each([
  ['net.unreachable', 1],
  ['net.timeout', 0],
  ['forge.unavailable', 0],
  ['rpc.rate_limited', 0],
] as const)(
  'L20 AC 30: record %s without deriving connectivity from the retry delay',
  async (code, network) => {
    const f = fixture(() => {
      if (code === 'forge.unavailable') return new Response(null, { status: 503 });
      if (code === 'rpc.rate_limited')
        return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
      throw new KodaError(code);
    });
    await expect(f.events.poll(f.repoId, 'issues')).rejects.toMatchObject({ code });
    const record = f.db.conn
      .prepare('select state,last_error,network_error,next_due_at from sync_jobs where id=?')
      .get('forge:' + f.repoId);
    expect(record).toEqual({
      state: 'failing',
      last_error: code,
      network_error: network,
      next_due_at: expect.any(Number),
    });
    expect(
      f.db.conn
        .prepare('select backoff_ms,last_error from forge_sync where repo_id=? and resource=?')
        .get(f.repoId, 'issues'),
    ).toEqual({
      last_error: code,
      backoff_ms: code === 'rpc.rate_limited' ? 0 : 30000,
    });
  },
);

it('L20 AC 30: a cached issue fallback does not mark later resources stale', async () => {
  let unavailable = false;
  const f = fixture((_request, path) => {
    if (path.endsWith('/issues') && unavailable) return new Response(null, { status: 503 });
    if (path.endsWith('/actions/runs')) return Response.json({ workflow_runs: [] });
    return Response.json([]);
  });
  await f.events.poll(f.repoId, 'issues');
  unavailable = true;
  await f.events.poll(f.repoId);
  const rows = f.db.conn
    .prepare(
      'select resource,last_status,last_error,backoff_ms from forge_sync where repo_id=? order by resource',
    )
    .all(f.repoId);
  expect(rows).toEqual([
    { resource: 'checks', last_status: null, last_error: null, backoff_ms: 0 },
    { resource: 'issues', last_status: 503, last_error: 'forge.unavailable', backoff_ms: 30000 },
    { resource: 'pipelines', last_status: 200, last_error: null, backoff_ms: 0 },
    { resource: 'pulls', last_status: 200, last_error: null, backoff_ms: 0 },
  ]);
});

it('L20 AC 30: distinguish a timed-out connection from the consumer deadline', async () => {
  const f = fixture(() => {
    throw new KodaError('net.timeout', { detail: 'connect' });
  });
  await expect(f.events.poll(f.repoId, 'issues')).rejects.toMatchObject({ code: 'net.timeout' });
  expect(
    f.db.conn
      .prepare('select last_error,network_error from sync_jobs where id=?')
      .get('forge:' + f.repoId),
  ).toEqual({ last_error: 'net.timeout', network_error: 1 });
});

it('L20 AC 30: retain a cached fallback until the overlapping repository refresh finishes', async () => {
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready = false;
  let stale = false;
  const f = fixture(async (_req, path) => {
    if (path.endsWith('/actions/runs')) {
      ready = true;
      await pending;
      return Response.json({ workflow_runs: [] });
    }
    return stale ? new Response(null, { status: 503 }) : Response.json([]);
  });
  const issues = () => f.events.poll(f.repoId, 'issues');
  await issues();
  const job = () =>
    f.db.conn
      .prepare('select state from sync_jobs where id=?')
      .pluck()
      .get('forge:' + f.repoId);
  const changes: unknown[] = [];
  f.domainBus.on('sync_job.changed', () => changes.push(job()));
  const peer = f.events.poll(f.repoId, 'pipelines');
  try {
    await expect.poll(() => ready).toBe(true);
    stale = true;
    await issues();
    expect(changes).toEqual(['running']);
  } finally {
    release();
    await peer;
  }
  expect.soft(changes).toEqual(['running', 'failing']);
  stale = false;
  await issues();
  expect(changes).toEqual(['running', 'failing', 'running', 'idle']);
});

it('L20 AC 30: a rejected job start leaves no pending refresh behind', async () => {
  const f = fixture(() => Response.json([]));
  const changes: unknown[] = [];
  f.domainBus.on('sync_job.changed', () =>
    changes.push(
      f.db.conn
        .prepare('select state from sync_jobs where id=?')
        .pluck()
        .get('forge:' + f.repoId),
    ),
  );
  const refresh = () => f.events.poll(f.repoId, 'issues');
  const failed = new Error('fixture cannot begin the job');
  const write = vi.spyOn(f.db, 'write').mockImplementationOnce(() => {
    throw failed;
  });
  try {
    await expect(refresh()).rejects.toBe(failed);
    expect(f.send).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
  } finally {
    write.mockRestore();
  }
  await refresh();
  expect(changes).toEqual(['running', 'idle']);
});

it('R4667: a poll that ends or goes on after its project was removed brings no job back', async () => {
  let removed = false;
  const f = fixture(() => {
    if (!removed) f.db.conn.prepare('delete from repos where id=?').run(f.repoId);
    removed = true;
    return Response.json([]);
  });
  const jobs = () => f.db.conn.prepare('select state from sync_jobs').pluck().all();
  const seen: unknown[] = [];
  f.domainBus.on('sync_job.changed', () => seen.push(jobs()));
  // The four lists of a project are read one after the other.
  await f.events.poll(f.repoId).catch(() => undefined);
  await f.events.poll(f.repoId, 'issues').catch(() => undefined);
  expect(jobs()).toEqual([]);
  expect(seen).toEqual([['running'], []]);
});

it('R4668: a Core that starts settles the jobs that a stopped one left running', () => {
  const f = fixture(() => Response.json([]));
  const insert = f.db.conn.prepare(
    "insert into sync_jobs (id,kind,target_id,state,last_error) values (?,'forge',?,'running',?)",
  );
  const other = f.ids.next('rep');
  f.db.conn
    .prepare(
      `insert into repos (id,path,name,owner,object_format,default_branch,created_at,updated_at)
       values (?,'/other','other','org','sha1','main',0,0)`,
    )
    .run(other);
  const lost = f.ids.next('rep');
  insert.run('forge:' + f.repoId, f.repoId, null);
  insert.run('forge:' + other, other, 'net.unreachable');
  insert.run('forge:' + lost, lost, null);
  const changed: string[] = [];
  f.domainBus.on('sync_job.changed', ({ id }) => changed.push(id));
  f.restart();
  const rows = f.db.conn.prepare('select id,state from sync_jobs').all();
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({ id: 'forge:' + f.repoId, state: 'idle' });
  expect(rows).toContainEqual({ id: 'forge:' + other, state: 'failing' });
  expect(changed.sort()).toEqual(['forge:' + f.repoId, 'forge:' + other, 'forge:' + lost].sort());
});

describe('R4731: a project without a usable account', () => {
  const jobs = (f: ReturnType<typeof fixture>) =>
    f.db.conn.prepare('select state from sync_jobs').pluck().all();
  const bar = (f: ReturnType<typeof fixture>) => {
    const sync = createSyncStatus({ db: f.db, clock: f.clock, owners: [f.sync] });
    sync.setOnline(true);
    return sync.view().sync;
  };
  async function polled() {
    const f = fixture(() => Response.json([]));
    await f.events.poll(f.repoId, 'issues');
    expect(bar(f)).toBe('synced');
    return f;
  }
  const lost = {
    removed: null,
    expired: (f: Awaited<ReturnType<typeof polled>>) => ({
      ...f.target,
      expired: true,
      lost: true,
    }),
  };

  it.each(['removed', 'expired'] as const)('leaves the bar at the start: %s', async (how) => {
    const f = await polled();
    f.resolve.mockImplementation(() => lost[how]?.(f) ?? null);
    f.restart();
    expect(jobs(f)).toEqual([]);
    expect(bar(f)).toBe('none');
  });

  it.each(['removed', 'expired'] as const)('leaves the bar with "Sync now": %s', async (how) => {
    const f = await polled();
    f.resolve.mockImplementation(() => lost[how]?.(f) ?? null);
    const changed: string[] = [];
    f.domainBus.on('sync_job.changed', ({ id }) => changed.push(id));
    expect(f.sync.runNow()).toEqual({ started: 0 });
    expect(changed).toEqual(['forge:' + f.repoId]);
    expect(bar(f)).toBe('none');
  });

  it('leaves the bar when the account expires during the last poll, and comes back', async () => {
    const f = await polled();
    f.send.mockImplementationOnce(async () => {
      f.resolve.mockImplementation(() => ({ ...f.target, expired: true, lost: true }));
      return new Response(null, { status: 401 });
    });
    await expect(f.events.poll(f.repoId, 'issues')).rejects.toBeDefined();
    expect(jobs(f)).toEqual([]);

    f.resolve.mockImplementation(() => ({ ...f.target }));
    await f.events.poll(f.repoId, 'issues');
    expect(jobs(f)).toEqual(['idle']);
  });

  it.each(['out of reach', 'unreadable'])('keeps the job of an account that is %s', async (how) => {
    const f = await polled();
    f.resolve.mockImplementation(() => {
      if (how === 'unreadable') throw new KodaError('vault.locked');
      return { ...f.target, expired: true };
    });
    f.sync.runNow();
    f.restart();
    expect(jobs(f)).toEqual(['idle']);
  });
});

describe('how long a header can stop an account (L20 §5.12, R5756)', () => {
  const HOUR = 3_600_000;
  const limited = (reset: string) => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset });
  const fine = { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000' };

  it('L20 §5.12: a reset time far away stops it for an hour, also after a restart', async () => {
    let headers: Record<string, string> = limited('7999999999999');
    const f = fixture(() => Response.json([], { headers }));
    // A 200 with a list, and a header that a proxy or a server got wrong.
    await f.events.poll(f.repoId, 'issues');
    headers = fine;
    expect(f.projects.status(f.repoId)).toMatchObject({ state: 'rate-limited' });
    f.clock.advance(HOUR + 5_000);
    f.restart();
    expect(f.projects.status(f.repoId)).toMatchObject({ state: 'ok' });
    await f.events.poll(f.repoId, 'issues');
    expect(f.send).toHaveBeenCalledTimes(2);
    const stored = 'select max(rate_reset_at) from forge_sync';
    expect(f.db.conn.prepare(stored).pluck().get()).toBeNull();
  });

  it.each(['7999999999', 'Fri, 31 Dec 2399 23:59:59 GMT'])(
    'L20 §5.12: a Retry-After of %s stops it for an hour too',
    async (value) => {
      const f = fixture(
        () => new Response(null, { status: 429, headers: { 'retry-after': value } }),
      );
      await expect(f.events.poll(f.repoId, 'issues')).rejects.toMatchObject({
        code: 'rpc.rate_limited',
      });
      const { resetAt } = f.projects.status(f.repoId);
      const wait = Date.parse(resetAt ?? '') - f.clock.now();
      expect(wait).toBeGreaterThanOrEqual(HOUR);
      expect(wait).toBeLessThanOrEqual(HOUR + 5_000);
    },
  );

  it('L20 §5.12: a time that was stored before heals when it is read, and the view polls again', async () => {
    const f = fixture((_, path) =>
      path.endsWith('/runs')
        ? Response.json({ workflow_runs: [] }, { headers: fine })
        : Response.json([], { headers: fine }),
    );
    await f.events.poll(f.repoId);
    const before = f.send.mock.calls.length;
    const far = f.clock.now() + 1_000 * HOUR;
    f.db.conn.prepare('update forge_sync set rate_reset_at=?,next_poll_at=?').run(far, far);
    f.restart();
    expect(f.projects.status(f.repoId)).toMatchObject({ state: 'ok' });
    f.visible(f.repoId);
    f.start();
    f.clock.advance(10_000);
    await expect.poll(() => f.send.mock.calls.length).toBeGreaterThan(before);
  });

  it('L20 §5.12: a reset within the hour is obeyed to the end', async () => {
    let headers: Record<string, string> = {};
    const f = fixture(() => Response.json([], { headers }));
    const reset = Math.ceil(f.clock.now() / 1_000) + 3_000;
    headers = limited(String(reset));
    await f.events.poll(f.repoId, 'issues');
    headers = fine;
    f.clock.set(reset * 1_000 - 1);
    expect(f.projects.status(f.repoId)).toMatchObject({ state: 'rate-limited' });
    await f.events.poll(f.repoId, 'issues').catch(() => undefined);
    expect(f.send).toHaveBeenCalledTimes(1);
    f.clock.set(reset * 1_000);
    await f.events.poll(f.repoId, 'issues');
    expect(f.send).toHaveBeenCalledTimes(2);
  });
});

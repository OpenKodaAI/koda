import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, noThreads, pull, setup } from './fixture';

const fixture = setup(migratedTestDb, seedToolRun);
it.each(['cancelled', 'failure', 'success'])(
  'R4028: publish live %s without completing an unfinished head',
  async (conclusion) => {
    let status = 'queued';
    const f = fixture((_request, path) => {
      if (path.endsWith('/pulls/3')) return Response.json(pull);
      if (path.endsWith('/pulls')) return Response.json([pull]);
      if (path === '/graphql')
        return Response.json({
          data: { repository: { pullRequest: { reviewThreads: noThreads } } },
        });
      if (path.endsWith('/check-runs'))
        return Response.json({
          check_runs: [
            {
              id: 1,
              name: 'build',
              status,
              completed_at: status === 'success' ? '2026-01-01T00:01:00Z' : null,
            },
            { id: 2, name: 'test', conclusion, completed_at: at },
          ],
        });
      return Response.json([]);
    });
    const live: string[] = [];
    const persisted: unknown[] = [];
    const completed = () =>
      f.db.conn
        .prepare("select json_extract(payload,'$.state') from events where name='checks.completed'")
        .pluck()
        .all();
    const count = () =>
      f.db.conn.prepare("select count(*) from events where name='checks.completed'").pluck().get();
    f.domainBus.on('checks.updated', (event) => {
      live.push(event.state);
      persisted.push(
        f.db.conn
          .prepare(
            "select json_extract(payload_json,'$.checks[0].status') from forge_objects where kind='pull'",
          )
          .pluck()
          .get(),
      );
    });
    const pending = conclusion === 'success' ? 'running' : 'failing';
    const final = conclusion === 'success' ? 'passing' : 'failing';
    const read = () => f.service.getPull(f.subject, caller);
    await read();
    expect(live).toEqual([pending]);
    expect(count()).toBe(0);
    expect((await f.service.listPulls(f.list, caller)).items[0]?.checks).toMatchObject([
      { status },
      { status: conclusion },
    ]);
    expect(live).toEqual([pending]);
    status = 'in_progress';
    await read();
    expect(live).toEqual([pending, pending]);
    expect(completed()).toEqual([]);
    expect(count()).toBe(0);
    status = 'success';
    await read();
    await f.service.listPulls(f.list, caller);
    await read();
    expect(live).toEqual([pending, pending, final]);
    expect(persisted).toEqual(['queued', 'running', 'success']);
    expect(completed()).toEqual([final]);
    expect(count()).toBe(1);
  },
);

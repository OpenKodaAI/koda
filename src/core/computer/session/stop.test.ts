import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ComputerAction } from '../ports';
import { recoverSessions } from './recover';
import { codeOf, sessionBench, type BenchOptions } from './testing';

const bench = (options?: BenchOptions) => sessionBench(migratedTestDb(), seedToolRun, options);
const key: ComputerAction<void> = {
  class: 'keyboard',
  name: 'key',
  params: {},
  run: (step) => step.input.key({ key: 'a' } as never),
};

describe('a stop', () => {
  it('ends every session, and nothing acts after it returned', async () => {
    const b = bench();
    const [desk, web] = [await b.open('desktop'), await b.open('browser')];
    let release: () => void = () => undefined;
    b.desk.state.before = () => new Promise<void>((resolve) => (release = resolve));
    const work = codeOf(b.sessions.act(desk.id, key));
    await b.settle(
      vi.waitFor(() => expect(b.sessions.machine.live.get(desk.id)?.action?.began).toBe(true)),
    );
    let over = false;
    const ending = b.sessions.endAll('hotkey').then((n) => {
      over = true;
      return n;
    });
    // The caller of the action knows at once; the stop waits for the key that is on its way.
    expect(await work).toBe('computer.ended');
    expect(over).toBe(false);
    release();
    expect(await b.settle(ending)).toBe(2);
    expect(b.desk.calls.map(({ op }) => op)).toEqual(['releaseAll', 'key', 'releaseAll']);
    expect(b.web.closed).toEqual([web.runId]);
    for (const { id } of [desk, web]) expect(b.sessions.get(id)?.endReason).toBe('hotkey');
    expect(b.log.filter(({ type }) => type === 'computer.ended')).toHaveLength(2);
    // The action that ran is in the log before the end, with an outcome nobody claims to know.
    const types = b.log.map(({ type }) => type);
    expect(types.indexOf('computer.action')).toBeLessThan(types.indexOf('computer.ended'));
    expect(b.desk.named('computer.indicator.hide')).toHaveLength(1);
  });

  it('returns within its budget when a page and the driver hang', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    b.desk.state.before = () => new Promise<void>(() => undefined);
    const work = codeOf(b.sessions.act(id, key));
    await b.settle(
      vi.waitFor(() => expect(b.sessions.machine.live.get(id)?.action?.began).toBe(true)),
    );
    const from = b.clock.now();
    expect(await b.settle(b.sessions.endAll('stopped_by_user'))).toBe(1);
    expect(b.clock.now() - from).toBeLessThanOrEqual(1_000);
    expect(await work).toBe('computer.ended');
  });

  it('ends only the sessions of one run when asked', async () => {
    const b = bench();
    const [one, two] = [await b.open('browser'), await b.open('browser')];
    expect(await b.settle(b.sessions.endAll('run_ended', { runId: one.runId }))).toBe(1);
    expect(b.sessions.get(two.id)?.state).toBe('active');
    expect(await b.settle(b.sessions.endAll('run_ended', { hostId: 'hst_1' }))).toBe(0);
  });

  it('is once: a second end keeps the first reason and writes nothing', async () => {
    const b = bench();
    const { id } = await b.open('browser');
    await b.settle(
      Promise.all([b.sessions.end(id, 'stopped_by_user'), b.sessions.end(id, 'completed')]),
    );
    await b.sessions.end(id, 'failed');
    expect(b.sessions.get(id)?.endReason).toBe('stopped_by_user');
    expect(b.log.filter(({ type }) => type === 'computer.ended')).toHaveLength(1);
    expect(await codeOf(b.sessions.end('cus_unknown', 'failed'))).toBe('computer.not_found');
  });

  it('a lost driver ends the desktop session and no browser session', async () => {
    const b = bench();
    const [desk, web] = [await b.open('desktop'), await b.open('browser')];
    b.desk.loseDriver();
    expect(b.sessions.get(desk.id)?.endReason).toBe('failed');
    expect(b.sessions.get(web.id)?.state).toBe('active');
  });

  it('the next run can start when the end told the others', async () => {
    const b = bench();
    const { id } = await b.open('desktop');
    const ended = vi.fn();
    b.sessions.onScreenFree(ended);
    await b.settle(b.sessions.end(id, 'completed'));
    expect(ended).toHaveBeenCalledOnce();
    expect((await b.open('desktop')).state).toBe('active');
  });
});

describe('the next start of the Core', () => {
  it('ends what lived, tells the engine and repeats nothing', async () => {
    const t = migratedTestDb();
    const b = sessionBench(t, seedToolRun);
    const [desk, web, done] = [
      await b.open('desktop'),
      await b.open('browser'),
      await b.open('browser'),
    ];
    await b.settle(b.sessions.end(done.id, 'completed'));
    b.sessions.pause(desk.id, 'user_input');
    const before = b.log.length;
    // A new Core with the same database.
    const next = sessionBench(t, seedToolRun);
    const settled: string[] = [];
    const count = recoverSessions({
      ...next.deps,
      settle: (_tx, session) => void settled.push(session.run_id),
    });
    expect(count).toBe(2);
    expect(settled.sort()).toEqual([desk.runId, web.runId].sort());
    for (const { id } of [desk, web])
      expect(next.sessions.get(id)).toMatchObject({ state: 'ended', endReason: 'failed' });
    expect(next.sessions.get(done.id)?.endReason).toBe('completed');
    expect(next.log.map(({ type }) => type)).toEqual(['computer.ended', 'computer.ended']);
    expect(b.log).toHaveLength(before);
    expect(next.desk.calls).toEqual([]);
    expect((await next.open('desktop')).state).toBe('active');
    expect(recoverSessions({ ...next.deps, settle: () => undefined })).toBe(1);
  });
});

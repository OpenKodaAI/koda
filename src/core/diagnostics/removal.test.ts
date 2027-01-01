import { describe, expect, it, vi } from 'vitest';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import { createLogger, FakeClock, KodaError, type LogRecord } from '../kernel';
import { createRemoval, type RemovalDeps } from './removal';

const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
};
const row = (step: string, ok = true, errorKey?: string): WipeStepResult => ({
  ...{ step, target: 'Ana server', ok },
  ...(errorKey === undefined ? {} : { errorKey }),
});

function setup(over: Partial<RemovalDeps> = {}, answers: { yes?: boolean; wakes?: boolean } = {}) {
  const clock = new FakeClock();
  const order: string[] = [];
  const asked: unknown[] = [];
  const lines: LogRecord[] = [];
  const bridge = {
    call(method: string, params: unknown) {
      order.push(method);
      if (method === 'os.confirm') asked.push(params);
      return Promise.resolve(
        method === 'os.confirm'
          ? { confirmed: answers.yes ?? true }
          : {
              ok: method === 'loginItem.remove' || (answers.wakes ?? true),
              removed: 1,
              method: '',
            },
      );
    },
  } as unknown as RemovalDeps['bridge'];
  const said = (name: string, rows: WipeStepResult[]) =>
    vi.fn(() => {
      order.push(name);
      return Promise.resolve(rows);
    });
  const deps = {
    ...{ clock, bridge, logger: createLogger({ clock, sinks: [(line) => void lines.push(line)] }) },
    activeRuns: () => 0,
    forgetHosts: said('hosts', [row('hosts')]),
    revokeAll: said('secrets', [row('revoke')]),
    wipe: said('data', [row('delete')]),
    ...over,
  };
  return { clock, order, asked, lines, deps, removal: createRemoval(deps) };
}
const all = { wipeData: true, forgetHosts: true };
const ok = (...keys: string[]) => keys.map((key) => ({ key, ok: true }));

describe('removal', () => {
  it('L29 AC 20: asks, and then does each step in its order, the grants before the data', async () => {
    const t = setup();
    expect(await t.removal.prepare(all, 'window')).toEqual({
      steps: ok('wake-timers', 'login-item', 'hosts', 'secrets', 'data'),
    });
    expect(t.order).toEqual([
      ...['os.confirm', 'power.cancelAllWakes', 'loginItem.remove', 'hosts', 'secrets', 'data'],
    ]);
    expect(t.asked).toEqual([
      { titleKey: 'privacy.remove_title', detailKey: 'privacy.remove_and_wipe' },
    ]);
    // The wipe tells what was done before it.
    expect(t.deps.wipe).toHaveBeenCalledWith([row('hosts'), row('revoke')]);
  });

  it('L29 AC 20: without the wipe the data and what opens it stay', async () => {
    const t = setup();
    expect(await t.removal.prepare({ wipeData: false, forgetHosts: false }, 'window')).toEqual({
      steps: ok('wake-timers', 'login-item'),
    });
    expect(t.asked).toMatchObject([{ detailKey: 'privacy.remove_keep_data' }]);
    expect(t.order).toHaveLength(3);
  });

  it('L29 §5.11: a "no" changes nothing', async () => {
    const t = setup({}, { yes: false });
    await expect(t.removal.prepare(all, 'window')).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(t.order).toEqual(['os.confirm']);
  });

  it('L29 §3: with a run at work a window gets app.runs_active, and nobody is asked', async () => {
    const t = setup({ activeRuns: () => 2 });
    await expect(t.removal.prepare(all, 'window')).rejects.toMatchObject({
      ...{ code: 'app.runs_active', messageRef: { params: { count: 2 } } },
    });
    expect(t.order).toEqual([]);
  });

  it('L01 AC 35: the client of the uninstaller is not asked, and a run of this start stops nothing', async () => {
    const t = setup({ activeRuns: () => 1 });
    t.removal.noWindow('uninstaller');
    const { steps } = await t.removal.prepare(
      { wipeData: true, forgetHosts: false },
      'uninstaller',
    );
    expect(steps).toEqual(ok('wake-timers', 'login-item', 'secrets', 'data'));
    expect(t.order).not.toContain('os.confirm');
    // Another client is no uninstaller because one was here.
    await expect(t.removal.prepare(all, 'window')).rejects.toMatchObject({
      code: 'app.runs_active',
    });
  });

  it('L29 §5.11: a step that fails is told, and the others still run', async () => {
    const t = setup(
      {
        forgetHosts: () => Promise.resolve([row('hosts', false, 'host.unreachable')]),
      },
      { wakes: false },
    );
    expect((await t.removal.prepare(all, 'window')).steps).toEqual([
      { key: 'wake-timers', ok: false },
      { key: 'login-item', ok: true },
      { key: 'hosts', ok: false },
      { key: 'secrets', ok: true },
      { key: 'data', ok: true },
    ]);
    expect(JSON.stringify(t.lines)).not.toContain('Ana');
  });

  it('L29 §5.11: access that was not taken back keeps the data, for a second try', async () => {
    const t = setup({
      revokeAll: () => Promise.resolve([row('revoke'), row('revoke', false, 'rpc.timeout')]),
    });
    expect((await t.removal.prepare(all, 'window')).steps.slice(3)).toEqual([
      { key: 'secrets', ok: false },
      { key: 'data', ok: false },
    ]);
    expect(t.deps.wipe).not.toHaveBeenCalled();
  });

  it('L29 §5.11: a grant that only the person can end holds nothing back', async () => {
    const note = row('integrations', false, 'integrations.revoke_manually');
    const t = setup({ revokeAll: () => Promise.resolve([note]) });
    expect((await t.removal.prepare(all, 'window')).steps.slice(3)).toEqual(ok('secrets', 'data'));
  });

  it('L29 §5.11: a step that never answers ends, so that all fit in the 60 seconds', async () => {
    const never = () => new Promise<never>(() => undefined);
    const t = setup({ forgetHosts: never, revokeAll: never });
    const done = t.removal.prepare(all, 'window');
    await settle();
    t.clock.advance(15_000);
    await settle();
    t.clock.advance(15_000);
    expect((await done).steps.slice(2)).toEqual([
      { key: 'hosts', ok: false },
      { key: 'secrets', ok: false },
      { key: 'data', ok: false },
    ]);
  });

  it('L29 §5.11: the data is judged by what the wipe deleted, not by what has a step of its own', async () => {
    const before = row('hosts', false, 'host.unreachable');
    const wiped = (...more: WipeStepResult[]) =>
      setup({
        forgetHosts: () => Promise.resolve([before]),
        // The wipe gives back the rows of the steps before it, and asks main once more.
        wipe: (done) =>
          Promise.resolve([
            ...done,
            { step: 'os', target: 'power.cancelAllWakes', ok: false, errorKey: 'rpc.timeout' },
            ...more,
          ]),
      }).removal.prepare(all, 'window');
    expect((await wiped(row('delete'))).steps.at(-1)).toEqual({ key: 'data', ok: true });
    for (const left of [
      row('delete', false, 'storage.write_failed'),
      { step: 'os', target: 'vault.anchorDelete', ok: false, errorKey: 'rpc.timeout' },
    ])
      expect((await wiped(left)).steps.at(-1)).toEqual({ key: 'data', ok: false });
  });

  it('L29 AC 20: a file that Chromium holds is no failure, and one that a window wrote is', async () => {
    const left = (target: string) =>
      setup({
        wipe: () =>
          Promise.resolve([{ step: 'delete', target, ok: false, errorKey: 'core.internal' }]),
      }).removal.prepare(all, 'window');
    for (const target of ['lockfile', 'Network', 'GPUCache', 'Code Cache', 'DIPS-wal'])
      expect((await left(target)).steps.at(-1), target).toEqual({ key: 'data', ok: true });
    for (const target of ['Local Storage', 'blobs', 'mcp-root', 'Cache of Ana'])
      expect((await left(target)).steps.at(-1), target).toEqual({ key: 'data', ok: false });
  });

  it('L29 §5.11: a wipe that throws is a failed step', async () => {
    const t = setup({ wipe: () => Promise.reject(new KodaError('storage.dir_unavailable')) });
    expect((await t.removal.prepare(all, 'window')).steps.at(-1)).toEqual({
      key: 'data',
      ok: false,
    });
    const none = setup({ forgetHosts: undefined });
    expect((await none.removal.prepare(all, 'window')).steps[2]).toEqual({
      key: 'hosts',
      ok: false,
    });
  });
});

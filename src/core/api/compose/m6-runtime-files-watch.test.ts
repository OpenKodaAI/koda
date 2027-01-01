import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fileDesktop, skillForm } from './m6-runtime-files-fixture';

it('L12 §5.6 / R4050: an idle session checks its skill files without repeating the authority reads', async () => {
  const f = await fileDesktop(() => startFakeProviderServer([...defaultRoutes]));
  await f.t.client.skills.create({ form: { ...skillForm, scope: 'agent', agentId: f.agentId } });
  const a = await f.turn();
  // The one of the system can still report what was written before, and then the check is due.
  vi.spyOn(a.opts.workspace, 'watch').mockReturnValue({
    mode: 'native',
    pollIntervalMs: null,
    [Symbol.dispose]: () => undefined,
  });
  const lease = a.start();
  await lease.beforeTurn(a.runId, new AbortController().signal);
  const authority = vi.spyOn(a.opts, 'valid');
  expect(lease.valid()).toBe(true);
  expect(authority).toHaveBeenCalledTimes(1);
  await lease.afterTurn(a.runId);
  authority.mockClear();
  const prepare = vi.spyOn(f.t.db, 'prepare');
  f.t.clock.advance(2_000 * 50);
  expect(authority).not.toHaveBeenCalled();
  expect(prepare.mock.calls.length).toBeLessThan(50);
  const path = join(a.cwd, '.agents', 'skills', 'koda-map-points', 'SKILL.md');
  writeFileSync(path, 'Edited while the native watcher missed it.');
  f.t.clock.advance(2_000);
  expect(authority).toHaveBeenCalled();
  await expect.poll(() => f.taint.state(a.sessionId)).toBe('tainted');
  await lease.release();
});

it.each(['silent', 'unavailable', 'busy'] as const)(
  'L09 AC 52 / L12 AC 16: preserve an idle skill edit when the watcher is %s',
  async (mode) => {
    const f = await fileDesktop(() => startFakeProviderServer([...defaultRoutes]));
    await f.t.client.skills.create({ form: { ...skillForm, scope: 'agent', agentId: f.agentId } });
    const a = await f.turn();
    let notify: () => void = () => {};
    const dispose = vi.fn();
    const watch = vi
      .spyOn(a.opts.workspace, 'watch')
      .mockImplementation((_root, _options, onEvent) => {
        if (mode === 'unavailable') throw new Error('Watch unavailable');
        notify = () => onEvent({ kind: 'change', path: null });
        return { mode: 'native', pollIntervalMs: null, [Symbol.dispose]: dispose };
      });
    const materialize = vi.spyOn(f.current().skills, 'materialize');
    const lease = a.start();
    await lease.beforeTurn(a.runId, new AbortController().signal);
    await lease.afterTurn(a.runId);
    expect(watch).toHaveBeenCalled();
    const skill = await materialize.mock.results[0]?.value;
    if (!skill) throw new Error('Missing skill lease');
    const probe = vi.spyOn(skill, 'untouched');
    const refresh = vi.spyOn(skill, 'beforeTurn');
    f.t.clock.advance(2_000);
    expect(probe).toHaveReturnedWith(true);
    expect(refresh).not.toHaveBeenCalled();
    const path = join(a.cwd, '.agents', 'skills', 'koda-map-points', 'SKILL.md');
    const original = readFileSync(path, 'utf8');
    expect(f.taint.state(a.sessionId)).toBe('clean');
    writeFileSync(path, original + 'Adjusted.');
    for (let i = 0; i < 40; i++) {
      if (mode === 'busy') notify();
      f.t.clock.advance(50);
    }
    await expect.poll(() => f.taint.state(a.sessionId)).toBe('tainted');
    await expect
      .poll(() => (existsSync(path) ? readFileSync(path, 'utf8') : undefined))
      .toBe(original);
    expect(f.t.db.prepare('select count(*) from skill_external_edits').pluck().get()).toBe(1);
    await lease.release();
    expect(dispose).toHaveBeenCalledTimes(mode === 'unavailable' ? 0 : 1);
    probe.mockClear();
    refresh.mockClear();
    notify();
    f.t.clock.advance(5000);
    expect(probe).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(false);
  },
);

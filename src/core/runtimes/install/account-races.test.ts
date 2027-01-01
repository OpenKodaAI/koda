import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { caller } from './fixture';
import { hostLogin } from './host-signin.testing';

type Host = Awaited<ReturnType<typeof hostLogin>>;

async function delayedProbe(f: Host, signedIn: boolean) {
  let finish!: () => void;
  f.probe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ signedIn, models: 0, listing: [] });
      }),
  );
  const pending = f.installs.service.probe({ credentialId: f.credentialId }, caller);
  await f.tick(0);
  expect(finish).toBeTypeOf('function');
  return async () => {
    finish();
    await expect(pending).rejects.toMatchObject({ code: 'db.conflict' });
  };
}

it('L05 §5.5 a successful terminal exit supersedes a pending test of the old login', async () => {
  const f = await hostLogin(migratedTestDb());
  f.installs.expired(f.credentialId);
  await f.start();
  const finish = await delayedProbe(f, false);
  f.finish(0);
  await f.tick(0);
  expect(f.probe).toHaveBeenCalledTimes(3);
  await finish();
  expect(f.installs.facts(f.credentialId, f.hostId).credentialId).toBe(f.credentialId);
});

it.each(['lookup', 'recheck'])(
  'L05 §4.2 uninstall during %s invalidates pending probes on just one host even after the same binary returns',
  async (phase) => {
    const f = await hostLogin(migratedTestDb());
    const { service } = f.installs;
    const other = f.deps.ids.next('hst');
    f.deps.remote = () => f.machine;
    const otherLogin = (
      await service.addLogin({ runtime: 'codex', hostId: other, isolated: true }, caller)
    ).value;
    const finish = await delayedProbe(f, true);
    const target = { hostId: f.hostId, kind: 'codex' } as const;
    const find = f.machine.executable;
    const executable = vi.spyOn(f.machine, 'executable');
    if (phase === 'recheck') executable.mockImplementationOnce(find);
    executable.mockImplementationOnce(() => {
      throw new KodaError('runtime.not_installed');
    });
    const missing = (await service.detect(target, caller)).value;
    executable.mockRestore();
    expect(missing).toMatchObject([
      { installed: false, credentials: [{ id: f.credentialId, status: 'error' }] },
    ]);
    expect(f.installs.facts(otherLogin.credentialId, other).hostId).toBe(other);
    // Detection tests the returned installation. The result from before the removal stays void.
    f.probe.mockResolvedValueOnce({ signedIn: false, models: 0, listing: [] });
    await service.detect(target, caller);
    await finish();
    expect(
      (await service.list({ hostId: f.hostId }, caller)).find((r) => r.kind === 'codex')
        ?.credentials,
    ).toMatchObject([{ id: f.credentialId, status: 'signed-out' }]);
    expect(f.probe).toHaveBeenCalledTimes(4);
  },
);

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESTORE_REQUEST_FILE } from '@koda/contracts/restore-request';
import { openMemory } from './memory';
import { GoBack, readRecovery } from './recovery';

const NOW = Date.UTC(2026, 6, 1, 12);
const COPY = 'pre-update-1.4.0-20260620T080910123Z.db';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'koda-back-'));
  mkdirSync(join(dir, 'backups'));
  writeFileSync(join(dir, 'backups', COPY), 'a copy');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const build = { channel: 'stable', buildDate: '2026-06-20T00:00:00.000Z' } as const;
async function rig(
  appVersion = '1.5.0',
  says = { confirm: true, steps: 'quit' as 'quit' | 'stay' },
) {
  const memory = await openMemory({ dataDir: dir, appVersion, build, log: () => undefined });
  const did = { steps: vi.fn(), failed: vi.fn(), restart: vi.fn(), quit: vi.fn() };
  const goBack = new GoBack({
    ...{ dataDir: dir, appVersion, memory, now: () => NOW, log: () => undefined },
    confirm: () => Promise.resolve(says.confirm),
    steps: (version, first) => (did.steps(version, first), Promise.resolve(says.steps)),
    failed: () => Promise.resolve(void did.failed()),
    restartCore: did.restart,
    quit: did.quit,
  });
  return { memory, goBack, did };
}
const request = () => join(dir, RESTORE_REQUEST_FILE);
const kept = () => {
  rmSync(request());
  writeFileSync(join(dir, 'backups/rolled-back-1.5.0-20260701T120000000Z.db'), 'the data left');
};

describe('the way back', () => {
  it('L29 AC 14: is the newest copy of an earlier version', () => {
    const add = (name: string) => writeFileSync(join(dir, 'backups', name), '1234');
    add('pre-update-1.3.0-20260501T080910123Z.db');
    add('pre-update-1.6.0-20260625T080910123Z.db');
    add('pre-update-../../x-20260625T080910123Z.db'.replaceAll('/', '_'));
    add('daily-20260626.db');
    expect(readRecovery(dir, '1.5.0')).toEqual({
      ...{ version: '1.5.0', previousVersion: '1.4.0', backupBytes: 6, backup: COPY },
      updatedAt: '2026-06-20T08:09:10.123Z',
    });
    expect(readRecovery(dir, '1.4.0')?.previousVersion).toBe('1.3.0');
    expect(readRecovery(dir, '1.3.0')).toBeUndefined();
    // The earlier app over newer data: it can open its own and older copies only.
    expect(readRecovery(dir, '1.4.0', '1.5.0')?.previousVersion).toBe('1.4.0');
    expect(readRecovery(join(dir, 'none'), '1.5.0')).toBeUndefined();
  });

  it('L29 AC 14: leaves the request for the Core and does not offer that version again', async () => {
    const { goBack, memory, did } = await rig();
    await goBack.request('1.4.0');
    expect(JSON.parse(readFileSync(request(), 'utf8'))).toEqual({
      ...{ op: 'go-back', backup: COPY, leaving: '1.5.0' },
      requestedAt: '2026-07-01T12:00:00.000Z',
    });
    expect(memory.rolledBackFrom).toBe('1.5.0');
    // The Core cannot run with the earlier data: the person gets the steps, and Koda ends.
    await goBack.wentBack();
    expect(did.steps).toHaveBeenCalledWith('1.4.0', true);
    expect(did.quit).toHaveBeenCalledOnce();
    // Later this version starts once more, without the earlier one.
    const later = await rig();
    await later.goBack.wentBack();
    expect(later.did.steps).toHaveBeenCalledWith('1.4.0', false);
    expect(later.memory.rolledBackFrom).toBe('1.5.0');
    // A check of this version meanwhile keeps it, and the next version clears it.
    await later.memory.accepted('stable', 1_900_000_000);
    expect((await rig('1.4.0')).memory.rolledBackFrom).toBe('1.5.0');
    expect((await rig('1.6.0')).memory.rolledBackFrom).toBeUndefined();
  });

  it('L29 AC 14: asks first, and a no or another version changes nothing', async () => {
    const { goBack, memory } = await rig('1.5.0', { confirm: false, steps: 'quit' });
    await expect(goBack.request('1.4.0')).rejects.toMatchObject({ code: 'rpc.cancelled' });
    await expect(goBack.request('1.3.0')).rejects.toMatchObject({ code: 'update.no_recovery' });
    expect(existsSync(request())).toBe(false);
    expect(memory.rolledBackFrom).toBeUndefined();
  });

  it('L29 AC 14: a person can keep this version, with the earlier data', async () => {
    const { goBack, memory, did } = await rig('1.5.0', { confirm: true, steps: 'stay' });
    await goBack.request('1.4.0');
    await goBack.wentBack();
    expect(existsSync(request())).toBe(false);
    expect(memory.rolledBackFrom).toBeUndefined();
    expect(did.restart).toHaveBeenCalledOnce();
  });

  it('L29 §6: a request that the Core could not follow is told, and the update is offered', async () => {
    const { goBack, memory, did } = await rig();
    await goBack.request('1.4.0');
    rmSync(request());
    await goBack.coreReady();
    expect(did.failed).toHaveBeenCalledOnce();
    expect(did.steps).not.toHaveBeenCalled();
    expect(memory.rolledBackFrom).toBeUndefined();
    await goBack.coreReady();
    expect(did.failed).toHaveBeenCalledOnce();
  });

  it('L29 AC 14: a Core that can use the earlier data runs on', async () => {
    const same = await rig();
    await same.goBack.request('1.4.0');
    kept();
    await same.goBack.coreReady();
    expect(same.did.steps).toHaveBeenCalledWith('1.4.0', true);
    // The earlier app was there already.
    const earlier = await rig('1.4.0');
    await earlier.goBack.request('1.4.0', '1.5.0');
    kept();
    await earlier.goBack.coreReady();
    expect(earlier.did.steps).not.toHaveBeenCalled();
    expect(earlier.memory.rolledBackFrom).toBe('1.5.0');
  });
});

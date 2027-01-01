import { describe, expect, it, vi } from 'vitest';
import { KodaError, type KodaErrorCode } from '../../kernel';
import type { HostLink } from '../ports';
import { createPlaceCheck } from './place';
import type { HostRow } from './rows';

const link = { hostId: 'hst_1' } as HostLink;
const { signal } = new AbortController();

function check(row: Partial<HostRow>, answer: () => Promise<boolean>, keeps = true) {
  const isThere = vi.fn(answer);
  const rows = {
    find: () => ({ core_version: '1.0.0', cleanup_pending: false, ...row }) as HostRow,
  };
  const place = createPlaceCheck({ rows, isThere, keeps: () => keeps, logger: { info: vi.fn() } });
  return { isThere, done: place.check(link, signal) };
}
const fails = (code: KodaErrorCode) => () => Promise.reject(new KodaError(code));

describe('L24b §5.23.1: whether the machine is the one with the Koda of this desktop', () => {
  it('R5432: asks a person only when the host says that nothing is there', async () => {
    await expect(check({}, async () => true).done).resolves.toBeUndefined();
    await expect(check({}, async () => false).done).rejects.toMatchObject({
      ...{ code: 'host.place_changed', event: 'needs-user' },
    });
    await expect(
      check({ cleanup_pending: true }, async () => false, false).done,
    ).rejects.toMatchObject({ code: 'host.place_changed' });
  });

  it('R5432: a link that breaks in the middle of the question is a lost link', async () => {
    for (const code of ['host.offline', 'host.unreachable'] as const)
      await expect(check({}, fails(code)).done).rejects.toMatchObject({ code });
  });

  it('R5432: a host that answers and cannot say is not taken for another one', async () => {
    await expect(check({}, fails('host.install_failed')).done).resolves.toBeUndefined();
  });

  it('R5432: a host where nothing of this desktop goes on is not asked', async () => {
    const free = check({}, async () => false, false);
    await free.done;
    const none = check({ core_version: null, cleanup_pending: true }, async () => false);
    await none.done;
    expect(free.isThere).not.toHaveBeenCalled();
    expect(none.isThere).not.toHaveBeenCalled();
  });
});

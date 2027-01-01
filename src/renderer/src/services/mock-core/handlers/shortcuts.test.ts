import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { createMockCore } from '..';

const core = () => createMockCore({ params: new URLSearchParams('live=off') });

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

describe('mock settings.shortcuts / settings.setShortcut (L26 §5.4)', () => {
  it('lists the whole catalogue, the global group included, with no overrides', async () => {
    const rows = await core().client.settings.shortcuts({});
    expect(rows.some((row) => row.group === 'global')).toBe(true);
    expect(rows.every((row) => row.keys === null)).toBe(true);
  });

  it('stores an override, rejects a conflict, and replaces it on request', async () => {
    const mock = core();
    const set = await mock.client.settings.setShortcut({ id: 'new-tab', keys: ['mod', 'J'] });
    expect(set.value.shortcut.keys).toEqual(['mod', 'J']);

    const conflict = await failure(
      mock.client.settings.setShortcut({ id: 'new-chat', keys: ['mod', 'J'] }),
    );
    expect(conflict.code).toBe('shortcut.conflict');

    const replaced = await mock.client.settings.setShortcut({
      id: 'new-chat',
      keys: ['mod', 'J'],
      replace: true,
    });
    expect(replaced.value.conflicts).toEqual(['new-tab']);
    const rows = await mock.client.settings.shortcuts({});
    expect(rows.find((row) => row.id === 'new-tab')?.keys).toEqual([]);

    await mock.client.settings.setShortcut({ id: 'new-chat', keys: null });
    const after = await mock.client.settings.shortcuts({});
    expect(after.find((row) => row.id === 'new-chat')?.keys).toBeNull();
  });

  it('refuses an unknown shortcut id', async () => {
    const error = await failure(
      core().client.settings.setShortcut({ id: 'nope', keys: ['mod', 'J'] }),
    );
    expect(error.code).toBe('shortcut.invalid');
  });
});

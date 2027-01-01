import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { connectSidebarFlags } from './connect-flags';
import { effectiveUnread, resetSidebarStore, useSidebarStore } from './sidebar-store';

const DM = 'dm-nova';
const KEY = `conversation:${DM}`;
const CORE_DM = fixtureId('cnv', DM);

let harness: Harness;
let disconnect: () => void;
const store = () => useSidebarStore.getState();
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  resetSidebarStore();
  harness = createHarness({ target: 'web' });
  setDataLayerForTests(harness.layer);
  disconnect = connectSidebarFlags();
  await flush();
});

afterEach(() => {
  disconnect();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
  localStorage.clear();
});

describe('sidebar conversation flags live in the Core (L30 §5.9 row 24)', () => {
  it('pinning and muting a conversation send conversations.update and show in the sidebar', async () => {
    store().togglePinned(KEY);
    await flush();
    expect(store().pinned[KEY]).toBe(true);
    store().toggleMuted(KEY);
    await flush();
    expect(harness.callsTo('conversations.update').map((call) => call.input)).toMatchObject([
      { id: CORE_DM, pinned: true },
      { id: CORE_DM, muted: true },
    ]);
    expect(store().muted[KEY]).toBe(true);
    const row = harness.core.state.conversations.get(CORE_DM);
    expect(row?.pinned).toBe(true);
  });

  it('read state comes from the Core unread count', async () => {
    store().setRead(DM, true);
    await flush();
    expect(harness.callsTo('conversations.markRead')).toHaveLength(1);
    expect(effectiveUnread(DM, 3, store().readOverride)).toBe(0);
    store().setRead(DM, false);
    await flush();
    expect(harness.callsTo('conversations.markUnread')).toHaveLength(1);
    expect(effectiveUnread(DM, 0, store().readOverride)).toBe(1);
  });

  it('archive and its undo are conversations.archive and conversations.reopen', async () => {
    store().archive(KEY);
    await flush();
    expect(store().archived[KEY]).toBe(true);
    store().unarchive(KEY);
    await flush();
    expect(harness.callsTo('conversations.archive')).toHaveLength(1);
    expect(harness.callsTo('conversations.reopen')).toHaveLength(1);
    expect(store().archived[KEY]).toBeUndefined();
  });

  it('a failed write snaps back and shows one toast', async () => {
    setDataLayerForTests(undefined);
    disconnect();
    harness = createHarness({ target: 'web', params: 'live=off&fail=conversations.update' });
    setDataLayerForTests(harness.layer);
    disconnect = connectSidebarFlags();
    await flush();
    store().togglePinned(KEY);
    await flush();
    expect(store().pinned[KEY]).toBeUndefined();
    expect(harness.toasts).toHaveLength(1);
  });

  it('repository flags stay on this device', async () => {
    store().togglePinned('repo:acme-web');
    await flush();
    expect(store().pinned['repo:acme-web']).toBe(true);
    expect(harness.callsTo('conversations.update')).toHaveLength(0);
    const saved = JSON.parse(localStorage.getItem('koda.sidebar') ?? '{}') as {
      version: number;
      state: { repoFlags: { pinned: Record<string, true> }; pinned?: unknown };
    };
    expect(saved.version).toBe(2);
    expect(saved.state.repoFlags.pinned).toEqual({ 'repo:acme-web': true });
    expect(saved.state.pinned).toBeUndefined();
  });

  it('L30 AC 17: a v1 value is migrated through the Core once and rewritten as v2', async () => {
    localStorage.setItem(
      'koda.sidebar',
      JSON.stringify({
        version: 1,
        state: {
          sections: null,
          expanded: {},
          pinned: { [KEY]: true, 'repo:acme-web': true },
          muted: { 'conversation:launch': true },
          archived: { 'conversation:dm-bolt': true },
          readOverride: { [DM]: 'read' },
          unreadOnly: true,
        },
      }),
    );
    await useSidebarStore.persist.rehydrate();
    await flush();
    const paths = harness.calls
      .map((call) => call.path)
      .filter((path) => path.startsWith('conversations.') && path !== 'conversations.list');
    expect(paths.sort()).toEqual(
      [
        'conversations.archive',
        'conversations.markRead',
        'conversations.update',
        'conversations.update',
      ].sort(),
    );
    const saved = JSON.parse(localStorage.getItem('koda.sidebar') ?? '{}') as {
      version: number;
      state: Record<string, unknown>;
    };
    expect(saved.version).toBe(2);
    expect(saved.state).toMatchObject({
      unreadOnly: true,
      repoFlags: { pinned: { 'repo:acme-web': true } },
    });
    expect(saved.state['muted']).toBeUndefined();
    await useSidebarStore.persist.rehydrate();
    await flush();
    expect(harness.callsTo('conversations.archive')).toHaveLength(1);
  });
});

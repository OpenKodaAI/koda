import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureId } from '../mock-core';
import {
  BANNER_DELAY_MS,
  DataLayerProvider,
  useCommand,
  useQuery,
  usePagedQuery,
  useReconnectingBanner,
} from './hooks';
import { useBlobUrl } from '../use-blob-url';
import { createHarness, type Harness } from './test-harness';

const nova = fixtureId('agt', 'nova');

function wrapperFor(h: Harness) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <DataLayerProvider layer={h.layer}>{children}</DataLayerProvider>;
  };
}

const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('hooks (L30 §3)', () => {
  it('L30 AC 27: reads 600 KiB with one object URL, hides a revoked URL on lock and fetches afresh on unlock', async () => {
    const h = createHarness({ target: 'pwa' });
    const blobId = 'blb_' + 'a'.repeat(64);
    h.core.state.files.store(
      { name: 'photo.jpg', mime: 'image/jpeg', blobId, bytes: new Uint8Array(600 * 1024) },
      'preview',
    );
    let count = 0;
    const create = vi.fn(() => 'blob:photo-' + ++count),
      revoke = vi.fn();
    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: create },
      revokeObjectURL: { configurable: true, value: revoke },
    });
    await flush();
    const hook = renderHook(() => useBlobUrl('koda-blob://' + blobId), { wrapper: wrapperFor(h) });
    await flush();
    expect(hook.result.current.url).toBe('blob:photo-1');
    expect(h.callsTo('blobs.read')).toHaveLength(3);
    act(() => h.layer.connection.setState('locked'));
    expect(revoke).toHaveBeenCalledWith('blob:photo-1');
    expect(hook.result.current.url).toBeUndefined();
    act(() => h.layer.connection.setState('ready'));
    await flush();
    expect(hook.result.current.url).toBe('blob:photo-2');
    hook.unmount();
    h.layer.dispose();
    h.core.dispose();
  });
  it('retries the paged entry without a second subscription', async () => {
    const h = createHarness();
    const hook = renderHook(() => usePagedQuery('skills.list', { limit: 10 }), {
      wrapper: wrapperFor(h),
    });
    await flush();
    expect(h.callsTo('skills.list')).toHaveLength(1);
    await act(() => hook.result.current.refetch());
    await flush();
    expect(h.callsTo('skills.list')).toHaveLength(2);
    expect(hook.result.current.status).toBe('ready');
    hook.unmount();
    h.layer.dispose();
    h.core.dispose();
  });

  it('L30 AC 6: two components with useQuery(agents.get) produce one request', async () => {
    const h = createHarness();
    await flush();
    const wrapper = wrapperFor(h);
    const a = renderHook(() => useQuery('agents.get', { id: nova }), { wrapper });
    const b = renderHook(() => useQuery('agents.get', { id: nova }), { wrapper });
    await flush();
    expect(h.callsTo('agents.get')).toHaveLength(1);
    expect(a.result.current.status).toBe('ready');
    expect(b.result.current.data?.id).toBe(nova);
    a.unmount();
    b.unmount();
    const c = renderHook(() => useQuery('agents.get', { id: nova }), { wrapper });
    expect(c.result.current.status).toBe('ready');
    await flush();
    expect(h.callsTo('agents.get')).toHaveLength(1);
  });

  it('useQuery select maps the data', async () => {
    const h = createHarness();
    await flush();
    const { result } = renderHook(
      () => useQuery('agents.get', { id: nova }, { select: (agent) => agent.name }),
      { wrapper: wrapperFor(h) },
    );
    await flush();
    expect(result.current.data).toBe('Nova');
  });

  it('useCommand reports pending, then saved for 1.5 s', async () => {
    const h = createHarness();
    await flush();
    const { result } = renderHook(() => useCommand('agents.pause'), { wrapper: wrapperFor(h) });
    await act(async () => {
      await result.current.run({ id: nova });
    });
    expect(result.current.state).toBe('saved');
    await flush(1_500);
    expect(result.current.state).toBe('idle');
  });

  it('L30 AC 14: no banner for a reconnect under 1 s; a banner for one that takes 1.5 s', async () => {
    const h = createHarness();
    await flush();
    const { result } = renderHook(() => useReconnectingBanner(), { wrapper: wrapperFor(h) });
    expect(result.current).toBe(false);

    act(() => h.transport.close());
    await flush(BANNER_DELAY_MS - 100);
    expect(result.current).toBe(false);
    act(() => h.transport.open(h.client, 2));
    await flush(1_000);
    expect(result.current).toBe(false);

    act(() => h.transport.close());
    await flush(1_500);
    expect(result.current).toBe(true);
    act(() => h.transport.open(h.client, 3));
    await flush(100);
    expect(result.current).toBe(false);
  });

  it('L30 AC 14: ?fail=core keeps the mock transport reconnecting, so the banner shows', async () => {
    const { createMockTransport } = await import('../mock-core');
    const { DataLayer } = await import('./data-layer');
    const transport = createMockTransport({ params: new URLSearchParams('fail=core') });
    const layer = new DataLayer({
      transport,
      target: 'web',
      newId: () => '01JM0CK0000000000000000001',
    });
    layer.start();
    const { result } = renderHook(() => useReconnectingBanner(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DataLayerProvider layer={layer}>{children}</DataLayerProvider>
      ),
    });
    expect(layer.connection.current.state).toBe('connecting');
    await flush(1_500);
    expect(layer.connection.current.state).toBe('reconnecting');
    expect(result.current).toBe(true);
  });
});

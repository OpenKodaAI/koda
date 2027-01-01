import { describe, expect, it } from 'vitest';
import type { CoreToMainMessage } from '@koda/contracts/host-bridge';
import { FakeClock, KodaError } from '../kernel';
import { bridgeKeyWrapper, createBridgeClient } from './host-bridge';

function setup() {
  const clock = new FakeClock();
  const sent: CoreToMainMessage[] = [];
  const bridge = createBridgeClient({ clock, post: (m) => sent.push(m) });
  const lastId = (): number => {
    const last = sent.at(-1);
    if (last?.type !== 'call') throw new Error('no call sent');
    return last.id;
  };
  return { clock, sent, bridge, lastId };
}

describe('HostBridge client (L01 §3.6)', () => {
  it('sends calls with increasing correlation ids and resolves each with its own reply', async () => {
    const { bridge, sent } = setup();
    const a = bridge.call('os.environment', {});
    const b = bridge.call('vault.backend', {});
    expect(sent.map((m) => (m.type === 'call' ? [m.id, m.method] : null))).toEqual([
      [1, 'os.environment'],
      [2, 'vault.backend'],
    ]);
    bridge.handleReply({
      type: 'reply',
      id: 2,
      ok: true,
      result: { backend: 'gnome_libsecret', asyncAvailable: true },
    });
    bridge.handleReply({
      type: 'reply',
      id: 1,
      ok: true,
      result: { systemLanguages: ['pt-BR'], reducedMotion: false },
    });
    await expect(a).resolves.toEqual({ systemLanguages: ['pt-BR'], reducedMotion: false });
    await expect(b).resolves.toEqual({ backend: 'gnome_libsecret', asyncAvailable: true });
    expect(bridge.pending()).toBe(0);
  });

  it('L01 AC 31: a call the fake main never answers fails core.host_timeout after 10 s', async () => {
    const { bridge, clock } = setup();
    const call = bridge.call('os.showItemInFolder', { path: '/tmp/x' });
    const settled = call.catch((error: unknown) => error);
    clock.advance(9_999);
    expect(bridge.pending()).toBe(1);
    clock.advance(1);
    expect(await settled).toMatchObject({ code: 'core.host_timeout', retryable: true });
    expect(bridge.pending()).toBe(0);
  });

  it('puts no timeout on dialogs, which wait for the person', async () => {
    const { bridge, clock, lastId } = setup();
    const call = bridge.call('os.pickFolder', {});
    clock.advance(600_000);
    expect(bridge.pending()).toBe(1);
    bridge.handleReply({ type: 'reply', id: lastId(), ok: true, result: { path: null } });
    await expect(call).resolves.toEqual({ path: null });
  });

  it("fails with main's own code, and refuses a result outside the schema", async () => {
    const { bridge, lastId } = setup();
    const blocked = bridge.call('os.openExternal', { url: 'file:///tmp/x', source: 'link' });
    bridge.handleReply({
      type: 'reply',
      id: lastId(),
      ok: false,
      error: new KodaError('net.blocked_scheme').toJSON(),
    });
    await expect(blocked).rejects.toMatchObject({ code: 'net.blocked_scheme' });
    const odd = bridge.call('os.environment', {});
    bridge.handleReply({ type: 'reply', id: lastId(), ok: true, result: { nope: 1 } });
    await expect(odd).rejects.toMatchObject({ code: 'core.internal' });
  });

  it('validates params before sending, and fails every open call when main goes away', async () => {
    const { bridge, sent } = setup();
    await expect(bridge.call('os.openExternal', { url: '', source: 'link' })).rejects.toMatchObject(
      { code: 'core.internal' },
    );
    expect(sent).toHaveLength(0);
    const open = bridge.call('vault.backend', {});
    bridge.failAll(new KodaError('core.host_timeout'));
    await expect(open).rejects.toMatchObject({ code: 'core.host_timeout' });
  });

  it('wraps the vault key through vault.wrap / vault.unwrap (L03 §5.1)', async () => {
    const { bridge, lastId, sent } = setup();
    const wrapper = bridgeKeyWrapper(bridge);
    const wrapped = wrapper.wrap('a2V5');
    bridge.handleReply({ type: 'reply', id: lastId(), ok: true, result: { wrapped: 'd3JhcA==' } });
    await expect(wrapped).resolves.toBe('d3JhcA==');
    const key = wrapper.unwrap('d3JhcA==');
    bridge.handleReply({ type: 'reply', id: lastId(), ok: true, result: { key: 'a2V5' } });
    await expect(key).resolves.toBe('a2V5');
    await expect(wrapper.unwrap('')).rejects.toMatchObject({ code: 'vault.unreadable' });
    expect(sent.map((m) => (m.type === 'call' ? m.method : m.type))).toEqual([
      'vault.wrap',
      'vault.unwrap',
    ]);
  });
});

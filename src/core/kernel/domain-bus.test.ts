import { describe, expect, it, vi } from 'vitest';
import { EVENT_CATALOGUE, type EventName } from '@koda/contracts/events';
import { isKodaError } from './errors';
import { createDomainBus, isBusEventName } from './domain-bus';

const CREDENTIAL = 'crd_01J0000000000000000000000A' as const;

describe('domain bus (M2 breakdown §2.3)', () => {
  it('carries exactly the bus-only events of the catalogue', () => {
    for (const name of Object.keys(EVENT_CATALOGUE) as EventName[])
      expect(isBusEventName(name), name).toBe(EVENT_CATALOGUE[name].stored !== true);
    expect(isBusEventName('usage_window.updated')).toBe(true);
    expect(isBusEventName('provider.credential_failed')).toBe(false);
    expect(isBusEventName('nope.nothing')).toBe(false);
  });

  it('L05 AC 25: publishes the original CLI root on exit through the local bus', () => {
    for (const name of [
      'runtime.process_started',
      'runtime.process_exited',
      'runtime.usage_reported',
      'runtime.rate_limit_reported',
    ])
      expect(isBusEventName(name)).toBe(true);
    const bus = createDomainBus(),
      seen = vi.fn();
    bus.on('runtime.process_exited', seen);
    const event = {
      sessionId: 'ses_01J0000000000000000000000A',
      agentId: 'agt_01J0000000000000000000000A',
      code: 0,
      signal: null,
      cwd: '/work',
    } as const;
    bus.emit('runtime.process_exited', event);
    expect(seen).toHaveBeenCalledWith(event);
  });

  it('delivers a valid payload to every handler', () => {
    const bus = createDomainBus();
    const seen = vi.fn();
    bus.on('usage_window.updated', seen);
    const payload = { credentialId: CREDENTIAL, windowKey: 'credits', used: 0.5, resetsAt: null };
    bus.emit('usage_window.updated', payload);
    expect(seen).toHaveBeenCalledWith(payload);
  });

  it('refuses a payload outside its schema before any handler runs, naming paths only', () => {
    const bus = createDomainBus();
    const seen = vi.fn();
    bus.on('usage_window.updated', seen);
    let thrown: unknown;
    try {
      bus.emit('usage_window.updated', {
        credentialId: CREDENTIAL,
        windowKey: 'credits',
        used: 7,
        resetsAt: null,
        secret: 'sk-live-should-not-appear',
      } as never);
    } catch (error) {
      thrown = error;
    }
    expect(isKodaError(thrown) && thrown.code).toBe('core.internal');
    expect(String(isKodaError(thrown) ? thrown.detail : '')).not.toContain('sk-live');
    expect(seen).not.toHaveBeenCalled();
  });

  it('reports a throwing handler and still runs the others', () => {
    const onError = vi.fn();
    const bus = createDomainBus(onError);
    const after = vi.fn();
    bus.on('catalogue.refreshed', () => {
      throw new Error('boom');
    });
    bus.on('catalogue.refreshed', after);
    bus.emit('catalogue.refreshed', { source: 'remote', changedModels: 1, newPriceVersions: 0 });
    expect(onError).toHaveBeenCalledOnce();
    expect(after).toHaveBeenCalledOnce();
  });
});

import type { Provider } from '@/domain';
import { providerAction, shortUrl, statusLine, unavailableReason } from './status';

const provider = (patch: Partial<Provider>): Provider => ({
  id: 'p',
  brand: 'openai',
  name: 'P',
  description: '',
  status: 'connected',
  auth: 'api-key',
  usage: [],
  credentials: [],
  usageState: 'not-applicable',
  enabled: true,
  removable: false,
  maxInFlight: 4,
  maxConcurrentRuns: 4,
  models: [],
  ...patch,
});

describe('statusLine', () => {
  it('names the plan, the key or the local address', () => {
    expect(
      statusLine(
        provider({
          auth: 'subscription',
          plan: { name: 'Max 20x', monthlyUsd: null, nameSource: 'user' },
        }),
      ),
    ).toEqual({
      key: 'plan',
      values: { plan: 'Max 20x' },
    });
    expect(statusLine(provider({ auth: 'subscription' })).key).toBe('subscription');
    expect(statusLine(provider({ maskedKey: 'sk-…4f2a' })).values).toEqual({ key: 'sk-…4f2a' });
    expect(
      statusLine(provider({ auth: 'local', baseUrl: 'http://localhost:11434/' })).values,
    ).toEqual({ url: 'localhost:11434' });
  });

  it('flags a rejected key and says when not connected', () => {
    expect(statusLine(provider({ status: 'error' }))).toMatchObject({
      key: 'error',
      tone: 'danger',
    });
    expect(statusLine(provider({ status: 'disconnected' })).key).toBe('notConnected');
  });
});

describe('providerAction', () => {
  it('connects, fixes, or counts enabled models', () => {
    expect(providerAction(provider({ status: 'disconnected' }))).toEqual({ kind: 'connect' });
    expect(providerAction(provider({ status: 'error' }))).toEqual({ kind: 'fix' });
    const models = [{ enabled: true }, { enabled: false }] as Provider['models'];
    expect(providerAction(provider({ models }))).toEqual({ kind: 'models', on: 1 });
  });
});

describe('unavailableReason', () => {
  it('explains why a model cannot be picked', () => {
    expect(unavailableReason({ enabled: true }, { status: 'connected' })).toBeNull();
    expect(unavailableReason({ enabled: false }, { status: 'connected' })).toBe('off');
    expect(unavailableReason({ enabled: true }, { status: 'error' })).toBe('error');
    expect(unavailableReason({ enabled: true }, { status: 'disconnected' })).toBe('notConnected');
    expect(unavailableReason({ enabled: true }, undefined)).toBe('notConnected');
  });
});

describe('shortUrl', () => {
  it('drops the scheme and trailing slash', () => {
    expect(shortUrl('https://api.x.ai/v1/')).toBe('api.x.ai/v1');
    expect(shortUrl(undefined)).toBe('');
  });
});

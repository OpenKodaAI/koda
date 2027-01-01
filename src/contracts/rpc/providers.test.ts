import { describe, expect, it } from 'vitest';
import { resolveMeta } from '../procedure-meta';
import { capabilities, meta } from './meta';
import {
  ModelProfilePatchSchema,
  ProfileResultSchema,
  SetDefaultInputSchema,
  TestInputSchema,
  TestResultSchema,
  providersContract,
  setDefaultAccess,
} from './providers';

const MODEL = 'prv_01J0000000000000000000000A:gpt-5';
const CRED = 'crd_01J0000000000000000000000A';
const FORM = 'sfm_01J0000000000000000000000A';

const providerPaths = Object.keys(meta).filter((p) => p.startsWith('providers.'));

/** L04 §3 principal column, as frozen in breakdown §2.2. */
const LOCAL_ONLY = [
  'subscriptionOptions',
  'addConnection',
  'updateConnection',
  'removeConnection',
  'addCredential',
  'updateCredential',
  'setDefaultCredential',
  'removeCredential',
  'discoverLocal',
  'pullModel',
  'pullProgress',
  'cancelPull',
  'setFallback',
  'setModelOverride',
  'setPriceOverride',
  'refreshCatalogue',
];

describe('providers.* contract (L04 §3, breakdown §2.2)', () => {
  it('keeps 28 procedures at 0.3 and adds subscription discovery at 0.7', () => {
    expect(Object.keys(providersContract)).toHaveLength(29);
    expect(providerPaths).toHaveLength(29);
    for (const path of providerPaths) {
      const m = resolveMeta(meta[path as keyof typeof meta]);
      expect(m.since, path).toBe(path === 'providers.subscriptionOptions' ? '0.7' : '0.3');
      expect(m.sensitive, path).toBe(false);
    }
    expect(capabilities()).toContain('providers.list@0.3');
  });

  it('access follows L04 §3: local-only set, test with approval, the rest remote-allowed', () => {
    for (const path of providerPaths) {
      const name = path.slice('providers.'.length);
      const m = resolveMeta(meta[path as keyof typeof meta]);
      const expected = LOCAL_ONLY.includes(name)
        ? 'local-only'
        : name === 'test'
          ? 'remote-with-approval'
          : 'remote-allowed';
      expect(m.access, path).toBe(expected);
    }
  });

  it('queries depend on providers; modelUsage also on agents', () => {
    for (const path of providerPaths) {
      const m = resolveMeta(meta[path as keyof typeof meta]);
      if (m.kind !== 'query') continue;
      expect(m.topics({}), path).toContain('providers');
    }
    expect(resolveMeta(meta['providers.modelUsage']).topics({})).toEqual(['providers', 'agents']);
  });

  it('gives the network-bound commands a deadline above the longest test timeout (60 s)', () => {
    expect(resolveMeta(meta['providers.test']).timeoutMs).toBe(65_000);
    expect(resolveMeta(meta['providers.syncModels']).timeoutMs).toBe(20_000);
    expect(resolveMeta(meta['providers.discoverLocal']).timeoutMs).toBe(20_000);
    expect(resolveMeta(meta['providers.refreshCatalogue']).timeoutMs).toBe(30_000);
  });
});

describe('providers.setDefault access (L04 §3, §5.8)', () => {
  it('fast and title are local-only; chat and coding need approval only on a crossing hop', () => {
    expect(setDefaultAccess({ role: 'fast' }, { crosses: false })).toBe('local-only');
    expect(setDefaultAccess({ role: 'title' }, { crosses: true })).toBe('local-only');
    expect(setDefaultAccess({ role: 'chat' }, { crosses: false })).toBe('remote-allowed');
    expect(setDefaultAccess({ role: 'coding' }, { crosses: true })).toBe('remote-with-approval');
  });

  it('fails closed without a stored row', () => {
    expect(setDefaultAccess({ role: 'chat' }, undefined)).toBe('local-only');
  });

  it('is wired as the procedure accessFor', () => {
    const accessFor = resolveMeta(meta['providers.setDefault']).accessFor;
    expect(accessFor?.({ role: 'coding', modelId: MODEL }, { crosses: true }, 'device:x')).toBe(
      'remote-with-approval',
    );
  });

  it('only fast and title may be cleared', () => {
    expect(SetDefaultInputSchema.safeParse({ role: 'fast', modelId: null }).success).toBe(true);
    expect(SetDefaultInputSchema.safeParse({ role: 'chat', modelId: null }).success).toBe(false);
    expect(SetDefaultInputSchema.safeParse({ role: 'chat', modelId: MODEL }).success).toBe(true);
  });
});

describe('providers.test (L04 §5.5)', () => {
  it('takes a stored credential or a draft whose key is a Secure Form handle, never a value', () => {
    expect(TestInputSchema.safeParse({ credentialId: CRED }).success).toBe(true);
    const draft = { brand: 'openai', kind: 'api-key', secretFormId: FORM };
    expect(TestInputSchema.safeParse({ draft }).success).toBe(true);
    expect(TestInputSchema.safeParse({ draft: { ...draft, apiKey: 'sk-live-x' } }).success).toBe(
      false,
    );
    expect(TestInputSchema.safeParse({ credentialId: CRED, key: 'sk-x' }).success).toBe(false);
  });

  it('carries a provider error inside the result', () => {
    expect(TestResultSchema.safeParse({ ok: true, latencyMs: 120, models: 12 }).success).toBe(true);
    const error = {
      code: 'provider.auth_failed',
      retryable: false,
      message: { key: 'errors:provider.auth_failed' },
    };
    expect(TestResultSchema.safeParse({ ok: false, error }).success).toBe(true);
  });
});

describe('profile and overrides (L04 §5.3)', () => {
  it('a profile result names the winning source per field', () => {
    const sources = ProfileResultSchema.shape.sources;
    expect(sources.safeParse({ contextWindow: 'user', efforts: 'koda-overrides' }).success).toBe(
      true,
    );
    expect(sources.safeParse({ notAField: 'user' }).success).toBe(false);
  });

  it('an override patch is a partial profile without the slug', () => {
    expect(ModelProfilePatchSchema.safeParse({}).success).toBe(true);
    expect(ModelProfilePatchSchema.safeParse({ code: true, contextWindow: 1000 }).success).toBe(
      true,
    );
    expect(ModelProfilePatchSchema.safeParse({ slug: 'other' }).success).toBe(false);
  });
});

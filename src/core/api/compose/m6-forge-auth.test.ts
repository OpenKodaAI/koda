import { expect, it, vi } from 'vitest';
import type { ForgeTarget } from '../../forge';
import {
  createIntegrationCatalogue,
  type AccountContext,
  type AccountManager,
} from '../../integrations';
import { FakeClock } from '../../kernel';
import { forgeAuthorization } from './m6-forge-auth';

const catalogue = createIntegrationCatalogue();
const deps = {
  catalogue,
  clock: new FakeClock(0),
  transport: {
    send: vi.fn(async () => {
      throw new Error('unexpected outbound I/O');
    }),
  },
};
const target: ForgeTarget = {
  repoId: 'test-repo',
  accountId: 'test-account',
  provider: 'github',
  host: 'github.com',
  path: 'acme/test',
  handle: 'demo',
  format: 'sha256',
};
const signal = new AbortController().signal;
function setup(t: ForgeTarget, override: Partial<AccountContext> = {}) {
  const lifetime = new AbortController();
  const value = ['synthetic', t.provider, 'account'].join('-');
  const ctx: AccountContext = {
    integrationId: t.provider,
    accountId: t.accountId,
    methodIndex: catalogue.get(t.provider).auth.findIndex((m) => m.type === 'token'),
    fields: { email: 'example@invalid.test' },
    token: value,
    signal: lifetime.signal,
    ...override,
  };
  const nativeContext = vi.fn(async () => ctx);
  const verify = vi.fn(async () => {});
  const checkAccount = vi.fn<AccountManager['checkAccount']>();
  const authorize = forgeAuthorization(deps, { nativeContext, checkAccount }, verify);
  return { verify, nativeContext, authorize, lifetime, value, checkAccount };
}
it.each([
  ['github', 'https://api.github.com'],
  ['gitlab', 'https://gitlab.com'],
  ['bitbucket', 'https://api.bitbucket.org'],
] as const)(
  'L20 §5.7 binds the %s API to its reviewed project, provider and account lifetime',
  async (provider, origin) => {
    const t = {
      ...target,
      provider,
      host: provider === 'bitbucket' ? 'bitbucket.org' : provider + '.com',
    };
    const s = setup(t);
    const auth = await s.authorize(t, signal);
    expect(auth.origin).toBe(origin);
    expect(s.verify).toHaveBeenCalledWith(t.repoId, signal);
    expect(s.nativeContext).toHaveBeenCalledWith(t.accountId, signal);
    expect(Object.keys(auth.headers).length).toBeGreaterThan(0);
    expect(() => auth.clean({ data: [Buffer.from(s.value)] })).toThrow();
    const bytes = Buffer.from([1, 2, 3]);
    expect(auth.clean(bytes)).toBe(bytes);
    s.lifetime.abort();
    expect(auth.signal.aborted).toBe(true);
    await expect(auth.verifyExpiry?.()).rejects.toThrow();
    expect(s.checkAccount).not.toHaveBeenCalled();
    expect(deps.transport.send).not.toHaveBeenCalled();
  },
);
it('L16 §5.2 fails closed on changed review, account, provider or enterprise origin', async () => {
  const s = setup(target);
  s.verify.mockRejectedValue(new Error('project review changed'));
  await expect(s.authorize(target, signal)).rejects.toThrow('project review changed');
  expect(s.nativeContext).not.toHaveBeenCalled();
  for (const change of [
    { integrationId: 'gitlab' },
    { accountId: 'replaced' },
    { configuredOrigin: 'https://forge.example' },
  ]) {
    await expect(setup(target, change).authorize(target, signal)).rejects.toMatchObject({
      code: 'integrations.account_expired',
    });
  }
  const enterprise = { ...target, host: 'forge.example:8443' };
  const e = setup(enterprise, { configuredOrigin: 'https://' + enterprise.host });
  expect((await e.authorize(enterprise, signal)).origin).toBe('https://' + enterprise.host);
  e.lifetime.abort();
  await expect(e.authorize(enterprise, signal)).rejects.toThrow();
});

import { it, vi, expect } from 'vitest';
import { KodaError } from '@/services/integrations';
import { accessFor, changeIntegration, setMembers } from './commands';
import { runCommand } from '@/services/data/hooks';
const invalidate = vi.hoisted(() => vi.fn());
vi.mock('@/services/data/hooks', () => ({ runCommand: vi.fn() }));
vi.mock('@/services/data/runtime', () => ({
  getDataLayer: () => ({
    cache: {
      all: () => [
        { path: 'agents.list' },
        { path: 'integrations.get', input: { id: 'linear' } },
        { path: 'integrations.get' },
        { path: 'integrations.list' },
      ],
      invalidate,
    },
  }),
}));
vi.mock('@/design-system/primitives', () => ({ toast: vi.fn() }));
vi.mock('@/shared/i18n/translate-message', () => ({ translateMessage: vi.fn() }));

it('L16 AC 8: absent grants deny access and existing ask-first decisions are authoritative', () => {
  expect(accessFor([], 'agt_a')).toEqual({
    agentId: 'agt_a',
    access: 'off',
    askFirst: true,
    replyInPlace: false,
  });
  const grant = { agentId: 'agt_b', access: 'write', askFirst: false, replyInPlace: true } as const;
  expect(accessFor([grant], 'agt_b')).toEqual(grant);
});
it('L16 AC 26: membership targets a single account and refreshes only integration views after success', async () => {
  await setMembers('github', 'acc_b', ['agt_b']);
  expect(runCommand).toHaveBeenCalledWith('integrations.setAccountAgents', {
    id: 'github',
    accountId: 'acc_b',
    agentIds: ['agt_b'],
  });
  expect(invalidate).toHaveBeenCalledTimes(2);
});
it('L16 AC 9: rejected scope changes leave the cached record untouched', async () => {
  invalidate.mockClear();
  vi.mocked(runCommand).mockRejectedValueOnce(new KodaError('rpc.forbidden'));
  expect(
    await changeIntegration('integrations.setScopeEnabled', {
      id: 'github',
      scopeId: 'write',
      enabled: true,
    }),
  ).toBeUndefined();
  expect(invalidate).not.toHaveBeenCalled();
});

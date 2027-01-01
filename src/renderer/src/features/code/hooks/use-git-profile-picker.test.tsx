import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataLayerProvider } from '@/services';
import { fixtureId } from '@/services/data/test-harness';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import { KodaError } from '@/services/integrations';
import { toast } from '@/design-system/primitives';
import { useGitProfilePicker } from './use-git-profile-picker';

vi.mock('@/design-system/primitives', () => ({ toast: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());
const id = fixtureId('gpr', 'selected');
const profile = {
  id,
  provider: 'local' as const,
  label: 'Work',
  authorName: 'A',
  authorEmail: 'a@b.invalid',
  signing: { kind: 'none' as const },
  accountState: 'local' as const,
  isDefault: true,
};

it('L20 AC 10: an incompatible pick leaves the old profile intact and successful Undo sends only the old choice', async () => {
  const writes: unknown[] = [];
  const peer = codePeer({
    listGitProfiles: async () => ({ profiles: [profile], usage: { [id]: 1 } }),
    updateProject: async (input) => {
      writes.push(input);
      if (input.gitProfileId === fixtureId('gpr', 'other'))
        throw new KodaError('git.profile_incompatible');
      const { forgeStatus: _status, ...repo } = exampleRepo;
      return {
        value: { ...repo, gitProfileId: input.gitProfileId === id ? id : undefined },
        changeSeq: 0,
      };
    },
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    const { result } = renderHook(() => useGitProfilePicker({ ...exampleRepo, id: 'acme-web' }), {
      wrapper: ({ children }) => (
        <DataLayerProvider layer={peer.layer}>{children}</DataLayerProvider>
      ),
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.value).toBe(id);
    await act(() => result.current.choose(fixtureId('gpr', 'other')));
    expect(toast).not.toHaveBeenCalled();
    expect(result.current.inherited).toBe(true);
    await act(() => result.current.choose(id));
    expect(toast).toHaveBeenCalledOnce();
    await act(async () => {
      vi.mocked(toast).mock.calls[0]?.[0].action?.onClick();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(writes).toMatchObject([
      { repoId: exampleRepo.id, gitProfileId: fixtureId('gpr', 'other') },
      { repoId: exampleRepo.id, gitProfileId: id },
      { repoId: exampleRepo.id, gitProfileId: null },
    ]);
  } finally {
    peer.layer.dispose();
    peer.core.dispose();
  }
});

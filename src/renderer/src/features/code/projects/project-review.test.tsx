import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { DataLayerProvider } from '@/services';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import type { TrustPreview } from '@/services/code';
import { KodaError } from '@/services/integrations';
import { ProjectReview } from './ProjectReview';
import { WorktreeActions } from './WorktreeActions';

let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
});
const preview: TrustPreview = {
  realpath: '/tmp/isolated',
  reviewHash: 'a'.repeat(64),
  gitConfigHash: 'b'.repeat(64),
  changedKeys: ['core.fsmonitor'],
  entries: [{ kind: 'config', name: 'core.fsmonitor', display: 'review only' }],
  setup: { commands: ['echo setup'], hash: 'c'.repeat(64), approved: false },
  archive: { commands: ['echo archive'], hash: 'd'.repeat(64), approved: false },
};
const { forgeStatus: _status, ...summary } = exampleRepo;

it('L20 AC 4: separates setup approval from project trust and binds only the chosen script hash', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    approveScripts: async (input) => {
      calls.push(input);
      return { value: summary, changeSeq: 1 };
    },
  });
  render(
    <DataLayerProvider layer={peer.layer}>
      <ProjectReview repo={exampleRepo} preview={preview} refresh={vi.fn()} />
    </DataLayerProvider>,
  );
  expect(screen.getByText('review only')).toBeTruthy();
  expect(screen.getByText('echo setup')).toBeTruthy();
  expect(screen.getByText('echo archive')).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'review.approveSetup' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ repoId: summary.id, setupHash: preview.setup?.hash });
  expect(calls[0]).not.toHaveProperty('archiveHash');
});

it('L20 AC 3: shows the exact review and obtains trust without running the blocked operation', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    trustProject: async (input) => {
      calls.push(input);
      return { value: summary, changeSeq: 2 };
    },
  });
  render(
    <DataLayerProvider layer={peer.layer}>
      <ProjectReview
        repo={{ ...exampleRepo, trust: 'untrusted' }}
        preview={preview}
        refresh={vi.fn()}
      />
    </DataLayerProvider>,
  );
  expect(screen.getByText(preview.realpath)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'review.approveSetup' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'review.trust' }));
  await waitFor(() =>
    expect(calls).toMatchObject([{ repoId: summary.id, reviewHash: preview.reviewHash }]),
  );
  expect(calls[0]).not.toHaveProperty('gitConfigHash');
});

it('L20 AC 5: primary removal is unavailable and missing trees are recreated by id without deletion', async () => {
  const main = summary.worktrees[0];
  if (!main) throw new Error('missing test checkout');
  const missing = { ...main, state: 'missing' as const, primary: false };
  const calls: unknown[] = [];
  peer = codePeer({
    createWorktree: async (input) => {
      calls.push(input);
      return { value: main, changeSeq: 1 };
    },
  });
  const props = { repo: exampleRepo, onClose: vi.fn() };
  const wrap = (worktree: typeof main) => (
    <DataLayerProvider layer={peer.layer}>
      <MemoryRouter>
        <WorktreeActions {...props} worktree={worktree} />
      </MemoryRouter>
    </DataLayerProvider>
  );
  const view = render(wrap(main));
  expect(screen.queryByRole('button', { name: 'trees.remove' })).toBeNull();
  view.rerender(wrap(missing));
  fireEvent.click(screen.getByRole('button', { name: 'trees.recreate' }));
  await waitFor(() =>
    expect(calls).toMatchObject([{ repoId: summary.id, from: { missing: main.id } }]),
  );
  expect(calls[0]).not.toHaveProperty('force');
});

it('L20 §5: cleanup exemption uses the exact project and worktree without changing global policy', async () => {
  const main = summary.worktrees[0];
  if (!main) throw new Error('missing test checkout');
  const calls: unknown[] = [];
  peer = codePeer({
    updateProject: async (input) => {
      calls.push(input);
      return { value: summary, changeSeq: 1 };
    },
  });
  render(
    <DataLayerProvider layer={peer.layer}>
      <MemoryRouter>
        <WorktreeActions
          repo={exampleRepo}
          worktree={{ ...main, primary: false, keepAfterMerge: true }}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    </DataLayerProvider>,
  );
  const keep = screen.getByRole('checkbox', { name: 'trees.keep' });
  expect(keep).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(keep);
  await waitFor(() =>
    expect(calls).toMatchObject([
      { repoId: summary.id, cleanup: { worktreeId: main.id, keep: false } },
    ]),
  );
});

it('L20 AC 25: stale configuration refreshes its preview once without confirming a replacement', async () => {
  const calls: unknown[] = [];
  const refresh = vi.fn();
  peer = codePeer({
    confirmGitConfig: async (input) => {
      calls.push(input);
      throw new KodaError('code.hash_stale');
    },
  });
  render(
    <DataLayerProvider layer={peer.layer}>
      <ProjectReview repo={exampleRepo} preview={preview} refresh={refresh} />
    </DataLayerProvider>,
  );
  expect(screen.getByText('review.changed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'review.confirm' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(calls).toMatchObject([{ repoId: summary.id, gitConfigHash: preview.gitConfigHash }]);
});

it('R5882: the review of a folder in a repository says whose Git settings count there', async () => {
  peer = codePeer({});
  const plain = { ...exampleRepo, git: false, trust: 'untrusted' } as const;
  const show = (inside?: string) => (
    <DataLayerProvider layer={peer.layer}>
      <ProjectReview
        repo={{
          ...plain,
          folder: { ...(inside ? { inside } : {}), contains: [], canStartGit: false },
        }}
        preview={preview}
        refresh={vi.fn()}
      />
    </DataLayerProvider>
  );
  const view = render(show('monorepo'));
  expect(screen.getByText('folder.insideReview')).toBeTruthy();
  view.rerender(show());
  expect(screen.queryByText('folder.insideReview')).toBeNull();
});

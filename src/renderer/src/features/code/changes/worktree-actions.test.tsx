import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import * as primitives from '@/design-system/primitives';
import { DiffHeader } from '../diff/DiffHeader';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { KodaError } from '@/services/integrations';
import type { SourceControlView } from '@/services/code';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { useWorktreeChanges } from '../hooks/use-worktree-changes';
import { useChangesStore } from '../store/changes-store';
import { NoteComposer } from '../diff/NoteComposer';
import { FileList } from './FileList';
import { CommitPanel } from './CommitPanel';
import { useIndexActions } from '../hooks/use-index-actions';

let peer: Harness;
afterEach(() => {
  vi.restoreAllMocks();
  peer?.layer.dispose();
  peer?.core.dispose();
  useChangesStore.setState({ messages: {} });
});
const worktree = exampleRepo.worktrees[0]!;
const worktreeId = worktree.id;
const path = 'folder/one.ts';
const file = { path, status: 'modified' as const, added: 2, removed: 3, staged: false };
const state: SourceControlView = {
  worktreeId,
  branch: 'test',
  baseBranch: 'main',
  ahead: 0,
  behind: 0,
  changes: [file, { ...file, staged: true }],
  recentCommits: [],
  notes: [],
  truncated: false,
};
function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DataLayerProvider layer={peer.layer}>
      <MemoryRouter>
        <TooltipProvider>{children}</TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>
  );
}
function Actions({ fork = false, source = state }: { fork?: boolean; source?: SourceControlView }) {
  const changes = useWorktreeChanges(source, false, fork);
  const actions = useIndexActions(worktreeId);
  return (
    <CommitPanel
      repo={exampleRepo}
      state={source}
      changes={changes}
      fork={fork}
      actions={actions}
    />
  );
}
it('L20 §9: keeps the same path in staged and unstaged, selects the exact side and sends only that command', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    unstage: async (input) => {
      calls.push(input);
      return { value: state, changeSeq: 1 };
    },
  });
  const select = vi.fn();
  const { result } = renderHook(
    () => ({
      changes: useWorktreeChanges(state, false, false),
      actions: useIndexActions(worktreeId),
    }),
    { wrapper: Wrapper },
  );
  render(
    <FileList
      changes={result.current.changes}
      actions={result.current.actions}
      selected={file}
      onSelect={select}
    />,
    { wrapper: Wrapper },
  );
  const rows = screen.getAllByRole('button', { name: /one.ts/ });
  expect(rows).toHaveLength(2);
  expect(rows[0]).not.toHaveAttribute('aria-current');
  expect(rows[1]).toHaveAttribute('aria-current', 'true');
  fireEvent.click(rows[0]!);
  expect(select).toHaveBeenCalledWith({ path, staged: true });
  fireEvent.click(screen.getByRole('button', { name: 'changes.unstage' }));
  await waitFor(() => expect(calls).toMatchObject([{ worktreeId, paths: [path] }]));
});
it('L20 AC 1: a refused commit preserves its draft; only an acknowledged 64-digit result clears the message', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    commit: async (input) => {
      calls.push(input);
      if (calls.length === 1)
        throw new KodaError('git.hook_failed', { params: { output: 'lint: a.ts\nfix it' } });
      return { value: { sha: 'f'.repeat(64), state }, changeSeq: 1 };
    },
  });
  render(<Actions />, { wrapper: Wrapper });
  const text = screen.getByRole('textbox', { name: 'commit.message' });
  fireEvent.change(text, { target: { value: 'Reviewed change' } });
  const submit = screen.getByRole('button', { name: 'commit.commit' });
  fireEvent.click(submit);
  const alert = await screen.findByRole('alert');
  expect(alert.querySelector('pre')).toHaveTextContent('lint: a.ts fix it');
  expect(text).toHaveValue('Reviewed change');
  fireEvent.click(submit);
  await waitFor(() => expect(text).toHaveValue(''));
  expect(calls).toMatchObject([
    expect.objectContaining({
      worktreeId,
      message: 'Reviewed change',
      idempotencyKey: expect.any(String),
    }),
    expect.objectContaining({ worktreeId }),
  ]);
});
it('L20 §6: a rejected push can replace the remote branch, only after a question', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    push: async (input) => {
      calls.push(input);
      if (calls.length === 1) throw new KodaError('git.rejected_non_fast_forward');
      return { value: { ok: true, upstream: 'origin/test' }, changeSeq: 1 };
    },
  });
  render(<Actions source={{ ...state, changes: [], ahead: 1, behind: 1 }} />, { wrapper: Wrapper });
  expect(screen.queryByRole('button', { name: 'commit.replace' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'commit.push' }));
  fireEvent.click(await screen.findByRole('button', { name: 'commit.replace' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('commit.replaceLoses');
  expect(calls).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'commit.replaceConfirm' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[0]).not.toHaveProperty('forceWithLease');
  expect(calls[1]).toMatchObject({ worktreeId, forceWithLease: true });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
it('L20 §6: a rejected push of the default branch offers no replacement', async () => {
  peer = codePeer({
    push: async () => {
      throw new KodaError('git.rejected_non_fast_forward');
    },
  });
  const source = { ...state, branch: exampleRepo.defaultBranch, changes: [], ahead: 1 };
  render(<Actions source={source} />, { wrapper: Wrapper });
  fireEvent.click(screen.getByRole('button', { name: 'commit.push' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'commit.replace' })).toBeNull();
});
it('L20 AC 42: an ahead fork never offers Push', () => {
  peer = codePeer({});
  render(<Actions fork source={{ ...state, changes: [], ahead: 3 }} />, { wrapper: Wrapper });
  expect(screen.queryByRole('button', { name: 'commit.push' })).toBeNull();
  expect(screen.getByText('commit.fork')).toBeTruthy();
});
it('L20 §9: a refused note keeps the draft available to retry', async () => {
  const submit = vi.fn(async () => false);
  render(<NoteComposer userName="Test" line={1} onCancel={vi.fn()} onSubmit={submit} />);
  const text = screen.getByRole('textbox');
  fireEvent.change(text, { target: { value: 'Keep this note' } });
  await act(async () => {
    fireEvent.keyDown(text, { key: 'Enter', ctrlKey: true });
  });
  expect(submit).toHaveBeenCalledOnce();
  expect(text).toHaveValue('Keep this note');
});

it('L20 §9.3: a refused clipboard operation never reports success and the editor receipt determines the result', async () => {
  const receipt = vi.spyOn(primitives, 'toast');
  const calls: unknown[] = [];
  peer = codePeer({
    openInEditor: async (input) => {
      calls.push(input);
      return { value: { ok: true, revealed: true }, changeSeq: 1 };
    },
  });
  const props = {
    file: { ...file, language: 'typescript', hunks: [] },
    mode: 'unified' as const,
    wrap: false,
    onModeChange: vi.fn(),
    onToggleWrap: vi.fn(),
  };
  const page = render(<DiffHeader {...props} />, { wrapper: Wrapper });
  expect(screen.queryByRole('button', { name: 'diff.openFile' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'diff.reveal' })).toBeNull();
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'diff.copyPath' }));
    expect(receipt).not.toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));
    await waitFor(() =>
      expect(receipt).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' })),
    );
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
  page.rerender(<DiffHeader {...props} editor={{ worktreeId, revealOnly: true }} />);
  expect(screen.queryByRole('button', { name: 'diff.openFile' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'diff.reveal' }));
  await waitFor(() =>
    expect(receipt).toHaveBeenCalledWith(expect.objectContaining({ title: 'diff.revealed' })),
  );
  expect(calls).toMatchObject([{ worktreeId, path }]);
});

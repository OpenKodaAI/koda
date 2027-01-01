import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { SourceControlView } from '@/services/code';
import { codePeer } from '@/services/data/code-test-peer';
import { fixtureId, type Harness } from '@/services/data/test-harness';
import { useIndexActions } from '../hooks/use-index-actions';
import { useWorktreeChanges } from '../hooks/use-worktree-changes';
import { useChangesStore, type FileView } from '../store/changes-store';
import { FileList } from './FileList';

let peer: Harness;
afterEach(() => {
  useChangesStore.setState({ fileView: 'list' });
  peer?.layer.dispose();
  peer?.core.dispose();
});
const worktreeId = fixtureId('wtr', 'wt-checkout');
const edited = { path: 'both.md', status: 'modified' as const, added: 1, removed: 0 };
const source: SourceControlView = {
  worktreeId,
  branch: 'topic',
  baseBranch: 'main',
  ahead: 0,
  behind: 0,
  changes: [
    { path: 'new.md', status: 'added', added: 1, removed: 0, staged: true },
    { ...edited, staged: true },
    { ...edited, staged: false },
  ],
  recentCommits: [],
  notes: [],
  truncated: false,
};
function Files() {
  const actions = useIndexActions(worktreeId);
  const changes = useWorktreeChanges(source, false, false);
  return <FileList actions={actions} changes={changes} onSelect={() => {}} />;
}

it.each(['list', 'tree'] as const satisfies FileView[])(
  'L20 §9.3: only an unstaged row offers Discard in the %s view',
  async (fileView) => {
    const discard = vi.fn(async (_input: unknown) => ({
      value: source,
      changeSeq: 1,
    }));
    peer = codePeer({ discard });
    useChangesStore.setState({ fileView });
    render(
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <Files />
        </TooltipProvider>
      </DataLayerProvider>,
    );
    expect(screen.getAllByRole('button', { name: 'changes.unstage' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'changes.discard' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'changes.discard' }));
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(discard.mock.calls[0]?.[0]).toMatchObject({ worktreeId, paths: ['both.md'] });
  },
);

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { onTestFinished, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, useQuery } from '@/services';
import { treeInput, type SourceControlView } from '@/services/code';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { useIndexActions } from '../hooks/use-index-actions';
import { useWorktreeChanges } from '../hooks/use-worktree-changes';
import { FileList } from './FileList';

const worktreeId = fixtureId('wtr', 'wt-checkout');
const oldPath = 'before name.md';
const path = 'after name.md';
const other = 'keep.md';
function Files({ source }: { source: SourceControlView }) {
  const actions = useIndexActions(worktreeId);
  const changes = useWorktreeChanges(source, false, false);
  return <FileList actions={actions} changes={changes} onSelect={() => {}} />;
}
function Panel() {
  const source = useQuery('code.sourceControl', treeInput(worktreeId));
  return source.data ? <Files source={source.data} /> : null;
}
function checkout() {
  const peer = createHarness({ target: 'web' });
  onTestFinished(() => {
    peer.layer.dispose();
    peer.core.dispose();
  });
  const panel = peer.core.state.code.panel(worktreeId);
  panel.changes = [
    { path, previousPath: oldPath, status: 'renamed', added: 0, removed: 0, staged: true },
    { path: other, status: 'modified', added: 1, removed: 1, staged: true },
  ];
  return { peer, panel };
}
it.each(['row', 'all'] as const)(
  'L20 §9.3: unstage both rename paths from the %s action and refresh the index',
  async (action) => {
    const { peer } = checkout();
    render(
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <Panel />
        </TooltipProvider>
      </DataLayerProvider>,
    );
    const buttons = await screen.findAllByRole('button', { name: 'changes.unstage' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(
      action === 'row' ? buttons[0]! : screen.getByRole('button', { name: 'changes.unstageAll' }),
    );
    await waitFor(() => expect(peer.callsTo('code.unstage')).toHaveLength(1));
    const expected = action === 'row' ? [oldPath, path] : [oldPath, path, other];
    expect(peer.callsTo('code.unstage')[0]?.input).toMatchObject({ worktreeId, paths: expected });
    await waitFor(() =>
      expect(screen.queryAllByRole('button', { name: 'changes.unstage' })).toHaveLength(
        action === 'row' ? 1 : 0,
      ),
    );
    const next = await peer.client.code.sourceControl({ worktreeId });
    expect(next.changes.filter((file) => file.staged).map((file) => file.path)).toEqual(
      action === 'row' ? [other] : [],
    );
    expect(peer.callsTo('code.stage')).toHaveLength(0);
  },
);

it('L20 §5.19: do not treat a previous path alone as a selected rename', async () => {
  const { peer, panel } = checkout();
  const { code } = peer.client;
  await expect(code.unstage({ worktreeId, paths: [oldPath] })).rejects.toMatchObject({
    code: 'git.path_not_changed',
  });
  expect(panel.changes.every((file) => file.staged)).toBe(true);
});

it('L20 §5.19: keep the rename together at the 5,000-path command boundary', async () => {
  const { peer, panel } = checkout();
  const [rename] = panel.changes;
  if (!rename) throw new Error('Missing rename');
  panel.changes = Array.from({ length: 4999 }, (_, i) => ({
    path: 'file-' + i,
    added: 1,
    removed: 0,
    status: 'added' as const,
    staged: true,
  }));
  panel.changes.push(rename);
  const { result } = renderHook(() => useIndexActions(worktreeId), {
    wrapper: ({ children }) => <DataLayerProvider layer={peer.layer}>{children}</DataLayerProvider>,
  });
  await act(() => result.current.apply('unstage', panel.changes));
  expect(peer.callsTo('code.unstage').map((call) => call.input)).toMatchObject([
    { paths: Array.from({ length: 4999 }, (_, i) => 'file-' + i) },
    { paths: [oldPath, path] },
  ]);
  expect(panel.changes.some((file) => file.staged)).toBe(false);
});

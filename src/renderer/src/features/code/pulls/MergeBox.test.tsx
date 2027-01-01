import { fireEvent, screen, render, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { DataLayerProvider } from '@/services';
import { codePeer, examplePull as pr } from '@/services/data/code-test-peer';
import { fixtureId, type Harness } from '@/services/data/test-harness';
import { CommentBox } from './CommentBox';

import { KodaError } from '@/services/integrations';
import { MergeBox } from './MergeBox';
import { useReviewStore } from '../store/review-store';

let peer: Harness;
afterEach(() => {
  useReviewStore.setState({ drafts: {} });
  vi.restoreAllMocks();
  peer?.layer.dispose();
  peer?.core.dispose();
});
const time = pr.createdAt;
it('L20 §5.9: a non-atomic merge requires consent for this head; a stale head never retries automatically', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    merge: async (input) => {
      calls.push(input);
      throw new KodaError('forge.head_changed');
    },
  });
  function tree(headSha: string) {
    return (
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <MergeBox pr={{ ...pr, headSha }} host="bitbucket" />
        </DataLayerProvider>
      </MemoryRouter>
    );
  }
  const page = render(tree(pr.headSha));
  const merge = screen.getByRole('button', { name: 'merge.action.squash' });
  expect(merge).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'merge.accept' }));
  fireEvent.click(merge);
  await waitFor(() =>
    expect(calls).toMatchObject([
      { number: 42, repoId: pr.repoId, expectedHeadSha: pr.headSha, acceptNonAtomicHead: true },
    ]),
  );
  page.rerender(tree('b'.repeat(64)));
  expect(screen.getByRole('button', { name: 'merge.action.squash' })).toBeDisabled();
  expect(calls).toHaveLength(1);
});
it('L20 §5.9: unresolved conflicts block merge even when reviews are approved', () => {
  peer = codePeer({});
  render(
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <MergeBox pr={{ ...pr, mergeable: 'conflicts' }} host="github" />
      </DataLayerProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: 'merge.action.squash' })).toBeDisabled();
  expect(screen.queryByRole('checkbox', { name: 'merge.accept' })).toBeNull();
});

it('R4057: a pull from a fork offers no deletion of a branch in another repository', () => {
  peer = codePeer({});
  const box = (state: 'open' | 'merged') => (
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <MergeBox pr={{ ...pr, state, mergeable: 'clean', fork: true }} host="github" />
      </DataLayerProvider>
    </MemoryRouter>
  );
  const page = render(box('open'));
  expect(screen.getByRole('button', { name: 'merge.action.squash' })).toBeEnabled();
  expect(screen.queryByRole('checkbox')).toBeNull();
  page.rerender(box('merged'));
  expect(screen.getByRole('heading', { name: 'merge.title.merged' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'merge.deleteBranch' })).toBeNull();
});

it('L20 §5.9: deleting a merged branch is a distinct confirmation pinned to the reviewed head', async () => {
  const remove = vi.fn(async (_input: unknown) => ({ value: { ok: true as const }, changeSeq: 1 }));
  peer = codePeer({ deleteMergedBranch: remove });
  render(
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <MergeBox pr={{ ...pr, state: 'merged' }} host="github" />
      </DataLayerProvider>
    </MemoryRouter>,
  );
  expect(screen.queryByRole('button', { name: 'merge.action.squash' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'merge.deleteBranch' }));
  const dialog = await screen.findByRole('dialog');
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'merge.deleteBranch' }));
  await waitFor(() =>
    expect(remove.mock.calls[0]?.[0]).toMatchObject({
      repoId: pr.repoId,
      number: pr.number,
      expectedSourceBranch: pr.sourceBranch,
      expectedHeadSha: pr.headSha,
      acceptNonAtomicHead: true,
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'merge.deleteBranch' })).toBeDisabled(),
  );
});

it('L20 §5.7: only selected notes on this head go to the host, including on keyboard submit', async () => {
  const calls: unknown[] = [];
  const note = {
    id: fixtureId('rvn', 'one'),
    body: 'First',
    author: pr.author,
    path: 'a.ts',
    line: 5,
    side: 'new' as const,
    at: time,
    commitSha: pr.headSha,
    sentToAgent: false,
  };
  peer = codePeer({
    listNotes: async ({ scope }) => [
      { ...note, scope },
      { ...note, scope, id: fixtureId('rvn', 'two'), body: 'Second' },
      { ...note, scope, id: fixtureId('rvn', 'old'), body: 'Old', commitSha: 'b'.repeat(64) },
    ],
    submitReview: async (input) => {
      calls.push(input);
      return { value: pr, changeSeq: 1 };
    },
  });
  render(
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <CommentBox {...pr} userName="User" />
      </DataLayerProvider>
    </MemoryRouter>,
  );
  const first = await screen.findByRole('checkbox', { name: /First/ });
  expect(screen.getByRole('checkbox', { name: /Old/ })).toBeDisabled();
  fireEvent.click(first);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', metaKey: true });
  await waitFor(() =>
    expect(calls).toMatchObject([
      { repoId: pr.repoId, number: 42, action: 'comment', notes: [note.id] },
    ]),
  );
});

it('L20 §5.7: an outdated selection cannot submit via keyboard and can be cleared without losing text', async () => {
  const calls: unknown[] = [];
  peer = codePeer({
    listNotes: async ({ scope }) => [
      {
        scope,
        id: fixtureId('rvn', 'first'),
        body: 'Initial',
        author: pr.author,
        path: 'a.ts',
        line: 1,
        side: 'new',
        at: time,
        commitSha: pr.headSha,
        sentToAgent: false,
      },
    ],
    submitReview: async (input) => {
      calls.push(input);
      return { value: pr, changeSeq: 1 };
    },
  });
  function renderHead(headSha: string) {
    return (
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <CommentBox {...pr} headSha={headSha} userName="User" />
        </DataLayerProvider>
      </MemoryRouter>
    );
  }
  const view = render(renderHead(pr.headSha));
  fireEvent.click(await screen.findByRole('checkbox', { name: /Initial/ }));
  const body = screen.getByRole('textbox');
  fireEvent.change(body, { target: { value: 'Retain comment' } });
  view.rerender(renderHead('c'.repeat(64)));
  fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true });
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'review.clearOutdated' }));
  expect(body).toHaveValue('Retain comment');
  fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(calls).toMatchObject([{ body: 'Retain comment' }]));
  expect(calls[0]).not.toHaveProperty('notes');
});

it('L20 §5.9: a new branch at the same head requires a fresh deletion confirmation', async () => {
  const remove = vi.fn(async (_input: unknown) => ({ value: { ok: true as const }, changeSeq: 1 }));
  peer = codePeer({ deleteMergedBranch: remove });
  function tree(sourceBranch: string) {
    return (
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <MergeBox pr={{ ...pr, state: 'merged', sourceBranch }} host="github" />
        </DataLayerProvider>
      </MemoryRouter>
    );
  }
  const page = render(tree(pr.sourceBranch));
  fireEvent.click(screen.getByRole('button', { name: 'merge.deleteBranch' }));
  await screen.findByRole('dialog');
  page.rerender(tree('other-branch'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it('L20 §5.9: retargeting a merge invalidates the non-atomic choice even at the same head', () => {
  peer = codePeer({});
  function tree(targetBranch: string) {
    return (
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <MergeBox pr={{ ...pr, targetBranch }} host="bitbucket" />
        </DataLayerProvider>
      </MemoryRouter>
    );
  }
  const page = render(tree(pr.targetBranch));
  fireEvent.click(screen.getByRole('checkbox', { name: 'merge.accept' }));
  expect(screen.getByRole('button', { name: 'merge.action.squash' })).toBeEnabled();
  page.rerender(tree('release'));
  expect(screen.getByRole('button', { name: 'merge.action.squash' })).toBeDisabled();
});

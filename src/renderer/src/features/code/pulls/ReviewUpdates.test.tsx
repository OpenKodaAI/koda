import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { DataLayerProvider } from '@/services';
import { codePeer, examplePull as pr } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { useReviewStore } from '../store/review-store';
import { MergeBox } from './MergeBox';
import { ReviewThread } from './ReviewThread';

let peer: Harness;
function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>{children}</DataLayerProvider>
    </MemoryRouter>
  );
}
afterEach(() => {
  cleanup();
  useReviewStore.setState({ mergeMethod: {} });
  peer?.layer.dispose();
  peer?.core.dispose();
});

function setup(locale: 'en' | 'pt-BR' = 'en') {
  initI18n({ code: { en, 'pt-BR': pt } }, locale);
  return userEvent.setup();
}

it('L20 §5.8: Bitbucket requires new consent after the method changes, including a switch back', async () => {
  const user = setup();
  const merge = vi.fn(async (_input: unknown) => ({ value: pr, changeSeq: 1 }));
  peer = codePeer({ getPull: async () => pr, merge });
  render(<MergeBox pr={pr} host="bitbucket" />, { wrapper: Wrapper });
  const checkbox = () => screen.getByRole('checkbox', { name: 'Accept non-atomic merge' });
  const methods = () => screen.getByRole('button', { name: 'Merge method' });
  expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeDisabled();
  await user.click(checkbox());
  await user.click(methods());
  await user.click(await screen.findByRole('menuitem', { name: /^a merge commit/ }));
  const action = screen.getByRole('button', { name: 'Merge' });
  expect(action).toBeDisabled();
  expect(checkbox()).not.toBeChecked();
  expect(methods()).toBeEnabled();
  act(() => methods().focus());
  await user.keyboard('{Enter}');
  await screen.findByRole('menuitem', { name: /^squash/ });
  await user.keyboard('{Home}{Enter}');
  expect(await screen.findByRole('button', { name: 'Squash and merge' })).toBeDisabled();
  expect(checkbox()).not.toBeChecked();
  expect(merge).not.toHaveBeenCalled();
  await user.click(methods());
  await user.click(await screen.findByRole('menuitem', { name: /^a merge commit/ }));
  await user.click(checkbox());
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(merge).toHaveBeenCalledTimes(1));
  expect(merge.mock.calls[0]?.[0]).toMatchObject({
    method: 'merge',
    expectedHeadSha: pr.headSha,
    acceptNonAtomicHead: true,
  });
});

it('L20 §5.8: the method can be selected before consenting and a head update clears consent', async () => {
  const user = setup();
  peer = codePeer({ getPull: async () => pr });
  const view = render(<MergeBox pr={pr} host="bitbucket" />, { wrapper: Wrapper });
  expect(screen.getByRole('button', { name: 'Merge method' })).toBeEnabled();
  await user.click(screen.getByRole('checkbox', { name: 'Accept non-atomic merge' }));
  expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeEnabled();
  view.rerender(<MergeBox pr={{ ...pr, headSha: 'c'.repeat(64) }} host="bitbucket" />);
  expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Accept non-atomic merge' })).not.toBeChecked();
});

it('L20 §9.6: a reopened thread displays its replies and actions without a hidden Show step', async () => {
  const user = setup();
  peer = codePeer({});
  const comment = {
    id: 'one',
    threadId: 'line',
    at: pr.createdAt,
    author: pr.author,
    body: 'Review this',
    path: 'file.ts',
    line: 2,
  };
  const thread = (resolved: boolean) => (
    <ReviewThread
      thread={{ ...comment, resolved, replies: [{ ...comment, id: 'two', body: 'Acknowledged' }] }}
      subject={{ repoId: pr.repoId, number: pr.number }}
      cacheKey="line"
      userName="Author"
    />
  );
  const view = render(thread(true), { wrapper: Wrapper });
  expect(screen.queryByText('Review this')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show' }));
  expect(screen.getByText('Review this')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.queryByText('Review this')).toBeNull();
  view.rerender(thread(false));
  expect(screen.getByText('Review this')).toBeVisible();
  expect(screen.getByText('Acknowledged')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
  await user.click(screen.getByText('Reply…'));
  expect(screen.getByRole('textbox')).toHaveFocus();
});

it('L20 §5.8: a definitive auto-merge refusal disables the switch with a reason for the current pull', async () => {
  const user = setup('pt-BR');
  const setAutoMerge = vi.fn(async () => {
    throw new KodaError('forge.auto_merge_disabled');
  });
  peer = codePeer({ getPull: async () => pr, setAutoMerge });
  const view = render(<MergeBox pr={pr} host="github" />, { wrapper: Wrapper });
  const toggle = screen.getByRole('switch');
  await user.click(toggle);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Ative a mesclagem automática nas configurações do repositório primeiro.',
  );
  expect(toggle).toBeDisabled();
  expect(toggle).toHaveAccessibleDescription(/Ative a mesclagem automática/);
  toggle.click();
  expect(setAutoMerge).toHaveBeenCalledTimes(1);
  view.rerender(<MergeBox pr={{ ...pr, title: 'Updated title' }} host="github" />);
  expect(screen.getByRole('switch')).toBeDisabled();
  await act(async () => view.rerender(<MergeBox pr={{ ...pr, number: 43 }} host="github" />));
  expect(screen.getByRole('switch')).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('L20 §5.8: a failed request without a definitive policy decision remains retryable', async () => {
  const user = setup();
  peer = codePeer({
    getPull: async () => pr,
    setAutoMerge: async () => {
      throw new KodaError('forge.head_changed');
    },
  });
  render(<MergeBox pr={pr} host="github" />, { wrapper: Wrapper });
  await user.click(screen.getByRole('switch'));
  await screen.findByRole('alert');
  expect(screen.getByRole('switch')).toBeEnabled();
});

it('L20 §5.8: a refreshed pull with auto-merge now enabled allows disabling it', async () => {
  const user = setup();
  const setAutoMerge = vi.fn(async () => {
    throw new KodaError('forge.auto_merge_disabled');
  });
  peer = codePeer({ getPull: async () => pr, setAutoMerge });
  const view = render(<MergeBox pr={pr} host="github" />, { wrapper: Wrapper });
  await user.click(screen.getByRole('switch'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enable automatic merging in the repository settings first.',
  );
  view.rerender(<MergeBox pr={{ ...pr, autoMerge: true }} host="github" />);
  expect(screen.getByRole('switch')).toBeEnabled();
  expect(screen.getByRole('switch')).toBeChecked();
  expect(screen.queryByRole('alert')).toBeNull();
});

const comment = {
  id: 'one',
  threadId: 'line',
  at: pr.createdAt,
  author: pr.author,
  body: 'Review this',
  path: 'file.ts',
  line: 2,
};
const discussion = (resolved: boolean) => (
  <ReviewThread
    thread={{ ...comment, resolved }}
    subject={{ repoId: pr.repoId, number: pr.number }}
    cacheKey="line"
    userName="Author"
  />
);

it('L20 §9.6: a thread resolved by someone else stays open while a reply is being typed', async () => {
  const user = setup();
  peer = codePeer({});
  const view = render(discussion(false), { wrapper: Wrapper });
  await user.click(screen.getByText('Reply…'));
  const box = screen.getByRole('textbox');
  await user.type(box, 'A long considered');
  view.rerender(discussion(true));
  expect(screen.getByText('Resolved')).toBeVisible();
  expect(box).toHaveFocus();
  await user.type(box, ' answer');
  expect(screen.getByRole('textbox')).toHaveValue('A long considered answer');
  await user.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.queryByText('Review this')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show' }));
  expect(screen.getByRole('textbox')).toHaveValue('A long considered answer');
});

it('L20 §9.6: a thread without a draft still collapses when someone else resolves it', async () => {
  const user = setup();
  peer = codePeer({});
  const view = render(discussion(false), { wrapper: Wrapper });
  await user.click(screen.getByText('Reply…'));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  view.rerender(discussion(true));
  expect(screen.queryByText('Review this')).toBeNull();
  expect(screen.getByRole('button', { name: 'Show' })).toBeVisible();
});

it('L20 §9.6: a collapsed thread that is reopened and resolved again keeps the new draft', async () => {
  const user = setup();
  peer = codePeer({});
  const view = render(discussion(true), { wrapper: Wrapper });
  await user.click(screen.getByRole('button', { name: 'Show' }));
  await user.click(screen.getByRole('button', { name: 'Collapse' }));
  view.rerender(discussion(false));
  await user.click(screen.getByText('Reply…'));
  await user.type(screen.getByRole('textbox'), 'One more point');
  view.rerender(discussion(true));
  expect(screen.getByRole('textbox')).toHaveValue('One more point');
});

it('L20 §9.6: a confirmed reply to a resolved thread clears the draft and shows the thread', async () => {
  const user = setup();
  const replyThread = vi.fn(async (_input: unknown) => ({ value: comment, changeSeq: 1 }));
  peer = codePeer({ replyThread });
  const view = render(discussion(false), { wrapper: Wrapper });
  await user.click(screen.getByText('Reply…'));
  await user.type(screen.getByRole('textbox'), 'Done');
  view.rerender(discussion(true));
  await user.click(screen.getByRole('button', { name: 'Reply' }));
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  expect(replyThread.mock.calls[0]?.[0]).toMatchObject({ threadId: 'line', body: 'Done' });
  expect(screen.getByText('Review this')).toBeVisible();
});

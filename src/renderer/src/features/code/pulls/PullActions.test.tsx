import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { PullRequestView } from '@/services/code';
import { codePeer, examplePull, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { CommentHandoff, CommentPicks } from './CommentHandoff';
import { PullActions } from './PullActions';
import { useCommentHandoff } from './use-comment-handoff';

initI18n({ code: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
afterEach(() => {
  cleanup();
  peer?.layer.dispose();
  peer?.core.dispose();
});

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>{children}</TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>
  );
}
const saved = async () => ({ value: examplePull, changeSeq: 1 });
const actions = (pr: PullRequestView = examplePull) =>
  render(<PullActions pr={pr} repo={exampleRepo} />, { wrapper: Wrapper });

it('R5792: a review is asked by login from the button beside the title', async () => {
  const user = userEvent.setup();
  const requestReview = vi.fn(async (_input: unknown) => saved());
  peer = codePeer({ requestReview });
  actions();
  expect(screen.queryByRole('textbox', { name: 'Reviewer login' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Request review' }));
  const ask = await screen.findByRole('button', { name: 'Ask' });
  expect(ask).toBeDisabled();
  await user.type(screen.getByRole('textbox', { name: 'Reviewer login' }), 'octocat{Enter}');
  await waitFor(() => expect(requestReview).toHaveBeenCalledOnce());
  expect(requestReview.mock.calls[0]?.[0]).toMatchObject({ reviewer: { login: 'octocat' } });
});

it('R5792: closing lives in the menu, and a merged pull request offers neither close nor review', async () => {
  const user = userEvent.setup();
  const updatePull = vi.fn(async (_input: unknown) => saved());
  peer = codePeer({ updatePull });
  const page = actions();
  await user.click(screen.getByRole('button', { name: en.pulls.more }));
  await user.click(await screen.findByRole('menuitem', { name: en.pulls.close }));
  await waitFor(() => expect(updatePull).toHaveBeenCalledOnce());
  expect(updatePull.mock.calls[0]?.[0]).toMatchObject({ state: 'closed' });
  page.unmount();
  actions({ ...examplePull, state: 'merged' });
  expect(screen.queryByRole('button', { name: 'Request review' })).toBeNull();
  await user.click(screen.getByRole('button', { name: en.pulls.more }));
  await screen.findByRole('menuitem', { name: en.trees.new });
  expect(screen.queryByRole('menuitem', { name: en.pulls.close })).toBeNull();
});

const comment = {
  id: 'one',
  at: examplePull.createdAt,
  author: { kind: 'human' as const, name: 'Juno' },
  body: 'Review this',
};
function Comments() {
  const handoff = useCommentHandoff({ ...examplePull, comments: [comment] });
  return (
    <>
      <CommentPicks handoff={handoff} comment={comment} />
      <CommentHandoff handoff={handoff} />
    </>
  );
}

it('R5792: comments get a box only while they are picked for the agent', async () => {
  const user = userEvent.setup();
  peer = codePeer({});
  render(<Comments />, { wrapper: Wrapper });
  expect(screen.queryByRole('checkbox')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Send comments to agent' }));
  expect(screen.getByRole('button', { name: 'Send (0)' })).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: 'Include comment by Juno' }));
  expect(screen.getByRole('button', { name: 'Send (1)' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('checkbox')).toBeNull();
});

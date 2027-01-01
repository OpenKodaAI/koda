import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, type PagedQueryResult } from '@/services';
import type { Project } from '@/services/code';
import { codePeer, examplePull as pr, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { useReviewStore } from '../store/review-store';
import { PullDetail } from './PullDetail';

const TEXT = 'Three paragraphs of a review that took ten minutes.';
const note = {
  id: 'not_01J0000000000000000000000A',
  path: 'file.ts',
  line: 2,
  body: 'A note',
  commitSha: pr.headSha,
  createdAt: pr.createdAt,
};
const timeline = {
  items: [],
  status: 'ready',
  hasMore: false,
  loadingMore: false,
  loadMore: () => undefined,
  refetch: () => undefined,
} as unknown as PagedQueryResult<unknown>;

let peer: Harness;
beforeEach(() => initI18n({ code: { en, 'pt-BR': pt } }, 'en'));
afterEach(() => {
  cleanup();
  useReviewStore.setState({ drafts: {} });
  peer?.layer.dispose();
  peer?.core.dispose();
});

function open(submitReview: (input: unknown) => Promise<unknown>) {
  peer = codePeer({
    getPull: async () => pr,
    listNotes: async () => [note],
    submitReview,
  } as unknown as Partial<KodaClient['code']>);
  const page = (tab: string, number = pr.number) => (
    <TooltipProvider>
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <PullDetail
            pr={{ ...pr, number }}
            repo={exampleRepo as unknown as Project}
            timeline={timeline}
            tab={tab}
            tabs={null}
            userName="Ana"
          />
        </DataLayerProvider>
      </MemoryRouter>
    </TooltipProvider>
  );
  const view = render(page('conversation'));
  return {
    user: userEvent.setup(),
    show: (...at: [string, number?]) => view.rerender(page(...at)),
  };
}
const box = () => screen.findByRole('textbox', { name: 'Add a comment' });
const noteBox = () => screen.findByRole('checkbox', { name: /A note/ });

async function write(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await box(), TEXT);
  await user.click(await noteBox());
  await user.click(screen.getByRole('button', { name: 'Review actions' }));
  await user.click(await screen.findByRole('menuitem', { name: /^Request changes/ }));
}

it('L20 §9.6, R5761: a review survives a look at another tab until it is sent', async () => {
  const submit = vi.fn(async (_input: unknown) => ({ value: pr, changeSeq: 1 }));
  const { user, show } = open(submit);
  await write(user);
  show('checks');
  expect(screen.queryByRole('textbox', { name: 'Add a comment' })).toBeNull();
  show('conversation');
  expect(await box()).toHaveValue(TEXT);
  expect(await noteBox()).toBeChecked();
  // It belongs to its pull request.
  show('conversation', 43);
  expect(await box()).toHaveValue('');
  show('conversation');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeEnabled(),
  );
  await user.click(screen.getByRole('button', { name: 'Request changes' }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0]?.[0]).toMatchObject({
    number: pr.number,
    action: 'request-changes',
    body: TEXT,
    notes: [note.id],
  });
  await waitFor(async () => expect(await box()).toHaveValue(''));
  expect(await noteBox()).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Comment' })).toBeEnabled();
});

it('L20 §9.6, R5761: a review on its way cannot be sent again from the tab shown anew', async () => {
  let refuse: (error: unknown) => void = () => undefined;
  const submit = vi.fn(() => new Promise((_done, reject) => (refuse = reject)));
  const { user, show } = open(submit);
  await write(user);
  await user.click(screen.getByRole('button', { name: 'Request changes' }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  show('checks');
  show('conversation');
  expect(await box()).toBeDisabled();
  await act(async () => refuse(new KodaError('forge.head_changed')));
  // A refusal keeps the words. The notes are chosen again, for some may have been taken.
  await waitFor(async () => expect(await box()).toBeEnabled());
  expect(await box()).toHaveValue(TEXT);
  expect(await noteBox()).not.toBeChecked();
  expect(submit).toHaveBeenCalledTimes(1);
});

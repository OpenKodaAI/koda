import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { SourceControlView } from '@/services/code';
import { codePeer, examplePull, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, RightPanelSlot } from '@/shared/layout';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { ChangesPage } from './ChangesPage';

initI18n({ code: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
});
const tree = exampleRepo.worktrees[0]!;
const source: SourceControlView = {
  worktreeId: tree.id,
  branch: tree.branch,
  baseBranch: 'main',
  pushed: true,
  ahead: 0,
  behind: 0,
  changes: [],
  recentCommits: [],
  notes: [],
  truncated: false,
};
const first = (state: 'open' | 'draft') => ({
  items: Array.from({ length: 30 }, (_, index) => ({
    ...examplePull,
    state,
    number: index + 1,
    sourceBranch: 'topic-' + index,
  })),
  nextCursor: 'next',
});
const empty = { items: [], nextCursor: null };
const create = () => screen.queryByRole('button', { name: 'Create pull request' });
function Target() {
  return <p>{useLocation().pathname}</p>;
}
function show(listPulls: NonNullable<Parameters<typeof codePeer>[0]['listPulls']>, state = source) {
  peer = codePeer({
    getRepo: async () => exampleRepo,
    sourceControl: async () => state,
    listPulls,
  });
  render(
    <MemoryRouter initialEntries={['/code/acme-web/changes/wt-checkout']}>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <RightPanelProvider>
            <Routes>
              <Route path="/code/:repoId/changes/:worktreeId" element={<ChangesPage />} />
              <Route path="/code/:repoId/pulls/:number" element={<Target />} />
            </Routes>
            <RightPanelSlot />
          </RightPanelProvider>
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );
}

it.each(['open', 'draft'] as const)(
  'L20 AC 9: a published branch with a page-two %s pull offers only View, and opens that exact pull',
  async (state) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pages = vi.fn();
    show(async (input) => {
      if (input.state !== state) return empty;
      pages(input.cursor);
      if (!input.cursor) return first(state);
      await pending;
      return {
        items: [{ ...examplePull, number: 31, state, sourceBranch: tree.branch }],
        nextCursor: null,
      };
    });
    expect(await screen.findByRole('button', { name: 'Fetch' })).toBeVisible();
    expect(await screen.findByText('Pull requests 30+')).toBeVisible();
    expect(create()).toBeNull();
    expect(screen.queryByText('No pull request for this branch yet.')).toBeNull();
    await act(async () => {
      release();
      await pending;
    });
    const view = await screen.findByRole('button', { name: 'View pull request #31' });
    expect(pages.mock.calls).toEqual([[undefined], ['next']]);
    expect(create()).toBeNull();
    expect(screen.getByRole('link', { name: /Fix navigation/ })).toHaveAttribute(
      'href',
      '/code/acme-web/pulls/31',
    );
    fireEvent.click(view);
    expect(await screen.findByText('/code/acme-web/pulls/31')).toBeVisible();
  },
);

it('L20 AC 9: a failed cursor blocks creation until retry confirms absence on both lists', async () => {
  let failed = false;
  show(async ({ state, cursor }) => {
    if (state === 'open') return empty;
    if (!cursor) return first('draft');
    if (!failed) {
      failed = true;
      throw new KodaError('forge.not_found');
    }
    return empty;
  });
  const [retry] = await screen.findAllByRole('button', { name: 'Retry' });
  expect(create()).toBeNull();
  fireEvent.click(retry!);
  expect(await screen.findByRole('button', { name: 'Create pull request' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'View pull request #31' })).toBeNull();
});

it('L20 AC 9: a failed forge read leaves the prior Push step available', async () => {
  show(
    async () => {
      throw new KodaError('forge.not_found');
    },
    { ...source, ahead: 1 },
  );
  expect(await screen.findByRole('button', { name: /^Push/ })).toBeEnabled();
  expect(create()).toBeNull();
});

it('L20 AC 9: a first-page match needs no further page even while the draft list is pending', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pages = vi.fn();
  show(async ({ state, cursor }) => {
    if (state === 'draft') {
      await pending;
      return empty;
    }
    pages(cursor);
    return { items: [{ ...examplePull, sourceBranch: tree.branch }], nextCursor: 'second' };
  });
  expect(await screen.findByRole('button', { name: 'View pull request #42' })).toBeEnabled();
  await act(async () => {
    release();
    await pending;
  });
  expect(pages).toHaveBeenCalledTimes(1);
  expect(create()).toBeNull();
});

it('L20 AC 9: an unresolved first page never offers Create even when the other list is empty', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  show(async ({ state }) => {
    if (state === 'open') await pending;
    return empty;
  });
  expect(await screen.findByRole('button', { name: 'Fetch' })).toBeVisible();
  expect(create()).toBeNull();
  expect(screen.queryByText('No pull request for this branch yet.')).toBeNull();
  await act(async () => {
    release();
    await pending;
  });
  await waitFor(() => expect(create()).toBeEnabled());
});

const titleField = () => screen.queryByRole('textbox', { name: 'Pull request title' });
const refresh = (topic: string) =>
  act(() => peer.layer.cache.applyFeedItem({ topic, entityId: null, op: 'upsert', seq: 9 }));

it('L20 AC 9: the form keeps its focus while the open lists refresh, and Create waits for them', async () => {
  let release!: () => void;
  let hold = Promise.resolve();
  const listPulls = vi.fn(async () => {
    await hold;
    return empty;
  });
  show(listPulls);
  await waitFor(() => expect(create()).toBeEnabled());
  const title = titleField()!;
  title.focus();
  fireEvent.change(title, { target: { value: 'Half a tit' } });
  hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = listPulls.mock.calls.length;
  refresh('pulls');
  await waitFor(() => expect(listPulls.mock.calls.length).toBeGreaterThan(before));
  expect(titleField()).toBe(title);
  expect(title).toHaveFocus();
  expect(create()).toBeDisabled();
  await act(async () => {
    release();
    await hold;
  });
  await waitFor(() => expect(create()).toBeEnabled());
  expect(title).toHaveValue('Half a tit');
});

it('L20 AC 9: a failed list refresh keeps the form, blocks Create and offers Retry', async () => {
  let fail = false;
  show(async () => {
    if (fail) throw new KodaError('forge.not_found');
    return empty;
  });
  await waitFor(() => expect(create()).toBeEnabled());
  const title = titleField()!;
  fireEvent.change(title, { target: { value: 'My own title' } });
  fail = true;
  refresh('pulls');
  const [retry] = await screen.findAllByRole('button', { name: 'Retry' });
  expect(titleField()).toBe(title);
  expect(create()).toBeDisabled();
  fail = false;
  refresh('pulls');
  fireEvent.click(retry!);
  await waitFor(() => expect(create()).toBeEnabled());
  expect(title).toHaveValue('My own title');
});

it('L20 AC 9: a pull found by a refresh replaces the form with View', async () => {
  let found = false;
  show(async ({ state }) =>
    found && state === 'open'
      ? { items: [{ ...examplePull, sourceBranch: tree.branch }], nextCursor: null }
      : empty,
  );
  await waitFor(() => expect(create()).toBeEnabled());
  found = true;
  refresh('pulls');
  expect(await screen.findByRole('button', { name: 'View pull request #42' })).toBeEnabled();
  expect(titleField()).toBeNull();
});

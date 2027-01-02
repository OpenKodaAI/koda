import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useRoutes } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, legacyEntityId } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import hosts from '@/features/hosts/i18n/en.json';
import hostsPt from '@/features/hosts/i18n/pt-BR.json';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, RightPanelSlot } from '@/shared/layout';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { routes } from '../routes';

/** L20 §5.3.1 and §9.1: a project that is a folder without Git. */

initI18n({ code: { en, 'pt-BR': pt }, hosts: { en: hosts, 'pt-BR': hostsPt } }, 'en');
let h: Harness;
/** The pages load when somebody opens them, which a busy computer does slowly the first time. */
beforeAll(() =>
  Promise.all([
    import('./ProjectsPage'),
    import('./AddProjectDialog'),
    import('../changes/ChangesPage'),
    import('../pulls/PullsPage'),
    import('../issues/IssuesPage'),
    import('../pipelines/PipelinesPage'),
  ]),
);
beforeEach(() => {
  Element.prototype.scrollIntoView ??= vi.fn();
  h = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(h.layer);
});
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
});

const Pages = () => useRoutes([...routes, { path: '*', element: null }]);
const Address = () => <output aria-label="address">{useLocation().pathname}</output>;
const address = () => screen.getByLabelText('address').textContent;
function show(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <DataLayerProvider layer={h.layer}>
        <TooltipProvider>
          <RightPanelProvider>
            <Pages />
            <RightPanelSlot />
            <Address />
          </RightPanelProvider>
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );
}
const note = { name: 'a.md', bytes: new TextEncoder().encode('hello') };
async function add(trust = true, files = [note]) {
  const { app, code } = h.core.client;
  h.core.state.files.offer({ name: 'notes', files });
  const [path] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  const { id } = (await code.addProject({ path: path! })).value;
  if (trust) {
    const { preview } = await code.getRepo({ repoId: id, preview: true });
    await code.trustProject({ repoId: id, reviewHash: preview!.reviewHash });
  }
  return { id, url: '/code/' + legacyEntityId(id) };
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });
/** Everything in the code module that asks Git or a service. */
const GIT = ['sourceControl', 'diff', 'log', 'listPulls', 'listIssues', 'listPipelines'] as const;
const asked = () => GIT.flatMap((name) => h.callsTo(`code.${name}`)).length;

it('R5880: the dialog takes a folder without Git, with no error and no repository made', async () => {
  show('/code');
  await userEvent.click(await button(en.projects.add));
  expect(await screen.findByText(en.projects.any)).toBeVisible();
  h.core.state.files.offer({ name: 'notes', files: [note] });
  await userEvent.click(await button('Choose folder'));
  await waitFor(() => expect(screen.queryByText(en.projects.any)).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  const added = [...h.core.state.code.repos.values()].at(-1);
  expect(added).toMatchObject({ name: 'notes', git: false, trust: 'untrusted' });
  expect(h.callsTo('code.startGit')).toEqual([]);
  // Then its page opens, and it is a card among the others.
  expect(await screen.findByText(en.folder.without)).toBeVisible();
  cleanup();
  show('/code');
  const card = (await screen.findByText('notes')).closest('li');
  expect(within(card!).getAllByText(en.folder.label)[0]).toBeVisible();
});

it('R5886: the page says once why there are no changes, and asks Git nothing', async () => {
  const { url } = await add();
  show(url);
  expect(await screen.findByText(en.folder.without)).toBeVisible();
  const tabs = screen.getByRole('tablist', { name: en.tabs.label });
  expect(within(tabs).getAllByRole('tab')).toHaveLength(2);
  expect(screen.queryByText('HEAD')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(asked()).toBe(0);
});

it.each(['pulls', 'issues', 'pipelines'])('R5886: %s of a folder is its page', async (view) => {
  const { url } = await add();
  // The list of projects knows it first, as in the sidebar.
  show(`${url}/${view}`);
  expect(await screen.findByText(en.folder.without)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('R5887: one quiet button starts a repository, and the page turns into the changes', async () => {
  const { id, url } = await add();
  show(url);
  await userEvent.click(await button(en.folder.startGit));
  expect(await screen.findByRole('tab', { name: new RegExp(en.tabs.changes) })).toBeVisible();
  expect(screen.queryByText(en.folder.without)).toBeNull();
  expect(h.core.state.code.repo(id)).toMatchObject({ trust: 'trusted' });
  expect(h.core.state.code.repo(id).git).toBeUndefined();
});

it('R5889: a chat starts in the folder once the project is trusted', async () => {
  const { id, url } = await add();
  show(url);
  await userEvent.click(await button(en.folder.startChat));
  const [agent] = await screen.findAllByRole('menuitem');
  await userEvent.click(agent!);
  await waitFor(() => expect(address()).toMatch(/^\/chat\//));
  const tree = h.core.state.code.repo(id).worktrees[0]!;
  expect(h.callsTo('conversations.create')[0]?.input).toMatchObject({
    kind: 'session',
    worktreeId: tree.id,
  });
});

it('R5884: the review says what Koda cannot undo, before the person trusts the folder', async () => {
  const { url } = await add(false);
  show(url);
  expect(await screen.findByText(en.folder.without)).toBeVisible();
  expect(screen.queryByRole('button', { name: en.folder.startChat })).toBeNull();
  await userEvent.click(await button(en.review.short));
  expect(await screen.findByText(en.folder.undo)).toBeVisible();
  expect(screen.queryByText(en.review.warning)).toBeNull();
  await userEvent.click(await button(en.review.trust));
  // Behind the dialog, which stays open.
  expect(await screen.findByText(en.folder.startChat)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

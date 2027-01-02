import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useRoutes } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { IssueView, PipelineView, SourceControlView } from '@/services/code';
import { codePeer, examplePull, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, RightPanelSlot } from '@/shared/layout';
import en from './i18n/en.json';
import pt from './i18n/pt-BR.json';
import { routes } from './routes';
import { useReviewStore } from './store/review-store';

initI18n({ code: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
/** The procedure whose reads fail from now on. */
let failing: string | undefined;
let code: 'forge.not_found' | 'code.repo_not_found' = 'forge.not_found';
afterEach(() => {
  useReviewStore.setState({ drafts: {} });
  failing = undefined;
  code = 'forge.not_found';
  cleanup();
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
const pipeline: PipelineView = {
  id: 'run-1',
  repoId: exampleRepo.id,
  name: 'CI',
  branch: 'topic',
  commitSha: 'a'.repeat(64),
  commitMessage: 'Nightly change',
  trigger: 'push',
  status: 'success',
  startedAt: examplePull.createdAt,
  stages: [
    {
      name: 'Test',
      jobs: [
        { id: 'unit', name: 'Unit', status: 'success' },
        { id: 'lint', name: 'Lint', status: 'success' },
      ],
    },
  ],
};
const issue: IssueView = {
  repoId: exampleRepo.id,
  number: 7,
  title: 'Broken link',
  body: 'Details of the link',
  author: 'Dev',
  labels: [],
  createdAt: examplePull.createdAt,
  source: 'github',
  state: 'open',
  comments: [],
  assignmentAvailable: true,
};
const rows = <T,>(...items: T[]) => ({ items, nextCursor: null });

const Screen = () => useRoutes(routes);

function open(path: string) {
  const read =
    <T,>(name: string, value: T) =>
    async () => {
      if (failing === name) throw new KodaError(code);
      return value;
    };
  const { forgeStatus: _status, ...summary } = exampleRepo;
  peer = codePeer({
    listRepos: read('listRepos', rows(summary)),
    getRepo: read('getRepo', exampleRepo),
    sourceControl: read('sourceControl', source),
    getPull: read('getPull', examplePull),
    pullTimeline: read('pullTimeline', rows()),
    listNotes: read('listNotes', []),
    listPulls: async ({ state }) =>
      read('listPulls', rows(...(state === 'open' ? [examplePull] : [])))(),
    listIssues: read('listIssues', rows(issue)),
    getIssue: read('getIssue', issue),
    assignIssue: async () => {
      throw new KodaError(code);
    },
    listPipelines: read('listPipelines', rows(pipeline)),
    getPipeline: read('getPipeline', pipeline),
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <RightPanelProvider>
            <Screen />
            <RightPanelSlot />
          </RightPanelProvider>
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

/** The first page of the file also loads its modules, which takes long on a busy machine. */
const COLD = { timeout: 30_000 };
const failure = () => screen.queryByText('This item is unavailable to the selected account.');
/** The reads of `procedure` fail after a feed item, until the user presses the Retry beside it. */
async function failRefresh(procedure: string, topic: string, entityId: string | null = null) {
  failing = procedure;
  act(() => peer.layer.cache.applyFeedItem({ topic, entityId, op: 'upsert', seq: 9 }));
  await waitFor(() => expect(failure()).toBeInTheDocument());
}
async function recover(user: ReturnType<typeof userEvent.setup>) {
  failing = undefined;
  await user.click(within(failure()!).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(failure()).toBeNull());
}

it.each([
  ['the pull request', 'getPull', 'pulls'],
  ['the project', 'getRepo', 'integrations'],
  ['the timeline', 'pullTimeline', 'pulls'],
] as const)(
  'L30 §2.1: a failed refresh of %s keeps the review comment being typed',
  async (_, procedure, topic) => {
    const user = open('/code/acme-web/pulls/42');
    await user.type(
      await screen.findByRole('textbox', { name: 'Add a comment' }, COLD),
      'A long review',
    );
    await failRefresh(procedure, topic);
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('A long review');
    expect(screen.getAllByRole('alert')).not.toHaveLength(0);
    await recover(user);
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('A long review');
  },
);

it.each([['source control', 'sourceControl', 'worktrees']] as const)(
  'L20 §9.3: a failed refresh of %s keeps the pull request title being typed',
  async (_, procedure, topic) => {
    const user = open('/code/acme-web/changes/wt-checkout');
    const title = await screen.findByRole('textbox', { name: 'Pull request title' });
    await user.clear(title);
    await user.type(title, 'My own title');
    await failRefresh(procedure, topic, topic === 'worktrees' ? tree.id : null);
    expect(title).toBeVisible();
    expect(title).toHaveValue('My own title');
    await recover(user);
    expect(title).toBeVisible();
    expect(title).toHaveValue('My own title');
  },
);

it('L20 §9.1: a project that no longer exists is not kept on screen', async () => {
  open('/code/acme-web/pulls/42');
  await screen.findByRole('textbox', { name: 'Add a comment' }, COLD);
  failing = 'getRepo';
  code = 'code.repo_not_found';
  act(() =>
    peer.layer.cache.applyFeedItem({
      topic: 'integrations',
      entityId: null,
      op: 'upsert',
      seq: 9,
    }),
  );
  expect(await screen.findByText('Project not found')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Add a comment' })).toBeNull();
});

it.each([
  ['projects', '/code', 'web', 'listRepos', 'repos'],
  ['pull requests', '/code/acme-web/pulls', 'Fix navigation', 'listPulls', 'pulls'],
  ['issues', '/code/acme-web/issues', 'Broken link', 'listIssues', 'issues'],
  ['pipelines', '/code/acme-web/pipelines', 'Nightly change', 'listPipelines', 'pipelines'],
] as const)(
  'L30 §2.1: a failed refresh keeps the loaded rows of the %s page',
  async (_, path, row, procedure, topic) => {
    const user = open(path);
    const shown = () => screen.getAllByText(row);
    await screen.findAllByText(row);
    const before = shown().length;
    await failRefresh(procedure, topic);
    expect(shown()).toHaveLength(before);
    await recover(user);
    expect(shown()).toHaveLength(before);
  },
);

it('L20 §9.4: a failed issue refresh keeps the new worktree form open and blocks assignment', async () => {
  const user = open('/code/acme-web/issues?issue=7');
  const drawer = await screen.findByText('Details of the link');
  const assign = screen.getByRole('button', { name: 'Assign to agent' });
  await waitFor(() => expect(assign).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'New worktree' }));
  const name = await screen.findByRole('textbox', { name: /Name/ });
  await user.type(name, 'fix-link');
  await failRefresh('getIssue', 'issues');
  expect(name).toBeVisible();
  expect(name).toHaveValue('fix-link');
  expect(drawer).toBeInTheDocument();
  expect(assign).toBeDisabled();
});

it('L20 §9.5: a failed pipeline refresh keeps the run and the selected job', async () => {
  const user = open('/code/acme-web/pipelines/run-1');
  await user.click(await screen.findByRole('button', { name: /Lint/ }));
  expect(screen.getByRole('region', { name: 'Log of Lint' })).toBeVisible();
  await failRefresh('getPipeline', 'pipelines');
  expect(screen.getByRole('region', { name: 'Log of Lint' })).toBeVisible();
  await recover(user);
  expect(screen.getByRole('region', { name: 'Log of Lint' })).toBeVisible();
});

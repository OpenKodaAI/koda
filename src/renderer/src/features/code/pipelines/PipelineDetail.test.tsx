import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { PipelineView } from '@/services/code';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import { KodaError } from '@/services/integrations';
import { createHarness, fixtureId, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { PipelineDetail } from './PipelineDetail';

initI18n({ code: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
});

const repo = { ...exampleRepo, ciAgentId: fixtureId('agt', 'reviewer') };
const failed: PipelineView = {
  id: 'run-1',
  repoId: repo.id,
  name: 'CI',
  branch: 'feature',
  commitSha: 'a'.repeat(64),
  commitMessage: 'Change',
  trigger: 'push',
  status: 'failure',
  startedAt: '2026-12-17T00:00:00Z',
  stages: [{ name: 'Test', jobs: [{ id: 'original', name: 'Suite', status: 'failure' }] }],
  failureSummary: 'Original failure',
};
const retried: PipelineView = {
  ...failed,
  status: 'success',
  startedAt: '2026-12-17T01:00:00Z',
  failureSummary: undefined,
  stages: [{ name: 'Test', jobs: [{ id: 'retry', name: 'Suite', status: 'success' }] }],
};
function view(pipeline: PipelineView) {
  return (
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <PipelineDetail pipeline={pipeline} repo={repo} />
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>
  );
}
const explanationId = 'pxp_01JABCDEFG0123456789ABCDEF' as const;
const response = { value: { explanationId }, changeSeq: 1 };

it.each([
  ['a new attempt succeeds under the same pipeline id', failed, retried],
  [
    'only the attempt key changes between failures',
    { ...failed, attemptKey: '1'.repeat(64) },
    { ...failed, attemptKey: '2'.repeat(64), failureSummary: undefined },
  ],
] as const)('L20 AC 15: the previous explanation disappears when %s', async (_, first, next) => {
  let release!: () => void;
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* stream() {
    yield {
      type: 'items' as const,
      items: [{ state: 'running' as const, summaryDelta: 'First attempt failed' }],
      cursor: 1,
    };
    await late;
    yield {
      type: 'items' as const,
      items: [{ state: 'done' as const, summaryDelta: 'Late explanation' }],
      cursor: 2,
    };
  }
  peer = createHarness({
    target: 'web',
    client: ({ client }) =>
      wrapClient(client, (path, call) => {
        if (path === 'code.explainFailure') return async () => response;
        if (path === 'code.explanation') return async () => stream();
        return call;
      }),
  });
  const page = render(view(first));
  fireEvent.click(screen.getByRole('button', { name: 'Explain failure' }));
  expect(await screen.findByText('First attempt failed')).toBeVisible();
  page.rerender(view({ ...first, durationSeconds: 35 }));
  expect(screen.getByText('First attempt failed')).toBeVisible();
  page.rerender(view(next));
  await act(async () => {
    release();
    await late;
  });
  expect(screen.queryByText('explains the failure')).toBeNull();
  expect(screen.queryByText(/First attempt failed|Late explanation/)).toBeNull();
});

it('L20 AC 15: a late explain command cannot start a stream after a job retry', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const explainFailure = vi.fn(async () => {
    await pending;
    return response;
  });
  const explanation = vi.fn(async () => {
    throw new Error('Unexpected stream');
  });
  peer = codePeer({ explainFailure, explanation });
  const page = render(view(failed));
  fireEvent.click(screen.getByRole('button', { name: 'Explain failure' }));
  await waitFor(() => expect(explainFailure).toHaveBeenCalledTimes(1));
  page.rerender(
    view({
      ...failed,
      stages: [{ name: 'Test', jobs: [{ id: 'second', name: 'Suite', status: 'failure' }] }],
    }),
  );
  await act(async () => {
    release();
    await pending;
  });
  await waitFor(() => expect(peer.states).toContainEqual(['code.explainFailure', 'confirmed']));
  expect(explanation).not.toHaveBeenCalled();
  expect(screen.queryByText('explains the failure')).toBeNull();
  expect(screen.getByRole('button', { name: 'Explain failure' })).toBeEnabled();
});

it('L20 AC 15: saved text stays collapsed on a different attempt with the same job ids', async () => {
  peer = codePeer({});
  const page = render(view(failed));
  fireEvent.click(await screen.findByRole('button', { name: 'View saved explanation' }));
  expect(screen.getByText('Original failure')).toBeVisible();
  page.rerender(view({ ...failed, startedAt: retried.startedAt, failureSummary: 'New failure' }));
  expect(screen.queryByText('New failure')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'View saved explanation' }));
  expect(screen.getByText('New failure')).toBeVisible();
});

it('L20 AC 15: a successful attempt never offers an inherited failure summary', async () => {
  peer = codePeer({});
  const page = render(view(failed));
  fireEvent.click(await screen.findByRole('button', { name: 'View saved explanation' }));
  page.rerender(view({ ...failed, status: 'success' }));
  expect(screen.queryByText('Original failure')).toBeNull();
  expect(screen.queryByRole('button', { name: 'View saved explanation' })).toBeNull();
});

it('L20 AC 15: stage enrichment preserves an open explanation when the jobs are unchanged', async () => {
  peer = codePeer({});
  const stages = [
    ...failed.stages,
    { name: 'Checks', jobs: [{ id: 'second', name: 'Lint', status: 'success' as const }] },
  ];
  const page = render(view({ ...failed, stages }));
  fireEvent.click(await screen.findByRole('button', { name: 'View saved explanation' }));
  page.rerender(view({ ...failed, stages: [...stages].reverse(), stagesInferred: true }));
  expect(screen.getByText('Original failure')).toBeVisible();
});

const running: PipelineView = {
  ...failed,
  status: 'running',
  attemptKey: '1'.repeat(64),
  failureSummary: undefined,
  stages: [
    {
      name: 'Test',
      jobs: [
        { id: 'unit', name: 'Unit', status: 'running' },
        { id: 'lint', name: 'Lint', status: 'success' },
      ],
    },
  ],
};
const log = (name: string) => screen.queryByRole('region', { name: 'Log of ' + name });

it('L20 §9.5: a new attempt key alone keeps the selected job and its log view', () => {
  peer = codePeer({});
  const page = render(view(running));
  fireEvent.click(screen.getByRole('button', { name: /Lint/, pressed: false }));
  const region = log('Lint');
  expect(region).toBeVisible();
  // GitLab derives the attempt from `updated_at`, which moves while the pipeline runs.
  page.rerender(view({ ...running, attemptKey: '2'.repeat(64) }));
  expect(log('Lint')).toBe(region);
  page.rerender(view({ ...running, status: 'failure', attemptKey: '3'.repeat(64) }));
  expect(log('Lint')).toBe(region);
});

it('L20 §9.5: a new attempt key alone keeps the reason a cancel was refused', async () => {
  peer = codePeer({
    cancelPipeline: async () => {
      throw new KodaError('forge.not_found');
    },
  });
  const page = render(view(running));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  page.rerender(view({ ...running, attemptKey: '2'.repeat(64) }));
  expect(screen.getByRole('alert')).toBeVisible();
});

it('L20 §9.5: a retry with new job ids follows the selected job by name, else shows the default job', () => {
  peer = codePeer({});
  const page = render(view(running));
  fireEvent.click(screen.getByRole('button', { name: /Lint/, pressed: false }));
  const stages = [
    {
      name: 'Test',
      jobs: [
        { id: 'unit-2', name: 'Unit', status: 'success' as const },
        { id: 'lint-2', name: 'Lint', status: 'queued' as const },
        { id: 'build-2', name: 'Build', status: 'running' as const },
      ],
    },
  ];
  page.rerender(view({ ...running, attemptKey: '2'.repeat(64), stages }));
  expect(log('Lint')).toBeVisible();
  const [stage] = stages;
  const jobs = stage!.jobs.filter((job) => job.name !== 'Lint');
  page.rerender(view({ ...running, attemptKey: '3'.repeat(64), stages: [{ ...stage!, jobs }] }));
  expect(log('Lint')).toBeNull();
  expect(log('Build')).toBeVisible();
});

it('R5791: a failed run has one filled action, and running everything again is in the menu', async () => {
  const rerunChecks = vi.fn(async () => ({ value: { ok: true as const }, changeSeq: 1 }));
  peer = codePeer({ rerunChecks });
  render(view(failed));
  expect(screen.getByRole('button', { name: 'Fix with an agent' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: en.pipelines.rerunAll })).toBeNull();
  const more = screen.getByRole('button', { name: en.pipelines.rerunMore });
  act(() => more.focus());
  fireEvent.keyDown(more, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: en.pipelines.rerunAll }));
  await waitFor(() => expect(rerunChecks).toHaveBeenCalledOnce());
});

it('R5791: a run that passed offers no fix', () => {
  peer = codePeer({});
  render(view(retried));
  expect(screen.queryByRole('button', { name: 'Fix with an agent' })).toBeNull();
  expect(screen.getByRole('button', { name: en.pipelines.rerunAll })).toBeVisible();
});

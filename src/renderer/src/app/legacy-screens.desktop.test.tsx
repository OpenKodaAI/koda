import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  type Harness,
  withoutCapabilities,
} from '@/services/data/test-harness';
import type * as TargetModule from '@/services/target';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider } from '@/shared/layout';
import { GitProfilesLoader } from './git-profiles/GitProfilesLoader';
import { preloadParts } from '@/shared/feature';
import { localeBundles, shellRoutes } from './registry';

/**
 * Exercise both a desktop missing a capability and a current desktop with no records.
 * A missing feature can show "Coming soon". A missing project needs its own empty state.
 */

vi.mock('@/services/target', async (original) => ({
  ...(await original<typeof TargetModule>()),
  KODA_TARGET: 'desktop',
}));
vi.mock('@/services/demo', () => ({ ON_MOCK_CORE: false }));

initI18n(localeBundles, 'en');

/** Fixture names the web build shows; none may appear on the desktop. */
const FIXTURE_TEXT = [/acme\/web/, /Checkout redesign/, /Nightly digest/];

const SCREENS: [string, string][] = [
  ['home', '/home'],
  ['tasks', '/tasks'],
  ['task workflow', '/tasks/workflow'],
  ['automations', '/automations'],
  ['an automation', '/automations/auto-1'],
  ['integrations', '/integrations'],
  ['reports', '/reports'],
  ['inbox', '/inbox'],
  ['the tools of an agent', `/agents/${fixtureId('agt', 'nova')}?section=tools`],
];

const PROJECT_SCREENS: [string, string][] = [
  ['a project', '/code/acme-web'],
  ['changes', '/code/acme-web/changes/wt-1'],
  ['pull requests', '/code/acme-web/pulls'],
  ['a pull request', '/code/acme-web/pulls/1'],
  ['issues', '/code/acme-web/issues'],
  ['pipelines', '/code/acme-web/pipelines'],
  ['a pipeline', '/code/acme-web/pipelines/p-1'],
  ['terminal', '/code/acme-web/terminal'],
];

let harness: Harness;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

// The code of the pages comes from the disk, which the fake timers do not wait for.
beforeAll(() => preloadParts());
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

async function open(path: string, mode: 'legacy' | 'current' | 'empty' = 'legacy') {
  harness = createHarness({
    target: 'desktop',
    params: mode === 'empty' ? 'live=off&seed=empty' : 'live=off',
    ...(mode === 'legacy'
      ? {
          client: withoutCapabilities(
            'integrations.list',
            'mcp.listServers',
            'mcp.listRuntimes',
            'code.getRepo',
            'code.listGitProfiles',
            'reports.usage',
            'tasks.list',
            'tasks.counts',
            'workflow.get',
            'inbox.list',
            'automations.list',
            'automations.get',
          ),
        }
      : {}),
  });
  setDataLayerForTests(harness.layer);
  const router = createMemoryRouter(shellRoutes, { initialEntries: [path] });
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <RightPanelProvider>
          <GitProfilesLoader />
          <RouterProvider router={router} />
        </RightPanelProvider>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(1_500);
}

describe('legacy screens on the desktop build', () => {
  it('serves the skills library from a Core query on desktop', async () => {
    await open('/agents/skills');
    expect(await screen.findByRole('button', { name: 'New skill' })).toBeEnabled();
    expect(harness.callsTo('skills.list')).toHaveLength(1);
    expect(screen.queryByText('Coming soon')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
  });

  it.each([
    ['/integrations', 'mcp.listServers'],
    [`/agents/${fixtureId('agt', 'nova')}?section=tools`, 'mcp.listServers'],
    ['/settings/integrations', 'mcp.listRuntimes'],
  ])(
    'L30 AC 15: %s uses the advertised Core account and MCP capabilities',
    async (path, procedure) => {
      await open(path, 'current');
      // In the settings they are behind a line that opens.
      const fold = screen.queryByRole('button', { name: 'Programs for MCP servers' });
      if (fold) fireEvent.click(fold);
      await waitFor(() => expect(harness.callsTo(procedure).length).toBeGreaterThan(0));
      expect(harness.callsTo('integrations.list').length).toBeGreaterThan(0);
      expect(screen.queryByText('Coming soon')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
    },
  );

  it('L30 AC 15: the reports page asks the Core for its report', async () => {
    await open('/reports', 'current');
    await waitFor(() => expect(harness.callsTo('reports.usage').length).toBeGreaterThan(0));
    expect(screen.queryByText('Coming soon')).toBeNull();
    for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
  });

  it.each(PROJECT_SCREENS)(
    'L30 AC 15: %s reports an absent project when Code is available',
    async (_name, path) => {
      const repoId = fixtureId('rep', 'gone');
      await open(path.replace('acme-web', repoId), 'empty');
      expect(await screen.findByText('Project not found')).toBeVisible();
      expect(harness.callsTo('code.getRepo')).toContainEqual(
        expect.objectContaining({ input: expect.objectContaining({ repoId }) }),
      );
      expect(screen.queryByText('Coming soon')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
    },
  );

  it('L30 AC 15: an empty project profile list offers creation when available', async () => {
    await open('/settings/git', 'empty');
    expect(await screen.findByRole('button', { name: 'Add profile' })).toBeEnabled();
    expect(harness.callsTo('code.listGitProfiles')).toHaveLength(1);
    expect(screen.queryByText('Coming soon')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
  });

  it.each([...SCREENS, ...PROJECT_SCREENS])(
    '%s shows "Coming soon" and no loader or fixture',
    async (_name, path) => {
      await open(path);
      expect(harness.callsTo('code.getRepo')).toHaveLength(0);
      expect(harness.callsTo('code.listGitProfiles')).toHaveLength(0);
      await waitFor(() => expect(screen.getAllByText('Coming soon').length).toBeGreaterThan(0));
      // No page loader left spinning.
      expect(screen.queryByRole('status')).toBeNull();
      for (const text of FIXTURE_TEXT) expect(screen.queryByText(text)).toBeNull();
    },
  );

  it.each([
    ['the Git profiles', '/settings/git'],
    ['the integrations summary', '/settings/integrations'],
  ])('%s of the settings say "Coming soon" too', async (_name, path) => {
    await open(path);
    expect(harness.callsTo('code.getRepo')).toHaveLength(0);
    expect(harness.callsTo('code.listGitProfiles')).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByText('Coming soon').length).toBeGreaterThan(0));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

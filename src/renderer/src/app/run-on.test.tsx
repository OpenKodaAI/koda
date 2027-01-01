import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { blankDraft, toCreate, toPatch } from '@/features/automations/lib/draft';
import { NewSessionForm } from '@/features/chat';
import { NewWorktreeDialog } from '@/features/code/projects/NewWorktreeDialog';
import { TaskPlace, taskProject } from '@/features/tasks/components/TaskPlace';
import { DataLayerProvider, legacyEntityId } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  createMockCore,
  fixtureId,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { features } from './registry';

/** "Run on" of L24b §9: each place offers what the Core takes there, and nothing with one host. */

initI18n(Object.fromEntries(features.map(({ id, locales }) => [id, locales])), 'en');
const MINI = fixtureId('hst', 'mac-mini');
let harness: Harness;

beforeEach(() => {
  Element.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => setDataLayerForTests(undefined));

function show(children: ReactNode, params = '') {
  harness = createHarness({
    target: 'web',
    params: `live=off&${params}`,
    // One project is on the host.
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'code.listRepos'
          ? async (...args) => {
              const page = (await call(...args)) as { items: { hostId: string }[] };
              const [first, ...rest] = page.items;
              return { ...page, items: [{ ...first, hostId: MINI }, ...rest] };
            }
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
  return render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider>
        <MemoryRouter>{children}</MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
}
const pick = async (label: string, option: RegExp) => {
  const field = await screen.findByRole('combobox', { name: label });
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

it('starts a conversation on the picked host', async () => {
  const done = vi.fn();
  show(<NewSessionForm onDone={done} />);
  await pick('Run on', /mac-mini/);
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(harness.callsTo('conversations.create')[0]?.input).toMatchObject({
    kind: 'session',
    hostId: MINI,
  });
});

it('offers no host while there is only this computer', async () => {
  show(<NewSessionForm onDone={() => undefined} />, 'seed=empty');
  await waitFor(() => expect(harness.callsTo('hosts.list').length).toBeGreaterThan(0));
  expect(screen.queryByRole('combobox', { name: 'Run on' })).toBeNull();
});

it('chooses the place of a task by its project', async () => {
  const change = vi.fn();
  show(<TaskPlace value="" onChange={change} />);
  await pick('Project', /^acme\/web/);
  const id = change.mock.calls[0]?.[0] as string;
  expect(taskProject(id).repoId).toMatch(/^rep_/);
  expect(taskProject('')).toEqual({});
});

it('says where a worktree goes, because the project decides it', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  const [first] = (await core.client.code.listRepos({})).items;
  show(
    <NewWorktreeDialog
      repoId={legacyEntityId(first?.id ?? '')}
      defaultBranch="main"
      onClose={() => undefined}
    />,
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('Runs on mac-mini, where the project is.')).toBeVisible();
});

it('sends the host of an automation, and can bring it back to this computer', () => {
  const draft = blankDraft('agent-1');
  expect(toCreate(draft, '')).not.toHaveProperty('hostId');
  const away = { ...draft, hostId: MINI };
  expect(toCreate(away, '')).toMatchObject({ hostId: MINI });
  expect(toPatch(away, draft, '')).toMatchObject({ hostId: 'hst_local' });
});

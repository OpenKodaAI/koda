import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, createMockCore } from '@/services/data/test-harness';
import { HomePage } from './HomePage';

afterEach(() => setDataLayerForTests(undefined));

function open(params = '') {
  const core = createMockCore({ params: new URLSearchParams(`live=off&${params}`) });
  const { layer } = createHarness({ target: 'web', core });
  setDataLayerForTests(layer);
  render(
    <DataLayerProvider layer={layer}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/home']}>
          <HomePage />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
  return core;
}

const taskLinks = () =>
  screen
    .getAllByRole('link')
    .filter((link) => /^\/tasks\/tsk_/.test(link.getAttribute('href') ?? ''));

describe('HomePage on the Core (15-home)', () => {
  it('lists the tasks in motion under their real ids', async () => {
    open();
    expect(await screen.findByText('tasks.title', undefined, { timeout: 30_000 })).toBeVisible();
    expect(taskLinks().length).toBeGreaterThan(0);
  });

  it('follows a task that is closed elsewhere, without a reload', async () => {
    const core = open();
    await screen.findByText('tasks.title', undefined, { timeout: 30_000 });
    const href = taskLinks()[0]?.getAttribute('href') ?? '';
    const id = href.slice('/tasks/'.length) as Parameters<typeof core.client.tasks.move>[0]['id'];
    await core.client.tasks.move({ id, stateId: 'done', beforeId: null });
    await waitFor(() =>
      expect(taskLinks().some((link) => link.getAttribute('href') === href)).toBe(false),
    );
  });

  it('says what will appear in a workspace without tasks', async () => {
    open('seed=empty');
    expect(await screen.findByText('tasks.empty', undefined, { timeout: 30_000 })).toBeVisible();
  });
});

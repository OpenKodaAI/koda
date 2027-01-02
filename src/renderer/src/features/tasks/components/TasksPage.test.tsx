import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, createMockCore, type Harness } from '@/services/data/test-harness';
import { TooltipProvider } from '@/design-system/primitives';
import { RightPanelProvider } from '@/shared/layout';
import { emptyFilters } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import { TasksPage } from './TasksPage';

let harness: Harness;

afterEach(() => {
  setDataLayerForTests(undefined);
  useTasksView.setState({ filters: emptyFilters, query: '', showClosed: false, view: 'board' });
});

function open(path: string, params = '') {
  const core = createMockCore({ params: new URLSearchParams(`live=off&${params}`) });
  harness = createHarness({ target: 'web', core });
  setDataLayerForTests(harness.layer);
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider>
        <RightPanelProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/tasks/:taskId" element={<TasksPage />} />
            </Routes>
          </MemoryRouter>
        </RightPanelProvider>
      </TooltipProvider>
    </DataLayerProvider>,
  );
  return core;
}

const dialog = () => screen.findByRole('dialog', undefined, { timeout: 30_000 });

describe('TasksPage on the Core (L17 §9)', () => {
  it('stops the run of a task and offers to start it again', async () => {
    open('/tasks/task-1');
    const drawer = await dialog();
    fireEvent.click(within(drawer).getByRole('button', { name: 'common:actions.stop' }));
    fireEvent.click(await within(drawer).findByRole('button', { name: 'run.start' }));
    expect(await within(drawer).findByText('run.working')).toBeVisible();
  }, 60_000);
});

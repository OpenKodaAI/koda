import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, startComputer, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { AgentsItem } from './AgentsItem';

let harness: Harness;
beforeEach(() => {
  initI18n({ statusbar: { en, 'pt-BR': pt } }, 'en');
  harness = createHarness();
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});

const RUN = 'run_01JM0CK0000000000000000008';
function show() {
  const row = { agentId: 'agt_x', mood: 'working', activity: 'Reading', startedAt: Date.now() };
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter>
          <AgentsItem count={1} running={[{ ...row, mood: 'working', runId: RUN }]} />
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /1 running/ }));
}

it('L23 §9: the line of a running agent says that it uses the browser or controls the screen', async () => {
  const browser = startComputer(harness, 'browser', RUN);
  show();
  expect(await screen.findByText(/^using the browser/)).toBeVisible();
  const screenOf = startComputer(harness, 'desktop', RUN);
  act(() => void harness.core.state.kernel.change('computer', null));
  expect(await screen.findByText(/^controlling the screen/)).toBeVisible();
  act(() => void browser.computer.stop(browser.session.view.id));
  act(() => void screenOf.computer.stop(screenOf.session.view.id));
  expect(await screen.findByText(/^Reading/)).toBeVisible();
});

it('L23 §9: the session of another run does not change the line', async () => {
  startComputer(harness, 'desktop');
  show();
  await act(() => harness.core.client.computer.status({}));
  expect(screen.getByText(/^Reading/)).toBeVisible();
});

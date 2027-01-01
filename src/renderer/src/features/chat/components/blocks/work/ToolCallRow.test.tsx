import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { computerFeature } from '@/features/computer';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  startComputer,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { ToolCallRow } from './ToolCallRow';

let harness: Harness;
beforeEach(() => {
  initI18n({ computer: allWords(computerFeature) }, 'en');
  harness = createHarness();
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});

it('L23 §9: a call of the browser shows its class, and its picture when the row is open', async () => {
  const { session } = startComputer(harness, 'browser');
  const frame = session.actions.at(-1)?.frame;
  if (!frame) throw new Error('the action left a picture');
  render(
    <DataLayerProvider layer={harness.layer}>
      <ToolCallRow
        call={{
          id: 'call_1',
          kind: 'web',
          label: 'Looked at the page',
          status: 'done',
          actionClass: 'observe',
          frame,
        }}
      />
    </DataLayerProvider>,
  );
  expect(screen.getByText('Looks')).toBeVisible();
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByRole('img', { name: 'Picture after this action' })).toBeVisible();
});

it.each([
  ['en', 'The picture is no longer kept.'],
  ['pt-BR', 'A imagem não está mais guardada.'],
] as const)(
  'L23 §5.10: a row whose picture was let go stays and says so (%s)',
  async (lng, words) => {
    initI18n({ computer: allWords(computerFeature) }, lng);
    const call = {
      id: 'call_1',
      kind: 'web' as const,
      label: 'computer',
      status: 'done' as const,
      actionClass: 'observe' as const,
      frame: `blb_${'0'.repeat(64)}` as const,
    };
    render(
      <DataLayerProvider layer={harness.layer}>
        <ToolCallRow call={call} />
      </DataLayerProvider>,
    );
    fireEvent.click(screen.getByRole('button'));
    // The desktop asks for the bytes in the image element, and the Core refuses them.
    fireEvent.error(await screen.findByRole('img'));
    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
  },
);

/** A call that the Core has a record of, with the output that it left. */
function recorded(output: string) {
  const stepId = fixtureId('stp', 'recorded');
  const { tools } = harness.core.state;
  const at = new Date().toISOString();
  tools.requested(
    {
      ...{ id: 'aud_1', stepId, runId: fixtureId('run', 'recorded'), toolName: 'shell' },
      ...{ classes: ['execute'], decision: 'allow', approvalId: null, at, reasonCodes: [] },
    } as unknown as Parameters<typeof tools.requested>[0],
    fixtureId('ses', 'recorded'),
    { command: 'pnpm test' },
  );
  tools.update({ id: stepId, status: 'running', errorCode: null, endedAt: null } as never);
  tools.update({ id: stepId, status: 'done', errorCode: null, endedAt: at } as never, output);
  return stepId;
}

const row = (id: string) =>
  render(
    <DataLayerProvider layer={harness.layer}>
      <ToolCallRow call={{ id, kind: 'run', label: 'Ran', target: 'pnpm test', status: 'done' }} />
    </DataLayerProvider>,
  );

it('L08 §9.1: the details of a call show its input and all of its output, a page at a time', async () => {
  const id = recorded(`first ${'x'.repeat(70_000)} last`);
  row(id);
  fireEvent.click(screen.getByRole('button', { name: /Ran/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Details of Ran pnpm test' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Ran' }));
  expect(await dialog.findByText('Allowed')).toBeInTheDocument();
  expect(dialog.getByLabelText('Input')).toHaveTextContent('"command": "pnpm test"');
  await waitFor(() => expect(dialog.getByLabelText('Output')).toHaveTextContent(/^first/));
  expect(dialog.queryByText(/last$/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'Show more output' }));
  expect(await dialog.findByText(/last$/)).toBeInTheDocument();
  expect(dialog.queryByRole('button', { name: 'Show more output' })).toBeNull();
});

it('says when there is no record of a call, and offers none for a row without a step', async () => {
  const { unmount } = row(fixtureId('stp', 'gone'));
  fireEvent.click(screen.getByRole('button', { name: /Ran/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Details/ }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  unmount();
  row('call_1');
  expect(screen.queryByRole('button')).toBeNull();
});

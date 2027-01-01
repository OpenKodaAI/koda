import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkflowState } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { mountScreen } from '@/testing/mount-screen';
import { tasksFeature } from '../..';
import { DeleteStateDialog } from './DeleteStateDialog';

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const state: WorkflowState = { id: 'tst_1', name: 'QA', category: 'in-review', hue: 200 };

// `workflow.removeState` clears the rules that point to the state, whatever its number of tasks.
it.each([
  ['en', undefined],
  ['en', 0],
  ['en', 1],
  ['en', 3],
  ['pt-BR', undefined],
  ['pt-BR', 0],
  ['pt-BR', 1],
  ['pt-BR', 3],
] as const)(
  'L17 §5.6, R5762: the dialog says that automations are turned off (%s, %s tasks)',
  async (locale, count) => {
    initI18n({ tasks: allWords(tasksFeature) }, locale);
    await mountScreen(<DeleteStateDialog state={state} count={count} onClose={() => undefined} />);
    expect(screen.getByRole('dialog')).toHaveTextContent(
      locale === 'en'
        ? 'Automations that point to it will be turned off.'
        : 'As automações que apontam para ele serão desligadas.',
    );
    if (count) expect(screen.getByRole('dialog')).toHaveTextContent(String(count));
  },
);

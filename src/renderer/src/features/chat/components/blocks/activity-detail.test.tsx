import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MessageBlock } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { usePreferences, type ActivityDetail } from '@/shared/preferences';
import { initI18n } from '@/shared/i18n';
import chatEn from '../../i18n/en.json';
import { BlockRenderer } from './BlockRenderer';

initI18n({ chat: { en: chatEn, 'pt-BR': chatEn } }, 'en');

const work: MessageBlock = {
  type: 'work',
  status: 'done',
  durationSeconds: 38,
  calls: [
    {
      id: 'a',
      kind: 'think',
      label: 'Thought',
      target: 'The prices are in',
      status: 'done',
      output: 'The prices are in plans.ts.',
    },
    { id: 'b', kind: 'read', label: 'Read', target: 'src/plans.ts', status: 'done' },
    {
      id: 'c',
      kind: 'run',
      label: 'Ran',
      target: 'pnpm test',
      status: 'failed',
      output: '1 failed',
    },
  ],
};
const plan: MessageBlock = {
  type: 'plan',
  title: 'Ship the page',
  steps: [
    { label: 'Move the prices', status: 'done' },
    { label: 'Write the test', status: 'active' },
  ],
};

let harness: Harness;
beforeEach(() => {
  harness = createHarness();
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  act(() => usePreferences.setState({ activityDetail: 'normal' }));
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});

const choose = (activityDetail: ActivityDetail) =>
  act(() => usePreferences.setState({ activityDetail }));
const show = (block: MessageBlock) =>
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider>
        <MemoryRouter>
          <BlockRenderer block={block} context={{ conversationId: 'c', messageId: 'm' }} />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );

describe('what an agent did, at each level of detail', () => {
  it('normal: one line for the work, and a step opens when it is pressed', () => {
    show(work);
    const line = screen.getByRole('button', { name: /Worked for 38s/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('1 failed', { selector: 'pre' })).toBeNull();
    fireEvent.click(line);
    expect(screen.getByText('src/plans.ts')).toBeVisible();
    expect(screen.getByRole('button', { name: /pnpm test/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('verbose: every step with its reasoning and its output', () => {
    choose('verbose');
    show(work);
    expect(screen.getByText('The prices are in plans.ts.')).toBeVisible();
    // The start of the thought is not said above it again.
    expect(screen.queryByText('The prices are in')).toBeNull();
    expect(screen.getByText('1 failed', { selector: 'pre' })).toBeVisible();
    // A person can still fold it.
    fireEvent.click(screen.getByRole('button', { name: /Worked for 38s/ }));
    expect(screen.getByRole('button', { name: /Worked for 38s/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('compact: a plan is the step at hand on one line, and its card is a press away', () => {
    choose('compact');
    show(plan);
    const line = screen.getByRole('button', { name: /Write the test/ });
    expect(line).toHaveTextContent('1 of 2');
    expect(screen.queryByText('Move the prices')).toBeNull();
    fireEvent.click(line);
    expect(screen.getByText('Move the prices')).toBeVisible();
  });

  it('another level counts for what was opened by hand before', () => {
    show(work);
    fireEvent.click(screen.getByRole('button', { name: /Worked for 38s/ }));
    choose('verbose');
    choose('compact');
    expect(screen.getByRole('button', { name: /Worked for 38s/ })).toBeVisible();
    choose('verbose');
    expect(screen.getByRole('button', { name: /Worked for 38s/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});

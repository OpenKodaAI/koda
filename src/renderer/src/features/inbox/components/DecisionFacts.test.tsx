import { render, screen } from '@testing-library/react';
import { expect, it, onTestFinished } from 'vitest';
import { DataLayerProvider, type ApprovalCardView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import { DecisionFacts } from './DecisionFacts';

initI18n({ inbox: { en, 'pt-BR': en } }, 'en');

function show(card: object) {
  const harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  onTestFinished(() => setDataLayerForTests(undefined));
  const base = { target: null, reasons: [], details: [], expiresAt: null };
  return render(
    <DataLayerProvider layer={harness.layer}>
      <DecisionFacts card={{ ...base, ...card } as unknown as ApprovalCardView} noSandbox={false} />
    </DataLayerProvider>,
  );
}

it('L24b §5.18: says on which host the work is, once', async () => {
  const hostId = fixtureId('hst', 'mac-mini');
  const { unmount } = show({ hostId });
  expect(await screen.findByText('mac-mini')).toBeVisible();
  expect(screen.getByText('Host').tagName).toBe('DT');
  unmount();
  show({ hostId, details: [{ label: 'Host', value: 'mac-mini' }] });
  expect(await screen.findAllByText('mac-mini')).toHaveLength(1);
});

it('L23 §5.5: a warning is a sentence and no pair of a name and a value', () => {
  show({ details: [{ label: 'Full control of that computer', value: '' }] });
  expect(screen.getByText('Full control of that computer').tagName).toBe('P');
  expect(screen.queryByRole('term')).toBeNull();
});

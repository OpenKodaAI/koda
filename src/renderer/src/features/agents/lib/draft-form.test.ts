import { expect, it } from 'vitest';
import { EFFORT_LADDER } from '@/design-system/primitives';
import { toCoreForm } from '@/services';
import { emptyForm } from './creation';
import { formFromDraft } from './draft-form';

const fallback = emptyForm({ seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' });

it('L10 §4.2: a draft comes back with the level that was chosen, whichever it is', () => {
  for (const effort of EFFORT_LADDER) {
    const draft = toCoreForm({ ...fallback, effort });
    expect(formFromDraft(draft, fallback, '2027-01-02T00:00:00Z').effort).toBe(effort);
  }
  const draft = { ...toCoreForm(fallback), effort: 'later' as 'max' };
  expect(formFromDraft(draft, fallback, '2027-01-02T00:00:00Z').effort).toBe(fallback.effort);
});

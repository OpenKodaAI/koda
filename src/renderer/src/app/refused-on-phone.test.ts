import { expect, it } from 'vitest';
import en from '@/shared/i18n/locales/en.json';
import pt from '@/shared/i18n/locales/pt-BR.json';
import { DATA_LAYER_KEYS } from '@/services/data/feedback';

it('R5566, L30 §4.2: a phone whose command was refused is sent to the computer, not told that it was saved', () => {
  expect(DATA_LAYER_KEYS.localOnly).toBe('common.local_only');
  expect(en.local_only).toBe('Do this on your computer.');
  expect(pt.local_only).toBe('Faça isso no seu computador.');
});

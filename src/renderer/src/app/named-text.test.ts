import { afterEach, beforeAll, expect, it } from 'vitest';
import { errorText } from '@/features/providers/lib/actions';
import { i18n, initI18n } from '@/shared/i18n';
import { translateMessage } from '@/shared/i18n/translate-message';
import { localeBundles } from './registry';

beforeAll(() => initI18n(localeBundles, 'en'));
afterEach(() => i18n.changeLanguage('en'));

it('R5731, L07 §5.5: the note of a switch names both models, or only the new one', () => {
  const say = (params: Record<string, string>) =>
    translateMessage({ key: 'run.notice.model_switched', params });
  expect(say({ model: 'Sonnet 5' })).toBe('Switched to Sonnet 5');
  expect(say({ from: 'Opus 5', model: 'Sonnet 5' })).toBe('Switched from Opus 5 to Sonnet 5');
});

it('R5732, L00 §4.5: a text names whom it knows, and needs no name', () => {
  expect(errorText('provider.timeout')).toBe('The provider took too long to answer.');
  expect(errorText('provider.timeout', { provider: 'OpenAI' })).toBe(
    'OpenAI took too long to answer.',
  );
  expect(errorText('provider.unreachable', { provider: 'OpenAI' })).toBe(
    "Can't reach the provider.",
  );
});

it('R5732: a value that nobody gave is a gap, never the name of a variable', () => {
  expect(translateMessage({ key: 'inbox.run_failed' })).toContain('…');
  expect(translateMessage({ key: 'inbox.run_failed' })).not.toContain('{{');
});

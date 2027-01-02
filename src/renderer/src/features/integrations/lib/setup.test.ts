import { expect, it } from 'vitest';
import type { connectionChoices } from '@koda/contracts/integration-fields';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { fillPage, recognised } from './setup';

/** The real catalogue, as `vite.shared.ts` hands it to the mock Core. */
declare const __KODA_MOCK_CONNECTIONS__: ReturnType<typeof connectionChoices>;
const methods = __KODA_MOCK_CONNECTIONS__.flatMap(({ auth }) => auth);

it('L16 §5.1.1: every step has its text in both languages', () => {
  const keys = methods.flatMap(({ setup }) => setup ?? []).map(({ text }) => text.key);
  expect(keys.length).toBeGreaterThan(20);
  for (const key of keys) {
    const name = key.replace('integrations.setup.', '');
    expect(en.setup, name).toHaveProperty(name);
    expect(ptBR.setup, name).toHaveProperty(name);
  }
});

it('L16 §5.1.1: a value of the form goes into the address, encoded', () => {
  const form = document.createElement('form');
  form.innerHTML = '<input name="apiKey" value=" a&b " />';
  expect(fillPage('https://example.com/?key={apiKey}', form)).toBe(
    'https://example.com/?key=a%26b',
  );
  expect(fillPage('https://example.com/?key={other}', form)).toBeUndefined();
  expect(fillPage('https://example.com/', null)).toBe('https://example.com/');
});

it('L16 AC 44: recognises a value only by the shape of its own field', () => {
  const field = { secret: true, required: true, label: { key: 'integrations.field' } };
  const method = {
    type: 'token' as const,
    available: true,
    fields: [
      { ...field, name: 'token', shape: 'ab\\d+' },
      { ...field, name: 'email' },
    ],
  };
  expect(recognised(method, 'token', ' ab12 ')).toBe(true);
  expect(recognised(method, 'token', 'xab12')).toBe(false);
  expect(recognised(method, 'email', 'ab12')).toBe(false);
});

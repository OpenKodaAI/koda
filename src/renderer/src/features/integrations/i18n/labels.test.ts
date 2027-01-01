import { describe, expect, it } from 'vitest';
import en from './en.json';
import ptBR from './pt-BR.json';

describe('integrations labels', () => {
  // label-content-name-mismatch: the accessible name must contain the visible text.
  it.each([
    ['en', en],
    ['pt-BR', ptBR],
  ])('"view all" name starts with its visible text (%s)', (_, dict) => {
    expect(dict.viewAllLabel.startsWith(dict.viewAll)).toBe(true);
  });
});

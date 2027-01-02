import { expect, it } from 'vitest';
import { TAILSCALE_PROBLEMS } from '../../src/core/remote/tailscale-cli';
import en from '../../src/renderer/src/shared/i18n/locales/en.json';
import pt from '../../src/renderer/src/shared/i18n/locales/pt-BR.json';

it('L24 §5.1: each problem with Tailscale has its own sentence in both languages', () => {
  for (const words of [en, pt])
    expect(Object.keys(words.refused.remote.tailscale_unavailable).sort()).toEqual(
      [...TAILSCALE_PROBLEMS].sort(),
    );
});

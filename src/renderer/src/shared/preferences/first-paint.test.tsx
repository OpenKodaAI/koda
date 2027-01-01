import { render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import page from '../../../index.html?raw';
import script from '../../../public/first-paint.js?raw';
import { BOOT_KEY, writeBoot } from './boot-cache';
import { PreferencesEffects } from './PreferencesEffects';
import { preferenceDefaults, usePreferences } from './preferences-store';

const html = document.documentElement;

/** As the browser runs it, before the page has a body. */
function open(theme: 'dark' | 'light' | 'system' | undefined, system: 'dark' | 'light' = 'dark') {
  html.dataset['theme'] = 'dark';
  localStorage.clear();
  if (theme) writeBoot({ ...preferenceDefaults, theme, locale: 'pt-BR', fontSize: 13 });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(system) }));
  (0, eval)(script);
}
afterEach(() => vi.unstubAllGlobals());

describe('the first frame of a window', () => {
  it('L27 B4: has the theme of the last window before anything is drawn', () => {
    open('light');
    expect(html.dataset['theme']).toBe('light');
    expect(html.lang).toBe('pt-BR');
    open('dark', 'light');
    expect(html.dataset['theme']).toBe('dark');
    open('system', 'light');
    expect(html.dataset['theme']).toBe('light');
    open(undefined, 'light');
    expect(html.dataset['theme']).toBe('light');
  });

  it('stays with the page as it is when the stored values cannot be read', () => {
    open('light');
    localStorage.setItem(BOOT_KEY, 'not json');
    (0, eval)(script);
    expect(html.dataset['theme']).toBe('dark');
  });

  it('is loaded in the head without `defer`, so that the browser waits for it', () => {
    const head = page.slice(0, page.indexOf('</head>'));
    expect(head).toContain('<script src="/first-paint.js"></script>');
  });

  it('gives React no frame with other values either', () => {
    initI18n({}, 'en');
    usePreferences.setState({ theme: 'light', density: 'compact' });
    const seen: (string | undefined)[] = [];
    function After() {
      useLayoutEffect(() => void seen.push(html.dataset['theme'], html.dataset['density']), []);
      return null;
    }
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    render(
      <>
        <PreferencesEffects />
        <After />
      </>,
    );
    expect(seen).toEqual(['light', 'compact']);
  });
});

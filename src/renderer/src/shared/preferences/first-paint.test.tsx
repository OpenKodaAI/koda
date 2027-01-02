import { act, render } from '@testing-library/react';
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

  it('R5871: lets the frame through only over a material, and tells main the look of the page', () => {
    open('light');
    expect(html.dataset['frame']).toBe('solid');

    const setLook = vi.fn();
    vi.stubGlobal('koda', { frameMaterial: true, setLook });
    open('dark', 'light');
    expect(html.dataset['frame']).toBe('translucent');
    expect(setLook).toHaveBeenLastCalledWith({ theme: 'dark', translucent: true });
    open(undefined, 'light');
    expect(setLook).toHaveBeenLastCalledWith({ theme: 'system', translucent: true });

    writeBoot({ ...preferenceDefaults, translucentFrame: false });
    (0, eval)(script);
    expect(html.dataset['frame']).toBe('solid');
    expect(setLook).toHaveBeenLastCalledWith({ theme: 'system', translucent: false });
  });

  it('R5871: follows the setting and the theme while the app runs', () => {
    initI18n({}, 'en');
    const setLook = vi.fn();
    vi.stubGlobal('koda', { frameMaterial: true, setLook });
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    usePreferences.setState({ theme: 'dark', translucentFrame: true });
    render(<PreferencesEffects />);
    expect(html.dataset['frame']).toBe('translucent');
    act(() => usePreferences.setState({ translucentFrame: false }));
    expect(html.dataset['frame']).toBe('solid');
    act(() => usePreferences.setState({ theme: 'light' }));
    expect(setLook.mock.calls).toEqual([
      [{ theme: 'dark', translucent: true }],
      [{ theme: 'dark', translucent: false }],
      [{ theme: 'light', translucent: false }],
    ]);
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

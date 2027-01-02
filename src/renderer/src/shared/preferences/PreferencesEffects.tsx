import { useLayoutEffect } from 'react';
import { setLocale } from '@/shared/i18n';
import { hasFrameMaterial, platform } from '@/shared/lib/platform';
import { fontScaleVarNames, fontScaleVars, PHONE_TEXT } from './font-scale';
import { resolveTheme, usePreferences } from './preferences-store';

/**
 * Mirrors preferences onto <html> so tokens and variants react to them, before
 * anything is painted with other values. Renders nothing.
 */
export function PreferencesEffects(): null {
  const theme = usePreferences((state) => state.theme);
  const translucent = usePreferences((state) => state.translucentFrame);
  const density = usePreferences((state) => state.density);
  const locale = usePreferences((state) => state.locale);
  const reduceMotion = usePreferences((state) => state.reduceMotion);
  const fontSize = usePreferences((state) => state.fontSize);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      root.dataset['theme'] = resolveTheme(theme);
      // The bar of the phone around the app has the colour of the page.
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg-canvas').trim());
    };
    apply();
    if (theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  // Main keeps what the system draws of the window in the same look: the material and the buttons.
  useLayoutEffect(() => {
    const shown = translucent && hasFrameMaterial();
    document.documentElement.dataset['frame'] = shown ? 'translucent' : 'solid';
    window.koda?.setLook?.({ theme, translucent });
  }, [theme, translucent]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset['density'] = density;
    root.dataset['platform'] = platform;
    root.dataset['motion'] = reduceMotion ? 'reduced' : 'full';
  }, [density, reduceMotion]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const phone = window.matchMedia(PHONE_TEXT);
    const apply = () => {
      for (const name of fontScaleVarNames) root.style.removeProperty(name);
      const vars = fontScaleVars(fontSize, phone.matches);
      for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    };
    apply();
    phone.addEventListener('change', apply);
    return () => phone.removeEventListener('change', apply);
  }, [fontSize]);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    void setLocale(locale);
  }, [locale]);

  return null;
}

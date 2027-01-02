/* global document, localStorage, URLSearchParams, location, matchMedia, window */
/**
 * The theme, the frame and the language of the first frame (L30 §5.8 step 1, L27 B4, ADR 0211). The
 * browser draws an empty page before it runs the app, so this file is loaded on its own, before
 * anything is drawn. It reads what `shared/preferences/boot-cache.ts` keeps. The app sets the same
 * values again.
 */
(() => {
  const html = document.documentElement;
  let boot;
  try {
    boot = JSON.parse(localStorage.getItem('koda.boot') ?? '{}');
  } catch {
    boot = {};
  }
  const asked = new URLSearchParams(location.search).get('theme');
  const system = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  const wanted = asked ?? boot?.theme;
  const theme = wanted === 'dark' || wanted === 'light' ? wanted : 'system';
  html.dataset.theme = theme === 'system' ? system : theme;
  const translucent = boot?.translucentFrame !== false;
  html.dataset.frame = translucent && window.koda?.frameMaterial ? 'translucent' : 'solid';
  window.koda?.setLook?.({ theme, translucent });
  if (boot?.locale === 'pt-BR') html.lang = boot.locale;
})();

/* global document, localStorage, URLSearchParams, location, matchMedia */
/**
 * The theme and the language of the first frame (L30 §5.8 step 1, L27 B4). The browser draws an
 * empty page before it runs the app, so this file is loaded on its own, before anything is drawn. It
 * reads what `shared/preferences/boot-cache.ts` keeps. The app sets the same values again.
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
  html.dataset.theme = wanted === 'dark' || wanted === 'light' ? wanted : system;
  if (boot?.locale === 'pt-BR') html.lang = boot.locale;
})();

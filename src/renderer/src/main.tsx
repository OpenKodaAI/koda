// First: it reads the address before the router does.
import '@/services/phone/address';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/design-system/tokens/index.css';
import { App } from '@/app/App';
import { router } from '@/app/router';
import { markScreens, startDataLayer } from '@/app/data/startup';
import { commands, localeBundles } from '@/app/registry';
import { registerCommands } from '@/features/search';
import { getDataLayer, KODA_TARGET, startPhone } from '@/services';
import { preloadParts } from '@/shared/feature';
import { initI18n, setLocale } from '@/shared/i18n';
import { usePreferences } from '@/shared/preferences';

const { locale } = usePreferences.getState();
initI18n(localeBundles, locale, {
  phone: KODA_TARGET === 'pwa',
  load: (wanted) =>
    wanted === 'pt-BR' ? import('@/app/portuguese').then((file) => file.portuguese) : undefined,
});
const words = setLocale(locale);
registerCommands(commands);
// L30 §5.8 step 2: create the target's transport (§5.1) and start `system.boot` before the first
// paint; features read the seeded cache. On the web target this loads the mock Core.
startDataLayer();
markScreens(router);
// The code of the other pages, once the first one is there and the window has nothing to do. The
// browser of an iPhone has no idle callback.
const idle = () =>
  new Promise<void>((rest) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => rest());
    else setTimeout(rest, 50);
  });
void getDataLayer()
  .connection.whenReady()
  .then(() => preloadParts(idle));
startPhone((route) => void router.navigate(route));

const root = createRoot(document.getElementById('root')!);
// The first paint is in the person's language.
void words.then(() =>
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);

import { RouterProvider } from 'react-router';
import { Toaster, TooltipProvider } from '@/design-system/primitives';
import { PhoneGate, SignOutDialog } from '@/features/phone';
import { DataLayerProvider, KODA_TARGET, getDataLayer } from '@/services';
import { PreferencesEffects } from '@/shared/preferences';
import { AgentsLiveFeed } from './data/AgentsLiveFeed';
import { ReconnectingBanner } from './data/ReconnectingBanner';
import { GitProfilesLoader } from './git-profiles/GitProfilesLoader';
import { router } from './router';

export function App() {
  const work = (
    <>
      <AgentsLiveFeed />
      <GitProfilesLoader />
      <RouterProvider router={router} />
      <ReconnectingBanner />
    </>
  );
  return (
    <DataLayerProvider layer={getDataLayer()}>
      <TooltipProvider>
        <PreferencesEffects />
        {KODA_TARGET === 'pwa' ? (
          <PhoneGate>
            {work}
            <SignOutDialog />
          </PhoneGate>
        ) : (
          work
        )}
        <Toaster />
      </TooltipProvider>
    </DataLayerProvider>
  );
}

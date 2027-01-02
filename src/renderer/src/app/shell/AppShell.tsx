import { useState } from 'react';
import { Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AgentImportReviewProvider, ImportReportNotice, VaultGuard } from '@/features/settings';
import { AgentImportReview, ArtifactViewerHost } from '@/features/agents';
import { HostQuestions } from '@/features/hosts';
import { InboxToasts } from '@/features/inbox';
import { QuickSearch } from '@/features/search';
import { Navigation } from '@/features/sidebar';
import { StatusBar } from '@/features/statusbar';
import { ExpiryBanner } from '@/features/phone';
import { SafeModeBanner, UpdatesFeed } from '@/features/updates';
import { KODA_TARGET } from '@/services';
import {
  PageBarProvider,
  RightPanelProvider,
  useRecordPlace,
  type PageBarSlots,
} from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { RightPanel } from './RightPanel';
import { NarrowNavigation } from './NarrowNavigation';
import { NarrowTitleBar } from './NarrowTitleBar';
import { SidebarDock } from './SidebarDock';
import { SidebarSheet } from './SidebarSheet';
import { TitleBar } from './TitleBar';
import { useKeyboardHeight } from './use-keyboard-height';
import { useOverlayPanel } from './use-overlay-panel';
import { useFirstRun } from '../data/use-first-run';
import { useFlushAnswersOnNavigate } from './use-flush-answers';
import { useShellHotkeys } from './use-shell-hotkeys';
import { useTabSync } from './use-tab-sync';
import { NARROW_BELOW, OVERLAY_BELOW, useWindowWidth } from '@/shared/hooks/use-window-width';

/**
 * Window frame: title bar, sidebar, the page and its panel, and the strip with the navigation under
 * them. The body paints the frame, which is translucent where the system can blur what is behind.
 */
export function AppShell() {
  useFirstRun();
  return (
    <RightPanelProvider>
      <ShellFrame />
      <QuickSearch />
      <InboxToasts />
      <UpdatesFeed />
      <ImportReportNotice />
      {/* A phone answers nothing of a connection: those questions are for the computer (R4630). */}
      {KODA_TARGET === 'pwa' ? null : <HostQuestions />}
    </RightPanelProvider>
  );
}

const NO_BAR: PageBarSlots = { lead: null, title: null, actions: null };

function ShellFrame() {
  const { t } = useTranslation('sidebar');
  const width = useWindowWidth();
  const overlay = width < OVERLAY_BELOW;
  const narrow = width < NARROW_BELOW;
  const [bar, setBar] = useState<PageBarSlots>(NO_BAR);
  useKeyboardHeight();
  useOverlayPanel(overlay);
  useTabSync();
  useRecordPlace();
  useFlushAnswersOnNavigate();
  useShellHotkeys();

  return (
    <div
      className={cn(
        // Clipped and not hidden: what waits outside must not scroll in when it gets the focus.
        'flex h-full flex-col overflow-clip',
        !narrow && 'min-h-150 min-w-240',
      )}
    >
      {narrow ? <NarrowTitleBar onSlots={setBar} /> : <TitleBar />}
      {KODA_TARGET === 'pwa' ? <ExpiryBanner /> : null}
      <SafeModeBanner />
      <VaultGuard />
      <div className={cn('relative flex min-h-0 flex-1', !narrow && 'pr-2')}>
        {narrow ? <SidebarSheet /> : <SidebarDock />}
        <main
          aria-label={t('shell.page')}
          className={cn(
            'relative min-w-0 flex-1 overflow-hidden bg-canvas',
            !narrow && 'rounded-panel ring-[0.5px] ring-line',
          )}
        >
          <PageBarProvider value={narrow ? bar : null}>
            <AgentImportReviewProvider Review={AgentImportReview}>
              <Outlet />
            </AgentImportReviewProvider>
          </PageBarProvider>
        </main>
        <RightPanel overlay={overlay} />
      </div>
      {narrow ? (
        <NarrowNavigation />
      ) : (
        <StatusBar>
          <Navigation />
        </StatusBar>
      )}
      <ArtifactViewerHost />
    </div>
  );
}

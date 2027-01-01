import { Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AgentImportReviewProvider, ImportReportNotice, VaultGuard } from '@/features/settings';
import { AgentImportReview, ArtifactViewerHost } from '@/features/agents';
import { HostQuestions } from '@/features/hosts';
import { InboxToasts } from '@/features/inbox';
import { QuickSearch } from '@/features/search';
import { StatusBar } from '@/features/statusbar';
import { ExpiryBanner } from '@/features/phone';
import { SafeModeBanner, UpdatesFeed } from '@/features/updates';
import { KODA_TARGET } from '@/services';
import { RightPanelProvider, useRecordPlace } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { RightPanel } from './RightPanel';
import { NarrowTitleBar } from './NarrowTitleBar';
import { SidebarDock } from './SidebarDock';
import { SidebarSheet } from './SidebarSheet';
import { TitleBar } from './TitleBar';
import { useOverlayPanel } from './use-overlay-panel';
import { useFirstRun } from '../data/use-first-run';
import { useFlushAnswersOnNavigate } from './use-flush-answers';
import { useShellHotkeys } from './use-shell-hotkeys';
import { useTabSync } from './use-tab-sync';
import { NARROW_BELOW, OVERLAY_BELOW, useWindowWidth } from './use-window-width';

/** Window frame: title bar, sidebar, page, contextual right panel and status bar. */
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

function ShellFrame() {
  const { t } = useTranslation('sidebar');
  const width = useWindowWidth();
  const overlay = width < OVERLAY_BELOW;
  const narrow = width < NARROW_BELOW;
  useOverlayPanel(overlay);
  useTabSync();
  useRecordPlace();
  useFlushAnswersOnNavigate();
  useShellHotkeys();

  return (
    <div
      className={cn(
        'flex h-full flex-col overflow-hidden bg-frame',
        !narrow && 'min-h-150 min-w-240',
      )}
    >
      {narrow ? <NarrowTitleBar /> : <TitleBar />}
      {KODA_TARGET === 'pwa' ? <ExpiryBanner /> : null}
      <SafeModeBanner />
      <VaultGuard />
      <div className={cn('relative flex min-h-0 flex-1', !narrow && 'pr-1')}>
        {narrow ? <SidebarSheet /> : <SidebarDock />}
        <main
          aria-label={t('shell.page')}
          className={cn(
            'relative min-w-0 flex-1 overflow-hidden bg-canvas',
            narrow ? 'border-t border-line' : 'rounded-xl border border-line',
          )}
        >
          <AgentImportReviewProvider Review={AgentImportReview}>
            <Outlet />
          </AgentImportReviewProvider>
        </main>
        <RightPanel overlay={overlay} />
      </div>
      {narrow ? null : <StatusBar />}
      <ArtifactViewerHost />
    </div>
  );
}

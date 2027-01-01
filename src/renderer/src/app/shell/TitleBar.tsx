import { ChevronLeft, ChevronRight, PanelLeft, PanelRight } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { IconButton, Tooltip } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import { isPanelOpen, useHasRightPanel, useLayout } from '@/shared/layout';
import { useReducedMotion } from '@/shared/preferences';
import { TabStrip } from './TabStrip';
import { useHistoryNav } from './use-history-nav';
import { WindowControls } from './WindowControls';

/**
 * Drag region: window controls gap, sidebar toggle, back/forward, the open pages when there is more
 * than one, right panel toggle. With the sidebar open the left cluster spans its width, so tabs
 * line up with the page.
 */
export function TitleBar() {
  const { t } = useTranslation('sidebar');
  const reduced = useReducedMotion();
  const collapsed = useLayout((state) => state.sidebarCollapsed);
  const sidebarWidth = useLayout((state) => state.sidebarWidth);
  const rightPanelOpen = useLayout(isPanelOpen);
  const { toggleSidebar, toggleRightPanel } = useLayout.getState();
  const hasRightPanel = useHasRightPanel();
  const { canBack, canForward, back, forward } = useHistoryNav();

  return (
    <header className="flex h-titlebar shrink-0 items-center select-none drag-region">
      <motion.div
        className="flex h-full shrink-0 items-center"
        initial={false}
        animate={{ width: collapsed ? 'auto' : sidebarWidth }}
        transition={reduced ? { duration: 0 } : spring.page}
      >
        <WindowControls side="left" />
        <div className="flex items-center gap-0.5 pl-2.5 no-drag">
          <Tooltip content={t('shell.toggleSidebar')} kbd={['mod', 'B']} side="bottom">
            <IconButton
              label={t('shell.toggleSidebar')}
              aria-expanded={!collapsed}
              onClick={toggleSidebar}
            >
              <PanelLeft strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t('shell.back')} kbd={['mod', '[']} side="bottom">
            <IconButton label={t('shell.back')} disabled={!canBack} onClick={back}>
              <ChevronLeft strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t('shell.forward')} kbd={['mod', ']']} side="bottom">
            <IconButton label={t('shell.forward')} disabled={!canForward} onClick={forward}>
              <ChevronRight strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
        </div>
      </motion.div>
      <div className="flex h-full min-w-0 flex-1 items-center gap-1 pr-2 pl-1">
        <TabStrip />
        {hasRightPanel ? (
          <Tooltip content={t('shell.toggleRightPanel')} kbd={['mod', '.']} side="bottom">
            <IconButton
              label={t('shell.toggleRightPanel')}
              active={rightPanelOpen}
              aria-expanded={rightPanelOpen}
              className="no-drag"
              onClick={toggleRightPanel}
            >
              <PanelRight strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
        ) : null}
      </div>
      <WindowControls side="right" />
    </header>
  );
}

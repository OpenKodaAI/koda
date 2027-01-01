import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { AnimatedNumber, StatusGlyph } from '@/design-system/primitives';
import { NeedsYouPopover } from './NeedsYouPopover';
import { Hidden, StatusItem } from './StatusItem';

export interface NeedsYouItemProps {
  /** The snapshot's count; the bar leaves the item out at zero. */
  count: number;
  agents: Agent[];
  measure?: boolean;
}

/** Amber `? 2` — only rendered when something is waiting on the user. */
export function NeedsYouItem({ count, agents, measure }: NeedsYouItemProps) {
  const { t } = useTranslation('statusbar');

  return (
    <StatusItem
      measure={measure}
      tone="warning"
      popover={<NeedsYouPopover count={count} agents={agents} />}
    >
      <StatusGlyph status="needs-you" size={14} />
      {measure ? <span className="tabular">{count}</span> : <AnimatedNumber value={count} />}
      {measure ? null : <Hidden space="before">{t('needsYou.suffix', { count })}</Hidden>}
    </StatusItem>
  );
}

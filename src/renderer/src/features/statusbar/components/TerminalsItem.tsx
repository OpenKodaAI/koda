import { SquareTerminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Hidden, StatusItem } from './StatusItem';
import { TerminalsPopover } from './TerminalsPopover';

export interface TerminalsItemProps {
  count: number;
  measure?: boolean;
}

/** Terminal count; the popover lists sessions with their working directory. */
export function TerminalsItem({ count, measure }: TerminalsItemProps) {
  const { t } = useTranslation('statusbar');

  return (
    <StatusItem measure={measure} align="end" popover={<TerminalsPopover />}>
      <SquareTerminal strokeWidth={1.75} />
      <span className="tabular">{count}</span>
      {measure ? null : <Hidden space="before">{t('terminals.unit', { count })}</Hidden>}
    </StatusItem>
  );
}

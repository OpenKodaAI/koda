import { useTranslation } from 'react-i18next';
import { Dialog } from '@/design-system/primitives';
import type { UsageReport } from '@/services';
import { useReportsStore } from '../lib/reports-store';
import { BudgetForm } from './BudgetForm';

export interface BudgetDialogProps {
  budget: UsageReport['budget'];
}

/** Small dialog to change the monthly budget. */
export function BudgetDialog({ budget }: BudgetDialogProps) {
  const { t } = useTranslation('reports');
  const open = useReportsStore((s) => s.budgetDialogOpen);
  const setOpen = useReportsStore((s) => s.setBudgetDialogOpen);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      size="sm"
      title={t('budget.dialog.title')}
      description={t('budget.dialog.description')}
      closeLabel={t('common:actions.close')}
    >
      <BudgetForm key={String(open)} budget={budget} onDone={() => setOpen(false)} />
    </Dialog>
  );
}

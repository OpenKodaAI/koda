import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useDataLayer, useQuery } from '@/services';
import { closedState } from '../vault/UnlockVault';
import { ImportReportDialog } from './ImportReportDialog';

/** Which report this window has shown. The report itself stays in the Core and in Settings. */
const useShown = create<{ importedAt: string | null }>()(
  persist((): { importedAt: string | null } => ({ importedAt: null }), {
    name: 'koda.import-report',
  }),
);

/** Tests only: a window that has shown no report. */
export const forgetShownReport = () => useShown.setState({ importedAt: null });

/** Once after an import or a restore: what it turned off, for the person to check (L02 §9). */
export function ImportReportNotice() {
  return useDataLayer().target === 'pwa' ? null : <LocalNotice />;
}

function LocalNotice() {
  const report = useQuery('storage.lastImportReport', {}).data;
  const vault = useQuery('vault.status', {}).data;
  const shown = useShown((state) => state.importedAt);
  // A closed vault asks first: nothing on the list can be turned on again without it.
  if (!report || !vault || closedState(vault) !== undefined || shown === report.importedAt)
    return null;
  return (
    <ImportReportDialog
      report={report}
      onClose={() => useShown.setState({ importedAt: report.importedAt })}
    />
  );
}

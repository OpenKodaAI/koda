import { lazyPart } from '@/shared/feature';

export const ImportReportNotice = lazyPart(
  () => import('./import-report/ImportReportNotice'),
  'ImportReportNotice',
);

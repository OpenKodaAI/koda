import { useQuery } from '@/services';
import { AutonomyDialog } from './AutonomyDialog';

/** The host-row warning about a key file that others could read ends here (L24b §5.33.3). */
export function ReenableDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useQuery('hosts.get', { id: id as `hst_${string}` });
  return data ? <AutonomyDialog host={data} again onClose={onClose} /> : null;
}

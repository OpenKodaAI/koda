import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useDataLayer, useQuery } from '@/services';

let checked = false;

/**
 * App start (L26 §9): a workspace that has not been through onboarding opens `/welcome`. Checked
 * once per window load, so finishing or skipping onboarding never bounces back to it. It sets up the
 * computer, so a paired phone does not open it (R4917).
 */
export function useFirstRun(): void {
  const navigate = useNavigate();
  const asks = useDataLayer().target !== 'pwa';
  const status = useQuery('onboarding.status', {}, { enabled: asks && !checked });
  const firstRun = status.data?.firstRun;
  useEffect(() => {
    if (checked || firstRun === undefined) return;
    checked = true;
    if (firstRun) void navigate('/welcome', { replace: true });
  }, [firstRun, navigate]);
}

/** Tests only: lets the next mount check again. */
export function resetFirstRunForTests(): void {
  checked = false;
}

import { useEffect, useEffectEvent, useRef } from 'react';
import { runCommand } from '@/services/data/hooks';
import type { ConnectMethod } from '@/services/integrations';
import type { SecretFormId } from '@/services/secure-form';
import { KODA_TARGET } from '@/services/target';

export type Copied =
  { field: string; value: string } | { field: string; secretFormId: SecretFormId };

/**
 * What the person copied at the service, taken when they come back to Koda (L16 §5.1.1). The Core
 * asks the desktop for it and looks only after `watch`: this window never reads the clipboard.
 */
export function useCopied(
  id: string,
  method: ConnectMethod | undefined,
  onCopied: (copied: Copied) => void,
  onError: (error: unknown) => void,
) {
  const watching = useRef<ConnectMethod['type'] | undefined>(undefined);
  const busy = useRef(false);
  const type = KODA_TARGET === 'desktop' && method?.takesCopied ? method.type : undefined;

  const look = useEffectEvent(async () => {
    if (!type || watching.current !== type || busy.current) return;
    busy.current = true;
    try {
      const { found } = await runCommand('integrations.takeCopied', { id, method: type });
      if (found && watching.current === type) onCopied(found as Copied);
    } catch (error) {
      onError(error);
    } finally {
      busy.current = false;
    }
  });
  useEffect(() => {
    const back = () => void look();
    window.addEventListener('focus', back);
    return () => {
      window.removeEventListener('focus', back);
      watching.current = undefined;
    };
  }, []);

  return {
    takes: type !== undefined,
    /** Called as the page opens: what the clipboard holds now is not meant for Koda. */
    watch() {
      if (!type) return;
      watching.current = type;
      // Without it the Core finds nothing, and the person pastes.
      void runCommand('integrations.takeCopied', { id, method: type, begin: true }).catch(() => {});
    },
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { providerCommands } from '@/services';
import type { LocalServer } from './connect';

/** Runs `look` now and each time the person comes back to the window: what was missing may be there. */
export function useLook(look: () => Promise<unknown>) {
  const busy = useRef(false);
  const start = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    await look().catch(() => undefined);
    busy.current = false;
  }, [look]);
  useEffect(() => {
    const again = () => void start();
    again();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [start]);
}

/** The model servers that answer on this computer (L04 §5.7). `undefined` until the first answer. */
export function useLocalServers(): {
  servers: LocalServer[] | undefined;
  look: () => Promise<LocalServer[]>;
} {
  const [servers, setServers] = useState<LocalServer[]>();
  const look = useCallback(async () => {
    const found = await providerCommands.discoverLocal().catch(() => []);
    setServers(found);
    return found;
  }, []);
  useLook(look);
  return { servers, look };
}

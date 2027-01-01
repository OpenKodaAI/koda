import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Opens a "new" dialog when the URL carries `?new=1` (e.g. from the sidebar)
 * and strips the param again once that dialog closes.
 */
export function useNewParam(open: boolean, setOpen: (open: boolean) => void): void {
  const [params, setParams] = useSearchParams();
  const requested = params.get('new') === '1';
  const opened = useRef(false);
  const wasOpen = useRef(open);

  useEffect(() => {
    if (requested && !opened.current) {
      opened.current = true;
      setOpen(true);
    }
  }, [requested, setOpen]);

  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed || !opened.current) return;
    opened.current = false;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('new');
        return next;
      },
      { replace: true },
    );
  }, [open, setParams]);
}

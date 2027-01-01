import { useEffect, useRef } from 'react';

/** Controlled settings dialogs can open after the picker returns, without a Radix trigger. */
export function useDialogTrigger(open: boolean, fallbackId?: string) {
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closing) return;
    const frame = requestAnimationFrame(() => {
      if (button.current?.isConnected) button.current.focus();
      else if (fallbackId) document.getElementById(fallbackId)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, fallbackId]);
  return button;
}

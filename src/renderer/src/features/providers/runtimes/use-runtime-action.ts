import { useEffect, useRef, useState } from 'react';
import { errorCode } from '@/services';
import { errorText } from '../lib/actions';

/** A terminal and its originating action must stay paired even after a route change. */
export function useRuntimeAction() {
  const generation = useRef(0);
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const run = async <T>(operation: () => Promise<T>, success?: (value: T) => void) => {
    if (active.current) return;
    const token = generation.current;
    active.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const value = await operation();
      if (generation.current === token) success?.(value);
    } catch (error) {
      const code = errorCode(error);
      if (code !== 'rpc.cancelled' && generation.current === token)
        setFailure(errorText(code ?? 'core.internal'));
    } finally {
      active.current = false;
      if (generation.current === token) setPending(false);
    }
  };
  return { pending, failure, run };
}

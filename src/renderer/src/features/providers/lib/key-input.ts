import { useCallback, useState, type ChangeEvent } from 'react';
import { looksLikeKey } from './mask';

/** Empties the DOM field: the only place the typed key ever lived. */
function emptyField(input: HTMLInputElement | null): void {
  if (input) input.value = '';
}

/**
 * An uncontrolled key field (L30 §5.9 row 18, breakdown §4): the typed key stays in the DOM input
 * and is read once, on submit, to go straight to the Secure Form. React state only holds whether
 * it looks like a key, so no store, reducer or render ever carries the value.
 */
export function useKeyInput() {
  // The element (a callback ref), not its value: the value is read from the DOM on demand.
  const [input, attach] = useState<HTMLInputElement | null>(null);
  const [valid, setValid] = useState(false);
  const [filled, setFilled] = useState(false);

  const onChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setValid(looksLikeKey(event.target.value));
    setFilled(event.target.value.trim().length > 0);
  }, []);

  /** The typed key, trimmed; the field is cleared. */
  const take = useCallback((): string => {
    const value = input?.value.trim() ?? '';
    emptyField(input);
    setValid(false);
    setFilled(false);
    return value;
  }, [input]);

  /** The typed key, trimmed, left in the field (cleared by `clear` once it is stored). */
  const read = useCallback((): string => input?.value.trim() ?? '', [input]);

  const clear = useCallback(() => {
    emptyField(input);
    setValid(false);
    setFilled(false);
  }, [input]);

  return { attach, onChange, valid, filled, take, read, clear };
}

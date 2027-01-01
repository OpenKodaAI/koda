import { useState } from 'react';

/**
 * Interactive blocks are controlled when the parent owns the block (`onChange`, or `controlled`
 * for blocks answered through a command whose result comes back as the next props) and keep
 * their own copy otherwise (gallery, previews).
 */
export function useControlledBlock<B>(block: B, onChange?: (next: B) => void, controlled = false) {
  const [local, setLocal] = useState(block);
  const current = onChange || controlled ? block : local;
  const update = (next: B) => {
    if (onChange) onChange(next);
    else if (!controlled) setLocal(next);
  };
  return [current, update] as const;
}

/** Dialogs of the system that Koda opened. They are no `BrowserWindow` (R4544). */
let open = 0;
const listeners = new Set<() => void>();

export const nativeDialogOpen = (): boolean => open > 0;

export function onNativeDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Wrap every dialog, so that no agent answers one with a click or a key. */
export async function nativeDialog<T>(show: () => Promise<T>): Promise<T> {
  const tell = () => {
    for (const listener of listeners) listener();
  };
  open += 1;
  tell();
  try {
    return await show();
  } finally {
    open -= 1;
    tell();
  }
}

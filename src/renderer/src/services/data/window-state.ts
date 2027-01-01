import type { InputOf } from '../procedures';

export type WindowFocus = NonNullable<InputOf<'status.watch'>['focus']>;

/** What this window shows. The Core keeps it with the stream of the window and forgets both. */
let focus: WindowFocus | undefined;

/** Undefined when the window has no status bar any more. */
export function setWindowFocus(next: WindowFocus | undefined): void {
  focus = next;
}

/**
 * `status.watch` carries the state of the window (L22 §3.2): it is read when the stream opens or
 * re-opens, so a reconnect while the window is hidden does not tell the Core it is visible, and a
 * stream that was replaced on a live connection keeps its branch and its checks (§5.2).
 */
export function windowStateOf(
  path: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (path !== 'status.watch' || typeof document === 'undefined') return input;
  return {
    ...input,
    visible: !document.hidden,
    focused: document.hasFocus(),
    ...(focus ? { focus } : {}),
  };
}

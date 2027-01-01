/**
 * Shared class recipes for floating surfaces (menus, popovers, tooltips, hover cards).
 * Internal to the primitives — not exported from the barrel.
 *
 * Enter: fade + a spring from 0.94 out of the trigger (`origin-*` per component).
 * Exit: a faster fade, played as the reverse of `fade-in` so Radix waits for it before unmounting.
 */
export const floatingSurface = 'z-50 bg-overlay text-fg rounded-xl shadow-md outline-none';

export const floatingMotion =
  'animate-scale-in data-[state=closed]:animate-[fade-in_var(--duration-fast)_ease-in_reverse_both]';

/** Menu list padding and sizing shared by dropdown, context and sub menus. */
export const menuContent =
  'min-w-48 max-w-80 overflow-y-auto p-1 max-h-(--radix-popper-available-height)';

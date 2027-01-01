/** A clickable row of a column: full-width hit target, quiet hover, visible focus ring. */
export const rowLink =
  'group -mx-3 flex h-10 min-w-0 items-center gap-3 rounded-lg px-3 text-base outline-none ' +
  'transition-colors duration-(--duration-fast) ease-out hover:bg-hover ' +
  'focus-visible:ring-2 focus-visible:ring-ring [@media(max-height:800px)]:h-9';

/** What a row knows but does not say until the pointer is on it. */
export const rowKey =
  'shrink-0 font-mono text-xs text-fg-muted opacity-0 transition-opacity ' +
  'duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100';

/** A quiet text link inside a heading or a sentence. */
export const quietLink =
  'rounded-sm outline-none transition-colors duration-(--duration-fast) ease-out ' +
  'hover:text-fg focus-visible:ring-2 focus-visible:ring-ring';

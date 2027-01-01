/** A clickable row of a column: full-width hit target, quiet hover, visible focus ring. */
export const rowLink =
  '-mx-2 flex h-8 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm outline-none ' +
  'transition-colors duration-(--duration-fast) ease-out hover:bg-hover ' +
  'focus-visible:ring-2 focus-visible:ring-ring [@media(max-height:800px)]:h-7';

/** A quiet text link inside a heading or a sentence. */
export const quietLink =
  'rounded-sm outline-none transition-colors duration-(--duration-fast) ease-out ' +
  'hover:text-fg focus-visible:ring-2 focus-visible:ring-ring';

/** A fact of the day in the header: a mark and a figure that open the screen behind it. */
export const factLink =
  'inline-flex h-control-md items-center gap-2 rounded-md px-2 text-sm whitespace-nowrap ' +
  'text-fg-secondary tabular outline-none transition-colors duration-(--duration-fast) ease-out ' +
  'hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring';

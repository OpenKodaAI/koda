/** Outer size in px of a card or row visual. */
export type VisualSize = 32 | 40 | 48;

/** Tile classes per visual size. */
export const visualTile: Record<VisualSize, string> = {
  32: 'size-8 rounded-md [&_svg]:size-4',
  40: 'size-10 rounded-lg [&_svg]:size-4.5',
  48: 'size-12 rounded-xl [&_svg]:size-5',
};

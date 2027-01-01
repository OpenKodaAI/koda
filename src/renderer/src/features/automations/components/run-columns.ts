/** The columns of the run history, the same in its headings and its rows. Tokens need the width. */
export const runColumns =
  'grid items-center gap-3 px-2 grid-cols-[14px_var(--run-when,68px)_52px_60px_minmax(0,1fr)_14px] @md:grid-cols-[14px_var(--run-when,68px)_52px_52px_60px_minmax(0,1fr)_14px]';

/** Room for the longest time of the list: a day of another year has its year too. */
export const whenWidth = (texts: string[]): string =>
  `max(68px, ${(Math.max(0, ...texts.map((text) => text.length)) * 0.4).toFixed(1)}rem)`;

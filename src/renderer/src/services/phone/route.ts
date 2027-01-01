const HOME = '/inbox';

/** A route of the app and never another address. */
export const safeRoute = (href: unknown): string =>
  typeof href === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(href) ? href : HOME;

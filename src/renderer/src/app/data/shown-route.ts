let path = '';

/** The address of the screen that is on the page now. */
export const shownRoute = (): string => path;
export const showed = (pathname: string): void => void (path = pathname);

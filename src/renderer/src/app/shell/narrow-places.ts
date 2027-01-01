/** The pages that the navigation of a narrow window leads to. Each other one has an arrow back. */
const PLACES = new Set(['/home', '/inbox', '/tasks', '/automations', '/agents', '/reports']);

export const isPlace = (pathname: string): boolean => PLACES.has(pathname);

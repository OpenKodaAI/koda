/**
 * The build target (L30 §5.1): `desktop` (electron-vite renderer), `web` (`vite.web.config.ts`)
 * or `pwa` (M10). Fixed at build time by the Vite `define` `__KODA_TARGET__` (declared in
 * `env.d.ts`); never detected at run time, so a desktop build without its preload stays a desktop
 * build (`reconnecting`) and never falls back to the mock.
 *
 * Code that needs the fixtures of the web demo asks `__KODA_TARGET__` as well: only the define at the
 * place of use lets a build for a person leave the fixtures out.
 */
export type KodaTarget = typeof __KODA_TARGET__;

export const KODA_TARGET: KodaTarget = __KODA_TARGET__;

/** Startup parameters of the page URL (`?core=attach&seed=empty#/agents`), read once at boot. */
export function readStartupParams(search: string): URLSearchParams {
  return new URLSearchParams(search);
}

export function pageSearch(): string {
  return typeof window === 'undefined' ? '' : window.location.search;
}

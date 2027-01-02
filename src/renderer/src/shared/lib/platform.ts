export type Platform = 'mac' | 'win' | 'linux';

/** Startup overrides, e.g. `/?platform=win&theme=light&lang=pt-BR#/tasks`. Used by e2e and screenshots. */
export function startupParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

export function detectPlatform(): Platform {
  const hint = startupParam('platform') ?? window.koda?.platform ?? navigator.userAgent;
  if (/^(mac|darwin)$|Macintosh|Mac OS/i.test(hint)) return 'mac';
  if (/^win|Windows/i.test(hint)) return 'win';
  return 'linux';
}

export const platform: Platform = typeof window === 'undefined' ? 'linux' : detectPlatform();

/** True when running inside Electron rather than a browser tab. */
export const isDesktopApp = typeof window !== 'undefined' && window.koda !== undefined;

/** The system draws a material behind this window, which the frame can let through (ADR 0211). */
export const hasFrameMaterial = (): boolean => window.koda?.frameMaterial === true;

/** The platform's primary modifier, for labels. */
export const modKey = platform === 'mac' ? '⌘' : 'Ctrl';

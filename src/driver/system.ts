import type { Env } from './wayland/address';

/**
 * A Wayland session. The X server that such a session also has shows only some programs, so input
 * for it would reach the wrong place without a word (L23 §5.4).
 */
export const isWayland = (platform: string, env: Env): boolean =>
  platform === 'linux' && Boolean(env['WAYLAND_DISPLAY'] || env['XDG_SESSION_TYPE'] === 'wayland');

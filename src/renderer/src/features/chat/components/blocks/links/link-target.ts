import { chatRoute } from '@/services';

/** A chat link always stays in the current renderer. An unregistered app URI has no target. */
export function linkTarget(url: string) {
  if (/^koda:/i.test(url)) {
    const route = chatRoute(url);
    return route ? { href: '#' + route } : {};
  }
  // An anchor is a route of the app here, so it has no target either.
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return {};
  return { href: url, target: '_blank', rel: 'noreferrer' };
}

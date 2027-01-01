import { isId } from '../ids';

/** Parse the literal route before URL normalization can erase parent segments or selectors. */
export function chatRoute(url: string): string | undefined {
  const prefix = 'koda://chat/';
  if (!url.startsWith(prefix)) return;
  const [conversation, query, extra] = url.slice(prefix.length).split('?', 3);
  if (!isId('cnv', conversation) || extra !== undefined) return;
  const path = '/chat/' + conversation;
  if (query === undefined) return path;
  const [key, value, rest] = query.split('=', 3);
  if (rest !== undefined) return;
  if (key === 'message' && isId('msg', value)) return path + '?' + query;
  if (key === 'session' && isId('ses', value)) return path + '?' + query;
  return;
}

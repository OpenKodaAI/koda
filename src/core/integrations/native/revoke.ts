import type { Client } from './request';
import { invalid, unavailable } from './auth';
import type { NativeContext } from './ports';
export async function revoke(c: Client, ctx: NativeContext) {
  const token = ctx.token ?? invalid();
  switch (c.id) {
    case 'dropbox':
      await c.send('/2/auth/token/revoke', { method: 'POST' });
      break;
    case 'trello':
      await c.send('/1/tokens/' + encodeURIComponent(token), { method: 'DELETE' });
      break;
    case 'gmail':
    case 'google-calendar':
    case 'youtube':
    case 'google-drive':
      await c.revokeGoogle();
      break;
    default:
      return unavailable();
  }
  return 'revoked' as const;
}

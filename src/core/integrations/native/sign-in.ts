import * as z from 'zod';
import { createHash } from 'node:crypto';
import { extra, label, parse } from './validation';
import type { Client } from './request';
import { findChannel } from './youtube';
import { shopIdentity } from './shopify';
import { unavailable } from './auth';

export async function signIn(c: Client) {
  switch (c.id) {
    case 'shopify':
      return shopIdentity(c);
    case 'google-calendar': {
      const calendar = parse(
        z.object({ id: label, summary: label }),
        (await c.json('/calendar/v3/calendars/primary')).data,
      );
      return { externalId: calendar.id, name: calendar.summary, handle: calendar.id };
    }
    case 'microsoft': {
      // The profile, not the drive: a person can have Outlook or Teams without a OneDrive.
      const user = parse(
        z.object({
          id: label,
          displayName: extra(label),
          mail: extra(label),
          userPrincipalName: label,
        }),
        (await c.json('/v1.0/me?$select=id,displayName,mail,userPrincipalName')).data,
      );
      const handle = user.mail ?? user.userPrincipalName;
      return { externalId: user.id, name: user.displayName ?? handle, handle };
    }
    case 'youtube': {
      const unnamed = { externalId: c.accountId, name: 'YouTube', handle: c.accountId };
      if (c.key) {
        parse(
          z.object({ items: z.array(z.object({ id: label })).min(1) }),
          (await c.json('/youtube/v3/i18nLanguages?part=snippet')).data,
        );
        return { ...unnamed, scopes: ['read'] };
      }
      const channel = await findChannel(c);
      if (!channel) return unnamed;
      return { externalId: channel.id, name: channel.snippet.title, handle: channel.id };
    }
    case 'zoom': {
      if (c.tenant) {
        const result = parse(
          z.object({ users: z.array(z.object({ id: label })) }),
          (await c.json('/v2/users?page_size=1')).data,
        );
        if (!result.users.length) return unavailable();
        const id = createHash('sha256').update(c.tenant).digest('hex');
        const scopes = c.grantScopes
          .map((scope) => scope.replace(/:admin$/, ''))
          .filter((s) => /^(?:meeting|cloud_recording):[a-z_]+:[a-z_]+$/.test(s));
        return { externalId: id, name: 'Zoom', handle: id, scopes };
      }
      const user = parse(
        z.object({ id: label, display_name: z.string().nullish(), email: label.optional() }),
        (await c.json('/v2/users/me')).data,
      );
      const handle = user.email ?? user.id;
      return { externalId: user.id, name: user.display_name?.trim() || handle, handle };
    }
    default:
      return unavailable();
  }
}

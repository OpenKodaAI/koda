import { chatIdentity } from './chat';
import { signIn } from './sign-in';
import * as z from 'zod';
import { invalid, HealthError } from './auth';
import { github, gitlabUser, gitlabToken } from './forge';
import type { Client } from './request';
import type { NativeIdentity } from './ports';
import { KodaError } from '../../kernel';

import { label, identifier, parse } from './validation';
export { label, identifier, parse } from './validation';
const name = label.nullish();
const avatarUrl = z.string().max(8192).optional().catch(undefined);
function githubExpiry(headers: Headers) {
  const value = headers.get('github-authentication-token-expiration');
  if (!value) return {};
  const utc = value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, '$1T$2Z');
  const date = z.iso.datetime().safeParse(utc);
  return date.success ? { expiresAt: Date.parse(date.data) } : {};
}

export const intercomHeaders = { 'Intercom-Version': '2.17' };
export async function probe(c: Client): Promise<NativeIdentity> {
  const account = await identity(c);
  if (c.id !== 'gitlab') return account;
  const metadata = await gitlabToken(c).catch((error: unknown) => {
    if (error instanceof KodaError && error.code === 'integrations.scope_missing') return undefined;
    throw error;
  });
  if (metadata === undefined) return { ...account, scopes: [] };
  const token = parse(
    z.object({
      user_id: identifier,
      active: z.literal(true),
      revoked: z.literal(false),
      expires_at: z.iso.date().catch(''),
      scopes: z.array(label).max(256).optional(),
    }),
    metadata,
  );
  if (token.user_id !== account.externalId) return invalid();
  return {
    ...account,
    scopes: token.scopes ?? [],
    ...(token.expires_at ? { expiresAt: Date.parse(token.expires_at + 'T00:00:00Z') } : {}),
  };
}

async function githubIdentity(c: Client) {
  const call = await github(c);
  const { data, headers } = await call('GET /user');
  const user = parse(
    z.object({ id: identifier, login: label, name, email: label.nullish(), avatar_url: avatarUrl }),
    data,
  );
  let primary = user.email;
  if (primary === null) {
    try {
      const reply = await call('GET /user/emails');
      primary = parse(z.array(z.object({ email: label, primary: z.boolean() })), reply.data).find(
        (e) => e.primary,
      )?.email;
    } catch (e) {
      if (!(e instanceof KodaError && e.code === 'integrations.scope_missing')) throw e;
    }
  }
  const scopes = (headers.get('x-oauth-scopes') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    externalId: user.id,
    name: user.name ?? primary ?? user.login,
    handle: user.login,
    avatarUrl: user.avatar_url,
    scopes: parse(z.array(label).max(256), scopes),
    ...githubExpiry(headers),
  };
}
async function gitlabIdentity(c: Client) {
  const user = parse(
    z.object({
      id: identifier,
      username: label,
      name,
      state: label.optional(),
      avatar_url: avatarUrl,
    }),
    await gitlabUser(c),
  );
  if (user.state === 'blocked') throw new HealthError('suspended');
  return {
    externalId: user.id,
    name: user.name ?? user.username,
    handle: user.username,
    avatarUrl: user.avatar_url,
  };
}
async function driveIdentity(c: Client) {
  const { user } = parse(
    z.object({
      user: z.object({
        permissionId: label,
        displayName: label,
        emailAddress: label.optional(),
      }),
    }),
    (await c.json('/drive/v3/about?fields=user(permissionId,displayName,emailAddress)')).data,
  );
  return {
    externalId: user.permissionId,
    name: user.displayName,
    handle: user.emailAddress ?? user.permissionId,
  };
}
export async function identity(c: Client): Promise<NativeIdentity> {
  switch (c.id) {
    case 'github':
      return githubIdentity(c);
    case 'gitlab':
      return gitlabIdentity(c);
    case 'vercel': {
      const { user } = parse(
        z.object({ user: z.object({ id: label, username: label, name }) }),
        (await c.json('/v2/user')).data,
      );
      return { externalId: user.id, name: user.name ?? user.username, handle: user.username };
    }
    case 'intercom': {
      const user = parse(
        z.object({ id: identifier, name: label, email: label.optional() }),
        (await c.json('/me', { headers: intercomHeaders })).data,
      );
      return { externalId: user.id, name: user.name, handle: user.email ?? user.id };
    }
    case 'trello': {
      const user = parse(
        z.object({ id: identifier, fullName: label, username: label }),
        (await c.json('/1/members/me')).data,
      );
      return { externalId: user.id, name: user.fullName, handle: user.username };
    }
    case 'google-drive':
      return driveIdentity(c);
    case 'dropbox': {
      const user = parse(
        z.object({ account_id: label, name: z.object({ display_name: label }), email: label }),
        (await c.json('/2/users/get_current_account', { method: 'POST' })).data,
      );
      return { externalId: user.account_id, name: user.name.display_name, handle: user.email };
    }
    case 'gmail': {
      const { emailAddress } = parse(
        z.object({ emailAddress: label }),
        (await c.json('/gmail/v1/users/me/profile')).data,
      );
      return { externalId: emailAddress, name: emailAddress, handle: emailAddress };
    }
    case 'telegram': {
      const { result } = parse(
        z.object({
          ok: z.literal(true),
          result: z.object({
            id: identifier,
            first_name: label,
            username: label,
            is_bot: z.literal(true),
          }),
        }),
        (await c.json('/getMe')).data,
      );
      return { externalId: result.id, name: result.first_name, handle: result.username };
    }
    case 'discord':
    case 'whatsapp':
      return chatIdentity(c);
    case 'bitbucket': {
      const user = parse(
        z.object({ uuid: label, display_name: label, nickname: label.optional() }),
        (await c.json('/2.0/user')).data,
      );
      return { externalId: user.uuid, name: user.display_name, handle: user.nickname ?? user.uuid };
    }
    default:
      return signIn(c);
  }
}

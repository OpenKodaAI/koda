import * as z from 'zod';
import type { NativeContext, NativeDeps } from './ports';
import { invalid, denied } from './auth';
import { read } from './request';

export async function clientGrant(
  deps: NativeDeps,
  ctx: NativeContext,
  api: string,
  signal: AbortSignal,
) {
  const { clientId, clientSecret, accountId } = ctx.fields ?? {};
  if (!clientId || !clientSecret || clientId.includes(':')) return invalid();
  const zoom = ctx.integrationId === 'zoom';
  if (!zoom && ctx.integrationId !== 'shopify') return denied();
  if (zoom && !accountId) return invalid();
  const headers = new Headers({ 'Content-Type': 'application/x-www-form-urlencoded' });
  if (zoom)
    headers.set(
      'Authorization',
      'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'),
    );
  const body = zoom
    ? new URLSearchParams({ grant_type: 'account_credentials', account_id: accountId ?? '' })
    : new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      });
  const origin = zoom ? 'https://zoom.us' : api;
  const request = new Request(origin + (zoom ? '/oauth/token' : '/admin/oauth/access_token'), {
    method: 'POST',
    headers,
    body,
    signal,
    redirect: 'manual',
  });
  const res = await deps.transport.send(request, { kind: 'integration', origins: [origin] });
  if (res.redirected || !res.ok) {
    await res.body?.cancel();
    return res.redirected || res.status < 400 ? denied() : invalid();
  }
  const bytes = await read(res, 65536);
  try {
    return z
      .object({
        access_token: z.string().min(1).max(32768),
        expires_in: z.int().positive(),
        scope: z.string().max(8192).optional(),
      })
      .parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    return invalid();
  }
}

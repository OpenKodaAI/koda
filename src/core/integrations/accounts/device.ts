import * as z from 'zod';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { isKodaError, KodaError, toIso, Waker } from '../../kernel';
import { refused, type DeviceMethod, type McpAuthTarget } from '../../mcp';
import { type Connection, unavailable } from './flow';
import type { IntegrationAccountDeps } from './ports';

const challenge = z.object({
  device_code: z.string().min(1).max(8192),
  user_code: z.string().min(1).max(128),
  verification_uri: z.string().max(8192),
  verification_uri_complete: z.string().max(8192).nullish(),
  interval: z.coerce.number().positive().nullish().catch(undefined),
  expires_in: z.coerce.number().positive().max(86400),
});
const failure = z.object({ error: z.string() });
async function bodyOf(response: Response): Promise<unknown> {
  return response.json().catch(() => null);
}
/** GitHub refuses with status 200, and GitLab with 400. Both name the error. */
const errorOf = (body: unknown) => failure.safeParse(body).data?.error;

async function verifiedChallenge(response: Response) {
  const body = await bodyOf(response);
  const error = errorOf(body);
  if (error || !response.ok) throw refused('mcp.oauth_refused', error);
  const code = challenge.safeParse(body).data;
  if (!code) throw refused('mcp.oauth_refused', 'unreadable');
  if (code.user_code.includes(code.device_code)) throw unavailable();
  for (const uri of [code.verification_uri, code.verification_uri_complete]) {
    if (!uri) continue;
    if (decodeURIComponent(uri).includes(code.device_code)) throw unavailable();
    if (!isOpenableExternalUrl(uri, 'server')) throw new KodaError('net.blocked_scheme');
  }
  return code;
}
/** What the answer to one question means: to go on, to go on more slowly, or a token to read. */
async function outcome(response: Response) {
  const error = errorOf(await bodyOf(response.clone()));
  if (error === 'authorization_pending') return 'pending';
  if (error === 'slow_down') return 'slower';
  if (error === 'access_denied') throw new KodaError('mcp.oauth_denied');
  if (error === 'expired_token') throw new KodaError('mcp.oauth_timed_out');
  if (error) throw refused('mcp.oauth_exchange_failed', error);
  return response.status === 429 || response.status >= 500 ? 'slower' : 'answered';
}
/** The person is at the vendor's page. A network that is away for a moment ends nothing (RFC 8628 §3.5). */
const passing = (error: unknown) =>
  isKodaError(error) && ['net.timeout', 'net.unreachable'].includes(error.code);

export async function device(
  d: IntegrationAccountDeps,
  target: McpAuthTarget,
  m: DeviceMethod,
  flow: Connection,
) {
  if (!m.clientId) throw unavailable();
  const { signal } = flow;
  const send = (url: string, fields: Record<string, string>) =>
    d.net.send(
      new Request(url, {
        method: 'POST',
        signal,
        body: new URLSearchParams(fields),
        headers: { accept: 'application/json' },
      }),
      { kind: 'mcp-oauth', allowedOrigins: [] },
    );
  const code = await verifiedChallenge(
    await send(m.deviceUrl, {
      client_id: m.clientId,
      scope: (target.scopes ?? []).join(' '),
    }),
  );
  // A code can outlive the flow. Koda shows the time that the person really has.
  const deadline = Math.min(flow.endsAt, d.clock.now() + code.expires_in * 1000);
  flow.emit({
    state: 'awaiting-user',
    deviceCode: {
      userCode: code.user_code,
      verificationUri: code.verification_uri_complete ?? code.verification_uri,
      expiresAt: toIso(deadline),
    },
  });
  const waker = new Waker<'poll'>(d.clock);
  let interval = Math.max(5, code.interval ?? 5) * 1000;
  while (await waker.sleep(Math.min(interval, Math.max(0, deadline - d.clock.now())), signal)) {
    if (d.clock.now() >= deadline) break;
    let response: Response;
    try {
      response = await send(m.tokenUrl, {
        client_id: m.clientId,
        device_code: code.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
    } catch (error) {
      if (!passing(error)) throw error;
      interval += 5000;
      continue;
    }
    const next = await outcome(response);
    signal.throwIfAborted();
    if (next === 'answered') {
      flow.emit({ state: 'exchanging' });
      return d.auth.stageDevice(target, m, response, { ...flow.caller, signal });
    }
    await response.body?.cancel();
    if (next === 'slower') interval += 5000;
  }
  signal.throwIfAborted();
  throw new KodaError('mcp.oauth_timed_out');
}

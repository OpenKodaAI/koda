import { Readable } from 'node:stream';
import { WHATSAPP_API } from '../../integrations';
import { KodaError } from '../../kernel';
import { neverSent, type ConnectionTransport } from '../../provider-net';
import type { BridgeVendor, VendorApi, VendorCall } from '../../work/bridges';

/**
 * The vendor API of a bridge account over the guarded transport (L16 §5.12, L18 §5.14). The token
 * is read for each call, so it is in no closure, error or log. Hosts are fixed here, and the
 * transport follows no redirect.
 */

const MiB = 1024 * 1024;
/** Answers are JSON. A page of a hundred messages is far below it. */
const ANSWER_MAX = 8 * MiB;

const TELEGRAM = 'https://api.telegram.org';
const DISCORD = 'https://discord.com';
const META = 'https://graph.facebook.com';
const DISCORD_FILES = ['https://cdn.discordapp.com', 'https://media.discordapp.net'];
const META_FILES = ['https://lookaside.fbsbx.com'];

interface Target {
  url: string;
  authorization?: string;
}

interface VendorHosts {
  token: RegExp;
  api(token: string, path: string): Target;
  file(token: string, ref: string): Target;
}

const denied = () => new KodaError('integrations.host_not_allowed');

function listed(ref: string, origins: readonly string[]): string {
  const url = URL.parse(ref);
  if (!url || !origins.includes(url.origin) || url.username || url.password) throw denied();
  return url.href;
}

/** `photos/file_1.jpg`, as Telegram names it. It must not climb out of the bot's own folder. */
function telegramPath(ref: string): string {
  const parts = ref.split('/');
  if (parts.some((part) => /^\.{0,2}$/.test(part))) throw denied();
  return parts.map(encodeURIComponent).join('/');
}

const HOSTS: Record<BridgeVendor, VendorHosts> = {
  telegram: {
    token: /^\d{1,20}:[\w-]{1,128}$/,
    api: (token, path) => ({ url: `${TELEGRAM}/bot${token}${path}` }),
    file: (token, ref) => ({ url: `${TELEGRAM}/file/bot${token}/${telegramPath(ref)}` }),
  },
  discord: {
    token: /^[\x21-\x7e]{1,512}$/,
    api: (token, path) => ({ url: `${DISCORD}/api/v10${path}`, authorization: `Bot ${token}` }),
    file: (_token, ref) => ({ url: listed(ref, DISCORD_FILES) }),
  },
  whatsapp: {
    token: /^[\x21-\x7e]{1,4096}$/,
    api: (token, path) => ({
      url: `${META}${WHATSAPP_API}${path}`,
      authorization: `Bearer ${token}`,
    }),
    file: (token, ref) => ({ url: listed(ref, META_FILES), authorization: `Bearer ${token}` }),
  },
};

async function* counted(body: AsyncIterable<Uint8Array>, max: number): AsyncGenerator<Uint8Array> {
  let read = 0;
  for await (const chunk of body) {
    read += chunk.byteLength;
    if (read > max) throw new KodaError('net.too_large');
    yield chunk;
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const chunks: Uint8Array[] = [];
  for await (const chunk of counted(response.body, ANSWER_MAX)) chunks.push(chunk);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

/** Seconds, as the three vendors write it. */
function retryAfter({ headers }: Response): number | null {
  const seconds = Number(headers.get('retry-after') ?? '');
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export interface BridgeApiDeps {
  transport: Pick<ConnectionTransport, 'send'>;
  credential(accountId: string, signal: AbortSignal): Promise<string | undefined>;
}

export function bridgeApi(
  { transport, credential }: BridgeApiDeps,
  vendor: BridgeVendor,
  accountId: string,
): VendorApi {
  const hosts = HOSTS[vendor];

  async function token(signal: AbortSignal): Promise<string> {
    const value = await credential(accountId, signal);
    if (value === undefined || !hosts.token.test(value))
      throw new KodaError('integrations.account_expired');
    return value;
  }

  function send({ url, authorization }: Target, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (authorization !== undefined) headers.set('authorization', authorization);
    const origins = [new URL(url).origin];
    return transport.send(new Request(url, { ...init, headers }), { kind: 'integration', origins });
  }

  /** What is known about a request that got no answer. */
  function lost(error: unknown, write: boolean, signal: AbortSignal): KodaError {
    if (write && !neverSent(error)) return new KodaError('run.outcome_unknown');
    return new KodaError(signal.aborted ? 'rpc.cancelled' : 'net.unreachable');
  }

  return {
    token,
    async call({ path, method = 'GET', json, form, signal }: VendorCall) {
      const target = hosts.api(await token(signal), path);
      const write = method === 'POST';
      let response: Response;
      try {
        response = await send(target, {
          method,
          signal,
          ...(json === undefined ? {} : { body: JSON.stringify(json) }),
          ...(form === undefined ? {} : { body: form }),
          ...(json === undefined ? {} : { headers: { 'content-type': 'application/json' } }),
        });
      } catch (error) {
        throw lost(error, write, signal);
      }
      const answer = { status: response.status, retryAfter: retryAfter(response) };
      try {
        return { ...answer, body: await readJson(response) };
      } catch (error) {
        // The status of a write already says what became of it.
        if (write) return { ...answer, body: null };
        throw lost(error, false, signal);
      }
    },
    async fetch(ref, maxBytes, signal) {
      const target = hosts.file(await token(signal), ref);
      let response: Response;
      try {
        response = await send(target, { signal });
      } catch (error) {
        throw lost(error, false, signal);
      }
      const size = Number(response.headers.get('content-length') ?? 0);
      if (response.status !== 200 || !response.body || size > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new KodaError(size > maxBytes ? 'net.too_large' : 'net.unreachable');
      }
      return Readable.from(counted(response.body, maxBytes));
    },
  };
}

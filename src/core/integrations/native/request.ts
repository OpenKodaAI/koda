import { download } from './download';
import * as z from 'zod';
import { answered, KodaError, type Clock } from '../../kernel';
import { authorize, denied, invalid, HealthError } from './auth';
import type { NativeContext, NativeDeps } from './ports';
const reset = z.object({ error: z.object({ '.tag': z.literal('reset') }) });
const outside = z.object({ error: z.object({ code: z.literal(131_047) }) });
function jsonOf(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}
export const nativeRequestTimeoutMs = 30_000;
const attempts = 4;
const jsonLimit = 4 * 1024 * 1024;
export const fileLimit = 25 * 1024 * 1024;

export async function read(response: Response, limit: number) {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new KodaError('net.too_large');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks);
}
function wait(clock: Clock, signal: AbortSignal, value: string | null, index: number) {
  const delay =
    value === null
      ? 1000 * 2 ** index
      : /^\d+$/.test(value)
        ? Number(value) * 1000
        : Date.parse(value) - clock.now();
  if (!Number.isFinite(delay) || delay > nativeRequestTimeoutMs)
    throw new KodaError('rpc.rate_limited');
  if (delay <= 0) return;
  return new Promise<void>((resolve, reject) => {
    function abort() {
      stop();
      reject(new KodaError('rpc.cancelled'));
    }
    const stop = clock.setTimer(delay, () => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
    signal.addEventListener('abort', abort, { once: true });
  });
}
function failure(status: number): never {
  if (status >= 300 && status < 400) return denied();
  if (status === 401) throw new HealthError('token_rejected');
  if (status === 403) throw new KodaError('integrations.scope_missing');
  if (status === 429) throw new KodaError('rpc.rate_limited');
  if (status >= 500) throw new KodaError('net.unreachable', { detail: answered(status) });
  return invalid();
}
export class CursorReset extends KodaError {
  constructor() {
    super('knowledge.source_unavailable');
  }
}
async function rejectResponse(response: Response, id: string, url: URL) {
  if (
    id === 'dropbox' &&
    url.pathname === '/2/files/list_folder/continue' &&
    response.status === 409
  ) {
    const bytes = await read(response, 4096);
    try {
      const payload: unknown = JSON.parse(bytes.toString('utf8'));
      if (reset.safeParse(payload).success) throw new CursorReset();
    } catch (error) {
      if (error instanceof CursorReset) throw error;
    }
    return invalid();
  }
  if (id === 'whatsapp' && response.status === 400) {
    // The window closed at the vendor: only a template arrives now.
    const bytes = await read(response, 65_536);
    if (outside.safeParse(jsonOf(bytes)).success)
      throw new KodaError('integrations.whatsapp_template_required');
    return invalid();
  }
  await response.body?.cancel();
  if (response.redirected) return denied();
  if (id === 'microsoft' && response.status === 410) throw new CursorReset();
  if (
    id === 'github' &&
    response.status === 403 &&
    /^required(?:;|$)/i.test(response.headers.get('x-github-sso') ?? '')
  )
    throw new HealthError('sso_required');
}
interface Call {
  singleAttempt?: true;
  method?: string;
  body?: string | Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  host?: string;
}
async function transportStage<T>(call: Call, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (call.singleAttempt) throw new KodaError('run.outcome_unknown');
    throw error;
  }
}

export async function client(deps: NativeDeps, ctx: NativeContext, signal: AbortSignal) {
  ctx.guard?.();
  const { row, origin, headers, clean, grantScopes } = await authorize(deps, ctx, signal);
  ctx.guard?.();
  function destination(path: string, call: Call, revoke: boolean) {
    const target = revoke
      ? 'https://oauth2.googleapis.com'
      : call.host
        ? 'https://' + call.host
        : origin;
    if (call.host && !row.native?.apiHosts.includes(call.host)) return denied();
    const url = new URL(row.id === 'telegram' ? '/bot' + ctx.token + path : path, target);
    if (url.origin !== target || url.username || url.password || url.hash) return denied();
    const policy = {
      kind: 'integration' as const,
      origins: [target],
      ...(ctx.configuredOrigin && row.id !== 'shopify' ? { configuredOrigin: origin } : {}),
    };
    return { url, policy };
  }
  async function exchange(path: string, call: Call = {}, limit = jsonLimit, revoke = false) {
    const { url, policy } = destination(path, call, revoke);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      signal.throwIfAborted();
      ctx.guard?.();
      const request = new Request(url, {
        method: call.method ?? 'GET',
        headers: { ...call.headers, ...(revoke ? {} : headers) },
        body: call.body ?? null,
        signal,
        redirect: 'manual',
      });
      const res = await transportStage(call, () => deps.transport.send(request, policy));
      if (res.redirected || !res.ok) {
        await rejectResponse(res, row.id, url);
        if (call.singleAttempt && res.status >= 500) throw new KodaError('run.outcome_unknown');
        if (call.singleAttempt || res.status !== 429 || attempt === attempts) failure(res.status);
        signal.throwIfAborted();
        await wait(deps.clock, signal, res.headers.get('retry-after'), attempt - 1);
        continue;
      }
      return transportStage(call, async () => {
        const bytes = await read(res, limit);
        signal.throwIfAborted();
        ctx.guard?.();
        return { bytes, headers: res.headers, status: res.status };
      });
    }
    throw new KodaError('rpc.rate_limited');
  }
  async function revokeGoogle() {
    if (row.connector !== 'google' || !ctx.token) return denied();
    await exchange(
      '/revoke',
      {
        method: 'POST',
        body: new URLSearchParams({ token: ctx.token }).toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      },
      jsonLimit,
      true,
    );
  }
  function send(path: string, call?: Call, limit?: number) {
    return exchange(path, call, limit);
  }
  async function json(path: string, call?: Call) {
    const { bytes, headers, status } = await send(path, call);
    try {
      return {
        data: bytes.length === 0 ? {} : (JSON.parse(bytes.toString('utf8')) as unknown),
        headers,
        status,
      };
    } catch {
      if (call?.singleAttempt) throw new KodaError('run.outcome_unknown');
      return invalid();
    }
  }
  return {
    download: async (raw: string, webUrl?: string) => {
      ctx.guard?.();
      const bytes = await download(deps, signal, row.id, clean(raw), webUrl);
      ctx.guard?.();
      return bytes;
    },
    grantScopes,
    tenant: ctx.fields?.accountId,
    accountId: ctx.accountId,
    pushBranch: deps.scopedPush ? ctx.pushBranch : deps.pushBranch,
    storeBlob: ctx.storeBlob,
    readAttachment: ctx.readAttachment,
    chats: ctx.chats,
    phoneNumberId: ctx.fields?.phoneNumberId,
    environmentValue: ctx.environmentValue,
    key: row.id === 'youtube' && ctx.methodIndex === 2,
    origin,
    send,
    json,
    revokeGoogle,
    clean,
    id: row.id,
    signal,
  };
}
export type Client = Awaited<ReturnType<typeof client>>;
export function post(data: unknown, method = 'POST') {
  return { method, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } };
}
export async function guarded<T>(
  deps: NativeDeps,
  ctx: NativeContext,
  closed: AbortSignal,
  run: (client: Client) => Promise<T>,
) {
  const timeout = new AbortController();
  const began = deps.clock.now();
  const expire = () => timeout.abort();
  let stop = deps.clock.setTimer(nativeRequestTimeoutMs, expire);
  // The input lifecycle owns the 30-minute wait. Only transport consumes this deadline.
  const ask = ctx.environmentValue;
  if (ask) {
    ctx = {
      ...ctx,
      async environmentValue(input) {
        input.signal.throwIfAborted();
        const remaining = Math.max(0, nativeRequestTimeoutMs - (deps.clock.now() - began));
        stop();
        try {
          return await ask(input);
        } finally {
          stop = deps.clock.setTimer(remaining, expire);
        }
      },
    };
  }
  const signal = AbortSignal.any([closed, timeout.signal, ...(ctx.signal ? [ctx.signal] : [])]);
  try {
    signal.throwIfAborted();
    const c = await client(deps, ctx, signal);
    const result = await run(c);
    signal.throwIfAborted();
    ctx.guard?.();
    return c.clean(result);
  } catch (error) {
    if (error instanceof KodaError && error.code === 'run.outcome_unknown')
      throw new KodaError('run.outcome_unknown');
    if (signal.aborted)
      throw new KodaError(timeout.signal.aborted ? 'net.timeout' : 'rpc.cancelled');
    if (error instanceof HealthError) throw error;
    if (error instanceof KodaError) throw new KodaError(error.code);
    throw new KodaError('net.unreachable');
  } finally {
    stop();
  }
}

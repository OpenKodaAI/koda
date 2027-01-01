import { createHash } from 'node:crypto';
import * as z from 'zod';
import { KodaError, type KodaErrorCode, type Clock } from '../kernel';
import type { ForgeTarget } from './ports';
export function fail(code: KodaErrorCode = 'forge.unavailable'): never {
  throw new KodaError(code);
}
export function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  return result.success ? result.data : fail();
}
export const obj = z.record(z.string(), z.unknown());
export type Row = z.infer<typeof obj>;
export const rows = (v: unknown) => parse(z.array(obj).max(3000), v);
export const row = (v: unknown) => parse(obj, v);
export const text = (v: unknown) => parse(z.string().min(1), v);
export const id = (v: unknown) =>
  String(parse(z.union([z.int().positive(), z.string().min(1).max(256)]), v));
export const num = (v: unknown) => parse(z.int().nonnegative(), v);
export const wrap = (v: unknown) => (v == null ? '' : parse(z.string(), v));
export const stamp = (v: unknown) =>
  new Date(parse(z.iso.datetime({ offset: true }), v)).toISOString();
export function segment(value: unknown) {
  const s = id(value);
  if (s === '.' || s === '..' || /[\\/\0]/.test(s)) fail('forge.action_unsupported');
  return encodeURIComponent(s);
}
export function oid(t: ForgeTarget, value: unknown) {
  const s = text(value);
  if (!/^[a-f0-9]+$/.test(s) || s.length !== (t.format === 'sha1' ? 40 : 64))
    fail('forge.object_format_mismatch');
  return s;
}
export function digest(...keys: unknown[]) {
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex');
}
export function scope(t: ForgeTarget) {
  return digest(t.repoId, t.provider, t.host, t.path, t.accountId, t.format, t.handle, t.userId);
}
export function route(t: ForgeTarget) {
  const parts = t.path.split('/');
  if (
    parts.length < 2 ||
    (t.provider !== 'gitlab' && parts.length !== 2) ||
    parts.some((p) => !/^[-\w.]+$/.test(p) || p === '.' || p === '..')
  )
    fail('git.url_refused');
  if (t.provider === 'bitbucket') {
    if (t.host !== 'bitbucket.org') fail('git.url_refused');
    return {
      origin: 'https://api.bitbucket.org',
      base: '/2.0/repositories/' + t.path,
      enterprise: false,
    };
  }
  if (t.provider === 'gitlab')
    return {
      origin: 'https://' + t.host,
      base: '/api/v4/projects/' + encodeURIComponent(t.path),
      enterprise: t.host !== 'gitlab.com',
    };
  const enterprise = t.host !== 'github.com';
  return {
    origin: enterprise ? 'https://' + t.host : 'https://api.github.com',
    base: (enterprise ? '/api/v3' : '') + '/repos/' + t.path,
    enterprise,
  };
}
export function wait(clock: Clock, ms: number, signal: AbortSignal) {
  if (signal.aborted) fail('rpc.cancelled');
  return new Promise<void>((resolve, reject) => {
    function abort() {
      stop();
      reject(new KodaError('rpc.cancelled'));
    }
    const stop = clock.setTimer(ms, () => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
    signal.addEventListener('abort', abort, { once: true });
  });
}
export async function bytes(r: Response, max: number) {
  const reader = r.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    for (;;) {
      const v = await reader.read();
      if (v.done) break;
      size += v.value.length;
      if (size > max) {
        await reader.cancel();
        fail('net.too_large');
      }
      chunks.push(v.value);
    }
  return Buffer.concat(chunks);
}
export function json(v: string): unknown {
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return fail();
  }
}

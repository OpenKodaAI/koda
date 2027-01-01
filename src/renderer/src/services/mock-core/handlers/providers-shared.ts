import { hashOf } from '../connections/config';
import { optionalKey } from '../kernel';
import type { MockContext, MockHandler } from './types';

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Every command honours `idempotencyKey` (L01 §5.10). */
export function command(
  path: string,
  run: (input: Record<string, unknown>, ctx: MockContext) => unknown,
) {
  const handler: MockHandler = (input, ctx) => {
    const key = optionalKey(input);
    // ACP registration is asynchronous. Cache successful replies only, scoped to this client and payload.
    if (path === 'providers.addConnection' && key)
      return hashOf([path, input]).then((digest) =>
        ctx.kernel.writeOnce(ctx.clientId + '\0' + key, digest, () => run(input, ctx)),
      );
    return ctx.kernel.once(key, path, () => run(input, ctx));
  };
  return handler;
}

export function drop<T>(rows: T[], match: (row: T) => boolean): void {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row !== undefined && match(row)) rows.splice(index, 1);
  }
}

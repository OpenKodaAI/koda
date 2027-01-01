import type { KodaErrorCode, KodaErrorOptions } from '../../kernel';
import { KodaError } from '../../kernel';
import type { LinkEvent } from './link-state';

/** Why an attempt ended: the step of L24b §4.1 it takes, and the error of §6 that callers get. */
export class LinkFailure extends KodaError {
  constructor(
    readonly event: Extract<
      LinkEvent,
      'key-unknown' | 'key-mismatch' | 'auth-rejected' | 'needs-user' | 'lost' | 'disconnect'
    >,
    code: KodaErrorCode,
    options: KodaErrorOptions & {
      /** What a person is asked for (`host.needs_user`). */
      reason?: NeedReason;
      /** The jump host that failed, when it is not this one. */
      via?: string;
    } = {},
  ) {
    const { reason, via, ...rest } = options;
    super(code, rest);
    this.reason = reason;
    this.via = via;
  }
  readonly reason: NeedReason | undefined;
  readonly via: string | undefined;
}

export type NeedReason = 'auth' | 'secret' | 'prompt' | 'proxy-command';

export const unreachable = (detail: string) =>
  new LinkFailure('lost', 'host.unreachable', { detail });

/** An error of another part ends the attempt as a lost link: nobody has to decide anything. */
export function asFailure(error: unknown): LinkFailure {
  if (error instanceof LinkFailure) return error;
  if (error instanceof KodaError)
    return new LinkFailure('lost', error.code, {
      ...(error.detail === undefined ? {} : { detail: error.detail }),
      params: error.messageRef.params ?? {},
    });
  return unreachable(error instanceof Error ? error.message : 'unknown');
}

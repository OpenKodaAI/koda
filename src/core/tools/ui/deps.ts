import * as z from 'zod';
import type {
  SESSION_EVENT_PAYLOADS,
  SessionEventType,
} from '@koda/contracts/entities/session-events';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';

/**
 * Ports package U's tools consume from other packages (faked in `testing.ts` until compose wires
 * the real ones): S's session log, S's run facts, the settings of L09 §5.8.1.
 */

/** S: appends one event to a session log inside the caller's transaction (L06 §3.4). */
export interface SessionEventSink {
  append<T extends SessionEventType>(
    tx: WriteTx,
    event: {
      sessionId: string;
      runId: string;
      stepId?: string | undefined;
      type: T;
      payload: z.input<(typeof SESSION_EVENT_PAYLOADS)[T]>;
      principal: Principal;
    },
  ): void;
}

/** S: what an agent input needs to know about its run after a restart. */
export interface RunFacts {
  facts(runId: string): { sessionId: string; conversationId: string } | undefined;
}

/** `guardrails.approvalExpiry.*` (L09 §2.5, §5.8.1): attended 24 h, unattended 30 min. */
export interface InputExpiry {
  expiryMs(unattended: boolean): number;
}

export const DEFAULT_INPUT_EXPIRY: InputExpiry = {
  expiryMs: (unattended) => (unattended ? 30 * 60_000 : 24 * 3_600_000),
};

const Minutes = z.number().int().positive();

/** The expiry read from the settings at each request (a changed setting applies to new ones). */
export function settingsExpiry(settings: { get(key: string): unknown }): InputExpiry {
  const minutes = (key: string, fallback: number) => {
    const parsed = Minutes.safeParse(settings.get(key));
    return (parsed.success ? parsed.data : fallback) * 60_000;
  };
  return {
    expiryMs: (unattended) =>
      unattended
        ? minutes('guardrails.approvalExpiry.unattendedMinutes', 30)
        : minutes('guardrails.approvalExpiry.attendedMinutes', 1_440),
  };
}

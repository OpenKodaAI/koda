import { SecretOriginSchema, type SecretRef } from '@koda/contracts/entities/vault';
import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { SessionEventSink } from '../ui/deps';
import type { NativeToolSpec } from '../ui/spec';
import type { AgentForms } from '../../secrets';

/**
 * `request_secret { name, purpose, host }` (L08 §5.10, L03 §5.4): asks the person for a secret in
 * an agent-origin Secure Form bound to one origin. `host` is required (an origin, or a bare host
 * meaning `https://<host>`; no wildcard: only a person may type one). The tool is not exposed
 * while the session is tainted and fails `secret.request_tainted` if called then (L09 §5.15). The
 * run receives a `secret://` ref only, never the value; the ref is usable by this agent only and
 * only toward that origin (`secrets.resolve`).
 */

/** `host` → its exact origin (`scheme://host[:port]`), or `null` when it is not one. */
export function originOfHost(host: string): string | null {
  const text = host.trim();
  if (text === '' || text.includes('*') || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // A secret is never bound to a cleartext destination, except a server on this machine (a local
  // dev API): `http:` only for a loopback host (adv-m3 tools #25).
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.hostname === '') return null;
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    return null;
  }
  const origin = url.origin;
  return SecretOriginSchema.safeParse(origin).success ? origin : null;
}

export const RequestSecretInputSchema = z.strictObject({
  name: z.string().min(1).max(120),
  purpose: z.string().min(1).max(500),
  // A host name is at most 253 characters; the origin is shown in the form block (≤ 500).
  host: z
    .string()
    .min(1)
    .max(300)
    .refine((host) => originOfHost(host) !== null, 'an origin or a host name'),
});

export type RequestSecretInput = z.infer<typeof RequestSecretInputSchema>;

type RequestSecretOutput =
  { secret_ref: SecretRef } | { answered: false; reason: 'expired' | 'cancelled' };

export function requestSecretTool(deps: {
  db: Db;
  forms: AgentForms;
  events: SessionEventSink;
}): NativeToolSpec<RequestSecretInput, RequestSecretOutput> {
  return {
    name: 'request_secret',
    group: 'ui',
    origin: 'native',
    description:
      'Ask the person to type a secret (an API key, token or password) for one host. You receive a secret:// reference, never the value; it works only for you and only toward that host.',
    input: RequestSecretInputSchema,
    classes: [],
    taints: false,
    timeout: null,
    maxResultTokens: 1_000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'block', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    // L09 §5.15 effect 4: not exposed while the session is tainted.
    available: (ctx) => ctx.taint !== 'tainted',
    async execute(input, ctx) {
      if (ctx.taint === 'tainted') throw new KodaError('secret.request_tainted');
      const origin = originOfHost(input.host);
      if (origin === null) throw new KodaError('tool.invalid_input', { detail: 'host' });
      const { id, field } = deps.db.write((tx) => {
        const opened = deps.forms.open(tx, {
          agentId: ctx.agentId,
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          origin,
          name: input.name,
        });
        deps.events.append(tx, {
          sessionId: ctx.sessionId,
          runId: ctx.runId,
          stepId: ctx.stepId,
          type: 'input.requested',
          payload: { requestId: opened.id, kind: 'secure_form' },
          principal: 'system',
        });
        return opened;
      });
      // The block shows the agent's words and the origin as plain text; the value never enters it.
      const block = {
        type: 'form' as const,
        id,
        title: input.name,
        description: input.purpose,
        fields: [
          {
            id: field.name,
            kind: 'secret' as const,
            label: field.label,
            help: origin,
            required: true,
          },
        ],
        submitLabel: '',
        targetOrigin: origin,
        requestingAgentId: ctx.agentId,
      };
      const handle = ctx.showBlock(block);
      const outcome = await deps.forms.wait(id, ctx.signal);
      if (outcome.state !== 'cancelled') {
        deps.db.write((tx) =>
          deps.events.append(tx, {
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            stepId: ctx.stepId,
            type: outcome.state === 'submitted' ? 'input.answered' : 'input.expired',
            payload: { requestId: id, kind: 'secure_form' },
            principal: outcome.state === 'submitted' ? 'local-desktop' : 'system',
          }),
        );
      }
      if (outcome.state !== 'submitted') {
        return { output: { answered: false, reason: outcome.state }, untrusted: null };
      }
      handle.update({ ...block, submitted: true });
      return { output: { secret_ref: outcome.ref }, untrusted: null };
    },
  };
}

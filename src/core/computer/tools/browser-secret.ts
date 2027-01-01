import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import type { AnyToolSpec } from '../../tools';
import { originOf } from '../facts/domain';
import { RefSchema } from './view';
import { computerTool, type Env } from './operation';
import { refPlan } from './pages';
import { addressOf, type Target } from './target';
import { writeText } from './writer';

const FIELDS = /^(?:text|password|email|tel|number|search|url|)$/;

/** The origin of the frame that owns the field, never of the page around it (L23 §5.9). */
function originFor({ facts, reading, frame }: Target): string {
  if (!/^(?:input|textarea)$/.test(reading.tag) || !FIELDS.test(facts.type))
    throw new KodaError('tool.invalid_input', { detail: 'This is no text field.' });
  // A frame without an address can hold the code of anybody. Its parent does not speak for it.
  const own = originOf(frame.url());
  if (own === null || addressOf(frame) !== frame.url())
    throw new KodaError('browser.credential_origin_mismatch');
  return own;
}

/** `browser_fill_secret` (L23 §5.9): a value of the vault goes into a field, and nowhere else. */
export const secretTool = (env: Env): AnyToolSpec =>
  computerTool(env, {
    name: 'browser_fill_secret',
    kind: 'browser',
    description:
      'Fills a secret of the vault into the field with this ref. secret_ref is a secret:// reference. field is the part of a sign-in entry: username, password or totp (the one-time code). The person is asked each time. You never see the value. Nothing can be copied from the page afterwards.',
    input: z.strictObject({
      ref: RefSchema,
      secret_ref: SecretRefSchema,
      field: z.enum(['username', 'password', 'totp']).default('password'),
    }),
    listed: ['computer', 'send'],
    acceptsSecretRefs: {
      args: ['secret_ref'],
      destination: (_input, { runId }) =>
        Promise.resolve(env.pages.active(runId)?.page.url() ?? ''),
    },
    async plan({ ref, secret_ref: secretRef, field }, ctx) {
      const at = (target: Target) => ({
        agentId: ctx.agentId,
        ref: secretRef,
        field,
        frameOrigin: originFor(target),
      });
      let label = '';
      let asked = { origin: '', frameOrigin: '' };
      const plan = await refPlan(env, ctx, ref, {
        source: 'browser_fill_secret',
        class: 'credential',
        name: 'fill_secret',
        params: { ref, secretRef, field },
        intent: 'none',
        classified: false,
        refuse(target) {
          const { frameOrigin } = at(target);
          asked = { origin: originOf(target.frame.page().url()) ?? 'null', frameOrigin };
          label = env.vault.check(at(target)).label;
        },
        async act(_target, again, run) {
          const target = await again();
          const page = target.frame.page();
          const scopeId = `page:${ctx.stepId}`;
          const { stepId: callId } = ctx;
          const value = await env.vault.resolve({ ...at(target), scopeId, callId });
          // First the memory, so that nothing can read the page between the two.
          env.memories.of(page).fill({ field, value, frame: target.frame, scopeId });
          if (run.ctx.signal.aborted) throw new KodaError('rpc.cancelled');
          await writeText(target.handle, value, { origin: originFor(target), field });
          return `Filled the ${field}.`;
        },
      });
      const { asking } = env.vault;
      const { runId, stepId: callId } = ctx;
      const input = { runId, callId, ref: secretRef, field, ...asked };
      const what = label === '' ? field : `${label}: ${field}`;
      return {
        ...plan,
        target: `${what} · ${plan.target}`.slice(0, 512),
        ...(asking ? { around: ({ signal }, work) => asking({ ...input, signal }, work) } : {}),
      };
    },
  });

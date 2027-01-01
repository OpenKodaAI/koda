import { isKnownErrorCode } from '@koda/contracts/errors';
import type { VaultFill } from '../../computer';
import { KodaError, isKodaError } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { HostHome } from '../home';
import type { AwaitedFill, FillStore } from './fills';

/**
 * The vault as the browser of a host has it (L23 §5.11): there is none here. Each fill asks the
 * desktop, which checks the entry, asks its person and sends the one value of the one field.
 */

const NOT_ON_HOST = 'computer.secret_not_on_host';

interface Asked {
  ref: string;
  field: string;
  frameOrigin: string;
  sent: AwaitedFill;
}

export function createHostVault(deps: {
  fills: FillStore;
  home: Pick<HostHome, 'fill'>;
  redactor: Pick<SecretRedactor, 'prime'>;
  /** The person at the desktop has the question, or gave an answer. */
  asked(runId: string, callId: string, news: 'requested' | 'allowed' | 'denied'): void;
}): VaultFill {
  const { fills, home, redactor } = deps;
  const given = new Map<string, Asked>();

  return {
    // The rules are at the desktop, and it says no without asking its person.
    check: () => ({ label: '' }),
    async asking({ runId, callId, ref, field, origin, frameOrigin, signal }, work) {
      const sent = fills.expect(callId, { runId, ref });
      let answer: 'allowed' | 'denied' = 'denied';
      const ask = async () => {
        deps.asked(runId, callId, 'requested');
        try {
          const reply = await home.fill(
            { runId, callId, signal },
            { secretRef: ref, origin, frameOrigin, fields: [field] },
          );
          if (reply.status === 'filled_sent') answer = 'allowed';
          return reply;
        } catch (error) {
          const away = isKodaError(error) && error.code === 'host.home_unreachable';
          throw away ? new KodaError(NOT_ON_HOST) : error;
        } finally {
          deps.asked(runId, callId, answer);
        }
      };
      try {
        const reply = await ask();
        if (reply.status === 'denied')
          throw new KodaError(isKnownErrorCode(reply.code) ? reply.code : NOT_ON_HOST);
        given.set(callId, { ref, field, frameOrigin, sent });
        return await work();
      } finally {
        given.delete(callId);
        sent.end();
      }
    },
    resolve({ callId, ref, field, frameOrigin, scopeId }) {
      const yes = given.get(callId ?? '');
      // The frame can show another site since the person said yes.
      const same = yes?.ref === ref && yes.field === field && yes.frameOrigin === frameOrigin;
      if (!same) return Promise.reject(new KodaError('browser.credential_origin_mismatch'));
      const value = yes.sent.take();
      if (value === undefined) return Promise.reject(new KodaError(NOT_ON_HOST));
      redactor.prime(scopeId, [value], `filled:${field}`);
      return Promise.resolve(value);
    },
    // The scope of the redactor is one call, and its caller releases it.
    forget: () => undefined,
  };
}

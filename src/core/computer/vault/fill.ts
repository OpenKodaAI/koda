import type { SecretRef } from '@koda/contracts/entities/vault';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import {
  originAllowed,
  parseLoginValue,
  type SecretRedactor,
  type SecretStore,
} from '../../secrets';
import { originOf } from '../facts/domain';
import type { VaultFill } from '../ports';
import { totp } from './totp';

/** What a fill reads of an entry before anything is decrypted. */
export interface VaultEntry {
  kind: string;
  label: string;
  /** Null: the entry names no site. A browser never gets it. */
  allowedOrigins: readonly string[] | null;
  /** The agent whose request made it, or null for one that the person made. */
  requestedByAgent: string | null;
}

export interface VaultFillDeps {
  clock: Clock;
  store: Pick<SecretStore, 'resolve'>;
  redactor: Pick<SecretRedactor, 'prime'>;
  entry(ref: string): VaultEntry | undefined;
}

type Input = Parameters<VaultFill['check']>[0];

const mismatch = () => new KodaError('browser.credential_origin_mismatch');

/** One value for one approved fill (L23 §5.9). The value goes to the caller and to the redactor. */
export function createVaultFill({ clock, store, redactor, entry }: VaultFillDeps): VaultFill {
  /** The values of each page that is open, because the redactor takes a whole list. */
  const primed = new Map<string, string[]>();

  function resolve({ agentId, ref, frameOrigin }: Omit<Input, 'field'>): string {
    try {
      return store.resolve(ref as SecretRef, { agentId, targetOrigin: frameOrigin });
    } catch (error) {
      if (isKodaError(error) && error.code === 'secret.origin_mismatch') throw mismatch();
      throw error;
    }
  }

  function checked(input: Input): VaultEntry {
    const found = entry(input.ref);
    if (!found) throw new KodaError('secret.not_found');
    const own = found.requestedByAgent === input.agentId;
    if (found.requestedByAgent !== null && !own) throw new KodaError('secret.wrong_agent');
    // The key of a provider or an account is no sign-in of a page, whoever knows its reference.
    if (found.kind !== 'login' && !own) throw new KodaError('secret.wrong_agent');
    const origins = found.allowedOrigins;
    // A document without an origin of its own, and an entry without a site, match nothing.
    if (originOf(input.frameOrigin) !== input.frameOrigin || !origins?.length) throw mismatch();
    if (!originAllowed(origins, input.frameOrigin)) {
      // It fails before it decrypts, and writes the event of L03 §5.4.
      resolve(input);
      throw mismatch();
    }
    if (found.kind !== 'login' && input.field !== 'password')
      throw new KodaError('tool.invalid_input', {
        detail: 'This secret has one value. Leave out field.',
      });
    return found;
  }

  function valueOf(kind: string, value: string, field: Input['field']): string {
    if (kind !== 'login') return value;
    const login = parseLoginValue(value);
    if (!login) throw new KodaError('secret.not_found');
    if (field !== 'totp') return login[field];
    if (login.totpSeed === undefined)
      throw new KodaError('tool.invalid_input', { detail: 'This entry has no one-time code.' });
    return totp(login.totpSeed, clock.now());
  }

  return {
    check: (input) => ({ label: checked(input).label }),
    resolve({ scopeId, ...input }) {
      const { kind } = checked(input);
      const value = valueOf(kind, resolve(input), input.field);
      const values = [...(primed.get(scopeId) ?? []), value];
      primed.set(scopeId, values);
      redactor.prime(scopeId, values, `filled:${input.field}`);
      return Promise.resolve(value);
    },
    forget(scopeId) {
      primed.delete(scopeId);
    },
  };
}

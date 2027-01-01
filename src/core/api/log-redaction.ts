import { defaultRedactor, type Redactor } from '../kernel';
import { createRedactor, type SecretRedactor } from '../secrets';

/**
 * The vault's redactor for a host to create before its logger (L03 §5.6): pass it to `openCore`
 * as `CorePorts.redactor` and hook it into the logger with `secretLogRedactor`, so the host's own
 * lines (before the Core opens, and around it) are masked with the same known values.
 */
export function createSecretRedactor(): SecretRedactor {
  return createRedactor();
}

/** A kernel log `Redactor`: the vault's exact values first, then the default key/token masks. */
export function secretLogRedactor(redactor: SecretRedactor): Redactor {
  return (record) => defaultRedactor(redactor.redactValue(record));
}

import type { LogFields, Logger } from '../kernel';
import type { SecretRedactor } from './ports';

/**
 * The redactor's hook into the logger (L03 §5.6: every log line passes through it). Wraps a kernel
 * `Logger`: the message and every field are redacted before the inner logger (and its own default
 * redaction) sees them. Errors are reduced to name, message and stack, each redacted.
 */
export function redactingLogger(inner: Logger, redactor: SecretRedactor): Logger {
  const fields = (input: LogFields | undefined): LogFields | undefined => {
    if (!input) return undefined;
    const out: LogFields = {};
    for (const [key, value] of Object.entries(input)) {
      out[key] =
        value instanceof Error
          ? {
              name: value.name,
              message: redactor.redact(value.message).text,
              ...(value.stack ? { stack: redactor.redact(value.stack).text } : {}),
            }
          : redactor.redactValue(value);
    }
    return out;
  };
  const msg = (text: string) => redactor.redact(text).text;
  return {
    debug: (m, f) => inner.debug(msg(m), fields(f)),
    info: (m, f) => inner.info(msg(m), fields(f)),
    warn: (m, f) => inner.warn(msg(m), fields(f)),
    error: (m, f) => inner.error(msg(m), fields(f)),
    child: (bindings) => redactingLogger(inner.child(fields(bindings) ?? {}), redactor),
  };
}

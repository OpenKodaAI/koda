import { describe, expect, it } from 'vitest';
import { FakeClock, createLogger, memorySink } from '../kernel';
import { createSecretRedactor, secretLogRedactor } from './log-redaction';

describe('host log redaction (L03 §5.6)', () => {
  it('masks a vault value in the message and every field, and keeps the default masks', () => {
    const redactor = createSecretRedactor();
    const value = 'canary-host-log-value-123456';
    redactor.addSecret('sec_1', 'Key', 'api-key', value);
    const sink = memorySink();
    const logger = createLogger({
      clock: new FakeClock(),
      sinks: [sink],
      redact: secretLogRedactor(redactor),
    });
    logger.info(`saw ${value}`, { nested: { text: value }, token: 'abc' });
    const line = JSON.stringify(sink.records);
    expect(line).not.toContain(value);
    expect(line).not.toContain('abc');
  });
});

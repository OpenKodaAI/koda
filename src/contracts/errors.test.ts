import { describe, expect, it } from 'vitest';
import { ERROR_CATALOGUE, KodaError, isKodaErrorData, toKodaError } from './errors';
import { KodaErrorSchema } from './schemas/error';

describe('KodaError', () => {
  it('takes retryable from the catalogue and carries a message key with params', () => {
    const error = new KodaError('core.datadir_locked', { params: { pid: 42, kind: 'headless' } });
    expect(error.retryable).toBe(false);
    expect(error.messageRef).toEqual({
      key: 'core.datadir_locked',
      params: { pid: 42, kind: 'headless' },
    });
    expect(new KodaError('core.unavailable').retryable).toBe(true);
  });

  it('marks transient failures retryable as L01 §3.7 and L02 §3.1 define', () => {
    for (const code of ['core.internal', 'db.readonly', 'storage.disk_full'] as const) {
      expect(ERROR_CATALOGUE[code].retryable).toBe(true);
      expect(new KodaError(code).retryable).toBe(true);
    }
    expect(new KodaError('host.offline').retryable).toBe(false);
    expect(new KodaError('mcp.tool_error').retryable).toBe(false);
    expect(ERROR_CATALOGUE['db.corrupt'].retryable).toBe(false);
  });

  it('catalogues the M1 codes of L01 §3.7, L02 §3.1 and L03 §3.3 with their retryable column', () => {
    const retryable = [
      'core.host_timeout',
      'db.busy',
      'vault.locked',
      'rpc.rate_limited',
      'rpc.timeout',
    ] as const;
    for (const code of retryable) expect(ERROR_CATALOGUE[code].retryable, code).toBe(true);
    const notRetryable = [
      'devattach.refused',
      'storage.invalid_destination',
      'storage.busy',
      'export.invalid_archive',
      'import.newer_than_app',
      'import.schema_mismatch',
      'vault.unavailable',
      'vault.wrong_passphrase',
      'secure_form.answered',
      'path.grant_invalid',
      'net.blocked_scheme',
    ] as const;
    for (const code of notRetryable) expect(ERROR_CATALOGUE[code].retryable, code).toBe(false);
  });

  it('makes every L06, L10, L25 and L26 code non-retryable (breakdown §2.3)', () => {
    const owned =
      /^(conversation|agent|template|storage\.invalid_dir|inbox|settings|shortcut|profile)\b/;
    const codes = Object.keys(ERROR_CATALOGUE).filter((code) => owned.test(code));
    expect(codes).toEqual(
      expect.arrayContaining([
        'conversation.not_found',
        'conversation.kind_unsupported',
        'agent.not_found',
        'agent.no_model',
        'template.limit_reached',
        'inbox.snooze_range',
        'settings.precondition',
        'shortcut.conflict',
        'profile.invalid_email',
      ]),
    );
    for (const code of codes) {
      expect(ERROR_CATALOGUE[code as keyof typeof ERROR_CATALOGUE].retryable, code).toBe(false);
    }
  });

  it('uses codes the wire schema accepts and that round-trip through fromJSON', () => {
    for (const code of Object.keys(ERROR_CATALOGUE) as (keyof typeof ERROR_CATALOGUE)[]) {
      const data = new KodaError(code, { params: { reason: 'x' } }).toJSON();
      expect(KodaErrorSchema.safeParse(data).success, code).toBe(true);
      expect(KodaError.fromJSON(data).code).toBe(code);
    }
  });

  it('serialises to the schema shape and back', () => {
    const error = new KodaError('rpc.invalid_input', { detail: 'nonce: too long' });
    const data = error.toJSON();
    expect(KodaErrorSchema.parse(data)).toEqual(data);
    expect(data.message).toEqual({ key: 'rpc.invalid_input' });
    const back = KodaError.fromJSON(data);
    expect(back).toBeInstanceOf(KodaError);
    expect(back.code).toBe('rpc.invalid_input');
    expect(back.detail).toBe('nonce: too long');
  });

  it('turns unknown codes and foreign errors into core.internal', () => {
    const data = { code: 'nope.what', retryable: true, message: { key: 'x' } };
    expect(isKodaErrorData(data)).toBe(true);
    expect(KodaError.fromJSON(data).code).toBe('core.internal');
    expect(toKodaError(new Error('boom')).code).toBe('core.internal');
  });

  it('reads the error carried in an oRPC error data field', () => {
    const wire = { code: 'rpc.forbidden', data: new KodaError('rpc.forbidden').toJSON() };
    expect(toKodaError(wire).code).toBe('rpc.forbidden');
  });
});

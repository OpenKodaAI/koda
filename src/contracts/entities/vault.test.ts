import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import {
  PassphraseSchema,
  SecretRefSchema,
  SecretValueSchema,
  SecureFormViewSchema,
  carriesSecretValue,
} from './vault';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('SecretRef (L03 §3)', () => {
  it('matches secret://sec_<ULID> only', () => {
    expect(SecretRefSchema.safeParse(`secret://sec_${ULID}`).success).toBe(true);
    expect(SecretRefSchema.safeParse(`sec_${ULID}`).success).toBe(false);
    expect(SecretRefSchema.safeParse(`secret://sec_${ULID.toLowerCase()}`).success).toBe(false);
    expect(SecretRefSchema.safeParse(`secret://prv_${ULID}`).success).toBe(false);
    expect(SecretRefSchema.safeParse(`secret://sec_${ULID}x`).success).toBe(false);
  });
});

describe('carriesSecretValue', () => {
  it('finds secret fields through wrappers, containers, unions and records', () => {
    expect(carriesSecretValue(SecretValueSchema)).toBe(true);
    expect(carriesSecretValue(z.object({ a: PassphraseSchema.optional() }))).toBe(true);
    expect(
      carriesSecretValue(z.union([z.object({ x: z.string() }), z.object({ p: PassphraseSchema })])),
    ).toBe(true);
    expect(carriesSecretValue(z.record(z.string(), SecretValueSchema))).toBe(true);
    expect(carriesSecretValue(z.array(z.object({ v: SecretValueSchema.nullable() })))).toBe(true);
    expect(carriesSecretValue(z.object({ ref: SecretRefSchema, label: z.string() }))).toBe(false);
  });

  it('does not count a plain string of the same shape', () => {
    expect(carriesSecretValue(z.object({ value: z.string().max(262_144) }))).toBe(false);
  });
});

describe('SecureFormView (L03 §2, §5.4)', () => {
  it('describes a ui form without agent, conversation or origins', () => {
    const view = {
      id: `sfm_${ULID}`,
      origin: 'ui',
      agentId: null,
      conversationId: null,
      targetOrigins: null,
      purposeKey: 'providers.add_key',
      fields: [
        { name: 'apiKey', label: 'API key', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      state: 'pending',
      expiresAt: '2026-12-11T10:30:00.000Z',
      createdAt: '2026-12-11T10:00:00.000Z',
      answeredAt: null,
    };
    expect(SecureFormViewSchema.safeParse(view).success).toBe(true);
    expect(SecureFormViewSchema.safeParse({ ...view, state: 'claimed' }).success).toBe(false);
  });
});

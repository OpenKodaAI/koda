import { describe, expect, it } from 'vitest';
import type { FullAccessRow } from '../entities/runtime-access';
import { RunBundleV1Schema } from '.';
import { runBundle } from './bundle-fixture';
import { BundleLoginSchema, type BundleLogin } from './logins';

const ULID = '01JF0000000000000000000000';
const login: BundleLogin = {
  ...{ credentialId: `crd_${ULID}`, kind: 'codex', installation: 'codex', configDir: null },
  ...{ disclosureVersion: 1, ackVersion: 1, permissionMode: 'auto-edit' },
};
const rows: FullAccessRow[] = [{ key: 'scope', letter: 'N' }];
const full = { permissionMode: 'full-access', fullAccessAckId: `fac_${ULID}`, ackRows: rows };
const takes = (more: object) => BundleLoginSchema.safeParse({ ...login, ...more }).success;

/** A bundle whose model runs in that program. */
function bundleOf(
  logins: object[],
  model: object = { loginId: login.credentialId },
  runtime = 'codex',
) {
  const bundle = runBundle();
  const [{ credentialRef: _, ...first }] = bundle.models as [(typeof bundle.models)[number]];
  return RunBundleV1Schema.safeParse({
    ...bundle,
    ...{ credentialRefs: [], logins, agent: { ...bundle.agent, runtime } },
    models: [{ ...first, profile: { ...first.profile, runtime: 'codex' }, ...model }],
  }).success;
}

describe('the login of an agent program on a host (L05 §5.14.3)', () => {
  it('carries what the person accepted for that host only together with full access', () => {
    expect(takes({})).toBe(true);
    expect(takes(full)).toBe(true);
    expect(takes({ ...full, permissionMode: 'auto-edit' })).toBe(false);
    expect(takes({ ...full, ackRows: undefined })).toBe(false);
    expect(takes({ ...full, ackRows: [] })).toBe(false);
    expect(takes({ ackRows: rows })).toBe(false);
    expect(takes({ ...full, ackRows: [...rows, ...rows] })).toBe(false);
    expect(takes({ ...full, ackRows: [{ key: 'unknown', letter: 'N' }] })).toBe(false);
  });

  it('has no place for a token, and none for an agent of the person', () => {
    for (const more of [{ token: 'x' }, { env: { HOME: '/desktop' } }, { ref: 'secret://sec_1' }])
      expect(takes(more)).toBe(false);
    expect(takes({ kind: 'acp', installation: 'grok' })).toBe(true);
    expect(takes({ kind: 'acp', installation: `acp:acp_${ULID}` })).toBe(false);
  });

  it('belongs to the models that run in the program', () => {
    expect(bundleOf([login])).toBe(true);
    expect(bundleOf([])).toBe(false);
    expect(bundleOf([login, login])).toBe(false);
    expect(bundleOf([login], {})).toBe(false);
    expect(bundleOf([login], undefined, 'native')).toBe(false);
    expect(bundleOf([{ ...login, kind: 'claude-cli', installation: 'claude-cli' }])).toBe(false);
    const { models } = runBundle();
    const native = { loginId: login.credentialId, profile: models[0]?.profile };
    expect(bundleOf([login], native, 'native')).toBe(false);
  });
});

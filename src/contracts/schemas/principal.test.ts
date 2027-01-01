import { describe, expect, it } from 'vitest';
import { isRemotePrincipal, principalKind, type Principal } from '../principal';
import { PrincipalSchema } from './principal';

const ULID = '01JF0000000000000000000000';

describe('principal (L00 §4.2)', () => {
  it.each([
    ['local-desktop', 'local-desktop'],
    ['system', 'system'],
    ['pairing', 'pairing'],
    [`device:dev_${ULID}`, 'device'],
    [`host:hst_${ULID}`, 'host'],
    ['host:hst_local', 'host'],
    ['host:abcdefghijklmnopqrstuvwxyz', 'host'],
    [`webhook:aut_${ULID}`, 'webhook'],
    [`webhook:rtn_${ULID}`, 'webhook'],
    [`agent:agt_${ULID}`, 'agent'],
  ])('accepts %s as %s', (value, kind) => {
    const parsed = PrincipalSchema.parse(value);
    expect(principalKind(parsed)).toBe(kind);
  });

  it.each([
    '',
    'Pairing',
    'pairing:x',
    'device:dev_1',
    `device:agt_${ULID}`,
    `webhook:tsk_${ULID}`,
    'host:short',
    `host:hst_${ULID}x`,
    `agent:agt_${ULID} `,
    'remote',
  ])('refuses %j', (value) => {
    expect(PrincipalSchema.safeParse(value).success).toBe(false);
  });

  it('marks device, host and pairing principals remote', () => {
    const remote: Principal[] = [`device:dev_${ULID}`, 'host:hst_local', 'pairing'];
    const local: Principal[] = [
      'local-desktop',
      'system',
      `agent:agt_${ULID}`,
      `webhook:aut_${ULID}`,
    ];
    for (const p of remote) expect(isRemotePrincipal(p), p).toBe(true);
    for (const p of local) expect(isRemotePrincipal(p), p).toBe(false);
  });
});

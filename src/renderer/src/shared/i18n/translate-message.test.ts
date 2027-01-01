import { beforeAll, describe, expect, it } from 'vitest';
import { initI18n } from './index';
import { translateMessage } from './translate-message';

beforeAll(() => initI18n({}, 'en'));

it('L20 §5.9 / R4073: a partly completed command says how many jobs it restarted', () => {
  const params = { context: 'partial', done: 1, total: 3 };
  const stopped = translateMessage({ key: 'forge.action_unsupported', params });
  expect(stopped).toContain('1 of 3');
  const unknown = translateMessage({ key: 'run.outcome_unknown', params });
  expect(unknown).toContain('1 of 3');
  expect(unknown).not.toBe(stopped);
  expect(translateMessage({ key: 'forge.action_unsupported' })).not.toContain('jobs');
});

it('L20 §5.1: a refused key on a host names what helps there', () => {
  const key = 'git.ssh_auth_failed';
  expect(translateMessage({ key, params: { context: 'onHost' } })).toContain('agent forwarding');
  expect(translateMessage({ key })).not.toContain('forwarding');
});

it('L18 §3: a refusal says its reason when the user can act on it', () => {
  const refused = (key: string, reason: string) => translateMessage({ key, params: { reason } });
  expect(refused('guardrail.denied', 'routine_owner')).toContain('own routines');
  expect(refused('automation.not_installable', 'installed_elsewhere')).toContain('another host');
  expect(refused('guardrail.denied', 'x')).toBe(translateMessage({ key: 'guardrail.denied' }));
});

describe('why the virtual input cannot start (L23 §5.4)', () => {
  it('L23 §5.4: says whether the device is missing or closed', () => {
    const text = (reason: string) =>
      translateMessage({ key: 'computer.unsupported', params: { reason } });
    expect(text('uinput_missing')).toMatch(/no \/dev\/uinput/);
    expect(text('uinput_no_access')).toMatch(/no access to \/dev\/uinput/);
  });
});

import { expect, it } from 'vitest';
import type { Enforcement } from '@/features/providers';
import { alreadyCovered, externalAck, updateApprovals, type ExternalAck } from './external-access';

const target = { runtime: 'codex', targetKey: 'local' } as const;
const weak: ExternalAck = { ...target, rows: [{ key: 'scope', letter: 'N' }] };
const strong: ExternalAck = { ...target, rows: [{ key: 'scope', letter: 'A' }] };
it('L10 AC 33: external consent is scoped by runtime, target, row and direction of coverage', () => {
  expect(alreadyCovered([strong], weak)).toBe(false);
  expect(alreadyCovered([weak], strong)).toBe(true);
  expect(alreadyCovered([{ ...weak, targetKey: 'hst_other' }], strong)).toBe(false);
  expect(alreadyCovered([{ ...weak, runtime: 'copilot' }], strong)).toBe(false);
  expect(alreadyCovered([weak], { ...strong, rows: [{ key: 'approval', letter: 'A' }] })).toBe(
    false,
  );
  const other = { ...weak, runtime: 'copilot' };
  expect(updateApprovals([strong, other], weak)).toEqual([other, weak]);
});
it('L05 AC 38: only the external approval, scope and denylist gaps enter the external patch', () => {
  const external: Enforcement['external'] = {
    ackRequired: true,
    unenforced: [
      { guardrail: 'approval', level: 'O', noteKey: null },
      { guardrail: 'egress', level: 'N', noteKey: null },
      { guardrail: 'scope', level: 'N', noteKey: null },
    ],
  };
  const view: Enforcement = {
    runtime: 'codex',
    target: 'local',
    agentId: 'agt_fixture',
    guarantee: 'partial',
    rows: [],
    fullAccess: { ackRequired: true, unenforced: [] },
    external,
  };
  expect(externalAck(view)).toEqual(weak);
  expect(
    externalAck({ ...view, external: { ackRequired: false, unenforced: [] } }),
  ).toBeUndefined();
});

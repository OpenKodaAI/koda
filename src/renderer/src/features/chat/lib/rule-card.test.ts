import { expect, it } from 'vitest';
import { ruleNotice, toApprovalCard } from '@/services';
import { initI18n } from '@/shared/i18n';
import { translateMessage } from '@/shared/i18n/translate-message';

type Approval = Parameters<typeof toApprovalCard>[0];
type RuleFields = NonNullable<Approval['proposedRule']>;

initI18n({}, 'en');
const agentId = 'agt_01JM0CK0000000000000000001' as const;

const ruleOf = (proposedRule: RuleFields | null, extra: object = {}) =>
  toApprovalCard(
    {
      ...{ id: 'apr_01JM0CK0000000000000000001', kind: 'tool', toolName: 'shell', target: null },
      ...{ reasonCodes: [], options: ['allow-once', 'always-allow', 'deny'], state: 'pending' },
      ...{ details: { rows: [] }, alwaysOffered: true, proposedRule },
      ...extra,
    } as unknown as Approval,
    translateMessage,
  ).rule;

it.each<[string, Partial<RuleFields> & Pick<RuleFields, 'matcher'>, string]>([
  [
    'a command',
    { matcher: { kind: 'command', program: 'npm', args: ['test'], rest: 'any' } },
    'this agent: Run npm test, with any further arguments',
  ],
  [
    'one exact command',
    { matcher: { kind: 'command', program: 'env', args: ['-i', 'ls'], rest: 'none' } },
    'this agent: Run env -i ls',
  ],
  [
    'files',
    { matcher: { kind: 'path', glob: 'docs/**', access: 'write' } },
    'this agent: Write docs/**',
  ],
  [
    'a folder',
    { matcher: { kind: 'literal_path', path: '/a*b', scope: 'directory', access: 'delete' } },
    'this agent: Delete in the directory /a*b',
  ],
  ['a host', { matcher: { kind: 'host', host: 'x.example' } }, 'this agent: Connect to x.example'],
  [
    'a tool, for every agent',
    { matcher: { kind: 'tool' }, toolName: 'publish', agentId: null },
    'every agent: Use publish',
  ],
])('L09 §5.7.1: the card says the rule for %s', (_, rule, text) => {
  expect(ruleOf({ agentId, effect: 'allow', ...rule })).toBe(
    `“Always allow” saves a rule for ${text}`,
  );
});

it('L09 §9: nothing is said where "Always allow" is not offered or makes no rule here', () => {
  const rule: RuleFields = { agentId, effect: 'allow', matcher: { kind: 'host', host: 'x.y' } };
  expect(ruleOf(rule, { alwaysOffered: false })).toBeUndefined();
  expect(ruleOf(rule, { hostId: 'hst_01JM0CK0000000000000000001' })).toBeUndefined();
  expect(ruleOf(null)).toBeUndefined();
});

const noticeOf = (extra: object) => {
  const notice = ruleNotice({
    ...{ answer: 'always-allow', answeredBy: 'local-desktop', ruleCreated: true },
    ...extra,
  } as Parameters<typeof ruleNotice>[0]);
  return notice && translateMessage(notice);
};

it('L09 §5.8.2: an "Always allow" without a rule says that it counted once', () => {
  expect(noticeOf({ ruleCreated: false })).toMatch(/^Allowed this once\. Koda could not save/);
  expect(noticeOf({})).toBeUndefined();
  expect(noticeOf({ answer: 'allow-once', ruleCreated: false })).toBeUndefined();
  expect(noticeOf({ hostId: 'hst_1', ruleCreated: false })).toBeUndefined();
});

it('L09 §5.8.3: the rule of a paired device waits for the computer', () => {
  expect(noticeOf({ answeredBy: 'device:dev_1' })).toMatch(/after you confirm it/);
});

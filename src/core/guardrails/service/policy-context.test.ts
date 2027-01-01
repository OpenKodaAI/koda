import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import type { CompiledRule } from '../decide/types';
import { callFacts, FakeEnvironment, policyContext, runFacts } from '../testing';
import { scopeOf, modeOf, type ContextDeps } from './policy-context';

/**
 * The §5.10 acknowledgement cap (adv-m3 guardrails #5): a target without an active sandbox is
 * capped at `auto-edit` until it is acknowledged, keyed on `ack_at` and not on the switch, and
 * whether or not a sandbox is required there (the local Windows target).
 */

function depsWith(sandbox: FakeEnvironment['sandboxFacts']): ContextDeps {
  const env = new FakeEnvironment();
  env.sandboxFacts = sandbox;
  return {
    env,
    machine: {
      home: '/home/u',
      caseInsensitive: false,
      denylist: () => [],
      vaultUnlocked: () => true,
    },
  } as unknown as ContextDeps;
}

const full = runFacts({ conversationMode: 'full-access', agentMode: 'full-access' });

describe('unsandboxed target cap (L09 §5.1, §5.10; adv-m3 guardrails #5)', () => {
  it('win32 local target: unsandboxed by default, capped at auto-edit until acknowledged', () => {
    const win = { required: false, active: false, allowUnsandboxed: true };
    expect(modeOf(full, depsWith({ ...win, acknowledged: false })).mode).toBe('auto-edit');
    expect(modeOf(full, depsWith({ ...win, acknowledged: true })).mode).toBe('full-access');
  });

  it('the switch alone does not lift the cap; an active sandbox needs no acknowledgement', () => {
    const linux = { required: true, active: false, allowUnsandboxed: true, acknowledged: false };
    expect(modeOf(full, depsWith(linux)).mode).toBe('auto-edit');
    const active = { required: true, active: true, allowUnsandboxed: false, acknowledged: false };
    expect(modeOf(full, depsWith(active)).mode).toBe('full-access');
  });

  it('step 22: an applies_unattended rule is not applied on an unacknowledged unsandboxed target', () => {
    const rule: CompiledRule = {
      id: 'rul_npm',
      effect: 'allow',
      matcher: { kind: 'command', program: 'npm', args: ['test'], rest: 'any' },
      toolName: null,
      appliesUnattended: true,
    };
    const call = callFacts({
      toolName: 'shell',
      classes: ['execute'],
      command: { line: 'npm test', target: 'win32' },
    });
    const opts = { agentId: null, dynamicClasses: true };
    const ctx = (acknowledged: boolean) =>
      policyContext({
        mode: 'auto-edit',
        unattended: true,
        rules: [rule],
        sandbox: { required: false, active: false, allowUnsandboxed: true, acknowledged },
      });
    expect(evaluate(call, ctx(false), opts).reasons).toContain('unattended_sensitive');
    expect(evaluate(call, ctx(true), opts).reasons).not.toContain('unattended_sensitive');
  });
});

it('L09 §5.9: refuse a redirected checkout before exposing cwd or a write root', () => {
  const machine = {
    ...depsWith(new FakeEnvironment().sandboxFacts).machine,
    flavour: 'posix' as const,
    realpath: (p: string) => (p === '/project' ? '/elsewhere' : p),
  };
  expect(() =>
    scopeOf(runFacts({ worktree: '/project', repoRoot: '/main', outputDir: '/out' }), machine),
  ).toThrow(expect.objectContaining({ code: 'code.path_denied' }));
});

it('L09 AC 25 limits both roots to the actual conversation and rejects a redirected subfolder', () => {
  const machine = {
    ...depsWith({ required: false, active: true, allowUnsandboxed: false, acknowledged: true })
      .machine,
    flavour: 'posix' as const,
    realpath: (p: string) => p,
  };
  const conversationId = 'cnv_01JF0000000000000000000000';
  const facts = runFacts({
    conversationId,
    instructionSource: 'external',
    outputDir: '/base',
    worktree: '/project',
    repoRoot: '/repo',
    tempDir: '/tmp',
    extraDirs: [{ path: '/owner', access: 'read' }],
  });
  const root = '/base/external/' + conversationId;
  expect(scopeOf(facts, machine)).toMatchObject({ cwd: root, read: [root], write: [root] });
  expect(() => scopeOf({ ...facts, conversationId: '../owner' }, machine)).toThrow();
  expect(() =>
    scopeOf(facts, { ...machine, realpath: (p) => (p === root ? '/base/owner' : p) }),
  ).toThrow();
});

import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import { createRedactor } from '../../secrets';
import { approvalDetails } from './views';
import { OUT, policyContext } from '../testing';
import { deriveCallFacts } from './call-facts';

/**
 * A call decided without T's prepared facts (the native approval retry, L09 §5.8.2 item 6) gets
 * the strict reading of its args, never a wider decision (adv-m3 guardrails #3, #4).
 *
 * The fixture roots (`OUT` under the fake `/home/u`) are POSIX paths that exist nowhere, so the
 * args are realpathed on a fake file system where every path is its own realpath, as the roots
 * are: the host's realpath would resolve `/home` through `/System/Volumes/Data/home` on macOS and
 * onto the current drive on Windows. `scope.platforms.test.ts` covers those ancestors.
 */

const derive = (
  toolName: string,
  classes: ('read' | 'write' | 'delete' | 'execute')[],
  args: Record<string, unknown>,
  tool: { fileTool?: boolean; persistence?: 'routine' | null } | null = null,
) =>
  deriveCallFacts({
    toolName,
    classes,
    args,
    facts: undefined,
    tool,
    cwd: OUT,
    shellTarget: 'posix',
    realpath: (path) => path,
  });

describe('call facts derived from args (adv-m3 guardrails #4)', () => {
  it('R4971: a person who is asked about a command sees which variables it sets', () => {
    const env = { STAGE: 's3cret-of-a-value', BASH_ENV: '/x' };
    const call = derive('shell', ['execute'], { command: 'make test', env });
    const e = evaluate(call, policyContext({}), { agentId: null, dynamicClasses: false });
    const { rows } = approvalDetails(
      ...([call, e, { external: false, confined: true }, createRedactor()] as const),
    );
    expect(rows.at(-1)?.value).toBe('STAGE=… BASH_ENV=… make test');
  });

  it('L20 AC 21: an owner sees the complete Bitbucket method and head without an allow rule', () => {
    const nonAtomicHead = 'squash · ' + 'b'.repeat(64) + ' · org/project #3';
    const git = {
      target: 'bitbucket.org/org/project #3',
      force: false,
      skipHooks: false,
      nonAtomicHead,
    };
    const call = deriveCallFacts({
      toolName: 'pr_merge',
      classes: ['network', 'publish'],
      args: { number: 3 },
      facts: { git },
      cwd: OUT,
      shellTarget: 'posix',
    });
    const ctx = policyContext({
      mode: 'full-access',
      grant: { access: 'write', askFirst: true, replyInPlace: false },
    });
    const e = evaluate(call, ctx, { agentId: null, dynamicClasses: false });
    expect(e.decision).toBe('ask');
    expect(e.alwaysOffered).toBe(false);
    expect(
      approvalDetails(call, e, { external: false, confined: true }, createRedactor()).rows,
    ).toContainEqual({
      labelKey: 'guardrails.detail.nonAtomicHead',
      value: nonAtomicHead,
    });
  });

  it('a write that names a path is a file-tool write: .git is denied, AGENTS.md asks', () => {
    const git = derive('write_file', ['write'], { path: '.git/config' });
    expect(git.fileTool).toBe(true);
    const opts = { agentId: null, dynamicClasses: false };
    expect(evaluate(git, policyContext({ mode: 'full-access' }), opts).reasons).toEqual([
      'git_internal',
    ]);
    const agents = derive('write_file', ['write'], { path: 'AGENTS.md' });
    expect(evaluate(agents, policyContext({ mode: 'auto-edit' }), opts).reasons).toContain(
      'persistent_instructions',
    );
  });

  it('the registry facts win: persistence, and file tool on or off', () => {
    expect(derive('t', ['write'], {}, { persistence: 'routine' }).persistence).toBe('routine');
    expect(derive('remote', ['write'], { path: 'x' }, { fileTool: false }).fileTool).toBe(false);
  });

  it('a recursive delete is counted, and a shell call carries its env names and cwd', () => {
    expect(
      derive('delete_path', ['write', 'delete'], { path: 'd', recursive: true }).recursiveDelete,
    ).toBe(true);
    const shell = derive('shell', ['execute'], {
      command: 'ls',
      cwd: 'sub',
      env: { PATH: '[redacted]' },
    });
    expect(shell.command).toMatchObject({ line: 'ls', env: ['PATH'], cwd: `${OUT}/sub` });
  });
});

describe('facts from redacted or truncated args never allow (adv-m3 round 2 N1)', () => {
  const opts = { agentId: null, dynamicClasses: true };
  const full = policyContext({ mode: 'full-access' });

  it('a stored line with a redaction mark is opaque: it asks, even in full-access', () => {
    const shell = derive('shell', ['execute'], { command: "echo '[redacted:pem]'" });
    expect(shell.command?.inexact).toBe(true);
    const out = evaluate(shell, full, opts);
    expect(out.decision).toBe('ask');
    expect(out.reasons).toContain('dangerous_command');
  });

  it('truncated args (over 64 KB) ask instead of allowing', () => {
    const write = derive('write_file', ['write'], { truncated: true });
    expect(write.inexact).toBe(true);
    expect(evaluate(write, full, { ...opts, dynamicClasses: false }).decision).toBe('ask');
  });

  it("the exact line T's facts carry wins over the redacted copy in the args", () => {
    const shell = deriveCallFacts({
      toolName: 'shell',
      classes: ['execute'],
      args: { command: "echo '[redacted:pem]'" },
      facts: { shell: { line: "echo '-----BEGIN PRIVATE KEY-----'; sh; echo x", env: [] } },
      cwd: OUT,
      shellTarget: 'posix',
      realpath: (path) => path,
    });
    expect(shell.command?.line).toContain('; sh;');
    expect(shell.command?.inexact).toBeUndefined();
    expect(shell.inexact).toBe(false);
    expect(evaluate(shell, full, opts).reasons).toContain('dangerous_command');
  });
});
describe('L09 AC 27 / L08 AC 23: native Git decisions', () => {
  const opts = { agentId: null, dynamicClasses: true };
  const full = policyContext({ mode: 'full-access' });
  it('requires one-use decisions for an explicit hook skip and force, including a retry', () => {
    for (const call of [
      derive('git_commit', ['write'], { run_hooks: false, message: 'changes' }),
      derive('git_push', ['write', 'delete'], { force: true, branch: 'branch' }),
    ]) {
      expect(evaluate(call, full, opts)).toMatchObject({
        decision: 'ask',
        alwaysOffered: false,
        reasons: expect.arrayContaining(['dangerous_command']),
      });
    }
    expect(
      evaluate(derive('git_commit', ['write'], { message: 'changes' }), full, opts).reasons,
    ).not.toContain('dangerous_command');
    expect(derive('git_branch', ['write'], { from: 'HEAD' }).paths).toEqual([]);
  });
  it('checks the validated target and never accepts a host rule as permission to push', () => {
    const input = deriveCallFacts({
      toolName: 'git_push',
      args: {},
      classes: ['write', 'network'],
      facts: {
        git: { target: 'origin HEAD:refs/heads/topic', skipHooks: false, force: false },
        urls: ['https://example.org:8443/'],
      },
      cwd: OUT,
      shellTarget: 'posix',
    });
    const policy = policyContext({ mode: 'ask' });
    policy.rules = [
      {
        id: 'host',
        effect: 'allow',
        matcher: { kind: 'host', host: 'example.org' },
        toolName: null,
        appliesUnattended: true,
      },
    ];
    expect(evaluate(input, policy, opts)).toMatchObject({ decision: 'ask', alwaysOffered: false });
    expect(
      evaluate(input, policyContext({ mode: 'full-access', taint: 'tainted' }), opts).reasons,
    ).toContain('tainted_sensitive');
  });
});

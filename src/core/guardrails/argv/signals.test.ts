import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import { callFacts, policyContext, WORKTREE } from '../testing';
import type { ShellTarget } from './types';

const reasons = (line: string, target: ShellTarget = 'posix') => {
  const command = { line, target, cwd: WORKTREE };
  const call = callFacts({ toolName: 'shell', classes: ['execute'], command });
  const out = evaluate(call, policyContext({ mode: 'full-access' }), {
    agentId: null,
    dynamicClasses: false,
  });
  return `${out.decision}:${out.reasons.join(',')}`;
};

describe('signals to every process (L09 §5.7.4 system state)', () => {
  it('L09 §5.7.4: each spelling of kill -9 -1 asks', () => {
    for (const line of [
      'kill -9 -1',
      'kill -KILL -1',
      'kill -SIGKILL -1',
      'kill -s KILL -1',
      'kill -s 9 -- -1',
      'kill -sKILL -1',
      'kill -n 9 -1',
      'kill -9 -- -1',
      'kill -- -1',
      'kill -TERM -1',
      'kill -9 4242 -1',
      'kill --signal KILL -1',
      'kill --signal=KILL -1',
      'kill --timeout 100 TERM -s KILL -1',
      '/bin/kill -9 -1',
      'sudo kill -s KILL -1',
      'strace kill -s KILL -1',
      'pkill -9 -u ada',
      'pkill -KILL -u ada',
      'pkill --signal KILL --euid ada',
      'pkill -9 .',
      "pkill -f '.*'",
      "pkill ''",
      'pkill -v sshd',
      'pkill -t pts/1',
      'killall -9 -u ada',
      'killall -r .',
      'killall5 -9',
    ])
      expect(reasons(line), line).toBe('ask:dangerous_command');
  });

  it('L09 §5.7.4: on Windows a wildcard for every process asks', () => {
    for (const line of [
      'Stop-Process -Name *',
      'Stop-Process -Id *',
      "kill -Name '*' -Force",
      'spps -n ?*',
      'taskkill /F /IM *',
      'taskkill /F /FI "USERNAME eq ada"',
      'Get-Process | Stop-Process',
    ])
      expect(reasons(line, 'win32'), line).toBe('ask:dangerous_command');
  });

  it('L09 §5.7.4: a number with spaces around it is the same number', () => {
    for (const line of ['kill -9 " -1"', 'kill -9 "-1 "', "kill -KILL -- ' -1'"])
      expect(reasons(line), line).toContain('dangerous_command');
    expect(reasons('kill -0 " -1"')).toBe('allow:mode_full-access');
  });

  it('L09 §5.7.4: a signal to one process, a group or a name stays allowed', () => {
    for (const line of [
      'kill 4242',
      'kill -9 4242',
      'kill -1 4242',
      'kill -s HUP 4242',
      'kill -9 -- -4242',
      'kill -0 -1',
      'kill -l',
      'pkill node',
      'pkill -f vite',
      'pkill -9 -u ada node',
      'pkill -P 4242',
      'pkill -TERM -P 4242',
      'killall node',
      'killall -9 node',
      'killall -s KILL node',
    ])
      expect(reasons(line), line).toBe('allow:mode_full-access');
    for (const line of [
      'Stop-Process -Id 4242',
      'Stop-Process -Name node* -Force',
      'taskkill /F /IM node.exe',
      'taskkill /PID 4242',
    ])
      expect(reasons(line, 'win32'), line).toBe('allow:mode_full-access');
  });
});

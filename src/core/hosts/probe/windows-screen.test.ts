import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { hasPowerShell } from '../../../../test/fake-windows';
import { powershell } from '../../../../test/fake-windows/runner';
import { NATIVE_CALL, OWNER } from '../windows/shell';
import { readLines } from './facts';
import { WINDOWS_PROBE } from './windows-script';

/** Who is logged in at the screen of a Windows host, with a Windows that is told what to say. */

const ME = 'S-1-5-21-1-1-1-1000';
const OTHER = 'S-1-5-21-1-1-1-1001';
type Shell = readonly [session: number, owner: string | null];

function probe(shells: readonly Shell[]): string | undefined {
  const list = shells.map(
    ([session, owner]) =>
      `[pscustomobject]@{SessionId=${session.toString()};Owner='${owner ?? ''}'}`,
  );
  const asked = `function Get-Process { param($Name)
  if($Name -eq 'explorer'){ ${list.join(';')} } }
`;
  const script = (asked + WINDOWS_PROBE)
    .replace(OWNER, () => 'function Owner-Of($program){ $program.Owner }\n')
    .replace('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value', `'${ME}'`);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = spawnSync('pwsh', ['-NoProfile', '-EncodedCommand', encoded], {
    // The search for programs of this computer is no part of this test.
    env: { ...process.env, ComSpec: '/bin/false' },
    encoding: 'utf8',
  });
  const lines = readLines(stdout);
  expect(lines.one('done')).toBe('1');
  return lines.one('display');
}

describe.runIf(hasPowerShell)('the screen of a Windows host', { timeout: 60_000 }, () => {
  it('L23 §5.11: is there while this user has a desktop outside session 0', () => {
    expect(probe([[2, ME]])).toBe('win-interactive');
    expect(
      probe([
        [1, OTHER],
        [3, ME],
      ]),
    ).toBe('win-interactive');
  });

  it('L23 §5.11: is not there for the desktop of somebody else, for session 0 and for nobody', () => {
    expect(probe([[1, OTHER]])).toBeUndefined();
    // Without the rights to ask, Windows names no owner.
    expect(probe([[1, null]])).toBeUndefined();
    expect(probe([[0, ME]])).toBeUndefined();
    expect(probe([])).toBeUndefined();
  });
});

/** This one asks Windows itself, about the programs of whoever runs the tests. */
it.runIf(process.platform === 'win32')(
  'R5662: Windows says whose a program is, as WMI says it to an administrator',
  { timeout: 120_000 },
  () => {
    const said = powershell(`$ErrorActionPreference='SilentlyContinue'
${NATIVE_CALL}${OWNER}$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
"own $((Owner-Of (Get-Process -Id $PID)) -eq $me)"
"idle $((Owner-Of (Get-Process -Id 0)) -eq $null)"
foreach($shell in Get-Process explorer){
  $of=Get-CimInstance Win32_Process -Filter "ProcessId=$($shell.Id)"
  $sid=(Invoke-CimMethod -InputObject $of -MethodName GetOwnerSid).Sid
  "shell $((Owner-Of $shell) -eq $sid)"
}
exit 0`);
    const lines = said.trim().split(/\r?\n/);
    expect(lines.slice(0, 2)).toEqual(['own True', 'idle True']);
    for (const line of lines.slice(2)) expect(line).toBe('shell True');
  },
);

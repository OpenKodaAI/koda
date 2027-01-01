import { expect, it } from 'vitest';
import { systemPowerShell } from './powershell';

it('R4839: runs the PowerShell of the system with the modules of the system alone', () => {
  const { command, args, env } = systemPowerShell('C:\\Windows', ['CimCmdlets'], 'Get-It');
  expect(command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(args.slice(0, -1)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  expect(args.at(-1)?.split('\n').slice(-2)).toEqual([
    'Import-Module Microsoft.PowerShell.Utility,CimCmdlets',
    'Get-It',
  ]);
  expect(env).toEqual({
    SystemRoot: 'C:\\Windows',
    PATH: 'C:\\Windows\\System32',
    PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
  });
});

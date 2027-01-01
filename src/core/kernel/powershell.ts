import { win32 } from 'node:path';

/**
 * A script for the Windows PowerShell of the system, as a helper of the Core runs it. Its modules
 * come from the folder of the system alone and are loaded at once. Otherwise the first command
 * searches every module that the machine has, which can take longer than the helper may (R4839).
 */
export function systemPowerShell(
  systemRoot: string,
  modules: readonly string[],
  script: string,
): { command: string; args: string[]; env: Record<string, string> } {
  const system = win32.join(systemRoot, 'System32');
  const home = win32.join(system, 'WindowsPowerShell', 'v1.0');
  const names = ['Microsoft.PowerShell.Utility', ...modules].join(',');
  return {
    command: win32.join(home, 'powershell.exe'),
    args: [
      ...['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'],
      `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Import-Module ${names}
${script}`,
    ],
    env: { SystemRoot: systemRoot, PATH: system, PSModulePath: win32.join(home, 'Modules') },
  };
}

import { expect, it } from 'vitest';
import { WINDOWS_COMMAND, windowsLine } from './windows';

const encoded = (text: string, encoding: 'utf16le' | 'utf8') =>
  Buffer.from(text, 'base64').toString(encoding);
const scriptOf = (line: string) => encoded(line.split(':')[1] ?? '', 'utf8');

it('L24b §5.30: closes the module folders before the first command, and fits in a line of cmd.exe', () => {
  const [first, second] = encoded(WINDOWS_COMMAND.split(' ').at(-1) ?? '', 'utf16le').split('\n');
  expect(first).toBe("$ProgressPreference='SilentlyContinue'");
  expect(second).toBe('$env:PSModulePath="$PSHOME\\Modules"');
  expect(WINDOWS_COMMAND.length).toBeLessThan(8_191);
});

it('L24b §5.30: imports what a script uses, and nothing for one that needs no module', () => {
  expect(scriptOf(windowsLine('Invoke-CimMethod; Test-Path C:\\'))).toBe(
    'Import-Module Microsoft.PowerShell.Management,CimCmdlets -ErrorAction SilentlyContinue\n' +
      'Invoke-CimMethod; Test-Path C:\\',
  );
  expect(scriptOf(windowsLine('exit 0'))).toBe('exit 0');
});

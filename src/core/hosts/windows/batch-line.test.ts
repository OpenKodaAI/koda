import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { hasPowerShell } from '../../../../test/fake-windows';
import { BATCH_LINES } from '../../../../test/fake-windows/batch-lines';
import { PREPARE } from './tier2/common';

/** The line of `cmd.exe` that starts a batch file, as the script of tier 2 writes it (L24b §5.30). */
describe.skipIf(!hasPowerShell || process.platform === 'win32')('the line of a batch file', () => {
  function lineOf(args: readonly string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'koda-batch-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const batch = join(dir, 'show it.cmd');
    writeFileSync(batch, '');
    const script = `$ErrorActionPreference='Stop'
function Native($path){ $path.Replace('Z:','').Replace('\\','/') }
${PREPARE}
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
try{ [Console]::Out.Write((Prepare $r).Arguments) }catch{ [Console]::Out.Write("refused $_") }
`;
    writeFileSync(join(dir, 'line.ps1'), script);
    const request = { argv: [`Z:${batch}`, ...args], cwd: dir, env: [], keep: [] };
    const { stdout, stderr } = spawnSync('pwsh', ['-NoProfile', '-File', join(dir, 'line.ps1')], {
      input: JSON.stringify(request),
      encoding: 'utf8',
    });
    return (stdout || stderr).replace(batch, '<file>');
  }

  it('R5351: has each argument in quotes, and no delayed expansion', { timeout: 60_000 }, () => {
    const args = BATCH_LINES.map(([arg]) => arg);
    const texts = BATCH_LINES.map(([, text]) => text);
    expect(lineOf(args)).toBe(`/e:on /v:off /d /s /c ""<file>" ${texts.join(' ')}"`);
  });

  it('R5351: is not written for a line break', { timeout: 60_000 }, () => {
    for (const text of ['a\r\necho b', 'a\nb', 'a\rb'])
      expect(lineOf([text])).toBe('refused koda-system');
  });
});

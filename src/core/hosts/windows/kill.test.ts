import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMON, END_TREE, psq } from './shell';
import { hasPowerShell } from './testing';
import { REQUEST } from './tier2/common';
import { KILL } from './tier2/job';

const statOf = (pid: number) => {
  try {
    const line = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2).split(' ');
  } catch {
    return [];
  }
};
const alive = (pid: number) => ![undefined, 'Z'].includes(statOf(pid)[0]);
const startOf = (pid: number) => `${statOf(pid)[19] ?? ''}0000`;

/**
 * How the script of tier 2 ends a command (L24b §5.30). Linux says when a process started and whose
 * child it is, as in `testing.ts`. `$looks` counts the questions about the process of the request.
 */
describe.skipIf(!hasPowerShell)('the end of a process tree on a Windows host', () => {
  let dir: string;
  let child: ReturnType<typeof spawn>;
  let pid: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'koda-kill-'));
    child = spawn('sleep', ['300'], { stdio: 'ignore' });
    pid = child.pid ?? 0;
  });
  afterEach(() => {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const system = (answers: readonly string[]) => `
function Real([int]$id){ try{ $line=[IO.File]::ReadAllText("/proc/$id/stat"); $said=$line.Substring($line.LastIndexOf(')')+2).Split(' '); if($said[0] -ne 'Z'){ $said[19]+'0000' }else{ '' } }catch{ '' } }
$script:looks=0
$answers=@(${answers.map(psq).join(',')})
function Started([int]$id){
  if($id -eq ${pid}){ $script:looks++; if($script:looks -le $answers.Count){ return $answers[$script:looks-1] } }
  Real $id
}
function Parents { @{} }
`;
  function script(text: string): string {
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', text];
    return spawnSync('pwsh', args, { encoding: 'utf8', timeout: 60_000 }).stdout;
  }
  function stop(created: string, answers: readonly string[], grace: number) {
    const request = JSON.stringify({ pid, created: Number(created), grace, dir, id: 'prc_1' });
    const input = `$kodaIn=New-Object IO.MemoryStream (,[Text.Encoding]::UTF8.GetBytes(${psq(request)}+"\`n"))\n`;
    return JSON.parse(script(COMMON + REQUEST + system(answers) + input + KILL)) as unknown;
  }

  it('R5441: ends nobody who got the number of a command that ended in the time to end', async () => {
    const recorded = String(BigInt(startOf(pid)) - 5_000_000n);
    // The command is there, then it has ended, and then another process has its number.
    expect(stop(recorded, [recorded, ''], 1500)).toEqual({ killed: false });
    expect(alive(pid)).toBe(true);
    expect(existsSync(join(dir, 'prc_1.killed'))).toBe(false);
    // It ends after the last look before the end of the tree.
    stop(recorded, [recorded, recorded], 0);
    expect(alive(pid)).toBe(true);
    stop(recorded, [recorded, recorded, recorded, recorded], 0);
    expect(alive(pid)).toBe(true);
  }, 90_000);

  it('R5441: ends the command that was recorded, and says so', async () => {
    expect(stop(startOf(pid), [], 0)).toEqual({ killed: true });
    await expect.poll(() => alive(pid)).toBe(false);
    expect(existsSync(join(dir, 'prc_1.killed'))).toBe(true);
  }, 60_000);

  it('R5441: ends no tree without the time at which its first process began', () => {
    const other = `$ErrorActionPreference='Stop'\n${END_TREE}${system([])}End-Tree ${pid} '1'\nEnd-Tree ${pid} ''`;
    script(other);
    expect(alive(pid)).toBe(true);
  }, 60_000);
});

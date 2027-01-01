/** What the smoke run of a packaged app checks with the code of the Core itself (L29 §5.7). */
import { join } from 'node:path';
import { createProbeRunner, type ProbeRunner } from '../processes';
import { createSrtBackend, ownBwrap, probeSandbox, shellQuote } from '../sandbox';
import type { ProbeOutcome } from '../sandbox';
import { createIdGenerator, realClock } from '../kernel';
import { resolveBundledRipgrep } from './compose/ripgrep';

export { enableVectors } from '../db';

/** What the package brings. The other reasons are about the system, and a person can change those. */
const FAULTS: ReadonlySet<string> = new Set(['helper_failed', 'rg_missing', 'seatbelt_failed']);

/** Throws when the package is at fault. A system that allows no sandbox is an answer, not a fault. */
export function sandboxVerdict({ status, reason, detail, bwrap }: ProbeOutcome): string {
  if (reason && FAULTS.has(reason)) throw new Error(detail ? `${reason}: ${detail}` : reason);
  if (bwrap) return `${status} with a bubblewrap of Koda`;
  return reason ? `${status}: ${reason}` : status;
}

/** Nothing answers there, and the command that runs needs no network. */
const NO_PROXY_PORT = 9;

/** Asks as the Core does, and then runs one command as every command of an agent runs. */
export async function probeBundledSandbox(
  folder: string,
  probe: ProbeRunner = createProbeRunner(process.env),
): Promise<string> {
  const backend = createSrtBackend();
  const ripgrep = await resolveBundledRipgrep();
  const ids = createIdGenerator(realClock);
  const outcome = await probeSandbox({
    platform: process.platform,
    probe,
    osRelease: () => null,
    ripgrep,
    seccompHelper: (await backend.seccompHelper?.()) ?? null,
    ownBwrap: () => ownBwrap({ path: process.env.PATH, folder, id: () => ids.ulid() }),
  });
  const verdict = sandboxVerdict(outcome);
  if (outcome.status !== 'active') return verdict;
  try {
    await backend.initialize(NO_PROXY_PORT, ripgrep, outcome.bwrap ?? null);
    const line = await backend.wrap({
      commandLine: `echo confined; : > ${shellQuote(join(folder, 'written'))} || echo closed`,
      cwd: folder,
      config: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
    });
    const { stdout, stderr } = await probe.run('/bin/sh', ['-c', line], 20_000);
    if (stdout !== 'confined\nclosed\n')
      throw new Error(`a confined command said ${JSON.stringify(stdout + stderr).slice(0, 300)}`);
    return `${verdict}, one command ran`;
  } finally {
    backend.release();
    await backend.reset();
  }
}

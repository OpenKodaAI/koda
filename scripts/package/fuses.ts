/** Turns the fuses of L29 §5.3 in the program of Electron. They need no source of Koda. */
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';
import { FUSES, FUSE_NAMES, fuseProblems, readFuses } from '../../src/main/smoke/fuses.ts';
import type { Platform } from './binaries.ts';

/** Before signing. On ARM a Mac refuses a changed program, so its own signature is made again. */
export async function flip(program: string, platform: Platform): Promise<void> {
  await flipFuses(program, {
    version: FuseVersion.V1,
    // A fuse that a new Electron adds stops the build until somebody decides about it.
    strictlyRequireAllFuses: true,
    resetAdHocDarwinSignature: platform === 'darwin',
    ...Object.fromEntries(FUSE_NAMES.map((name) => [FuseV1Options[name], FUSES[name]])),
  } as Parameters<typeof flipFuses>[1]);
  const problems = fuseProblems(await readFuses(program));
  if (problems.length > 0) throw new Error(`The fuses did not turn: ${problems.join(', ')}`);
}

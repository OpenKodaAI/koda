import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

/**
 * The fuses of L29 §5.3 and how to read them. The build turns them with the same table
 * (`scripts/package/fuses.ts`), and the smoke run reads the program that it runs in.
 */
export type FuseName = keyof typeof FuseV1Options;
export const FUSES = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  LoadBrowserProcessSpecificV8Snapshot: false,
  GrantFileProtocolExtraPrivileges: false,
  // The default of Electron. It says how V8 catches a WebAssembly read that is out of bounds.
  WasmTrapHandlers: true,
} as const satisfies Record<FuseName, boolean>;
export const FUSE_NAMES = Object.keys(FUSES) as FuseName[];

export type FuseReading = Record<FuseName, 'on' | 'off' | 'unknown'>;

export async function readFuses(program: string): Promise<FuseReading> {
  const wire = await getCurrentFuseWire(program);
  const read = (name: FuseName) => {
    const state = wire[FuseV1Options[name]];
    return state === FuseState.ENABLE ? 'on' : state === FuseState.DISABLE ? 'off' : 'unknown';
  };
  return Object.fromEntries(FUSE_NAMES.map((name) => [name, read(name)])) as FuseReading;
}

export const fuseProblems = (reading: FuseReading): string[] =>
  FUSE_NAMES.filter((name) => reading[name] !== (FUSES[name] ? 'on' : 'off')).map(
    (name) => `${name} is ${reading[name]}`,
  );

/** Sandbox (L09 §5.10): OS confinement of `execute` commands and the per-target switch. */
export type * from './ports';
export { createSandbox, shellQuote, type LocalSandbox, type SandboxDeps } from './sandbox';
export { createSrtBackend } from './srt-adapter';
export { ownBwrap } from './own-bwrap';
export { probeSandbox, type ProbeOutcome } from './status';
export { createUnsandboxedTargets } from './unsandboxed-targets';
export { buildFsConfig, cacheEnv, INSTRUCTION_PATHS, HOME_TOOLCHAIN } from './profile';
export { gitDirsOf } from './git-dirs';
export { hostFence } from './host-fence';
export { createCommandFiles, type CommandFileDeps, type CommandFiles } from './command-files';
export { observeWrites } from './scan';

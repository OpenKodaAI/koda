/** The bundles of L29 §5.6, and what is different about each of them. */
import type { Arch, Platform } from '../package/binaries.ts';

export const TARGETS = [
  'linux-x64',
  'linux-arm64',
  'linux-musl-x64',
  'linux-musl-arm64',
  'darwin-x64',
  'darwin-arm64',
  'win32-x64',
  'win32-arm64',
  'portable',
] as const;
export type Target = (typeof TARGETS)[number];

export interface System {
  platform: Platform;
  arch: Arch;
  musl: boolean;
}

/** Undefined for `portable`, which runs on any POSIX system and has no program of its own. */
export function systemOf(target: Target): System | undefined {
  const [, platform, musl, arch] = /^(linux|darwin|win32)(-musl)?-(x64|arm64)$/.exec(target) ?? [];
  if (!platform || !arch) return undefined;
  return { platform: platform as Platform, arch: arch as Arch, musl: musl !== undefined };
}

export const isWindows = (target: Target) => target.startsWith('win32-');
export const isTarget = (name: string | undefined): name is Target =>
  TARGETS.some((target) => target === name);

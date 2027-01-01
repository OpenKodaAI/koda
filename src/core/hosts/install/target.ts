import { HostTargetSchema, type HostTarget } from '@koda/contracts/host-builds';

/** Which builds run on a host, by what `uname` says there. */

const ARCH: Readonly<Record<string, string>> = {
  x86_64: 'x64',
  amd64: 'x64',
  aarch64: 'arm64',
  arm64: 'arm64',
};
/** What `uname` says in the shells that people install on Windows. */
const WINDOWS = /^(?:windows|cygwin|mingw|msys)/i;

/** `portable`: a bundle without a program of ours, for the host's own Node (L24b §5.29). */
export type BundleTarget = HostTarget | 'portable';

/** Null for a Windows without its own driver, and for a host that did not say what it is. */
export function hostTargetOf(os: string, arch: string, glibc: boolean): BundleTarget | null {
  if (os === '' || os === 'unknown' || WINDOWS.test(os)) return null;
  const name = os === 'Darwin' ? 'darwin' : os === 'Linux' ? (glibc ? 'linux' : 'linux-musl') : os;
  const target = HostTargetSchema.safeParse(`${name}-${ARCH[arch] ?? arch}`);
  return target.success ? target.data : 'portable';
}

/** The programs that Koda compiles for a host. There are none for one that takes `portable`. */
export const compiledFor = (target: BundleTarget | null): HostTarget | null =>
  target === 'portable' ? null : target;

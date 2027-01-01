import { isContractCompatible } from '@koda/contracts/version';

/**
 * Which side has to be updated when the two contracts do not fit (L24 §5.8, §6). A relay brings its
 * own shell. A Core that answers directly brought the shell of this page, so it comes from a cache.
 */
export function sideToUpdate(
  core: string,
  shell: string,
  overRelay: boolean,
): 'relay' | 'computer' | 'device' | undefined {
  if (isContractCompatible(core, shell)) return undefined;
  const parts = (version: string) => version.split('.').map(Number);
  const [coreMajor = 0, coreMinor = 0] = parts(core);
  const [shellMajor = 0, shellMinor = 0] = parts(shell);
  const coreIsNewer =
    coreMajor > shellMajor || (coreMajor === shellMajor && coreMinor > shellMinor);
  if (!coreIsNewer) return 'computer';
  return overRelay ? 'relay' : 'device';
}

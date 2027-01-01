import type { MachineFacts } from './policy-context';

/**
 * A host as the policy sees it (L09 §5.9). A decision is made at once and the host is far
 * away, so the host is asked before: what its folders resolve to is part of what is known here. A
 * path of a file tool is already resolved by the host when it gets to the policy, and the workspace
 * compares it once more. An operand of a command line is taken as written below known folders.
 */

export interface HostGround {
  /** The home folder of the user of that host, resolved. */
  home: string;
  os: 'linux' | 'darwin' | 'win32';
  /** Folders of the host that lead somewhere else, each with where it leads. */
  links: readonly (readonly [from: string, to: string])[];
  /** As written and as resolved. */
  denylist: readonly string[];
}

/** Where the folders of every macOS lead. */
const DARWIN_LINKS = ['/tmp', '/var', '/etc'].map((path) => [path, `/private${path}`] as const);

/** Windows takes both slashes and any letter case for one name. */
const windowsSpelling = (path: string) => path.replaceAll('\\', '/').toLowerCase();

export function hostMachine(ground: HostGround, vaultUnlocked: () => boolean): MachineFacts {
  const windows = ground.os === 'win32';
  const spelled = windows ? windowsSpelling : (path: string) => path;
  const links = [...ground.links, ...(ground.os === 'darwin' ? DARWIN_LINKS : [])].sort(
    ([a], [b]) => b.length - a.length,
  );
  return {
    home: ground.home,
    caseInsensitive: ground.os !== 'linux',
    denylist: () => ground.denylist,
    vaultUnlocked,
    flavour: windows ? 'win32' : 'posix',
    realpath(path) {
      const said = `${spelled(path)}/`;
      const link = links.find(([from]) => said.startsWith(`${spelled(from)}/`));
      return link ? link[1] + path.slice(link[0].length) : path;
    },
    // What cannot be counted at once asks, as what is too much does.
    countEntries: (_path, limit) => limit,
    sensitiveUnder: () => 'over_cap',
  };
}

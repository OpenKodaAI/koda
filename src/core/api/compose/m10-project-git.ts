import { createProjectGit, type ProjectGit } from '../../code';
import type { HostDriver } from '../../hosts';
import { KodaError } from '../../kernel';
import { hostCredentialBridge, inlineCredential, rulesOf, type Workspace } from '../../workspace';
import type { HostRoom } from './m10-host-around';
import { projectTransfers, type AccountDeps, type Projects } from './m6-workspace';
import type { Kernel } from './types';

/** A Windows host has no program that could ask here, so the answer goes with Git (L20 §5.6, R4774). */
async function inline(url: URL, answer: (request: string) => Promise<string>) {
  const path = decodeURIComponent(url.pathname.slice(1));
  const said = await answer(`protocol=https\nhost=${url.host}\npath=${path}\n\n`);
  const [, username, password] = /^username=(.+)\npassword=(.+)\n\n$/.exec(said) ?? [];
  if (!username || !password) throw new KodaError('git.auth_failed');
  return { inline: inlineCredential(url, { username, password }), dispose: () => undefined };
}

/**
 * Git of a project on a host (L20 §5.1, L24b §5.7). It has the options and the empty environment
 * that it has here. Only a command that starts a program of the repository is confined, as here:
 * L09 §5.10 confines what an agent or a repository brings, not the Git of Koda itself.
 */
export function hostGit(
  k: Kernel,
  deps: {
    hostId: string;
    workspace: Workspace;
    /** The same host, for commands that are confined to this room. */
    room(room: HostRoom): Workspace;
    denylist(): readonly string[];
    driver(signal?: AbortSignal): Promise<HostDriver>;
    /** The setting of the host now (L24b §5.2). */
    forwards(): boolean;
    accounts: AccountDeps;
    projects(): Projects;
  },
): ProjectGit {
  const { hostId, workspace } = deps;
  const checkouts = k.db.conn.prepare<[string, string], { id: string }>(
    `select w.id from worktrees w join repos r on r.id = w.repo_id
      where r.host_id = ? and w.path = ? and w.state = 'ready' limit 2`,
  );

  /** A hook works in its checkout. The host has no Git folder to keep open but the common one. */
  function roomOf(cwd: string): HostRoom {
    const found = checkouts.all(hostId, cwd);
    const id = found.length === 1 ? found[0]?.id : undefined;
    if (!id) throw new KodaError('code.path_denied');
    const { root, mainRoot, hostId: own } = deps.projects().sessionTarget(id);
    if (own !== hostId || root !== cwd) throw new KodaError('code.path_denied');
    return {
      read: [mainRoot],
      write: root === mainRoot ? [root] : [root, rulesOf(mainRoot).join(mainRoot, '.git')],
      denylist: deps.denylist(),
    };
  }

  return createProjectGit({
    hostId,
    env: {},
    forwardAgent: deps.forwards,
    workspace: {
      target: workspace.target,
      get platform() {
        return workspace.platform;
      },
      lstat: workspace.lstat,
      realpath: workspace.realpath,
      readNames: workspace.readNames,
      readFile: workspace.readFile,
      exec: (file, args, opts) =>
        (opts.sandboxed ? deps.room(roomOf(opts.cwd)) : workspace).exec(file, args, opts),
    },
    authorize: projectTransfers(k, deps.accounts, deps.projects, {
      async channel(signal, answer, url) {
        const driver = await deps.driver(signal);
        if (driver.os === 'windows') return inline(url, answer);
        const id = `crd_${k.ids.ulid()}`;
        return hostCredentialBridge(driver, k.clock, { id, signal, answer });
      },
    }),
  });
}

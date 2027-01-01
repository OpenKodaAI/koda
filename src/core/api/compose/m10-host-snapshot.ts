import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { TrustedCheckout } from '../../code';
import type { RunSnapshot } from '../../host-side/runs';
import type { IntegrationCataloguePort } from '../../integrations';
import { KodaError } from '../../kernel';
import type { McpLauncherDeps } from '../../mcp';
import type { ProviderNet } from '../../providers';
import type { Blobs } from '../../storage';
import { writeComputerRules } from './m10-computer-settings';
import { writeAccounts } from './m10-host-accounts';
import { outputFolder, writeAgent, writeConversation } from './m10-host-agent';
import { writeLibrary } from './m10-host-library';
import { loginsOf, writeConsents, type HostPrograms } from './m10-host-logins';
import { reachableModels, writeModels } from './m10-host-models';
import { writePolicy, writeSetting } from './m10-host-policy';
import { writeServers } from './m10-host-tools';
import { writeHomeTools } from './m10-host-tools-home';
import type { Kernel } from './types';

/** Where a run works: a checkout of a project that the person trusts (L24b §5.15, R4907). */
export interface HostCheckouts {
  register(checkout: TrustedCheckout): Promise<{ worktreeId: string; repoId: string }>;
}

/** Where the servers and the accounts of a run go. */
export interface HostTools {
  catalogue: IntegrationCataloguePort;
  inventory: Parameters<typeof writeAccounts>[0]['inventory'];
  locks: McpLauncherDeps['locks'];
}

/**
 * Turns a run bundle into the rows that the modules of a Core read (L24b §5.15). The engine, the
 * tools and the policy of a host are the ones of the desktop, so they find what they need where
 * they always look. The newest bundle of an agent says how it works from now on.
 */
export function hostSnapshot(
  k: Kernel,
  deps: {
    net: Pick<ProviderNet, 'probe'>;
    blobs: Pick<Blobs, 'addRef' | 'pathOf'>;
    checkouts: HostCheckouts;
    programs(): HostPrograms;
    /** After the commit: these servers were started from another review. */
    replaced(serverIds: readonly string[]): void;
    /** After the commit: what the modules keep in memory is old. */
    written(): void;
  } & HostTools,
): RunSnapshot {
  const home = k.ports.osUser.homeDir ?? homedir();
  const at = { clock: k.clock, home, blobs: deps.blobs };
  return {
    reach: reachableModels(deps.net, deps.programs),
    async prepare(bundle, chain) {
      const [primary] = chain;
      if (!primary) throw new KodaError('host.provider_unreachable');
      const logins = loginsOf(bundle, chain);
      for (const { credentialId: id, kind, configDir } of logins)
        if (configDir !== null) deps.programs().folderOf(id, kind, configDir);
      await mkdir(outputFolder(home, bundle.agent), { recursive: true });
      const texts = new Map<string, string>();
      for (const { instructions: id } of bundle.skills)
        texts.set(id, await readFile(deps.blobs.pathOf(id), 'utf8'));
      const checkout = bundle.checkout && (await deps.checkouts.register(bundle.checkout));
      return (tx) => {
        writeModels(k, tx, bundle, chain);
        writeConsents(tx, k.clock.now(), logins);
        writeAgent(at, tx, bundle, primary);
        writeConversation(at, tx, bundle, primary, checkout?.worktreeId ?? null);
        const old = writeServers(k, deps.locks, tx, bundle.tools);
        writeAccounts({ ...deps, clock: k.clock }, tx, bundle);
        writeHomeTools(tx, bundle, k.clock.now());
        // The classes that a person added are written on the rows of the tools.
        const { platform } = k.ports.runtime;
        writePolicy({ clock: k.clock, platform }, tx, bundle, checkout?.repoId ?? null);
        writeComputerRules(tx, k.clock.now(), bundle.computer);
        if (bundle.checkout)
          writeSetting(tx, k.clock.now(), 'git.coAuthor', bundle.checkout.coAuthor);
        writeLibrary(at, tx, bundle, (id) => texts.get(id) ?? '');
        tx.afterCommit(() => {
          deps.written();
          deps.replaced(old);
        });
      };
    },
  };
}

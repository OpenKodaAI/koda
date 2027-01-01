import type { BundleModel, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { LinkCredentials, RunBundles } from '../../hosts';
import type { HostLending } from '../../integrations';
import type { Logger } from '../../kernel';
import type { SecretStore } from '../../secrets';

/**
 * The values behind the references of a bundle (L24b §5.10). The model needs its key, so without
 * one the run waits. Another value that cannot be made now is left out: its tool says so, the run
 * goes on, and the desktop tries again.
 */
export function bundleValues(deps: {
  store: Pick<SecretStore, 'resolve'>;
  lending: Pick<HostLending, 'values'>;
  /** Where the host sends the key of this model. */
  originOf(model: BundleModel): string;
  logger: Logger;
}): RunBundles['credentials'] {
  const { store, lending, originOf, logger } = deps;

  return async ({ run, models, tools, credentialRefs }: RunBundleV1) => {
    const sent: LinkCredentials['values'] = [];
    let missing = false;
    const accounts = new Set<string>();
    async function add({ ref, kind }: RunBundleV1['credentialRefs'][number]) {
      if (kind !== 'integration' && kind !== 'git') {
        sent.push({ ref, kind, value: store.resolve(ref as SecretRef) });
        return;
      }
      const owner = tools.accounts.find(({ credentials }) =>
        credentials.some((entry) => entry.ref === ref),
      );
      if (!owner || accounts.has(owner.accountId)) return;
      accounts.add(owner.accountId);
      const { signal } = new AbortController();
      const values = await lending.values(owner.integrationId, owner.accountId, signal);
      const named = new Set<string>(owner.credentials.map((entry) => entry.ref));
      // What the account got since then is not in this bundle.
      for (const { ref: name, ...value } of values)
        if (named.has(name)) sent.push({ ref: name as typeof ref, kind, ...value });
      if (values.length !== named.size) missing = true;
    }

    for (const entry of credentialRefs) {
      const { ref, kind } = entry;
      if (kind === 'provider') {
        const user = models.find(({ credentialRef }) => credentialRef === ref);
        const options = user ? { targetOrigin: originOf(user) } : {};
        sent.push({ ref, kind, value: store.resolve(ref as SecretRef, options) });
        continue;
      }
      try {
        await add(entry);
      } catch (error) {
        missing = true;
        logger.warn('a value for a tool on a host is missing', { runId: run.id, kind, error });
      }
    }
    return { values: sent, missing };
  };
}

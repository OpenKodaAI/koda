import type { SecretsApi } from '../../secrets';
import { notImplemented, type Implementer } from './shared';

/**
 * Package P2 (L03, M1 part): `vault.*`, `secrets.*`, `folders.*`, `audit.*`. The facade is what
 * `core/secrets` offers the API (L03 §3.1). The principal always comes from the channel.
 */
export type SecretsFacade = SecretsApi;

export function secretsRoutes(os: Implementer, secrets: SecretsFacade | undefined) {
  if (!secrets) return stubs(os);
  const s = secrets;
  return {
    vault: {
      status: os.vault.status.handler(() => s.vaultStatus()),
      setup: os.vault.setup.handler(({ input, context }) => s.vaultSetup(input, context.principal)),
      unlock: os.vault.unlock.handler(({ input, context }) =>
        s.vaultUnlock(input, context.principal),
      ),
      setRecoveryPassphrase: os.vault.setRecoveryPassphrase.handler(({ input, context }) =>
        s.vaultSetRecoveryPassphrase(input, context.principal),
      ),
      rekey: os.vault.rekey.handler(({ input, context }) => s.vaultRekey(input, context.principal)),
      reset: os.vault.reset.handler(({ input, context }) => s.vaultReset(input, context.principal)),
    },
    secrets: {
      list: os.secrets.list.handler(({ input }) => s.listSecrets(input)),
      set: os.secrets.set.handler(({ input, context }) => s.setSecret(input, context.principal)),
      delete: os.secrets.delete.handler(({ input, context }) =>
        s.deleteSecret(input, context.principal),
      ),
      setAllowOnHosts: os.secrets.setAllowOnHosts.handler(({ input, context }) =>
        s.setAllowOnHosts(input, context.principal),
      ),
      reveal: os.secrets.reveal.handler(({ input, context }) =>
        s.revealSecret(input, context.principal),
      ),
      copy: os.secrets.copy.handler(({ input, context }) => s.copySecret(input, context.principal)),
      createForm: os.secrets.createForm.handler(({ input, context }) =>
        s.createForm(input, context.principal, context.clientId),
      ),
      submitRequested: os.secrets.submitRequested.handler(({ input, context }) =>
        s.submitForm(input, context.principal, context.clientId),
      ),
      cancelRequested: os.secrets.cancelRequested.handler(({ input, context }) =>
        s.cancelForm(input, context.principal, context.clientId),
      ),
    },
    folders: {
      trust: os.folders.trust.handler(({ input, context }) =>
        s.trustFolder(input, context.principal),
      ),
      untrust: os.folders.untrust.handler(({ input, context }) =>
        s.untrustFolder(input, context.principal),
      ),
      list: os.folders.list.handler(() => s.listFolders()),
    },
    audit: {
      list: os.audit.list.handler(({ input }) => s.listAudit(input)),
    },
  };
}

/** Tests that compose a Core without the module still get the catalogued `rpc.not_found`. */
function stubs(os: Implementer) {
  return {
    vault: {
      status: os.vault.status.handler(notImplemented('vault.status')),
      setup: os.vault.setup.handler(notImplemented('vault.setup')),
      unlock: os.vault.unlock.handler(notImplemented('vault.unlock')),
      setRecoveryPassphrase: os.vault.setRecoveryPassphrase.handler(
        notImplemented('vault.setRecoveryPassphrase'),
      ),
      rekey: os.vault.rekey.handler(notImplemented('vault.rekey')),
      reset: os.vault.reset.handler(notImplemented('vault.reset')),
    },
    secrets: {
      list: os.secrets.list.handler(notImplemented('secrets.list')),
      set: os.secrets.set.handler(notImplemented('secrets.set')),
      delete: os.secrets.delete.handler(notImplemented('secrets.delete')),
      setAllowOnHosts: os.secrets.setAllowOnHosts.handler(
        notImplemented('secrets.setAllowOnHosts'),
      ),
      reveal: os.secrets.reveal.handler(notImplemented('secrets.reveal')),
      copy: os.secrets.copy.handler(notImplemented('secrets.copy')),
      createForm: os.secrets.createForm.handler(notImplemented('secrets.createForm')),
      submitRequested: os.secrets.submitRequested.handler(
        notImplemented('secrets.submitRequested'),
      ),
      cancelRequested: os.secrets.cancelRequested.handler(
        notImplemented('secrets.cancelRequested'),
      ),
    },
    folders: {
      trust: os.folders.trust.handler(notImplemented('folders.trust')),
      untrust: os.folders.untrust.handler(notImplemented('folders.untrust')),
      list: os.folders.list.handler(notImplemented('folders.list')),
    },
    audit: {
      list: os.audit.list.handler(notImplemented('audit.list')),
    },
  };
}

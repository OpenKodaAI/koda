import type { ChangeFeed } from '../db';
import type { SetAllowOnHosts } from './allow-on-hosts';
import type { AuditLog, SecretsApi } from './ports';
import type { FolderTrustImpl } from './folder-trust';
import type { SecretReveal } from './secret-reveal';
import type { SecretStoreImpl } from './secret-store';
import type { SecureForms } from './secure-forms';
import type { Vault } from './vault';

/**
 * The RPC facade of L03's M1 procedures. Thin: every member waits for the vault's boot step, then
 * calls the module. `idempotencyKey` is accepted and ignored by every procedure here: the sensitive
 * ones never write `idempotency_keys` (L03 §3, R92), and the others are repeat-safe by their own
 * rules.
 */
export function createSecretsApi(m: {
  vault: Vault;
  store: SecretStoreImpl;
  reveal: SecretReveal;
  forms: SecureForms;
  folders: FolderTrustImpl;
  audit: AuditLog;
  feed: ChangeFeed;
  setAllowOnHosts: SetAllowOnHosts;
}): SecretsApi {
  const { vault } = m;
  const ok = () => ({ value: { ok: true as const }, changeSeq: m.feed.head() });
  const ready = () => vault.ready();

  return {
    vaultStatus: () => vault.status(),
    async vaultSetup(input, principal) {
      await vault.setup(input, principal);
      return ok();
    },
    async vaultUnlock(input, principal) {
      await vault.unlock(input, principal);
      return ok();
    },
    async vaultSetRecoveryPassphrase(input, principal) {
      await vault.setRecoveryPassphrase(input, principal);
      return ok();
    },
    async vaultRekey(input, principal) {
      const rewrapped = await vault.rekey(input, principal);
      return { value: { ok: true as const, rewrapped }, changeSeq: m.feed.head() };
    },
    async vaultReset(_input, principal) {
      const orphaned = await vault.reset(principal);
      return { value: { orphaned }, changeSeq: m.feed.head() };
    },

    async listSecrets(input) {
      await ready();
      return m.store.rows.list(input);
    },
    async setSecret(input, principal) {
      await ready();
      return m.store.set(input, principal);
    },
    async deleteSecret(input, principal) {
      await ready();
      return m.store.deleteSecret(input.id, principal);
    },
    async setAllowOnHosts(input, principal) {
      await ready();
      return m.setAllowOnHosts(input, principal);
    },
    async revealSecret(input, principal) {
      await ready();
      return m.reveal.reveal(input.id, principal);
    },
    async copySecret(input, principal) {
      await ready();
      return m.reveal.copy(input.id, principal);
    },

    authorizeForm: m.forms.authorizeForm,
    async createForm(input, principal, clientId) {
      await ready();
      return m.forms.create(input, principal, clientId);
    },
    async submitForm(input, principal, clientId) {
      await ready();
      return m.forms.submit(input, principal, clientId);
    },
    async cancelForm(input, principal, clientId) {
      await ready();
      return m.forms.cancel(input, principal, clientId);
    },

    async trustFolder(input, principal) {
      await ready();
      return m.folders.trust(input.path, principal);
    },
    async untrustFolder(input, principal) {
      await ready();
      return m.folders.untrust(input.path, principal);
    },
    async listFolders() {
      await ready();
      return { items: m.folders.list() };
    },
    async listAudit(input) {
      await ready();
      return m.audit.list(input);
    },
  };
}

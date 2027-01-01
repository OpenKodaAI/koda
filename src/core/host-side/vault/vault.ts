import * as z from 'zod';
import { isKodaError, KodaError } from '../../kernel';
import { createKeyFiles, type VaultKey } from './key-file';
import type { HostVault, VaultAccess, VaultDeps, VaultState } from './ports';
import { createVaultRows, grantValue, ownRef, readGrantValue, type SealedRow } from './rows';

/**
 * The vault of a host (L03 §5.1.1). Its key is a file beside the database, because nobody is there
 * to type a passphrase. What is not there, is not ours alone or does not open is never guessed at:
 * the runs that need it wait until the desktop puts it again.
 */

const CURRENT = 'hostVault.currentKeyId';
const REPORT = 'hostVault.report';
const SCOPE = 'host-vault';
const Report = z.enum(['key_file_insecure', 'host_key_mismatch', 'orphan_deleted']);
type Report = z.infer<typeof Report>;
/** A token that ends within a minute is renewed before a run gets it. */
const EARLY = 60_000;
const NAMES = ['vault.key', 'vault.key.next'] as const;

export function createHostVault(deps: VaultDeps): HostVault {
  const { db, meta, clock, logger, guard } = deps;
  const files = createKeyFiles(deps);
  const rows = createVaultRows(deps);
  const listeners = new Set<() => void>();
  let key: VaultKey | undefined;
  let told = false;

  const report = (): Report | null => Report.nullable().catch(null).parse(meta.get(REPORT));
  const state = (): VaultState => report() ?? (key ? 'ok' : 'none');
  const keep = (value: Report | null) => db.write((tx) => meta.set(tx, REPORT, value));
  /** Access tokens live in this process only. */
  const access = new Map<string, VaultAccess>();
  const secretsOf = (row: SealedRow, at: VaultKey): string[] => {
    const value = rows.read(row, [at]);
    if (value === null) return [];
    if (!rows.grant(row.ref)) return [value];
    const { refreshToken, clientSecret } = readGrantValue(value);
    return [refreshToken, clientSecret ?? '', access.get(row.ref)?.accessToken ?? ''];
  };
  const prime = () => {
    const at = key;
    if (!at) return deps.redactor.release(SCOPE);
    const values = rows.all().flatMap((row) => secretsOf(row, at));
    deps.redactor.prime(SCOPE, values, 'credential');
  };

  function lock(): void {
    key?.key.fill(0);
    key = undefined;
    keep('key_file_insecure');
    logger.warn('the key file of the host vault is not ours alone');
  }

  /** What a crash left half done is finished or undone here, so every entry has its key (§5.1.1). */
  function load(): void {
    const next = files.read('vault.key.next');
    let main = files.read('vault.key');
    const current = meta.get(CURRENT) ?? null;
    if (next && next.id.toString('hex') === current) {
      files.promote();
      main = next;
    } else if (next) files.remove('vault.key.next');
    const keys = main ? [main] : [];
    const lost = rows.all().filter((row) => rows.read(row, keys) === null);
    const id = main?.id.toString('hex') ?? null;
    key = main;
    if (lost.length === 0 && id === current) return;
    db.write((tx) => {
      for (const { ref } of lost) rows.remove(ref);
      meta.set(tx, CURRENT, id);
      if (lost.length > 0 || current !== null) meta.set(tx, REPORT, 'host_key_mismatch');
    });
    logger.warn('entries of the host vault do not open', { count: lost.length });
  }

  function start(): void {
    // A key that others could read stays out of use, also when somebody puts its rights back.
    if (report() === 'key_file_insecure') return;
    try {
      load();
      prime();
    } catch (error) {
      if (!isKodaError(error) || error.code !== 'vault.key_file_insecure') throw error;
      lock();
    }
  }
  start();

  /** The key, after a new look at its file. */
  function checked(always = false): VaultKey | undefined {
    if (!key || (!always && !guard.cheap)) return key;
    try {
      if (files.read('vault.key')?.id.equals(key.id)) return key;
    } catch {
      lock();
      return undefined;
    }
    // Another key is there, or none.
    key = undefined;
    load();
    prime();
    return key;
  }
  function open(): VaultKey {
    const now = checked();
    if (now) return now;
    throw new KodaError(
      report() === 'key_file_insecure' ? 'vault.key_file_insecure' : 'vault.host_key_mismatch',
    );
  }

  function fresh(): void {
    for (const name of NAMES) files.remove(name);
    const made = files.create('vault.key');
    db.write((tx) => {
      rows.clear();
      meta.set(tx, CURRENT, made.id.toString('hex'));
      if (report() === 'key_file_insecure') meta.set(tx, REPORT, null);
    });
    key = made;
    prime();
  }

  function rotate(old: VaultKey): void {
    files.remove('vault.key.next');
    const next = files.create('vault.key.next');
    deps.fault?.('rotate.written');
    db.write((tx) => {
      for (const row of rows.all()) {
        const value = rows.read(row, [old]);
        if (value === null) rows.remove(row.ref);
        else rows.reseal(row, next, value);
      }
      meta.set(tx, CURRENT, next.id.toString('hex'));
    });
    deps.fault?.('rotate.encrypted');
    files.promote();
    key = next;
    old.key.fill(0);
    deps.fault?.('rotate.renamed');
  }

  /** The desktop answers a report by calling: it wrote down what it has to send again. */
  const heard = () => {
    if (told && report() !== null && report() !== 'key_file_insecure') keep(null);
  };
  const allowed = (ref: string, automationId: string) => {
    const row = rows.get(ref);
    if (!row || !rows.scopeOf(row).includes(automationId)) return undefined;
    return row.expires_at !== null && row.expires_at <= clock.now() ? undefined : row;
  };
  const accessOf = (ref: string) => {
    const at = access.get(ref);
    return at && (at.expiresAt === null || at.expiresAt > clock.now() + EARLY) ? at : undefined;
  };

  return {
    state() {
      checked(true);
      return state();
    },
    told: () => void (told = true),
    enable({ rotate: wanted }) {
      const at = checked();
      if (!at) {
        if (report() === 'key_file_insecure' && !wanted) return 'present';
        fresh();
        return 'created';
      }
      if (!wanted) return 'present';
      rotate(at);
      return 'rotated';
    },
    wipe(reason) {
      db.write((tx) => {
        rows.clear();
        meta.set(tx, CURRENT, null);
        meta.set(tx, REPORT, reason ?? null);
      });
      for (const name of NAMES) files.remove(name);
      key?.key.fill(0);
      key = undefined;
      access.clear();
      deps.redactor.release(SCOPE);
    },
    put({ ref, kind, value, scope, expiresAt, oauth }) {
      const at = open();
      heard();
      db.write(() => {
        // The same grant again, after a lost answer: this host may have renewed its token since.
        if (oauth && rows.grant(ref)?.grantId === oauth.grantId)
          return rows.rescope(ref, scope, clock.now());
        const sealed = oauth ? grantValue(value, oauth.client.secret) : value;
        const entry = { ref, kind, value: sealed, scope, expiresAt: expiresAt ?? null };
        rows.write(at, entry, clock.now());
        access.delete(ref);
        if (oauth) rows.writeGrant({ ref, ...oauth }, oauth.accessExpiresAt);
        else rows.dropGrant(ref);
      });
      prime();
      for (const listener of listeners) listener();
    },
    delete(refs) {
      heard();
      db.write(() => {
        for (const ref of refs) rows.remove(ref);
      });
      for (const ref of refs) access.delete(ref);
      prime();
    },
    list() {
      heard();
      return rows.list();
    },
    use(use) {
      const at = checked();
      const values: { ref: string; value: string; expiresAt?: number }[] = [];
      const stale: string[] = [];
      if (!at) return { values, stale };
      for (const ref of new Set(use.refs)) {
        const row = allowed(ref, use.automationId);
        if (!row) continue;
        const grant = rows.grant(ref) !== undefined;
        const token = grant ? accessOf(ref) : undefined;
        const value = grant ? (token?.accessToken ?? null) : rows.read(row, [at]);
        const expiresAt = grant ? token?.expiresAt : row.expires_at;
        if (value !== null)
          values.push({ ref, value, ...(expiresAt == null ? {} : { expiresAt }) });
        else if (grant) stale.push(ref);
      }
      if (values.length > 0)
        db.write((tx) => deps.used(tx, { ...use, refs: values.map(({ ref }) => ref) }));
      return { values, stale };
    },
    grant(ref) {
      const [at, grant, row] = [checked(), rows.grant(ref), rows.get(ref)];
      const value = at && row ? rows.read(row, [at]) : null;
      if (!grant || value === null) return undefined;
      const { refreshToken, clientSecret } = readGrantValue(value);
      return { ...grant, refreshToken, client: { ...grant.client, secret: clientSecret } };
    },
    refreshed(ref, { refreshToken, ...next }) {
      const [at, row] = [open(), rows.get(ref)];
      const before = row && rows.read(row, [at]);
      if (!row || before == null) return;
      db.write(() => {
        const { clientSecret } = readGrantValue(before);
        if (refreshToken !== undefined)
          rows.reseal(row, at, grantValue(refreshToken, clientSecret));
        rows.accessExpires(ref, next.expiresAt);
      });
      access.set(ref, next);
      prime();
    },
    own: {
      get(name) {
        const [at, row] = [checked(), rows.get(ownRef(name))];
        return (at && row && rows.read(row, [at])) ?? undefined;
      },
      set(name, value) {
        const entry = { ref: ownRef(name), kind: 'own', value, scope: [], expiresAt: null };
        const at = open();
        db.write(() => rows.write(at, entry, clock.now()));
        prime();
      },
      delete: (name) => db.write(() => rows.remove(ownRef(name))),
    },
    onPut(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

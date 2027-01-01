import { randomBytes } from 'node:crypto';
import type { ExternalUrlSource } from '@koda/contracts/security/external-url';
import type { ChangeFeed, Db, EventStore, KernelMeta } from '../db';
import type { CancelTimer, Clock, IdGenerator, Logger } from '../kernel';
import { createAgentForms } from './agent-forms';
import { createAllowOnHosts } from './allow-on-hosts';
import { createSecretsApi } from './api';
import { createAuditLog } from './audit-log';
import { buildChildEnv, type ChildEnvOptions } from './child-env';
import { DEFAULT_SCRYPT_COST, type RandomBytes, type ScryptCost } from './crypto';
import { createEmitter, distinctEntries, ownerTopic } from './emit';
import { createExternalOpener } from './external-url';
import { createFolderTrust } from './folder-trust';
import type { ProjectTrust } from './project-trust';
import { createPathGrants } from './path-grants';
import type {
  AgentForms,
  QuestionForms,
  AuditLog,
  FolderTrust,
  HeldSecrets,
  PathGrants,
  SecretRedactor,
  SecretInfo,
  SecretStore,
  SecretsApi,
  SecretsHostBridge,
  VaultKeyWrapper,
} from './ports';
import { createHeldSecrets } from './held';
import { createQuestionForms } from './question-forms';
import { createRedactor } from './redactor';
import { createSecretCipher } from './secret-cipher';
import { createSecretInfo } from './secret-info';
import { createSecretReveal } from './secret-reveal';
import type { SecretRow } from './secret-rows';
import { createSecretStore } from './secret-store';
import { createSecureForms } from './secure-forms';
import { createVault, type Vault } from './vault';
import { createBoundSealer, type BoundSealer } from './bound-seal';
import { createCoveredRows, type CoveredRows } from './covered-rows';
import { createRowMac, type RowMac } from './row-mac/engine';
import { trustedFoldersEntry } from './row-mac/entries/others';
import { createSnapshotVault, snapshotRowMac } from './snapshot';
import type { FaultPoints } from '../kernel/faults';

export interface SecretsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  meta: KernelMeta;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  /** Main (`os.confirm`, clipboard, `os.openExternal`); headless: fails `core.no_host`. */
  bridge: SecretsHostBridge;
  /** `safeStorage` (desktop) or a test wrapper; absent on a headless Core. */
  keyWrapper: VaultKeyWrapper | undefined;
  dataDir: string;
  homeDir(): Promise<string>;
  platform: string;
  /** Shared with the logger hook when it was created first (compose). */
  redactor?: SecretRedactor;
  random?: RandomBytes;
  /** Tests lower the cost; production uses N = 2^17 (L03 §5.1). */
  scryptCost?: ScryptCost;
  /**
   * Safe mode (L01 §5.3): no periodic Secure Form sweep timer. Expired forms are still refused
   * when claimed (`secure_form.expired`) and swept at the next normal boot.
   */
  safeMode?: boolean;
  /** This Core serves a desktop on an SSH host: no key and no secret of its own (L09 §5.20). */
  onHost?: boolean;
  /** Crash injection (tests only): `rekey.afterBatch`. Production passes none. */
  fault?: (point: string) => void;
  /** M3 named fault points of the row MAC (`rowMac.afterStep1/2`, `seal.beforeAnchor`). */
  faults?: FaultPoints;
}

export interface Secrets {
  api: SecretsApi;
  vault: Vault;
  store: SecretStore;
  /** Hints and health of stored secrets, never a value (offered to L04 providers). */
  info: SecretInfo;
  redactor: SecretRedactor;
  folders: FolderTrust;
  projectTrust: ProjectTrust;
  paths: PathGrants;
  audit: AuditLog;
  openExternal(url: string, source: ExternalUrlSource): Promise<void>;
  childEnv(options: Omit<ChildEnvOptions, 'redactor'>): Record<string, string>;
  /** `COVERED_ROWS` (L03 §5.14): owners register, then compose calls `rowMac.start()`. */
  coveredRows: CoveredRows;
  /** The row MAC: protocol, overlay, load, integrity surface, reader and import sanitizer. */
  rowMac: RowMac;
  /** Agent-origin Secure Forms (L03 §5.4), consumed by L08 `request_secret`. */
  agentForms: AgentForms;
  questions: QuestionForms;
  /** Only on a host: what the desktop lent to the runs. */
  held?: HeldSecrets;
  /** Values kept exactly but never in the clear (L03 §5.1 "Bound values"; tool call args). */
  bound: BoundSealer;
  close(): void;
}

/** Secrets primed at unlock, most recently used first (L03 §5.6). */
export const PRIME_AT_UNLOCK = 5_000;
const SWEEP_INTERVAL_MS = 60_000;

/** Builds `core/secrets` (L03 M1). The vault's boot step starts at once and never blocks. */
export function createSecrets(deps: SecretsDeps): Secrets {
  const random = deps.random ?? randomBytes;
  const redactor = deps.redactor ?? createRedactor();
  const emit = createEmitter({ events: deps.events, redactor });
  const confirm = async (titleKey: string, detailKey: string, params?: Record<string, string>) => {
    const answer = await deps.bridge.call('os.confirm', {
      titleKey,
      detailKey,
      ...(params ? { params } : {}),
    });
    return answer.confirmed;
  };
  const { db, feed, clock, ids, logger } = deps;
  const vault = deps.onHost
    ? createSnapshotVault(clock)
    : createVault({
        db,
        meta: deps.meta,
        feed,
        clock,
        ids,
        logger,
        emit,
        random,
        keyWrapper: deps.keyWrapper,
        confirm: (titleKey, detailKey) => confirm(titleKey, detailKey),
        scryptCost: deps.scryptCost ?? DEFAULT_SCRYPT_COST,
        fault: deps.fault,
      });
  // L03 owns `trusted_folders`; every other owner registers its entry from compose (§5.14).
  const coveredRows = createSecretsRegistry();
  const engine = createRowMac({
    db,
    feed,
    clock,
    logger,
    events: deps.events,
    redactor,
    registry: coveredRows,
    keys: { ...vault, state: vault.signingState },
    bridge: deps.bridge,
    platform: deps.platform,
    random,
    ...(deps.faults ? { faults: deps.faults } : {}),
  });
  const rowMac = deps.onHost ? snapshotRowMac(engine) : engine;
  vault.bindRowMac(rowMac);
  const cipher = createSecretCipher({ db, feed, clock, emit, vault, random });
  const storeDeps = { db, feed, clock, ids, emit, vault, cipher, redactor };
  const store = createSecretStore(storeDeps);
  const forms = createSecureForms(storeDeps);
  const questions = createQuestionForms({ db, feed, clock, ids, emit, once: forms.once });
  const agentForms = createAgentForms({
    db,
    feed,
    clock,
    ids,
    emit,
    once: forms.once,
    onFormChanged: forms.onFormChanged,
    changed: forms.changed,
    logger,
  });
  const reveal = createSecretReveal({
    db,
    feed,
    clock,
    emit,
    vault,
    cipher,
    store,
    bridge: deps.bridge,
    confirm,
  });
  const folders = createFolderTrust({
    random,
    db,
    feed,
    clock,
    emit,
    vault,
    platform: deps.platform,
    dataDirs: [deps.dataDir],
    homeDir: deps.homeDir,
    onOverlay: () => rowMac.requestMerge(),
  });
  const audit = createAuditLog({ db, logger });

  // At unlock: prime the redactor (§5.6) and tell owner screens their secrets are usable (§3).
  vault.onUnlocked(() => {
    const rows = db.conn
      .prepare(
        `select * from secrets where status = 'ok'
          order by coalesce(last_used_at, updated_at) desc limit ?`,
      )
      .all(PRIME_AT_UNLOCK) as SecretRow[];
    for (const row of rows) {
      try {
        redactor.addSecret(row.id, row.label, row.kind, cipher.read(row));
      } catch {
        // `cipher.read` has marked the row `unreadable`; nothing to prime.
      }
    }
    const owners = distinctEntries(rows.map((r) => ownerTopic(r.owner_kind, r.owner_id)));
    if (owners.length > 0) db.write((tx) => feed.append(tx, owners));
  });

  let cancelSweep: CancelTimer | undefined;
  const sweep = () => {
    try {
      forms.sweep();
    } catch (error) {
      logger.error('secure form sweep failed', { error });
    }
    cancelSweep = clock.setTimer(SWEEP_INTERVAL_MS, sweep);
  };
  if (!deps.safeMode) cancelSweep = clock.setTimer(SWEEP_INTERVAL_MS, sweep);

  const held = deps.onHost ? createHeldSecrets(redactor, clock) : undefined;
  const storePort: SecretStore = {
    resolve: held?.store.resolve ?? store.resolve,
    resolveForSpawn: held?.store.resolveForSpawn ?? store.resolveForSpawn,
    computerToken: store.computerToken,
    setComputerToken: store.setComputerToken,
    setLinkToken: store.setLinkToken,
    deleteOwned: store.deleteOwned,
    claimForm: forms.claim,
    authorizeForm: forms.authorizeForm,
    peekForm: forms.peek,
    bindUnbound: forms.bindUnbound,
  };

  return {
    api: createSecretsApi({
      ...{ vault, store, reveal, forms, folders, audit, feed },
      setAllowOnHosts: createAllowOnHosts({ db, feed, emit, store, confirm }),
    }),
    vault,
    store: storePort,
    info: held?.info ?? createSecretInfo({ db, vault }),
    ...(held ? { held } : {}),
    redactor,
    folders: folders.port,
    projectTrust: folders.projectTrust,
    paths: createPathGrants({ clock, random }),
    audit,
    openExternal: createExternalOpener(deps.bridge),
    childEnv: (options) => buildChildEnv({ ...options, redactor }),
    coveredRows,
    rowMac,
    agentForms,
    questions,
    bound: createBoundSealer(vault, random),
    close() {
      cancelSweep?.();
      held?.close();
      forms.once.close();
      rowMac.close();
      vault.close();
    },
  };
}

export function createSecretsRegistry(): CoveredRows {
  const covered = createCoveredRows();
  covered.register(trustedFoldersEntry);
  return covered;
}

import { Buffer } from 'node:buffer';
import { SECRET_VALUE_MAX_BYTES, type SecretKind } from '@koda/contracts/entities/vault';
import type { ChangeFeed, Db, WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';
import { open, seal, secretAad, type RandomBytes } from './crypto';
import { ownerTopic, vaultTopic, distinctEntries, type Emitter } from './emit';
import type { SecretRow } from './secret-rows';
import type { Vault } from './vault';

/**
 * Per-secret AEAD (L03 §5.1) on top of the vault's keys: sealing a new value under the active key,
 * and reading a row back. A row whose AEAD fails under its own (held) key while the vault is
 * unlocked is set to `unreadable` at that read and announced with `secret.updated` (storage-secrets #19).
 */

export interface SealedValue {
  keyId: string;
  nonce: Buffer;
  ciphertext: Buffer;
}

export function checkValueSize(value: string): void {
  if (Buffer.byteLength(value, 'utf8') > SECRET_VALUE_MAX_BYTES) {
    throw new KodaError('secret.too_large', { params: { maxBytes: SECRET_VALUE_MAX_BYTES } });
  }
}

export function createSecretCipher(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  emit: Emitter;
  vault: Vault;
  random: RandomBytes;
}) {
  return {
    seal(secretId: string, kind: SecretKind, value: string): SealedValue {
      const { id, key } = deps.vault.activeKey();
      const plain = Buffer.from(value, 'utf8');
      const sealed = seal(key, plain, secretAad(secretId, id, kind), deps.random);
      plain.fill(0);
      return { keyId: id, ...sealed };
    },

    /** The value of `row`; fails `vault.unreadable` for an orphaned or damaged row. */
    read(row: SecretRow): string {
      deps.vault.requireUnlocked();
      if (row.status !== 'ok') {
        throw new KodaError('vault.unreadable', { params: { status: row.status } });
      }
      const key = deps.vault.keyFor(row.key_id);
      // A key this process does not hold (a re-key not finished yet, L03 §6) says nothing about
      // the row: it fails without being marked.
      if (!key) throw new KodaError('vault.unreadable', { params: { status: row.status } });
      const plain = open(key, row, secretAad(row.id, row.key_id, row.kind));
      if (plain) {
        const value = plain.toString('utf8');
        plain.fill(0);
        return value;
      }
      // Inside an owner's transaction (`resolve` joins it) the mark is written once that
      // transaction ends: a nested write would fail, and the owner's rollback would undo it.
      const mark = (fn: (tx: WriteTx) => void) =>
        deps.db.conn.inTransaction ? deps.db.whenIdle(() => deps.db.write(fn)) : deps.db.write(fn);
      mark((tx) => {
        tx.conn
          .prepare(
            "update secrets set status = 'unreadable', rev = rev + 1, updated_at = ? where id = ?",
          )
          .run(deps.clock.now(), row.id);
        deps.emit.emit(
          tx,
          'secret.updated',
          'system',
          {
            secretId: row.id,
            kind: row.kind,
            label: row.label,
            ownerKind: row.owner_kind,
            ownerId: row.owner_id,
          },
          { kind: 'secret', id: row.id },
        );
        deps.feed.append(
          tx,
          distinctEntries([vaultTopic(row.id), ownerTopic(row.owner_kind, row.owner_id)]),
        );
      });
      throw new KodaError('vault.unreadable', { params: { status: 'unreadable' } });
    },
  };
}

export type SecretCipher = ReturnType<typeof createSecretCipher>;

// ---------------------------------------------------------------------------------------------
// Destination binding (L03 §5.4)

interface OriginParts {
  scheme: string;
  host: string;
  port: string;
  wildcard: boolean;
}

const ALLOWED = /^([a-z][a-z0-9+.-]*):\/\/(\*\.)?(\[[0-9a-f:.]+\]|[^\s/?#@:[\]]+)(?::(\d{1,5}))?$/i;
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443', ws: '80', wss: '443' };

function parseAllowed(origin: string): OriginParts | null {
  const match = ALLOWED.exec(origin);
  if (!match) return null;
  const scheme = (match[1] ?? '').toLowerCase();
  return {
    scheme,
    host: (match[3] ?? '').toLowerCase(),
    port: match[4] ?? DEFAULT_PORTS[scheme] ?? '',
    wildcard: match[2] !== undefined,
  };
}

function parseTarget(target: string): OriginParts | null {
  try {
    const url = new URL(target);
    const scheme = url.protocol.replace(/:$/, '').toLowerCase();
    return {
      scheme,
      host: url.hostname.toLowerCase(),
      port: url.port || DEFAULT_PORTS[scheme] || '',
      wildcard: false,
    };
  } catch {
    return null;
  }
}

/** Exact scheme + host + port; a `*.` entry matches subdomains only (L03 §5.4). */
export function originAllowed(allowed: readonly string[], target: string): boolean {
  const t = parseTarget(target);
  if (!t) return false;
  return allowed.some((entry) => {
    const a = parseAllowed(entry);
    if (!a || a.scheme !== t.scheme || a.port !== t.port) return false;
    return a.wildcard ? t.host.endsWith(`.${a.host}`) : t.host === a.host;
  });
}

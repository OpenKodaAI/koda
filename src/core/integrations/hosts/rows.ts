import * as z from 'zod';
import { createHash } from 'node:crypto';
import { AccountIdSchema, IntegrationHostGrantSchema } from '@koda/contracts/entities/integrations';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { apiCredential, type Account } from './account';
import type { IntegrationHostDeps } from './ports';

const schema = IntegrationHostGrantSchema.omit({ revokeUrl: true }).extend({
  accountId: AccountIdSchema.nullable(),
  accountLabel: z.string(),
  integrationId: z.string(),
  ref: z.string(),
  secret: SecretRefSchema.nullable(),
  /** Each has its own record, since they end at different places of the vendor (R5132). */
  credential: z.enum(['sign-in', 'api']),
});
export type HostCredential = Row['credential'];
export type Row = z.infer<typeof schema>;
const ULID = /^ihg_([0-9A-HJKMNP-TV-Z]{26})$/;
/** Where the token of a grant is in the vault of its host. An account there has it as its own. */
export function grantRef(id: string): string {
  const [, ulid] = ULID.exec(id) ?? [];
  if (ulid === undefined) throw new KodaError('core.internal');
  return `secret://sec_${ulid}`;
}
/** A copy is for this host and this credential, and its entries are those of the account. */
export function reference(
  id: string,
  row: Account,
  hostId: string,
  credential: HostCredential = 'sign-in',
) {
  const { ref, rev } = (credential === 'api' ? apiCredential(row) : undefined) ?? {};
  return (
    'integration:' +
    id +
    ':' +
    createHash('sha256')
      .update(JSON.stringify([hostId, ...(ref ? [row.accountId, ref, rev] : [row.generation])]))
      .digest('hex')
  );
}
export function repository(deps: IntegrationHostDeps) {
  const { db, feed, clock } = deps;
  function list() {
    const data = schema.array().safeParse(
      db.conn
        .prepare(
          `SELECT id,host_id AS hostId,kind,status,revocation,
 account_id AS accountId,account_label AS accountLabel,integration_id AS integrationId,vault_ref AS ref,
 revoke_secret_ref AS secret,credential FROM integration_host_grants WHERE status<>'revoked' ORDER BY created_at,id`,
        )
        .all(),
    );
    if (!data.success) throw new KodaError('db.conflict');
    return data.data;
  }
  function get(id: string) {
    const row = list().find((r) => r.id === id);
    if (!row) throw new KodaError('integrations.host_grant_not_found');
    return row;
  }
  function projection(row: Row) {
    const { id, hostId, kind, status, revocation } = row;
    const revokeUrl = deps.authorization?.policy(row.integrationId)?.manageUrl;
    return {
      id,
      hostId,
      kind,
      status,
      revocation,
      ...(row.credential === 'api' ? { credential: row.credential } : {}),
      ...(revokeUrl && z.url({ protocol: /^https$/ }).safeParse(revokeUrl).success
        ? { revokeUrl }
        : {}),
    };
  }
  const named = (row: Row) => ({
    ...projection(row),
    ...{ accountLabel: row.accountLabel, integrationId: row.integrationId },
  });
  function invalidate(tx: WriteTx, id: string) {
    feed.append(tx, [
      { topic: 'integrations', entityId: id, op: 'invalidate' },
      { topic: 'integration', entityId: id, op: 'invalidate' },
    ]);
  }
  function changed(tx: WriteTx, row: Row, actor: Principal) {
    invalidate(tx, row.integrationId);
    if (row.accountId)
      publishEvent(deps, tx, 'integration.host_grant_changed', actor, {
        actor,
        accountId: row.accountId,
        grantId: row.id,
        hostId: row.hostId,
        status: row.status,
      });
  }
  function insert(tx: WriteTx, row: Row) {
    const now = clock.now();
    tx.conn
      .prepare(
        `INSERT INTO integration_host_grants(id,account_id,integration_id,account_label,host_id,kind,vault_ref,
 revoke_secret_ref,revocation,status,credential,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.id,
        row.accountId,
        row.integrationId,
        row.accountLabel,
        row.hostId,
        row.kind,
        row.ref,
        row.secret,
        row.revocation,
        row.status,
        row.credential,
        now,
        now,
      );
    changed(tx, row, 'local-desktop');
  }
  function move(tx: WriteTx, row: Row, status: Row['status'], actor: Principal = 'system') {
    if (row.status === status) return;
    const finish = status === 'revoked';
    const updated =
      finish && !row.accountId
        ? tx.conn
            .prepare('DELETE FROM integration_host_grants WHERE id=? AND status=?')
            .run(row.id, row.status)
        : tx.conn
            .prepare(
              'UPDATE integration_host_grants SET status=?,updated_at=?,revoke_secret_ref=? WHERE id=? AND status=?',
            )
            .run(status, clock.now(), finish ? null : row.secret, row.id, row.status);
    if (!updated.changes) throw new KodaError('db.conflict');
    if (finish) deps.secrets.store.deleteOwned(tx, 'host', row.id, actor);
    changed(tx, { ...row, status }, actor);
  }
  return {
    list,
    get,
    insert,
    move,
    invalidate,
    grants: (accountId: string) =>
      list()
        .filter((row) => row.accountId === accountId)
        .map(projection),
    owed: () =>
      list()
        .filter((r) => r.status === 'revoke_owed')
        .map(named),
    /** With the label that was stored, so it can be read when the account is gone. */
    ofHost: (hostId: string) =>
      list()
        .filter((r) => r.hostId === hostId)
        .map(named),
  };
}
export type Rows = ReturnType<typeof repository>;

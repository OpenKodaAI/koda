import { publishEvent, type WriteTx } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { HostRecord } from '../record';
import { routeOf } from '../ssh';
import type { Caller, RegistryDeps } from './deps';
import {
  COLUMN_OF,
  envOf,
  idOfRef,
  invalid,
  settingsOf,
  type FormRefs,
  type HostInput,
  type HostPatch,
  type HostUpdate,
} from './input';
import { DEFAULTS, hostChanged } from './records';
import { draftRecord, newNamespace, recordOf, type HostRow, type HostSettings } from './rows';

/** `hosts.create` and `hosts.update` (L24b §3.1). */

/** What decides how the host is reached. While runs work there, none of it changes. */
const REACH: ReadonlySet<string> = new Set<keyof HostInput>([
  'address',
  'port',
  'username',
  'auth',
  'keyPath',
  'jumpHostId',
  'transport',
  'sshConfigAlias',
  'mode',
]);

/** What decides which machine and which account that is. */
const PLACE: ReadonlySet<string> = new Set<keyof HostInput>([
  'address',
  'port',
  'username',
  'jumpHostId',
  'transport',
  'sshConfigAlias',
]);

type Login = Pick<HostRow, 'auth' | 'key_path' | 'key_passphrase_secret' | 'password_secret'>;

/** A secret stays while its login is in use, and goes with the key that it opened. */
function loginOf(
  now: Pick<HostSettings, 'auth' | 'key_path'>,
  before: Login | undefined,
  refs: FormRefs,
) {
  const given = (name: string) => (refs[name] === undefined ? undefined : idOfRef(refs[name]));
  const passphrase = before?.key_path === now.key_path ? before.key_passphrase_secret : null;
  const password = before?.password_secret ?? null;
  return {
    key_passphrase_secret: now.auth === 'key' ? (given('passphrase') ?? passphrase) : null,
    password_secret: now.auth === 'password' ? (given('password') ?? password) : null,
  };
}

export const entity = (id: string) => ({ entityKind: 'host', entityId: id });

export function createEdits(deps: RegistryDeps) {
  const { db, rows, records, links, secrets, home } = deps;

  function check(settings: Omit<HostSettings, 'env'>, id?: string): void {
    const system = settings.transport === 'system-ssh';
    if (!deps.modes.includes(settings.mode) || (system && !deps.attempts.system))
      throw new KodaError('host.mode_unavailable');
    // The user's own `ssh` knows no link of Koda. Its file names the jump hosts (R4866).
    if (system && settings.jump_host_id !== null) throw invalid('jumpHostId');
    if (!settings.address && !settings.ssh_config_alias) throw invalid('address');
    if (rows.nameTaken(settings.name, id)) throw new KodaError('host.name_taken');
    const jump = settings.jump_host_id;
    if (jump === null) return;
    if (jump === id) throw new KodaError('host.jump_cycle');
    const row = rows.find(jump);
    if (row?.kind !== 'ssh' || row.archived_at !== null) throw invalid('jumpHostId');
  }

  /** Only a circle is refused here. What else is wrong with the way shows in the test. */
  async function checkRoute(host: HostRecord): Promise<void> {
    const { target } = deps.attempts;
    try {
      const { hops } = await target(host);
      await routeOf(host, hops, { get: records.get, hop: records.findHop, target });
    } catch (error) {
      if (isKodaError(error) && error.code === 'host.jump_cycle') throw error;
    }
  }

  /** The secrets of the form become those of the host, and what nothing uses any more goes. */
  function store(
    tx: WriteTx,
    id: string,
    input: HostInput | HostPatch,
    before: HostRow | undefined,
    by: Caller,
  ): void {
    let refs: FormRefs = {};
    if (input.secretFormId) {
      const target = before ? ({ kind: 'host', id } as const) : ({ kind: 'host' } as const);
      secrets.authorizeForm(input.secretFormId, by.clientId, target);
      refs = secrets.claimForm(tx, input.secretFormId, { ownerKind: 'host', ownerId: id });
    }
    const now = rows.get(id);
    rows.update(tx, id, {
      ...loginOf(now, before, refs),
      ...(input.env ? { env: envOf(input.env, now.env, refs) } : {}),
    });
    const row = rows.get(id);
    const ids = [row.key_passphrase_secret, row.password_secret, row.core_link_token_secret];
    const keep = ids.flatMap((one) => (one === null ? [] : [`secret://${one}`]));
    for (const entry of row.env) if ('secretRef' in entry) keep.push(entry.secretRef);
    secrets.deleteOwned(tx, 'host', id, by.principal, keep);
  }

  /** It may be another place now, and so may each host behind it. They are asked again (R5348). */
  function forgetFacts(tx: WriteTx, id: string, done = new Set<string>()): void {
    if (done.has(id)) return;
    done.add(id);
    rows.update(tx, id, { capabilities: null, probed_at: null });
    if (done.size > 1) hostChanged(deps, tx, id);
    else deps.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
    for (const next of rows.behind(id)) forgetFacts(tx, next, done);
  }

  return {
    async create(input: HostInput, by: Caller) {
      const settings = { ...DEFAULTS, ...settingsOf(input, home), name: input.name };
      check(settings);
      const id = deps.ids.next('hst');
      await checkRoute(draftRecord(id, settings));
      db.write((tx) => {
        check(settings);
        rows.insert(tx, id, settings);
        store(tx, id, input, undefined, by);
        publishEvent(deps, tx, 'host.created', by.principal, { hostId: id }, entity(id));
        hostChanged(deps, tx, id);
      });
      return id;
    },

    async update({ id, patch, resetNamespace }: HostUpdate, by: Caller) {
      const values = settingsOf(patch, home);
      const changes = (row: HostRow) =>
        Object.entries(COLUMN_OF).flatMap(([field, column]) =>
          values[column] === undefined || values[column] === row[column] ? [] : [field],
        );
      const withoutCore = (row: HostRow) =>
        row.mode === 'remote-core' && values.mode === 'agentless';
      const verify = (row: HostRow) => {
        check({ ...row, ...values }, id);
        const reach =
          changes(row).some((field) => REACH.has(field)) || patch.secretFormId !== undefined;
        const { runs, own } = deps.work.of(id);
        // The way back to the machine that has the runs. Nothing of them is reached from here.
        const astray = row.archived_at === null && links.status(id).error === 'host.place_changed';
        // What the Core of the other copy does goes on there. Its runs only end in this copy.
        if ((reach && runs > 0 && !astray) || (resetNamespace && own > 0))
          throw new KodaError('host.busy');
        // A new name would forget the machine that still works alone, and say nothing about it.
        if (resetNamespace && astray) throw new KodaError('host.place_changed');
        if (withoutCore(row) && deps.holds?.(row)) throw new KodaError('host.autonomy_on');
        return reach || resetNamespace === true;
      };
      const before = rows.get(id);
      verify(before);
      await checkRoute(recordOf({ ...before, ...values } as HostRow));
      const reach = db.write((tx) => {
        const row = rows.get(id);
        const reach = verify(row);
        const changed = changes(row);
        rows.update(tx, id, {
          ...(values as Partial<HostRow>),
          ...(resetNamespace
            ? {
                namespace: newNamespace(deps.random),
                core_state: 'none' as const,
                core_version: null,
                core_link_token_secret: null,
                cleanup_pending: false,
              }
            : {}),
        });
        if (changed.some((field) => PLACE.has(field))) forgetFacts(tx, id);
        store(tx, id, patch, row, by);
        if (resetNamespace) deps.left?.(tx, id, 'namespace_reset');
        else if (withoutCore(row)) deps.left?.(tx, id, 'mode_changed');
        if (patch.env) changed.push('env');
        if (patch.secretFormId) changed.push('secret');
        if (resetNamespace) changed.push('namespace');
        publishEvent(
          deps,
          tx,
          'host.updated',
          by.principal,
          { hostId: before.id, changed },
          entity(id),
        );
        hostChanged(deps, tx, id);
        return reach;
      });
      if (reach) links.edited(id);
      // Whether anybody wants the link may be another answer now.
      links.hold(id).release();
      if (rows.get(id).keep_connected) void links.need(id).catch(() => undefined);
    },
  };
}

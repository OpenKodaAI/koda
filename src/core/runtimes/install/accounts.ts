import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import { agentCliOf } from '@koda/contracts/providers/agent-clis';
import { KodaError } from '../../kernel';
import type { CliAccess } from '../../providers';
import { authorized, changed } from './authority';
import { binding, addLogin, credential, type Login } from './credentials';
import { facts, launch } from './launch';
import type { Discovery } from './detection';
import type { InstallDeps } from './ports';
import type { LoginState } from './login-state';
import { acp } from './acp';

const STOP_BOUND_MS = 5000;

export function accounts(d: InstallDeps, s: Discovery, state: LoginState) {
  const { tested, interactive, pending, epoch, invalidate, save } = state;
  let closed = false;
  let publish: Parameters<CliAccess['bind']>[0] | undefined;
  function expired(id: string) {
    invalidate(id);
    const row = credential(d, id);
    save(row, { signedIn: false, models: 0, listing: [] }, 0);
  }
  async function test(id: string, project: boolean) {
    const gen = epoch.get(id),
      row = credential(d, id),
      start = d.clock.now();
    await s.ensure(row.installation, row.host_id);
    const before = facts(s, row, false);
    const m = s.machine(row.host_id),
      child = d.ids.ulid(),
      scratch = await m.scratch(child);
    try {
      const result = await m.probe(row.runtime, { ...launch(d, s, row, child), cwd: scratch.dir });
      if (
        closed ||
        epoch.get(id) !== gen ||
        facts(s, credential(d, id), false).revision !== before.revision
      )
        throw new KodaError('db.conflict');
      if (d.redactor.containsSecret(JSON.stringify(result)))
        throw new KodaError('runtime.protocol_error');
      save(row, result, d.clock.now() - start);
      if (row.installation.startsWith('acp:'))
        interactive.set(id, result.terminalArgs !== undefined);
      tested.delete(id);
      if (result.signedIn) {
        tested.set(id, {
          at: d.clock.now(),
          revision: facts(s, credential(d, id)).revision,
          listing: result.listing,
          resume: result.resume === true,
        });
        if (project) publish?.(row.connection_id, id, result.listing);
      }
      return result;
    } finally {
      d.redactor.release(`child:${child}`);
      await scratch.close();
    }
  }
  function probe(id: string, project = true) {
    const existing = pending.get(id);
    if (existing) return existing;
    const gen = epoch.get(id);
    const task = test(id, project)
      .catch((error: unknown) => {
        if (
          !closed &&
          gen === epoch.get(id) &&
          error instanceof KodaError &&
          ['runtime.protocol_error', 'runtime.start_timeout', 'runtime.not_installed'].includes(
            error.code,
          )
        ) {
          d.db.write((tx) => {
            const change = tx.conn
              .prepare(
                `update provider_credentials set status='error', last_error=?,last_tested_at=?,updated_at=? where id=? and kind='cli' and (status='untested' or ?='runtime.not_installed')`,
              )
              .run(error.code, d.clock.now(), d.clock.now(), id, error.code);
            if (change.changes) changed(d, tx);
          });
        }
        throw error;
      })
      .finally(() => {
        if (pending.get(id) === task) pending.delete(id);
      });
    pending.set(id, task);
    return task;
  }
  /** Detect, then test the logins that lost this installation while it was missing (R4062). */
  async function detect(kind: InstallKind, host: string | null, path?: string) {
    const result = await s.detect(kind, host, path);
    if (!result.value.installed) return result;
    const lost = d.db.conn
      .prepare<[InstallKind, string | null], string>(
        `select id from provider_credentials where kind='cli' and installation=? and host_id is ?
        and status='error' and last_error='runtime.not_installed'`,
      )
      .pluck()
      .all(kind, host);
    if (!lost.length) return result;
    // A login that cannot be tested yet keeps its error, so the next detection tries again.
    await Promise.allSettled(lost.map((id) => probe(id)));
    return { value: s.view(kind, host), changeSeq: d.feed.head() };
  }
  async function create(
    kind: InstallKind,
    host: string | null,
    isolated: boolean,
    label?: string,
    connection?: string,
  ) {
    const saved = await addLogin(d, s, kind, host, isolated, label, connection);
    try {
      await probe(saved.value.credentialId);
    } catch {
      /* A failed probe must not lose the id of a committed login. */
    }
    return { ...saved, changeSeq: d.feed.head() };
  }
  /** A process writes to its config directory until it exits. A stuck one cannot keep it (R4063). */
  function cleanAfter(stopping: Promise<void>, clean: () => void | Promise<void>) {
    const bound = new Promise<void>((resolve) => {
      const cancel = d.clock.setTimer(STOP_BOUND_MS, resolve);
      const over = () => {
        cancel();
        resolve();
      };
      stopping.then(over, over);
    });
    // Windows refuses to delete files that are still open, so try again after the actual exit.
    void bound
      .then(clean)
      .catch(() => stopping.then(clean))
      .catch(() => {});
  }
  const providers: CliAccess = {
    bind(fn) {
      publish = fn;
    },
    probe,
    expired,
    async quota(id) {
      const row = credential(d, id);
      if (row.runtime !== 'codex') return [];
      const fresh = await ready(row);
      const before = facts(s, fresh);
      const m = s.machine(row.host_id);
      if (!m.quota) return [];
      const child = d.ids.ulid(),
        scratch = await m.scratch(child);
      try {
        const result = await m.quota({ ...launch(d, s, fresh, child), cwd: scratch.dir });
        if (closed || facts(s, credential(d, id)).revision !== before.revision) return [];
        return result;
      } finally {
        await scratch.close();
      }
    },
    async addAgent(name, command, args) {
      return acp(d, s.machine(null)).addAcpAgent(
        { name, command, args },
        { principal: 'local-desktop', clientId: 'in-process' },
      );
    },
    async login(connection, label) {
      const brand = d.db.conn
        .prepare('select brand from provider_connections where id=?')
        .pluck()
        .get(connection);
      const kind = typeof brand === 'string' ? agentCliOf(brand) : undefined;
      if (kind) return create(kind, null, true, label, connection);
      const ids = d.db.conn
        .prepare('select id from acp_agents where connection_id=?')
        .pluck()
        .all(connection);
      if (brand === 'acp' && ids.length === 1 && typeof ids[0] === 'string')
        return create(`acp:acp_${ids[0].slice(4)}`, null, true, label, connection);
      throw new KodaError('provider.subscription_unsupported');
    },
    remove(tx, id) {
      // A restored record can be removed without using its unauthenticated path.
      const row = tx.conn
        .prepare<[string], Login>("select * from provider_credentials where kind='cli' and id=?")
        .get(id);
      const cleanup =
        row?.config_dir && authorized(d, id, binding(row)) ? s.machine(row.host_id) : null;
      d.rowMac.revoke(tx, 'runtime_authorizations', id, 'system');
      tx.afterCommit(() => {
        invalidate(id);
        const stopping = d.loginEnded?.(id, true);
        if (!row || !cleanup) return;
        const clean = () => cleanup.remove(id, row.runtime);
        if (stopping) cleanAfter(stopping, clean);
        else void Promise.resolve(clean()).catch(() => {});
      });
    },
  };
  async function ready(row: Login) {
    await s.ensure(row.installation, row.host_id);
    if (row.status === 'signed-out') throw new KodaError('provider.cli_signed_out');
    const last = tested.get(row.id);
    if (
      !last ||
      last.revision !== facts(s, row, false).revision ||
      d.clock.now() - last.at >= 86400000
    )
      await probe(row.id);
    return credential(d, row.id);
  }
  return {
    providers,
    expired,
    detect,
    probe,
    refresh(id: string) {
      invalidate(id);
      return probe(id);
    },
    create,
    ready,
    tested,
    interactive,
    close: () => {
      closed = true;
    },
  };
}

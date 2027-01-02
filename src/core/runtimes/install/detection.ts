import { idSchema } from '@koda/contracts/schemas/ids';
import type { WriteTx } from '../../db';
import {
  InstallKindSchema,
  type InstallKind,
  type RuntimeEntry,
} from '@koda/contracts/entities/runtime-access';
import { KodaError } from '../../kernel';
import { authorized, changed, digest, sign } from './authority';
import { reviewed } from './acp';
import { loginViews } from './login-views';
import type { LoginState } from './login-state';
import { builtins, compare, family, registry, runtime, setting, type Entry } from './registry';
import type { Executable, InstallDeps, Machine } from './ports';
import { isolatedEnv } from './local';

export const canonicalHost = (id?: string | null) => (!id || id === 'hst_local' ? null : id);
/** What the program itself says it can do decides, never how new it is (L05 §5.3, R5910). */
export function mediationFor(kind: InstallKind, entry: Entry, help: string) {
  if (kind !== 'claude-cli') return entry.mediation;
  if (!help.includes('--permission-prompt-tool')) return 'none';
  if (entry.mediation === 'http-hook' && entry.bridgeTokenVia === 'file') return 'helper';
  return entry.mediation;
}
export function discovery(
  d: InstallDeps,
  local: Machine & { discoverPath(): Promise<void> },
  uninstalled: LoginState['uninstalled'],
) {
  const entries = d.registry ?? registry;
  const definition = (kind: InstallKind) => entries[family(kind)];
  function machine(host: string | null) {
    if (!host) return local;
    const m = d.remote?.(host);
    if (!m) throw new KodaError('host.offline');
    return m;
  }
  const key = (kind: InstallKind, host: string | null) => [host ?? 'hst_local', kind].join('/');
  function kinds(): InstallKind[] {
    const ids = d.db.conn.prepare('select id from acp_agents order by id').pluck().all();
    return [...builtins, ...ids.map((id) => InstallKindSchema.parse('acp:' + String(id)))];
  }
  function disclosure(kind: InstallKind) {
    const e = definition(kind);
    return (
      authorized(d, setting(kind), digest([setting(kind), e.disclosureVersion])) &&
      !!d.db.conn
        .prepare('select 1 from runtime_disclosures where runtime=? and disclosure_version=?')
        .get(runtime(kind), e.disclosureVersion)
    );
  }
  function active(kind: InstallKind) {
    if (definition(kind).blocked) throw new KodaError('runtime.blocked_by_policy');
    if (!disclosure(kind) || d.settings.get(setting(kind)) !== true)
      throw new KodaError('runtime.disclosure_required');
  }
  function view(kind: InstallKind, host: string | null): RuntimeEntry {
    const hostId = idSchema('hst').parse(host ?? 'hst_local');
    const row = d.db.conn
      .prepare<
        [string, string],
        { path: string | null; version: string | null; supported: number }
      >(
        "select case when json_extract(features_json,'$.installed')=0 then null else path end as path,version,supported from runtime_installs where host_id=? and kind=?",
      )
      .get(hostId, kind);
    const entry = definition(kind);
    const platform = host ? d.remote?.(host)?.platform : local.platform;
    const accepted = disclosure(kind),
      blocked = definition(kind).blocked;
    return {
      kind,
      hostId,
      version: row?.version ?? null,
      installed: !!row?.path,
      supported: !blocked && row?.supported === 1,
      flagEnabled: !blocked && accepted && d.settings.get(setting(kind)) === true,
      disclosureAccepted: accepted,
      disclosureVersion: entry.disclosureVersion,
      ...(platform ? { installable: !blocked && !!entry.installCommand[platform] } : {}),
      ...(!kind.startsWith('acp:') ? { loginAvailable: !blocked && entry.login.length > 0 } : {}),
      oneShot:
        !blocked && entry.oneShot && !!cache.get(key(kind, host))?.tested && row?.supported === 1,
      credentials: loginViews(d, kind, host, hostId),
    };
  }
  function selected(kind: InstallKind, host: string | null) {
    const user = d.db.conn
      .prepare(
        "select path from runtime_installs where host_id=? and kind=? and path_source='user'",
      )
      .pluck()
      .get(host ?? 'hst_local', kind);
    return typeof user === 'string' ? user : null;
  }
  function locate(kind: InstallKind, host: string | null, override?: string) {
    const m = machine(host);
    const custom = family(kind) === 'acp' ? reviewed(d, kind.slice(4)) : null;
    const path = override ?? selected(kind, host);
    if (path && !override) requireAuthPath(d, key(kind, host), path);
    // The review of an own agent covers a file of this computer.
    if (custom && host) throw new KodaError('runtime.not_installed');
    const executable = m.executable(path ?? custom?.view.command ?? definition(kind).binary ?? '');
    if (custom && executable.path !== custom.view.command)
      throw new KodaError('runtime.blocked_by_policy');
    return { executable, custom, user: !!path };
  }
  async function inspect(m: Machine, kind: InstallKind, executable: Executable) {
    const e = definition(kind);
    const scratch = await m.scratch(d.ids.ulid());
    try {
      const run = (...args: string[]) =>
        m.run({
          argv: [...(executable.launch ?? ([executable.path] as const)), ...args],
          env: isolatedEnv(m, runtime(kind), scratch.dir),
          cwd: scratch.dir,
        });
      const versionResult = e.binary ? await run(kind === 'grok' ? 'version' : '--version') : null;
      const version =
        versionResult?.code === 0
          ? (/(?:^|\s)(\d+\.\d+\.\d+)(?=\s|$)/m.exec(versionResult.stdout)?.[1] ?? null)
          : null;
      let supported =
        !e.blocked &&
        (!e.binary || (!!version && (!e.minVersion || compare(version, e.minVersion) >= 0)));
      let help = '';
      if (supported && kind === 'claude-cli') {
        const result = await run('--help');
        if (result.code === 0) help = result.stdout;
      }
      if (supported && kind === 'codex') supported = (await run('app-server', '--help')).code === 0;
      const tested = !!version && !!e.maxTestedVersion && compare(version, e.maxTestedVersion) <= 0;
      const mediation = mediationFor(kind, e, help);
      const effort = kind === 'claude-cli' ? help.includes('--effort') : true;
      return { executable, version, supported, mediation, effort, tested };
    } finally {
      await scratch.close();
    }
  }
  const cache = new Map<string, Awaited<ReturnType<typeof inspect>>>();
  /** A verified result covers one executable. Forget it once that executable is replaced or gone. */
  function dropReplaced(kind: InstallKind, host: string | null) {
    const id = key(kind, host),
      current = cache.get(id);
    try {
      if (current && digest(locate(kind, host).executable) === digest(current.executable)) return;
    } catch {
      /* A path that cannot be resolved or is no longer accepted verifies nothing. */
    }
    cache.delete(id);
  }
  function verified(kind: InstallKind, host: string | null) {
    active(kind);
    const location = locate(kind, host);
    const current = cache.get(key(kind, host));
    if (!current || digest(current.executable) !== digest(location.executable))
      throw new KodaError('runtime.not_executable');
    if (!current.supported) throw new KodaError('runtime.version_unsupported');
    return { ...location, ...current };
  }
  async function candidate(m: Machine, kind: InstallKind, host: string | null, override?: string) {
    const look = async () => {
      const name = override ?? selected(kind, host) ?? definition(kind).binary;
      if (name) await m.look?.(name);
    };
    try {
      await look();
      const { executable } = locate(kind, host, override);
      const result = await inspect(m, kind, executable);
      await look();
      if (digest(executable) !== digest(locate(kind, host, override).executable))
        throw new KodaError('runtime.not_executable');
      if (override && !result.supported) throw new KodaError('runtime.version_unsupported');
      return result;
    } catch (error) {
      if (!override && error instanceof KodaError && error.code === 'runtime.not_installed')
        return null;
      throw error;
    }
  }
  async function detect(kind: InstallKind, host: string | null, override?: string) {
    const m = machine(host),
      id = key(kind, host);
    const preferred = override ?? selected(kind, host);
    // The last verified result keeps serving running turns until this one is stored (R4060).
    const result = await candidate(m, kind, host, override).catch((error: unknown) => {
      dropReplaced(kind, host);
      throw error;
    });
    const features = result
      ? {
          installed: true,
          mediation: result.mediation,
          effort: result.effort,
          tested: result.tested,
        }
      : { installed: false };
    const save = (tx: WriteTx) => {
      // Registered first: the commit hooks that follow check the authority of running turns.
      tx.afterCommit(() => (result ? cache.set(id, result) : cache.delete(id)));
      tx.conn
        .prepare(
          'insert or replace into runtime_installs (host_id,kind,path,path_source,version,supported,features_json,platform,detected_at) values(?,?,?,?,?,?,?,?,?)',
        )
        .run(
          host ?? 'hst_local',
          kind,
          result?.executable.path ?? preferred,
          preferred ? 'user' : 'auto',
          result?.version ?? null,
          result?.supported ? 1 : 0,
          JSON.stringify(features),
          m.platform,
          d.clock.now(),
        );
      if (!result) uninstalled(tx, kind, host);
      d.events.append(tx, {
        name: 'runtime.detected',
        principal: 'system',
        payload: { hostId: host, kind },
      });
      return changed(d, tx);
    };
    const changeSeq =
      override && result
        ? await sign(d, id, digest(result.executable.path), save)
        : d.db.write(save);
    return { value: view(kind, host), changeSeq };
  }
  /**
   * Unattended passes read the login shell only for a user who already has a CLI or an account here.
   * They then search the same directories as an explicit detection (R4062).
   */
  async function searchKnown(host: string | null) {
    if (host) return;
    const known = d.db.conn
      .prepare(
        `select 1 from runtime_installs where host_id='hst_local' and json_extract(features_json,'$.installed')=1
        union all select 1 from provider_credentials where kind='cli' and host_id is null limit 1`,
      )
      .get();
    if (known) await local.discoverPath();
  }
  /** Nobody watches the programs of a host. One that was replaced is detected again. */
  async function lookAgain(kind: InstallKind, host: string) {
    const name = selected(kind, host) ?? definition(kind).binary;
    if (name) await machine(host).look?.(name);
    dropReplaced(kind, host);
  }
  async function ensure(kind: InstallKind, host: string | null) {
    active(kind);
    if (host) await lookAgain(kind, host);
    if (!cache.has(key(kind, host))) {
      await searchKnown(host);
      await detect(kind, host);
    }
    return verified(kind, host);
  }
  function supported(kind: InstallKind) {
    return [...cache.entries()].some(([id, result]) => {
      if (!id.endsWith('/' + kind) || !result.supported) return false;
      try {
        const host = canonicalHost(id.slice(0, id.indexOf('/')));
        return digest(locate(kind, host).executable) === digest(result.executable);
      } catch {
        return false;
      }
    });
  }
  return {
    view,
    kinds,
    detect,
    searchKnown,
    verified,
    ensure,
    active,
    machine,
    definition,
    supported,
  };
}
function requireAuthPath(d: InstallDeps, id: string, path: string) {
  if (!authorized(d, id, digest(path))) throw new KodaError('runtime.not_executable');
}
export type Discovery = ReturnType<typeof discovery>;

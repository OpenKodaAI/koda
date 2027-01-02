import { KodaError } from '../../kernel';
import { digest } from './authority';
import { isolatedEnv, overrides } from './local';
import type { Login } from './credentials';
import type { Discovery } from './detection';
import type { InstallDeps, InstallFacts } from './ports';
import type { Entry } from './registry';

export function facts(s: Discovery, row: Login, check = true): InstallFacts {
  const { installation, host_id: hostId, runtime } = row;
  const info = s.verified(installation, hostId);
  if (check && row.status !== 'ok') throw new KodaError('provider.cli_signed_out');
  const e = s.definition(installation);
  const unbridged = s.machine(hostId).unbridged?.() ?? null;
  const bridge = unbridged === null;
  // Without a bridge nothing decides on the calls of Claude Code (L05 §5.14.2 item 6).
  const own = hostId && info.mediation === 'http-hook' ? 'helper' : info.mediation;
  const mediation = !bridge && runtime === 'claude-cli' ? 'none' : own;
  return {
    runtime,
    installation,
    credentialId: row.id,
    connectionId: row.connection_id,
    hostId,
    version: info.version,
    systemLogin: !row.config_dir,
    mediation,
    sandboxed: false,
    bridge,
    unbridged,
    reportsUsage: e.reportsUsage,
    ackVersion: e.fullAccessAckVersion,
    oneShot: e.oneShot && info.tested,
    steer: e.steer,
    effort: info.effort,
    revision: digest([
      info.executable,
      info.custom?.view.reviewHash,
      e,
      row.id,
      row.config_dir,
      row.account,
      hostId,
      ...(bridge ? [] : ['no-bridge']),
    ]),
  };
}
/** What only a program that Koda knows gets: its own variables and its rules for asking. */
function known({ session, googleSignIn }: Entry, env: Record<string, string>) {
  const own = Object.entries(session?.env ?? {});
  for (const [name, value] of own) env[name] = JSON.stringify(value);
  return {
    ...(own.length ? { runtimeEnvKeys: own.map(([name]) => name) } : {}),
    ...(session ? { session } : {}),
    ...(googleSignIn ? { googleSignIn } : {}),
  };
}
export function launch(
  d: InstallDeps,
  s: Discovery,
  row: Login,
  childId: string | null,
  login = false,
) {
  const host = row.host_id,
    m = s.machine(host);
  const { custom, executable } = s.verified(row.installation, host);
  if (row.config_dir !== null && m.directory(row.id, row.runtime, false) !== row.config_dir)
    throw new KodaError('runtime.blocked_by_policy');
  if (custom && (host || (custom.google && (!row.config_dir || login))))
    throw new KodaError('runtime.blocked_by_policy');
  const e = s.definition(row.installation);
  if (login && !custom && !e.login) throw new KodaError('runtime.blocked_by_policy');
  const argv: [string, ...string[]] = [
    ...(executable.launch ?? ([executable.path] as const)),
    ...(custom?.view.args ?? (login ? (e.login ?? []) : e.args)),
  ];
  const env = login
    ? overrides(m.platform, row.runtime, row.config_dir)
    : isolatedEnv(m, row.runtime, row.config_dir);
  if (login) return { argv, env };
  if (!custom) return { argv, env, ...known(e, env) };
  if (childId !== null) Object.assign(env, d.secrets.resolveForSpawn(custom.refs, { childId }));
  return { argv, env, runtimeEnvKeys: custom.view.env };
}

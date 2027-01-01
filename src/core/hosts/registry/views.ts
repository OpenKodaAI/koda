import { sep } from 'node:path';
import type * as z from 'zod';
import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import type { HostMetrics } from '@koda/contracts/entities/host-capabilities';
import type { HostDetailViewSchema, HostViewSchema } from '@koda/contracts/entities/hosts';
import { MANAGED_RUNTIMES } from '@koda/contracts/views/hosts';
import type { LinkStatus } from '../ports';
import { hostStatusOf, type CheckedKey, type KeyCheck, type Target } from '../ssh';
import type { HostRow } from './rows';

/** What the interface sees of a host (L24b §3.2). No secret and no reference to one is in it. */

type HostView = z.infer<typeof HostViewSchema>;
export type HostDetailView = z.infer<typeof HostDetailViewSchema>;

const time = (ms: number) => new Date(ms).toISOString();
/** Absent, because a view has no null for what is not there. */
const at = <K extends string>(name: K, ms: number | null) =>
  (ms === null ? {} : { [name]: time(ms) }) as Partial<Record<K, string>>;

export interface LiveHost {
  status: LinkStatus;
  attempts: number;
  activeRuns: number;
  /** Automations that it fires by itself. */
  installs?: number | undefined;
  /** The kill switch of the host itself is on. */
  killSwitchOn?: boolean | undefined;
  /** Only while it is online. */
  metrics?: HostMetrics | undefined;
}

export function hostView(row: HostRow, live: LiveHost): HostView {
  const { status } = live;
  const sandbox = row.capabilities?.sandbox;
  return {
    id: row.id,
    name: row.name,
    kind: 'ssh',
    address: row.address ?? row.ssh_config_alias ?? '',
    status: hostStatusOf(status.state, live.attempts),
    mode: row.mode,
    linkState: status.state,
    ...at('lastSeenAt', row.last_seen_at),
    ...(status.error ? { error: { key: status.error } } : {}),
    ...(status.via ? { via: HostIdSchema.parse(status.via) } : {}),
    ...(row.core_version === null ? {} : { coreVersion: row.core_version }),
    coreState: row.core_state,
    activeRuns: live.activeRuns,
    ...(live.metrics ? { metrics: live.metrics } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(row.autonomy_ack_version === null
      ? {}
      : {
          autonomy: {
            ...{ enabled: row.autonomy === 'on', bootService: row.boot_service },
            installs: live.installs ?? 0,
          },
        }),
    ...(live.killSwitchOn ? { killSwitchOn: true } : {}),
    ...(row.cleanup_pending ? { cleanupPending: true } : {}),
    ...(row.platform ? { platform: row.platform } : {}),
    ...(row.hidden ? { hidden: true } : {}),
    ...at('archivedAt', row.archived_at),
  };
}

/** This computer. It is always here, so nothing about it is measured. */
export const localView = (row: HostRow, activeRuns: number): HostView => ({
  id: row.id,
  name: row.name,
  kind: 'local',
  status: 'online',
  activeRuns,
});

const envView = (row: HostRow): HostDetailView['env'] =>
  row.env.map((entry) =>
    'value' in entry ? { key: entry.key, value: entry.value } : { key: entry.key, secret: true },
  );

function checkView({ verdict, against }: KeyCheck, home?: string): HostDetailView['keyCheck'] {
  if (!against) return { verdict };
  const { file, line, ...key } = against;
  if (home === undefined || file === undefined || line === undefined)
    return { verdict, against: key };
  const short = file.startsWith(home + sep) ? `~${file.slice(home.length)}` : file;
  return { verdict, against: { ...key, file: short, line } };
}

export function detailView(
  row: HostRow,
  live: LiveHost,
  more: {
    /** Undefined when the user's file cannot be read or leaves no way. */
    proxy?: Target['proxy'] | undefined;
    shown?: CheckedKey | undefined;
    /** Rows of the hosts in front of this one. */
    way?: readonly string[];
    /** The home folder, for a person who may see where the files of this computer are. */
    filesUnder?: string;
    prompt?: HostDetailView['prompt'];
    offered?: HostDetailView['offeredRuntimes'] | undefined;
  },
): HostDetailView {
  const { proxy, shown, prompt, offered = [], way = [], filesUnder } = more;
  const { host_key_alg: alg, host_key_sha256: sha256 } = row;
  return {
    ...hostView(row, live),
    port: row.port,
    ...(row.username === null ? {} : { username: row.username }),
    auth: row.auth,
    ...(row.key_path === null ? {} : { keyPath: row.key_path }),
    secretStored: (row.auth === 'key' ? row.key_passphrase_secret : row.password_secret) !== null,
    ...(row.jump_host_id === null ? {} : { jumpHostId: row.jump_host_id }),
    ...(way.length === 0 ? {} : { jumpHostIds: way.map((id) => HostIdSchema.parse(id)) }),
    transport: row.transport,
    ...(row.ssh_config_alias === null ? {} : { sshConfigAlias: row.ssh_config_alias }),
    ...(proxy ? { proxyCommand: proxy } : {}),
    ...(alg && sha256
      ? { hostKey: { alg, sha256, ...at('confirmedAt', row.host_key_confirmed_at) } }
      : {}),
    ...(shown
      ? {
          shownKey: { alg: shown.alg, sha256: shown.sha256 },
          keyCheck: checkView(shown.check, filesUnder),
        }
      : {}),
    ...(prompt ? { prompt } : {}),
    ...(row.default_dir === null ? {} : { defaultDir: row.default_dir }),
    concurrency: row.concurrency,
    env: envView(row),
    agentForwarding: row.agent_forwarding,
    keepConnected: row.keep_connected,
    ...(row.capabilities ? { capabilities: row.capabilities } : {}),
    managedRuntimes: MANAGED_RUNTIMES.flatMap((kind) => {
      const { [kind]: given } = row.managed_runtimes;
      return given ? [{ kind, version: given.version, consentedAt: time(given.consentedAt) }] : [];
    }),
    offeredRuntimes: offered,
    ...(row.autonomy_webhook_base === null ? {} : { webhookBase: row.autonomy_webhook_base }),
    maxOfflineDays: row.autonomy_max_offline_days,
    orphanDays: row.autonomy_orphan_days,
    envelopePct: row.autonomy_envelope_pct,
    devicePath: row.autonomy_device_path,
    createdAt: time(row.created_at),
    updatedAt: time(row.updated_at),
  };
}

import { isAbsolute, join, posix } from 'node:path';
import type { KodaInputs } from '@koda/contracts/rpc';
import { KodaError } from '../../kernel';
import type { HostSettings, StoredEnv } from './rows';

/** Turns what a person typed into columns, and refuses what cannot work (L24b §3.1, §3.4). */

export type HostInput = KodaInputs['hosts']['create']['host'];
export type HostUpdate = KodaInputs['hosts']['update'];
export type HostPatch = HostUpdate['patch'];
/** References of the form that came with the call, by the names of its fields. */
export type FormRefs = Readonly<Record<string, string>>;

export const invalid = (field: string) => new KodaError('host.invalid', { params: { field } });
export const idOfRef = (ref: string) => ref.replace(/^secret:\/\//, '');

export const COLUMN_OF = {
  name: 'name',
  address: 'address',
  port: 'port',
  username: 'username',
  auth: 'auth',
  keyPath: 'key_path',
  jumpHostId: 'jump_host_id',
  transport: 'transport',
  sshConfigAlias: 'ssh_config_alias',
  defaultDir: 'default_dir',
  concurrency: 'concurrency',
  mode: 'mode',
  agentForwarding: 'agent_forwarding',
  keepConnected: 'keep_connected',
} as const satisfies Partial<Record<keyof HostInput, keyof HostSettings>>;

/** The columns that a patch changes, except `env`. A field that is absent stays as it is. */
export function settingsOf(input: HostInput | HostPatch, home: string): Partial<HostSettings> {
  const { keyPath, defaultDir } = input;
  const key = keyPath?.startsWith('~/') ? join(home, keyPath.slice(2)) : keyPath;
  if (key && !isAbsolute(key)) throw invalid('keyPath');
  // The host may run another system than this computer.
  if (defaultDir && !posix.isAbsolute(defaultDir) && !/^[A-Za-z]:[\\/]/.test(defaultDir))
    throw invalid('defaultDir');
  const values = { ...input, keyPath: key };
  return Object.fromEntries(
    Object.entries(COLUMN_OF).flatMap(([field, column]) => {
      const value = values[field as keyof typeof COLUMN_OF];
      return value === undefined ? [] : [[column, value]];
    }),
  );
}

export function envOf(
  input: NonNullable<HostInput['env']>,
  stored: StoredEnv,
  refs: FormRefs,
): StoredEnv {
  if (new Set(input.map(({ key }) => key)).size !== input.length) throw invalid('env');
  const kept = new Map(stored.map((one) => [one.key, 'secretRef' in one ? one : undefined]));
  // Another secret of the vault must not reach a host because somebody knows its name.
  const own = new Set<string>();
  for (const one of kept.values()) if (one) own.add(one.secretRef);
  return input.map((entry) => {
    if ('value' in entry) return entry;
    if ('secretRef' in entry) {
      if (!own.has(entry.secretRef)) throw invalid('env');
      return entry;
    }
    const given = refs[`env_${entry.key}`];
    const one = given === undefined ? kept.get(entry.key) : { key: entry.key, secretRef: given };
    if (!one) throw invalid('env');
    return one;
  });
}

import type { Principal } from '@koda/contracts/principal';
import type { RemoteConfig } from '@koda/contracts/entities/remote';
import type { SettingKey } from '@koda/contracts/settings';
import type { ReachConfig } from './addresses';

/** The settings of L24 §2.6 as this module uses them. Their types and ranges are L26's. */
export interface RemoteValues extends ReachConfig {
  enabled: boolean;
  keepAwake: boolean;
  /** Null: until somebody removes the device. */
  deviceLifetimeDays: number | null;
}
export interface RemoteSettings {
  read(): RemoteValues;
  /** Writes what is named: all of it or nothing. */
  write(change: Partial<RemoteValues>, by: Principal): Promise<void>;
}

export const SETTING_KEYS = {
  enabled: 'remote.enabled',
  reach: 'remote.reach',
  port: 'remote.port',
  publicOrigin: 'remote.publicOrigin',
  tunnelClientHeader: 'remote.tunnelClientHeader',
  relayUrl: 'remote.relay.url',
  keepAwake: 'remote.keepAwake',
  deviceLifetimeDays: 'remote.deviceLifetimeDays',
} as const satisfies Record<keyof RemoteValues, SettingKey>;

/** What `remote.configure` names and what differs, without the rest. */
export function changesOf(old: RemoteValues, input: RemoteConfig): Partial<RemoteValues> {
  const entries = Object.entries(input).filter(
    ([key, value]) => value !== undefined && value !== old[key as keyof RemoteConfig],
  );
  return Object.fromEntries(entries) as Partial<RemoteValues>;
}
export const sameServer = (a: ReachConfig | undefined, b: ReachConfig): boolean =>
  a !== undefined &&
  a.reach === b.reach &&
  a.port === b.port &&
  a.publicOrigin === b.publicOrigin &&
  a.tunnelClientHeader === b.tunnelClientHeader &&
  a.relayUrl === b.relayUrl;

import type { JsonValue, SettingsReadFilter } from '../../db';
import { settingDefault } from './entries';
import type { CoveredReader } from './reader';

/**
 * The read filter the kernel's settings repository applies to `guardrails.*` (L09 §2.5, L03
 * §5.14; adv-m3 tools #2): a stored row is read through the verified reader (MAC and version, else
 * its reset narrowed by the last verified value), an absent row as its default narrowed by any
 * overlay row. Every module that reads a `guardrails.*` key through `k.settings` (denylist, sandbox
 * reads, approval expiry, audit retention) therefore never honours a row changed after the load.
 */
export function coveredSettingsFilter(reader: CoveredReader): SettingsReadFilter {
  const parse = (text: string): JsonValue | undefined => {
    try {
      return JSON.parse(text) as JsonValue;
    } catch {
      return undefined;
    }
  };
  return {
    covers: (key) => key.startsWith('guardrails.'),
    read(key, raw) {
      const dflt = settingDefault(key);
      const row =
        raw === undefined
          ? reader.absent('settings', { key, value: dflt })
          : reader.effective('settings', { key, value: raw });
      const text = row?.value;
      // Revoked, or nothing usable: the caller falls back to the registry default.
      if (typeof text !== 'string') return undefined;
      if (raw === undefined && text === dflt) return undefined;
      return parse(text);
    },
  };
}

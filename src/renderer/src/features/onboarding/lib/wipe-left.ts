import type { OutputOf } from '@/services';
import { webLink } from '@/shared/lib/web-link';

/** One thing that "Delete everything" could not delete or take back (L02 §5.11). */
export interface Left {
  key: string;
  text: 'host' | 'hook' | 'access' | 'server' | 'copy' | 'login' | 'wake' | 'keychain' | 'file';
  name: string;
  integrationId?: string;
  url?: string;
}
type AuditRow = OutputOf<'audit.list'>['items'][number];

const OF_THE_SYSTEM: Record<string, Left['text']> = {
  'loginItem.remove': 'login',
  'power.cancelAllWakes': 'wake',
  'vault.anchorDelete': 'keychain',
};
const OF_A_STEP: Record<string, Left['text']> = {
  hosts: 'host',
  integrations: 'access',
  mcp: 'server',
  workspace: 'copy',
  delete: 'file',
};

function textOf(step: string, target: string): Left['text'] | undefined {
  if (step === 'os') return OF_THE_SYSTEM[target];
  if (step === 'revoke') return target.startsWith('hook:') ? 'hook' : 'access';
  return OF_A_STEP[step];
}

/** The rows of the wipe that made this database. A step that only ended work says nothing here. */
export function leftAfterWipe(rows: readonly AuditRow[]): Left[] {
  const results = rows.find(({ name }) => name === 'storage.wiped')?.payload['results'];
  if (!Array.isArray(results)) return [];
  return results.flatMap((value: unknown, index): Left[] => {
    if (typeof value !== 'object' || value === null) return [];
    const row = value as Record<string, unknown>;
    const word = (key: string) => (typeof row[key] === 'string' ? row[key] : undefined);
    const target = word('target') ?? '';
    const text = row['ok'] === false ? textOf(word('step') ?? '', target) : undefined;
    if (!text) return [];
    const integrationId = word('integrationId');
    const url = webLink(word('revokeUrl'));
    return [
      {
        ...{ key: `${index}:${target}`, text, name: target },
        ...(integrationId === undefined ? {} : { integrationId }),
        ...(url === undefined ? {} : { url }),
      },
    ];
  });
}

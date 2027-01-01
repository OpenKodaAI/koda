import type { TFunction } from 'i18next';
import type { HostOwedView } from '@/services';

/** What a host keeps, as text that a person can print. Names and addresses, never a value. */
export function owedText(
  name: string,
  owed: HostOwedView | null,
  t: TFunction<'hosts'>,
  asked = true,
): string {
  const lines = [name, t(asked ? 'wipe.left' : 'wipe.unknown', { name })];
  const part = (title: string, items: string[]) => {
    if (items.length > 0) lines.push('', title, ...items.map((item) => `- ${item}`));
  };
  if (owed) {
    if (owed.lastSyncAt) lines.push(`${t('sync.last')} ${owed.lastSyncAt}`);
    part(
      t('owed.automations'),
      owed.uninstalls.map((one) => one.name),
    );
    part(
      t('owed.credentials'),
      owed.vaultRefs.map(({ vendor, ref, rotateUrl }) => and(vendor ?? ref, rotateUrl)),
    );
    part(
      t('owed.grants'),
      owed.oauthGrants.map((one) => and(`${one.vendor} · ${one.accountLabel}`, one.manualUrl)),
    );
    if (owed.adminUndo) lines.push('', t('cleanup.undo', { name }), owed.adminUndo);
  }
  return `${lines.join('\n')}\n`;
}
const and = (what: string, url: string | undefined) => (url ? `${what}: ${url}` : what);

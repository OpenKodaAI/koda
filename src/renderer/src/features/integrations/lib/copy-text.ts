import { toast } from '@/design-system/primitives';
import { i18n } from '@/shared/i18n';

/** Puts a text that is no secret on the clipboard and says so. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title: i18n.t('core.copied', { ns: 'integrations' }) });
  } catch {
    toast({ title: i18n.t('core.copyFailed', { ns: 'integrations' }), tone: 'danger' });
  }
}

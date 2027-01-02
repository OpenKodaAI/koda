import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Link, toast } from '@/design-system/primitives';
import type { CatalogueItem, ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { httpsLink } from '../lib/connection';

/** One console of Google serves these four entries. */
const atGoogle: ReadonlySet<string> = new Set([
  'gmail',
  'google-calendar',
  'google-drive',
  'youtube',
]);

interface Props {
  integration: CatalogueItem;
  method: ConnectMethod;
  /** A browser sign-in that needs no app of one's own is open too. */
  optional: boolean;
}
type Step = NonNullable<ConnectMethod['setup']>[number];

function useCopy() {
  const { t } = useTranslation('integrations');
  return async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: t('core.copied') });
    } catch {
      toast({ title: t('core.copyFailed'), tone: 'danger' });
    }
  };
}

/** The way to an app of one's own at the vendor, with every value that its console asks for. */
export function AppSetup({ integration, method, optional }: Props) {
  const { t } = useTranslation('integrations');
  const name = atGoogle.has(integration.id) ? 'Google' : integration.name;
  const title = t('core.own.title', { name });
  return (
    <section className="flex flex-col gap-3 text-sm">
      <p className="text-fg-secondary">
        {t(optional ? 'core.own.optional' : 'core.own.intro', { name })}
      </p>
      <ol aria-label={title} className="flex flex-col gap-4">
        {method.setup?.map((step, index) => (
          <li key={step.text.key} className="flex gap-3">
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-control text-xs text-fg-secondary tabular-nums"
            >
              {index + 1}
            </span>
            <StepBody step={step} manifest={method.manifest} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function StepBody({ step, manifest }: { step: Step; manifest?: string }) {
  const { t } = useTranslation('integrations');
  const copy = useCopy();
  const link = httpsLink(step.link);
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
      <p>{translateMessage(step.text)}</p>
      {link ? (
        <Link href={link.href} external>
          {t('core.open', { host: link.host })}
        </Link>
      ) : null}
      {step.copy?.map((value) => (
        <div
          key={value}
          className="flex w-full items-center gap-2 rounded-md bg-inset py-1 pr-1 pl-2.5"
        >
          <code className="min-w-0 flex-1 text-xs wrap-anywhere select-text">{value}</code>
          <IconButton size="sm" label={t('core.copyValue', { value })} onClick={() => copy(value)}>
            <Copy strokeWidth={1.75} />
          </IconButton>
        </div>
      ))}
      {step.manifest && manifest ? (
        <Button size="sm" variant="secondary" onClick={() => copy(manifest)}>
          {t('core.manifest')}
        </Button>
      ) : null}
    </div>
  );
}

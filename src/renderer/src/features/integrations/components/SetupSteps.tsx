import { ArrowUpRight, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, CodeText, IconButton } from '@/design-system/primitives';
import type { ConnectMethod } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { copyText } from '../lib/copy-text';
import { fillPage } from '../lib/setup';
import { httpsLink } from '../lib/connection';

type Step = NonNullable<ConnectMethod['setup']>[number];

interface Props {
  steps: readonly Step[];
  /** Called with the click that opens a page of the service. */
  onOpen: () => void;
}

/** What to do at the service, each step with its page: nobody has to read a manual (L16 §5.1.1). */
export function SetupSteps({ steps, onOpen }: Props) {
  const { t } = useTranslation('integrations');
  const numbered = steps.length > 1;
  return (
    <ol aria-label={t('setup.title')} className="flex flex-col gap-4">
      {steps.map((step, index) => (
        <li key={step.text.key} className="flex gap-3">
          {numbered ? (
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-control text-xs text-fg-secondary tabular"
            >
              {index + 1}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2.5">
            <p className="text-base text-fg-secondary">{translateMessage(step.text)}</p>
            {step.copy ? <Values values={step.copy} /> : null}
            {step.page ? <OpenPage page={step.page} onOpen={onOpen} /> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function OpenPage({ page, onOpen }: { page: string; onOpen: () => void }) {
  const { t } = useTranslation('integrations');
  const host = httpsLink(page.replace(/[?#].*$/, ''))?.host.replace(/^www\./, '');
  if (!host) return null;
  return (
    <Button
      variant="secondary"
      iconRight={<ArrowUpRight strokeWidth={1.75} />}
      onClick={(event) => {
        const link = fillPage(page, event.currentTarget.form);
        if (!link) return;
        onOpen();
        window.open(link, '_blank', 'noopener,noreferrer');
      }}
    >
      {t('core.open', { host })}
    </Button>
  );
}

function Values({ values }: { values: readonly string[] }) {
  const { t } = useTranslation('integrations');
  return (
    <ul className="flex w-full flex-col gap-1">
      {values.map((value) => (
        <li key={value} className="flex min-w-0 items-center gap-1">
          <CodeText className="min-w-0 truncate select-text">{value}</CodeText>
          <IconButton
            size="sm"
            label={t('setup.copy', { value })}
            onClick={() => void copyText(value)}
          >
            <Copy strokeWidth={1.75} />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

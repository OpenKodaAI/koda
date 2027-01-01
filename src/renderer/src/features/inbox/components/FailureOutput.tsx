import { useTranslation } from 'react-i18next';

/** The error output of a failure, as the Core redacted it. */
export function FailureOutput({ text }: { text: string }) {
  const { t } = useTranslation('inbox');
  return (
    <div className="overflow-hidden rounded-2xl bg-danger-soft">
      <p className="px-4 pt-3 text-xs text-danger">{t('failure.output')}</p>
      <pre className="px-4 pt-1.5 pb-3.5 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg-secondary">
        {text}
      </pre>
    </div>
  );
}

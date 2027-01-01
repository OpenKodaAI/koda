import { useTranslation } from 'react-i18next';

/** The error output of a failure, as the Core redacted it. */
export function FailureOutput({ text }: { text: string }) {
  const { t } = useTranslation('inbox');
  return (
    <div className="overflow-hidden rounded-lg border border-danger-line">
      <p className="border-b border-danger-line bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger">
        {t('failure.output')}
      </p>
      <pre className="bg-inset px-3 py-2.5 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg-secondary">
        {text}
      </pre>
    </div>
  );
}

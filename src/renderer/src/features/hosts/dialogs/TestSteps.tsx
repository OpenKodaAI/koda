import { Check, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export type TestResult = OutputOf<'hosts.test'>['value'];

/** Each step of a test, up to the one that failed. */
export function TestSteps({ result }: { result: TestResult }) {
  const { t } = useTranslation('hosts');
  // The form is longer than the dialog, and the button is below it.
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.scrollIntoView({ block: 'nearest' }), [result]);
  const failed = result.steps.find(({ ok }) => !ok);
  const first = failed?.errorCode === 'host.untrusted_key';
  return (
    <section ref={box} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
      <p role="status" className="text-sm text-fg">
        {t(!failed ? 'test.passed' : first ? 'test.newKey' : 'test.failed')}
      </p>
      <ol className="flex flex-col gap-1">
        {result.steps.map((step, index) => (
          <li key={index} className="flex items-start gap-2 text-xs">
            {step.ok ? (
              <Check
                aria-label={t('test.ok')}
                strokeWidth={1.75}
                className="mt-0.5 size-3.5 shrink-0 text-success"
              />
            ) : (
              <X
                aria-label={t('test.notOk')}
                strokeWidth={1.75}
                className={`mt-0.5 size-3.5 shrink-0 ${first ? 'text-warning' : 'text-danger'}`}
              />
            )}
            <span className="min-w-0 flex-1 text-fg-secondary">
              {t(`test.steps.${step.id}`)}
              {step.errorCode ? (
                <span className="block text-fg">{translateMessage({ key: step.errorCode })}</span>
              ) : null}
              {step.detail ? (
                <span className="block text-fg-muted">{translateMessage(step.detail)}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-fg-muted tabular-nums">
              {t('test.ms', { count: step.ms })}
            </span>
          </li>
        ))}
      </ol>
      {result.hostKey ? (
        <p className="text-xs break-all text-fg-muted">
          {t('test.key')}{' '}
          <span className="font-mono text-fg-secondary">
            {result.hostKey.alg} {result.hostKey.sha256}
          </span>
        </p>
      ) : null}
    </section>
  );
}

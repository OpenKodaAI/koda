import { translateMessage } from '@/shared/i18n/translate-message';
import { CircleCheck, CircleX, Wrench } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { collapse, useVariants } from '@/design-system/motion';
import type { McpTestResult } from '../lib/mcp';

export interface McpTestResultViewProps {
  result: Exclude<McpTestResult, { needsConsent: true }> | null;
}

/** Inline outcome of "Test connection": discovered tools, or the error. */
export function McpTestResultView({ result }: McpTestResultViewProps) {
  const { t } = useTranslation('integrations');
  const variants = useVariants(collapse);

  return (
    <AnimatePresence initial={false}>
      {result ? (
        <motion.div
          key={result.ok ? 'ok' : 'error'}
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="overflow-hidden"
          aria-live="polite"
        >
          {result.ok ? (
            <div className="rounded-lg border border-success-line bg-success-soft p-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck strokeWidth={1.75} className="size-4" />
                {t('mcpDialog.testOk', { ms: result.latencyMs, count: result.tools.length })}
              </p>
              <ul className="mt-2 flex flex-col gap-1">
                {result.tools.map((tool) => (
                  <li key={tool.name} className="flex items-center gap-2 text-xs">
                    <Wrench strokeWidth={1.75} className="size-3 shrink-0 text-fg-muted" />
                    <span className="font-mono text-fg">{tool.name}</span>
                    <span className="truncate text-fg-muted">{tool.description}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-lg border border-danger-line bg-danger-soft p-3 text-sm">
              <CircleX strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-danger" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-danger">{t('mcpDialog.testFailed')}</span>
                <span className="font-mono text-xs text-fg-secondary">
                  {translateMessage(result.error.message)}
                </span>
                {result.logTail.length > 0 ? (
                  <>
                    <span aria-hidden className="mt-2 text-xs text-fg-muted">
                      {t('mcpDialog.testSaid')}
                    </span>
                    <pre
                      role="region"
                      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard scrolls it
                      tabIndex={0}
                      aria-label={t('mcpDialog.testSaid')}
                      className="mt-1 max-h-40 overflow-auto font-mono text-xs break-words whitespace-pre-wrap text-fg-secondary"
                    >
                      {result.logTail.join('\n')}
                    </pre>
                  </>
                ) : null}
              </div>
            </div>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

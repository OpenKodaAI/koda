import { useState } from 'react';
import type { ToolCall } from '@/domain';
import {
  Button,
  ComingSoon,
  Dialog,
  KeyValue,
  Skeleton,
  type KeyValueItem,
} from '@/design-system/primitives';
import { reasonKey, useQuery, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { formatBytes, formatDuration } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useBlocksT } from '../use-blocks-t';

type Record = OutputOf<'toolCalls.get'>;
type StepId = Record['stepId'];
const PAGE_BYTES = 65_536;
const MONO =
  'max-h-80 overflow-auto rounded-md border border-line bg-inset px-3 py-2 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg-secondary';

/** The record of one tool call (L08 §3.1): what was asked, who allowed it, and all it answered. */
export function ToolCallDetails({ call, close }: { call: ToolCall; close: () => void }) {
  const { t } = useBlocksT();
  const stepId = call.id as StepId;
  const { data, status, error, refetch } = useQuery('toolCalls.get', { stepId });
  return (
    <Dialog
      open
      size="lg"
      title={call.label}
      {...(call.target
        ? { description: <span className="font-mono text-xs break-all">{call.target}</span> }
        : {})}
      closeLabel={t('common:actions.close')}
      onOpenChange={(open) => !open && close()}
    >
      {data ? (
        <Facts record={data} />
      ) : status === 'loading' ? (
        <Skeleton lines={5} />
      ) : (
        <ComingSoon errorKey={error?.code} onRetry={() => void refetch()} />
      )}
    </Dialog>
  );
}

function Facts({ record }: { record: Record }) {
  const { t, i18n } = useBlocksT();
  const dates = useDates();
  const { timings, decision, decisionReason, exitCode, errorCode, args, resultBytes } = record;
  const { startedAt, endedAt } = timings;
  const took = startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : undefined;
  const why = decisionReason ? translateMessage({ key: reasonKey(decisionReason) }) : '';
  const rows: KeyValueItem[] = [
    { label: t('call.tool'), value: record.toolName, mono: true },
    { label: t('call.state'), value: t(`call.status.${record.status}`) },
    ...(decision ? [{ label: t('call.decision'), value: t(`call.decided.${decision}`) }] : []),
    { label: t('call.asked'), value: dates.dateTime(timings.requestedAt) },
    ...(took === undefined
      ? []
      : [
          {
            label: t('call.took'),
            value: took < 1000 ? `${took} ms` : formatDuration(took / 1000),
          },
        ]),
    ...(exitCode === null ? [] : [{ label: t('call.exitCode'), value: exitCode }]),
  ];
  const input = args && typeof args === 'object' && Object.keys(args).length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <KeyValue items={rows} divided />
        {why ? <p className="pt-1 text-xs text-fg-secondary">{why}</p> : null}
        {errorCode ? (
          <p className="pt-1 text-sm text-danger">{t(errorCode, { ns: 'errors' })}</p>
        ) : null}
      </div>
      {input ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-fg-muted">{t('call.input')}</h3>
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable text must be reachable by keyboard */}
          <pre tabIndex={0} aria-label={t('call.input')} className={MONO}>
            {JSON.stringify(args, null, 2)}
          </pre>
        </section>
      ) : null}
      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-fg-muted">
          {t('call.output')}
          {resultBytes ? ` · ${formatBytes(resultBytes, i18n.language)}` : null}
        </h3>
        {resultBytes ? (
          <Output stepId={record.stepId} offset={0} />
        ) : (
          <p className="text-sm text-fg-muted">
            {t(endedAt ? 'call.noOutput' : 'call.outputLater')}
          </p>
        )}
      </section>
    </div>
  );
}

/** One page of the output, and the next one below it when the reader asks for it. */
function Output({ stepId, offset }: { stepId: StepId; offset: number }) {
  const { t } = useBlocksT();
  const [more, setMore] = useState(false);
  const page = useQuery('toolCalls.output', { stepId, offset, limit: PAGE_BYTES });
  if (!page.data)
    return page.status === 'loading' ? (
      <Skeleton lines={3} />
    ) : (
      <ComingSoon errorKey={page.error?.code} onRetry={() => void page.refetch()} />
    );
  const { text, nextOffset } = page.data;
  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable text must be reachable by keyboard */}
      <pre tabIndex={0} aria-label={t('call.output')} className={MONO}>
        {text}
      </pre>
      {nextOffset === null ? null : more ? (
        <Output stepId={stepId} offset={nextOffset} />
      ) : (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setMore(true)}>
          {t('call.more')}
        </Button>
      )}
    </>
  );
}

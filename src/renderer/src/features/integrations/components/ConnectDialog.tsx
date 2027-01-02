import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toKodaError } from '@/services/integrations';
import type { ConnectMethod, ConnectMode, MessageRef } from '@/services/integrations';
import { Button, Dialog, Link, Skeleton, ComingSoon } from '@/design-system/primitives';
import { useIntegrationViews, type CatalogueItem } from '@/services/integrations';
import { runCommand, useDataLayer } from '@/services/data/hooks';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useIntegrations } from '../store';
import type { PostgresDraft } from '../lib/postgres';
import { openConnection } from '../lib/connection';
import { receiveFlow, terminal, type FlowEvent } from '../lib/flow';
import { REPORT_URL } from '../lib/report';
import { refreshIntegrations, setMembers } from '../lib/commands';
import { ConnectionProgress } from './ConnectionProgress';
import { MethodForm } from './MethodForm';
import { ConnectSuccessStep } from './ConnectSuccessStep';

function failureText(id: string, message: MessageRef) {
  return translateMessage(
    id === 'postgres' && message.key === 'rpc.invalid_input'
      ? { key: 'integrations.database.invalid' }
      : message,
  );
}

function cancel(flowId: string) {
  void runCommand('integrations.cancelConnect', { flowId }).catch(() => {});
}

export function ConnectDialog() {
  const { connectId, connectMode, openConnect, hostFlowId } = useIntegrations();
  const integration = useIntegrationViews().data?.find((item) => item.id === connectId);
  if (!integration) return null;
  return (
    <ConnectionDialog
      key={JSON.stringify([connectId, connectMode, hostFlowId])}
      integration={integration}
      mode={connectMode}
      hostFlowId={hostFlowId}
      close={() => openConnect(null)}
    />
  );
}

interface Failure {
  text: string;
  /** The attempt itself failed, so a person may want to tell somebody. */
  report?: boolean;
}

interface Props {
  integration: CatalogueItem;
  mode: ConnectMode;
  hostFlowId?: string;
  close: () => void;
}
function completion(
  event: FlowEvent | undefined,
  integration: CatalogueItem,
  query: ReturnType<typeof useIntegrationViews>,
  refreshing: boolean,
) {
  const done = event?.state === 'completed' ? event : undefined;
  // A failed refresh can retain the pre-reconnect account in the query cache.
  const waiting = refreshing || query.refetching || query.status === 'loading';
  const account =
    done && !waiting && query.status === 'ready'
      ? integration.accounts.find((row) => row.id === done.accountId)
      : undefined;
  return { done, account, waiting };
}

function ConnectionDialog({ integration, mode, hostFlowId, close }: Props) {
  const { t } = useTranslation('integrations');
  const layer = useDataLayer();
  const active = useRef<AbortController | undefined>(undefined);
  const live = useRef<string | undefined>(hostFlowId);
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState(false);
  const [flowId, setFlowId] = useState<string | undefined>(hostFlowId);
  const [event, setEvent] = useState<FlowEvent>();
  const [failure, setFailure] = useState<Failure>();
  const [picked, setPicked] = useState<string[]>();
  const query = useIntegrationViews();
  const { refetch, error } = query;
  useEffect(() => {
    active.current = new AbortController();
    return () => {
      active.current?.abort();
      const pending = live.current;
      // A strict-mode effect replay retains the same dialog and must not cancel its host flow.
      if (pending)
        queueMicrotask(() => {
          if (active.current?.signal.aborted) cancel(pending);
        });
    };
  }, []);
  useEffect(() => {
    if (!flowId) return;
    return layer.subscribeStream(
      'integrations.connectFlow',
      { flowId },
      receiveFlow((next) => {
        if (active.current?.signal.aborted || live.current !== flowId) return;
        setEvent(next);
        if (!terminal(next)) return;
        live.current = undefined;
        if (next.state === 'completed') {
          setFlowId(undefined);
          setRefreshing(true);
          refreshIntegrations(integration.id);
          void refetch().finally(() => setRefreshing(false));
          return;
        }
        if (next.state === 'interrupted') cancel(flowId);
        setFailure(
          next.state === 'failed'
            ? { text: failureText(integration.id, next.error.message), report: true }
            : { text: t(next.state === 'cancelled' ? 'core.cancelled' : 'core.failedFlow') },
        );
        setFlowId(undefined);
      }),
    );
  }, [flowId, layer, t, refetch, integration.id]);
  const start = async (method: ConnectMethod, form: HTMLFormElement, database?: PostgresDraft) => {
    setPending(true);
    setFailure(undefined);
    setEvent(undefined);
    try {
      const signal = active.current?.signal;
      const result = await openConnection(integration.id, mode, method, form, signal, database);
      if (signal?.aborted) {
        cancel(result.flowId);
        return;
      }
      live.current = result.flowId;
      setFlowId(result.flowId);
    } catch (caught) {
      const { messageRef } = toKodaError(caught);
      setFailure({ text: failureText(integration.id, messageRef), report: true });
    } finally {
      setPending(false);
    }
  };
  const { done, account, waiting } = completion(event, integration, query, refreshing);
  const finish = async () => {
    if (!account) return;
    if (picked) {
      setPending(true);
      const saved = await setMembers(integration.id, account.id, picked);
      setPending(false);
      if (!saved) return;
    }
    close();
  };
  const { name } = integration;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={
        done ? t('connect.successTitle', { name }) : t(`connect.titles.${mode.kind}`, { name })
      }
      size="md"
      stay={!!flowId}
      closeLabel={t('common:actions.close')}
      footer={
        done ? (
          <Button variant="primary" loading={pending} disabled={!account} onClick={finish}>
            {t('common:actions.done')}
          </Button>
        ) : flowId ? (
          <Button variant="ghost" onClick={close}>
            {t('common:actions.cancel')}
          </Button>
        ) : undefined
      }
    >
      {failure ? (
        <div className="flex flex-col gap-1 text-sm">
          <p role="alert" className="text-danger">
            {failure.text}
          </p>
          {failure.report && integration.verification === 'unverified' ? <ReportHint /> : null}
        </div>
      ) : null}
      {done ? (
        <div className="flex flex-col gap-3">
          <CompletionNotice done={done} />
          {account ? (
            <ConnectSuccessStep
              account={account}
              picked={picked ?? account.agentIds}
              onPickedChange={setPicked}
            />
          ) : waiting ? (
            <Skeleton lines={2} />
          ) : (
            <ComingSoon errorKey={error?.code ?? 'core.unavailable'} onRetry={refetch} />
          )}
        </div>
      ) : flowId ? (
        <ConnectionProgress flowId={flowId} event={event} brand={integration.brand} name={name} />
      ) : hostFlowId ? null : (
        <MethodForm integration={integration} mode={mode} start={start} pending={pending} />
      )}
    </Dialog>
  );
}

/** Nobody has confirmed the entry with a real account: that matters only once it fails (L16 §5.2). */
function ReportHint() {
  const { t } = useTranslation('integrations');
  return (
    <p className="text-fg-muted">
      {t('core.unconfirmed')}{' '}
      <Link href={REPORT_URL} external>
        {t('core.report')}
      </Link>
    </p>
  );
}

function CompletionNotice({ done }: { done: Extract<FlowEvent, { state: 'completed' }> }) {
  const { t } = useTranslation('integrations');
  return (
    <>
      {' '}
      {done.notice ? <p role="status">{translateMessage(done.notice)}</p> : null}
      {done.tools?.length ? (
        <p>
          {t('core.tools')} ·{' '}
          {done.tools
            .filter((tool) => tool.state === 'approved')
            .map((tool) => tool.name)
            .join(', ')}
        </p>
      ) : null}
    </>
  );
}

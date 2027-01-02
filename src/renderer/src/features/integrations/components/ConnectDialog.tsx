import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toKodaError } from '@/services/integrations';
import type { ConnectMethod, ConnectMode, MessageRef } from '@/services/integrations';
import { Button, Dialog, Skeleton, ComingSoon } from '@/design-system/primitives';
import { useIntegrationViews, type CatalogueItem } from '@/services/integrations';
import { runCommand, useDataLayer } from '@/services/data/hooks';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useIntegrations } from '../store';
import { openConnection } from '../lib/connection';
import { receiveFlow, terminal, type FlowEvent } from '../lib/flow';
import { refreshIntegrations, setMembers } from '../lib/commands';
import { ConnectionProgress } from './ConnectionProgress';
import { ConnectingStep } from './ConnectingStep';
import { MethodForm, type StartExtras } from './MethodForm';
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
  const { connectId, connectMode, openConnect, hostFlowId, direct } = useIntegrations();
  const integration = useIntegrationViews().data?.find((item) => item.id === connectId);
  if (!integration) return null;
  return (
    <ConnectionDialog
      key={JSON.stringify([connectId, connectMode, hostFlowId])}
      integration={integration}
      mode={connectMode}
      hostFlowId={hostFlowId}
      direct={direct}
      close={() => openConnect(null)}
    />
  );
}

interface Props {
  integration: CatalogueItem;
  mode: ConnectMode;
  hostFlowId?: string;
  direct: boolean;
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

function ConnectionDialog({ integration, mode, hostFlowId, direct, close }: Props) {
  const { t } = useTranslation('integrations');
  const layer = useDataLayer();
  const active = useRef<AbortController | undefined>(undefined);
  const live = useRef<string | undefined>(hostFlowId);
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState(false);
  /** `open`: the press still has to begin the sign-in. `used`: it did, and the form was not seen. */
  const [press, setPress] = useState<'open' | 'used' | 'done'>(direct ? 'open' : 'done');
  const begun = useRef(false);
  const [flowId, setFlowId] = useState<string | undefined>(hostFlowId);
  const [event, setEvent] = useState<FlowEvent>();
  const [failure, setFailure] = useState<string>();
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
        setPress('done');
        setFailure(
          next.state === 'failed'
            ? failureText(integration.id, next.error.message)
            : t(next.state === 'cancelled' ? 'core.cancelled' : 'core.failedFlow'),
        );
        setFlowId(undefined);
      }),
    );
  }, [flowId, layer, t, refetch, integration.id]);
  const fail = (error: unknown) =>
    setFailure(failureText(integration.id, toKodaError(error).messageRef));
  const start = async (method: ConnectMethod, form: HTMLFormElement, extras?: StartExtras) => {
    if (begun.current) return;
    begun.current = true;
    setPress((now) => (now === 'open' ? 'used' : 'done'));
    setPending(true);
    setFailure(undefined);
    setEvent(undefined);
    try {
      const signal = active.current?.signal;
      const result = await openConnection(integration.id, mode, method, form, signal, extras);
      if (signal?.aborted) {
        cancel(result.flowId);
        return;
      }
      live.current = result.flowId;
      setFlowId(result.flowId);
    } catch (caught) {
      fail(caught);
      setPress('done');
    } finally {
      begun.current = false;
      setPending(false);
    }
  };
  /** Ends a sign-in that began by itself, and shows what else there is. */
  const otherWay = () => {
    if (flowId) cancel(flowId);
    live.current = undefined;
    setFlowId(undefined);
    setEvent(undefined);
    setPress('done');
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
      closeLabel={t('common:actions.close')}
      footer={
        done ? (
          <Button variant="primary" loading={pending} disabled={!account} onClick={finish}>
            {t('common:actions.done')}
          </Button>
        ) : flowId ? (
          <>
            {press === 'used' ? (
              <Button variant="ghost" className="mr-auto" onClick={otherWay}>
                {t('connect.otherWay')}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={close}>
              {t('common:actions.cancel')}
            </Button>
          </>
        ) : undefined
      }
    >
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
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
        <>
          {press === 'used' ? <ConnectingStep name={name} brand={integration.brand} /> : null}
          <div className={press === 'used' ? 'hidden' : undefined}>
            <MethodForm
              integration={integration}
              mode={mode}
              start={start}
              fail={fail}
              pending={pending}
              direct={press === 'open'}
            />
          </div>
        </>
      )}
    </Dialog>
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

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { runCommand, useStream, useConnection, errorCode } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { AuthEvent } from '../../lib/mcp-stream';
import { McpAuthClient } from './McpAuthClient';

function finished(event: AuthEvent) {
  return ['failed', 'completed', 'denied', 'cancelled', 'timed-out'].includes(event.state);
}

interface FlowProps {
  flowId: string;
  finish: (completed?: boolean) => void;
}
function AuthFlow({ flowId, finish }: FlowProps) {
  const { t } = useTranslation('integrations');
  const [event, setEvent] = useState<AuthEvent>({ state: 'discovering' });
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(false);
  useStream('mcp.authFlow', { flowId }, (frame) => {
    if (frame.type === 'items') {
      const last = frame.items.at(-1) as AuthEvent | undefined;
      if (!last) return;
      setIssue('');
      setEvent(last);
      if (finished(last)) finish(last.state === 'completed');
    }
    if (frame.type === 'end' && frame.reason !== 'shutdown') {
      setEnded(true);
      finish();
    }
  });
  async function send(command: 'mcp.confirmAuthIssuer' | 'mcp.cancelAuth') {
    setBusy(true);
    try {
      await runCommand(command, { flowId });
      if (command === 'mcp.cancelAuth') {
        finish();
        setEvent({ state: 'cancelled' });
      }
    } catch (error) {
      const key = errorCode(error);
      setIssue(key ? translateMessage({ key }) : t('mcpManage.failed'));
    } finally {
      setBusy(false);
    }
  }
  if (ended && !finished(event)) return <p role="status">{t('mcpManage.ended')}</p>;
  return (
    <div className="flex flex-col gap-3 text-sm wrap-anywhere">
      <p role="status">{t('mcpManage.auth-' + event.state)}</p>
      {event.state === 'confirming-issuer' && (
        <>
          <h3>{t('mcpManage.site')}</h3>
          <span>{t('mcpManage.serverOrigin')}</span>
          <code>{event.serverOrigin}</code>
          <span>{t('mcpManage.issuerOrigin')}</span>
          <code>{event.issuerOrigin}</code>
          {event.reason === 'private_origin' && (
            <p role="alert" className="text-warning">
              {t('common:mcp.oauth.private_issuer_risk')}
            </p>
          )}
          <Button disabled={busy} onClick={() => void send('mcp.confirmAuthIssuer')}>
            {t('common:actions.confirm')}
          </Button>
        </>
      )}
      {event.state === 'needs-client' && (
        <>
          <code>{event.issuerOrigin}</code>
          <McpAuthClient flowId={flowId} />
        </>
      )}
      {event.state === 'failed' && <p role="alert">{translateMessage(event.error.message)}</p>}
      {issue && <p role="alert">{issue}</p>}
      {!finished(event) && (
        <Button disabled={busy} onClick={() => void send('mcp.cancelAuth')}>
          {t('mcpManage.cancelAuth')}
        </Button>
      )}
    </div>
  );
}

export function McpAuth({ id, onCompleted }: { id: string; onCompleted?: () => void }) {
  const { t } = useTranslation('integrations');
  const { state, capabilities } = useConnection();
  const active = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const [flowId, setFlowId] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const finish = useCallback(
    (completed = false) => {
      if (!active.current) return;
      active.current = undefined;
      if (completed) onCompleted?.();
    },
    [onCompleted],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current)
        void runCommand('mcp.cancelAuth', { flowId: active.current }).catch(() => {});
    };
  }, []);
  async function start() {
    setBusy(true);
    try {
      const flow = await runCommand('mcp.startAuth', { serverId: id });
      if (!mounted.current) {
        await runCommand('mcp.cancelAuth', flow);
        return;
      }
      active.current = flow.flowId;
      setFlowId(flow.flowId);
    } catch (error) {
      const key = errorCode(error);
      setIssue(key ? translateMessage({ key }) : t('mcpManage.failed'));
    } finally {
      setBusy(false);
    }
  }
  if (capabilities && !capabilities.has('mcp.authFlow')) return <p>{t('common:coming_soon')}</p>;
  return (
    <>
      {state !== 'ready' && <p>{t('mcpManage.offline')}</p>}
      {issue && <p role="alert">{issue}</p>}
      {flowId ? (
        <AuthFlow flowId={flowId} finish={finish} />
      ) : (
        <Button loading={busy} disabled={state !== 'ready'} onClick={() => void start()}>
          {t('mcpManage.signIn')}
        </Button>
      )}
    </>
  );
}

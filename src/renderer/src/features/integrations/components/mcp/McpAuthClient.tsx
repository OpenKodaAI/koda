import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import { runCommand, errorCode } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { submitMcpValue } from '../../lib/mcp-secret';

export function McpAuthClient({ flowId }: { flowId: string }) {
  const { t } = useTranslation('integrations');
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState('');
  const [clientId, setClientId] = useState('');
  const field = useRef<HTMLInputElement>(null);
  async function send() {
    const input = field.current;
    if (!input || !clientId.trim() || pending) return;
    setPending(true);
    setIssue('');
    try {
      const secretFormId = input.value ? await submitMcpValue(input, flowId) : undefined;
      if (!input.isConnected) return;
      await runCommand('mcp.provideAuthClient', {
        flowId,
        clientId: clientId.trim(),
        ...(secretFormId && { secretFormId }),
      });
    } catch (error) {
      const key = errorCode(error);
      setIssue(key ? translateMessage({ key }) : t('mcpManage.failed'));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('mcpManage.clientId')}>
        <Input
          disabled={pending}
          autoComplete="off"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
        />
      </Field>
      <Field label={t('mcpManage.clientSecret')}>
        <Input disabled={pending} ref={field} type="password" autoComplete="off" />
      </Field>
      {issue && <p role="alert">{issue}</p>}
      <Button loading={pending} disabled={!clientId.trim()} onClick={() => void send()}>
        {t('common:actions.confirm')}
      </Button>
    </div>
  );
}

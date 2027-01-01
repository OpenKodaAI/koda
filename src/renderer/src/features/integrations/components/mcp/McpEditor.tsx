import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';
import { errorMessage, runCommand, useConnection } from '@/services';
import type { MessageRef } from '@/domain';
import { translateMessage } from '@/shared/i18n/translate-message';
import { isDraftComplete, toDraft, type McpDraft, type McpTestResult } from '../../lib/mcp';
import { collectForms } from '../../lib/mcp-secret';
import { McpServerForm } from '../McpServerForm';
import { McpTestResultView } from '../McpTestResultView';
import { McpConsent } from './McpConsent';
import { McpRuntimeHelp } from './McpRuntimeHelp';

type Props = {
  initial: McpDraft;
  onClose: () => void;
} & (
  | { serverId?: never; expectedConfigHash?: never }
  | { serverId: string; expectedConfigHash: string }
);
function testState(result?: McpTestResult) {
  return {
    review: result && 'needsConsent' in result ? result : undefined,
    completed: result && 'ok' in result ? result : null,
  };
}
const lacks = (error?: MessageRef) => error?.key.replace(/^errors\./, '') === 'mcp.runtime_missing';
export function McpEditor({ initial, serverId, expectedConfigHash, onClose }: Props) {
  const { t } = useTranslation('integrations');
  const { state, capabilities } = useConnection();
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState<'test' | 'save'>();
  const [issue, setIssue] = useState('');
  const [refused, setRefused] = useState<MessageRef>();
  const [result, setResult] = useState<McpTestResult>();
  const submitted = useRef(new WeakMap<HTMLInputElement, string>());
  const form = useRef<HTMLFormElement>(null);
  const { review, completed } = testState(result);
  // The review of a package or an image needs its program, so saving can end here too.
  const missing = [refused, completed?.ok === false ? completed.error.message : undefined].find(
    lacks,
  );
  const save = serverId ? 'mcp.updateServer' : 'mcp.createServer';
  const ready = isDraftComplete(draft) && state === 'ready' && !pending;
  function clear() {
    setResult(undefined);
    setIssue('');
    setRefused(undefined);
  }
  async function submit(action: 'test' | 'save') {
    const node = form.current;
    if (!node || !ready) return;
    setPending(action);
    clear();
    try {
      const forms = await collectForms(node, submitted.current, serverId);
      if (!forms) return setIssue(t('mcpManage.fields'));
      if (!node.isConnected) return;
      const payload = toDraft(draft, forms);
      if (action === 'test') {
        setResult(
          await runCommand('mcp.testDraft', {
            draft: payload,
            ...(review && { confirmedHash: review.configHash }),
          }),
        );
        return;
      }
      if (serverId)
        await runCommand('mcp.updateServer', {
          id: serverId,
          expectedConfigHash,
          patch:
            payload.transport === 'stdio'
              ? { ...payload, cwd: payload.cwd ?? null, hostId: payload.hostId ?? null }
              : payload,
        });
      else await runCommand('mcp.createServer', payload);
      if (node.isConnected) onClose();
      if (!serverId) toast({ tone: 'success', title: t('toast.mcpAdded', { name: payload.name }) });
    } catch (error) {
      const said = errorMessage(error);
      setRefused(said);
      setIssue(said ? translateMessage(said) : t('mcpManage.failed'));
    } finally {
      setPending(undefined);
    }
  }
  if (capabilities && !capabilities.has(save)) return <p>{t('common:coming_soon')}</p>;
  return (
    <form
      noValidate
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        void submit('save');
      }}
      onInput={(e) => {
        const input = e.target;
        if (input instanceof HTMLInputElement && input.type === 'password') {
          submitted.current.delete(input);
          clear();
        }
      }}
    >
      <fieldset disabled={!!pending} className="flex min-w-0 flex-col gap-4">
        <McpServerForm
          draft={draft}
          onChange={(next) => {
            submitted.current = new WeakMap();
            setDraft(next);
            clear();
          }}
        />
        {review && <McpConsent summary={review.consentSummary} />}
        <McpTestResultView result={completed} />
        {issue && (
          <p className="text-danger" role="alert">
            {issue}
          </p>
        )}
        {missing && (
          <McpRuntimeHelp
            error={missing}
            {...(draft.transport === 'stdio' && { hostId: draft.hostId })}
          />
        )}
        {state !== 'ready' && <p role="status">{t('mcpManage.offline')}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {!serverId && (
            <Button
              className="mr-auto"
              loading={pending === 'test'}
              disabled={!ready || capabilities?.has('mcp.testDraft') === false}
              onClick={() => void submit('test')}
            >
              {review
                ? t('mcpManage.confirmTest')
                : t(pending === 'test' ? 'mcpDialog.testing' : 'mcpDialog.test')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={!ready} loading={pending === 'save'}>
            {t(serverId ? 'common:actions.save' : 'mcpDialog.add')}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

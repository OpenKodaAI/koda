import { useTranslation } from 'react-i18next';
import type { AcpAgent } from './installations';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { runCommand } from '@/services';
import { useRuntimeAction } from './use-runtime-action';

interface AcpReviewProps {
  agent: AcpAgent;
  onClose: () => void;
  onChanged: () => void;
}
export function AcpReview({ agent, onClose, onChanged }: AcpReviewProps) {
  const { t } = useTranslation('providers');
  const { pending, failure, run } = useRuntimeAction();
  const trust = () =>
    run(
      async () => {
        const saved = await runCommand('runtimes.trustAcpAgent', {
          id: agent.id,
          reviewHash: agent.reviewHash,
        });
        if (saved.trusted)
          await runCommand('runtimes.detect', { kind: `acp:${saved.id}` }).catch(() =>
            toast({ tone: 'danger', title: t('runtime.detectFailed') }),
          );
      },
      () => {
        onClose();
        onChanged();
      },
    );
  return (
    <Dialog
      open
      title={t('runtime.trustTitle', { name: agent.name })}
      closeLabel={t('common:actions.close')}
      onOpenChange={() => {
        if (!pending) onClose();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" loading={pending} onClick={() => void trust()}>
            {t('runtime.trust')}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-warning">{t('runtime.trustHint')}</p>
      <dl className="flex flex-col gap-2 text-xs text-fg-muted">
        <dt>{t('runtime.command')}</dt>
        <dd className="font-mono break-all whitespace-pre-wrap text-fg">
          {JSON.stringify(agent.command)}
        </dd>
        {agent.registryId && (
          <>
            <dt>{t('runtime.registryId')}</dt>
            <dd className="break-all text-fg">{agent.registryId}</dd>
          </>
        )}
        <dt>{t('runtime.args')}</dt>
        <dd className="font-mono break-all whitespace-pre-wrap text-fg">
          {JSON.stringify(agent.args)}
        </dd>
        <dt>{t('runtime.env')}</dt>
        <dd className="font-mono break-all text-fg">{JSON.stringify(agent.env)}</dd>
        <dt>{t('runtime.digest')}</dt>
        <dd className="font-mono break-all text-fg">{agent.reviewHash}</dd>
      </dl>
      {failure && (
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
      )}
    </Dialog>
  );
}

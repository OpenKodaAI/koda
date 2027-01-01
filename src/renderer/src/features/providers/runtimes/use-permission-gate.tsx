import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PermissionMode } from '@/domain';
import { Button, Dialog } from '@/design-system/primitives';
import { errorCode, runCommand } from '@/services';
import { GuaranteeRows, RuntimeIdentity } from './RuntimeGuarantee';
import { useRuntimeAction } from './use-runtime-action';
import { useRuntimePolicy, type RuntimePolicy, type RuntimeTarget } from './use-runtime-policy';

export function usePermissionGate(
  target: RuntimeTarget,
  current: PermissionMode,
  onChange: (mode: PermissionMode) => void,
  dirty = false,
) {
  const { t } = useTranslation('providers');
  const policy = useRuntimePolicy(target);
  const { view, caps, local } = policy;
  const [review, setReview] = useState<string>();
  const identity = JSON.stringify([
    target.agentId,
    target.sessionId,
    target.hostId,
    view?.target,
    view?.runtime,
    current,
  ]);
  const full = view?.fullAccess;
  const reason = (mode: PermissionMode) => {
    if (dirty) return t('policy.saveFirst');
    if (policy.reason) return policy.reason;
    if (caps && !caps.permissionModes.includes(mode)) return t('policy.unsupported');
    if (mode !== 'full-access') return;
    if (!local) return t('policy.desktop');
    if (
      full?.ackRequired &&
      (!full.ackVersion || !full.uncovered?.length || view?.runtime === 'native')
    )
      return t('policy.unavailable');
  };
  const choose = (mode: PermissionMode) => {
    if (reason(mode)) return;
    if (mode === 'full-access' && full?.ackRequired) setReview(identity);
    else onChange(mode);
  };
  const close = () => setReview(undefined);
  const dialog =
    review === identity && !dirty && view ? (
      <FullAccessReview
        key={identity}
        policy={policy}
        current={current}
        onClose={close}
        onAccept={() => {
          close();
          onChange('full-access');
          void policy.refresh();
        }}
      />
    ) : null;
  const needsReview = current === 'full-access' && !!full?.ackRequired && !reason('full-access');
  return { policy, reason, choose, dialog, needsReview };
}

interface ReviewProps {
  policy: RuntimePolicy;
  current: PermissionMode;
  onClose: () => void;
  onAccept: () => void;
}
function FullAccessReview({ policy, current, onClose, onAccept }: ReviewProps) {
  const { t } = useTranslation('providers');
  const { run, pending, failure } = useRuntimeAction();
  const { view, target, caps } = policy;
  if (!view) return null;
  const { ackVersion, uncovered } = view.fullAccess;
  const enabled =
    !!ackVersion &&
    !!uncovered?.length &&
    !policy.reason &&
    policy.local &&
    caps?.permissionModes.includes('full-access');
  const accept = () => {
    if (!enabled || !ackVersion || !uncovered) return;
    void run(async () => {
      const { agentId, sessionId } = target;
      try {
        await runCommand('runtimes.acknowledgeFullAccess', {
          target: sessionId ? { agentId, sessionId } : target,
          rows: uncovered,
          ackVersion,
        });
      } catch (error) {
        if (errorCode(error) === 'runtime.ack_stale') await policy.refresh();
        throw error;
      }
    }, onAccept);
  };
  return (
    <Dialog
      open
      title={t('policy.title')}
      onOpenChange={() => {
        if (!pending) onClose();
      }}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t('policy.keep', { mode: t('common:permission.' + current) })}
          </Button>
          <Button variant="primary" disabled={!enabled} loading={pending} onClick={accept}>
            {t('policy.use')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <RuntimeIdentity view={view} />
        <GuaranteeRows rows={uncovered ?? []} />
        <p className="text-fg-secondary">{t('policy.limits')}</p>
        {failure && (
          <p role="alert" className="text-danger">
            {failure}
          </p>
        )}
      </div>
    </Dialog>
  );
}

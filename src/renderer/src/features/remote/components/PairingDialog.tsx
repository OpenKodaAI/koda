import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton, toast } from '@/design-system/primitives';
import { runCommand, useCommand, useStream, type PairingProgress } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { FIRST_SCOPES, HOST_SCOPES, type DeviceScope, type Lifetime } from '../lib/text';
import { ClaimedStep } from './ClaimedStep';
import { CodeStep } from './CodeStep';

type Started = Awaited<ReturnType<ReturnType<typeof useCommand<'remote.pairing.start'>>['run']>>;

export interface PairProps {
  /** When the connection ends, unless the person says otherwise. */
  days: Lifetime;
  /** A device of this host, and not of this computer (L24b §5.18.1). */
  host?: { id: `hst_${string}`; name: string } | undefined;
}
/** Opens the pairing dialog. A code exists only while the dialog is open. */
export function PairButton({ days, host, disabled }: PairProps & { disabled: boolean }) {
  const { t } = useTranslation('remote');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon={<Plus strokeWidth={1.75} />}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {host ? t('pair.hostButton', { name: host.name }) : t('pair.button')}
      </Button>
      {open ? <PairingDialog days={days} host={host} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Code, then the six digits with Allow and Deny, then the end (L24 §4.2, §5.4). */
export function PairingDialog({ days, host, onClose }: PairProps & { onClose: () => void }) {
  const { t } = useTranslation('remote');
  const first = host ? HOST_SCOPES : FIRST_SCOPES;
  const { run, error, state } = useCommand('remote.pairing.start');
  const [started, setStarted] = useState<Started>();
  const [progress, setProgress] = useState<PairingProgress>();
  const [scopes, setScopes] = useState<DeviceScope[]>([...first]);
  const [lifetime, setLifetime] = useState(days);
  const approve = useCommand('remote.pairing.approve');
  const reject = useCommand('remote.pairing.reject');
  const asked = useRef(false);

  const start = async () => {
    setProgress(undefined);
    setStarted(
      await run({
        ...{ scopes: [...first], expiresInDays: days },
        ...(host ? { hostId: host.id } : {}),
      }),
    );
  };
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one code when the dialog opens
  }, []);

  const pairingId = started?.pairingId;
  const now = progress?.pairingId === pairingId ? progress : undefined;
  const claimed = now?.state === 'claimed';
  const over = now && !claimed && now.state !== 'open' ? now.state : undefined;
  const close = () => {
    // A code that nobody answers must not stay valid after the dialog is gone.
    if (pairingId && !over)
      void runCommand('remote.pairing.reject', { pairingId }).catch(() => undefined);
    onClose();
  };
  const allow = async () => {
    if (!pairingId) return;
    const device = await approve.run({
      pairingId,
      sasConfirmed: true,
      scopes,
      expiresInDays: lifetime,
    });
    if (!device) return;
    toast({ tone: 'success', title: t('pair.done', { name: device.name }) });
    onClose();
  };
  const refused = error ?? approve.error ?? reject.error;
  return (
    <Dialog
      open
      onOpenChange={close}
      title={t(claimed ? 'pair.compareTitle' : host ? 'pair.hostTitle' : 'pair.title', {
        name: host?.name ?? '',
      })}
      description={t(claimed ? 'pair.compareText' : 'pair.text')}
      busy={approve.state === 'pending'}
      closeLabel={t('common:actions.close')}
      footer={
        claimed && pairingId ? (
          <>
            <Button
              variant="ghost"
              loading={reject.state === 'pending'}
              onClick={() => void reject.run({ pairingId })}
            >
              {t('pair.deny')}
            </Button>
            <Button
              variant="primary"
              loading={approve.state === 'pending'}
              onClick={() => void allow()}
            >
              {t('pair.allow')}
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={close}>
            {t('common:actions.cancel')}
          </Button>
        )
      }
    >
      {pairingId ? <Follow key={pairingId} pairingId={pairingId} onProgress={setProgress} /> : null}
      <div className="flex flex-col gap-4">
        {refused ? (
          <p role="alert" className="text-sm text-danger">
            {translateMessage(refused.messageRef)}
          </p>
        ) : null}
        {over || error ? (
          <div className="flex flex-col items-start gap-3">
            {over ? (
              <p role="status" className="text-sm text-fg-secondary">
                {t(`pair.over.${over}`)}
              </p>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              loading={state === 'pending'}
              onClick={() => void start()}
            >
              {t('pair.again')}
            </Button>
          </div>
        ) : claimed ? (
          <ClaimedStep
            progress={now}
            scopes={scopes}
            {...(host ? { offered: HOST_SCOPES } : {})}
            onScopes={setScopes}
            lifetime={lifetime}
            onLifetime={setLifetime}
          />
        ) : started ? (
          <CodeStep qr={started.qr} url={started.url} expiresAt={started.expiresAt} />
        ) : (
          <Skeleton lines={4} />
        )}
      </div>
    </Dialog>
  );
}

/** Subscribes only once there is a code. */
function Follow({
  pairingId,
  onProgress,
}: {
  pairingId: PairingProgress['pairingId'];
  onProgress: (progress: PairingProgress) => void;
}) {
  useStream('remote.pairing.result', { pairingId: pairingId as `pai_${string}` }, (frame) => {
    const last = frame.type === 'items' ? frame.items.at(-1) : undefined;
    if (last) onProgress(last as PairingProgress);
  });
  return null;
}

import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import { useCommand, useQuery, type HostDetailView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useHostName } from '../hooks/use-hosts';
import { isWarning, keyMode } from '../lib/key-mode';
import { giveFocusBack } from '../lib/questions';

type Against = NonNullable<NonNullable<HostDetailView['keyCheck']>['against']>;
interface Key {
  alg: string;
  sha256: string;
}
function Fingerprint({ title, value, place }: { title: string; value: Key; place?: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg border border-line bg-surface p-3">
      <h4 className="text-xs font-medium text-fg-muted">{title}</h4>
      <p className="text-xs text-fg-secondary">{value.alg}</p>
      <p className="font-mono text-xs break-all text-fg">{value.sha256}</p>
      {place ? <p className="text-xs wrap-anywhere text-fg-muted">{place}</p> : null}
    </div>
  );
}

export interface HostQuestionProps {
  /** The host that the question is about. */
  id: string;
  /** The host that the person wants to reach. It is behind the other one, or the same. */
  target: string;
  open: boolean;
  onClose: () => void;
  onYes: () => void;
}

/**
 * The key of a host, before anything is sent to it (L24b §5.3). The Core says what is wrong with it.
 * A new key is compared with what the host says of itself. For a key that changed both are shown,
 * and trust is never the first button. A key that the user's own file forbids gets no such button.
 * A key that comes while the dialog is open asks for a comparison of its own first (R5429).
 */
export function HostKeyDialog({ id: at, target, open, onClose, onYes }: HostQuestionProps) {
  const { t } = useTranslation('hosts');
  const nameOf = useHostName();
  const id = at as `hst_${string}`;
  const { data, status, refetch } = useQuery('hosts.get', { id });
  const trust = useCommand('hosts.trustKey');
  const look = useCommand('hosts.test');
  const name = data?.name ?? nameOf(at);
  const mode = data && keyMode(data);
  const warns = mode !== undefined && isWarning(mode);
  const loud = warns || mode === 'revoked';
  const shown = data?.shownKey;
  const against = data?.keyCheck?.against;
  const busy = trust.state === 'pending' || look.state === 'pending';
  // The key that the person compares. The host can show another one at any time.
  const [compared, setCompared] = useState<Key>();
  if (shown && !compared) setCompared(shown);
  const swapped = !busy && compared && shown && compared.sha256 !== shown.sha256;
  const accept = async () => {
    if (shown && !swapped && (await trust.run({ id, sha256: shown.sha256 }))) onYes();
  };
  const again = async () => {
    if (!(await look.run({ target: { id } }))) return;
    await refetch();
    // The person asked for this look, so what it brings is the first one they compare.
    setCompared(undefined);
  };
  const place = (key: Against | undefined) =>
    key?.file && key.line !== undefined
      ? t('key.place', { file: key.file, line: key.line })
      : undefined;
  const line = place(against);
  const failed = trust.error ?? look.error;
  const title = t(mode ? `key.title.${mode}` : 'key.title.unseen', { name });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      onCloseAutoFocus={giveFocusBack}
      size={warns ? 'lg' : 'md'}
      busy={busy}
      title={
        loud ? (
          <span className="flex items-center gap-2 text-danger">
            <TriangleAlert aria-hidden strokeWidth={1.75} className="size-5 shrink-0" />
            {title}
          </span>
        ) : (
          title
        )
      }
      description={mode ? t(`key.text.${mode}`) : undefined}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant={loud ? 'primary' : 'ghost'} onClick={onClose}>
            {t(loud ? 'key.stayOut' : 'common:actions.cancel')}
          </Button>
          {mode === 'revoked' || mode === 'unseen' ? (
            <Button
              variant="secondary"
              loading={look.state === 'pending'}
              onClick={() => void again()}
            >
              {t('key.again')}
            </Button>
          ) : swapped ? (
            <Button variant="secondary" onClick={() => setCompared(shown)}>
              {t('key.compareAgain')}
            </Button>
          ) : mode ? (
            <Button
              variant={warns ? 'danger' : 'primary'}
              loading={trust.state === 'pending'}
              onClick={() => void accept()}
            >
              {t(warns ? 'key.trustChanged' : 'key.trustNew')}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {at === target ? null : (
          <p className="text-xs text-fg-secondary">
            {t('onTheWay', { name, target: nameOf(target) })}
          </p>
        )}
        {data ? null : status === 'loading' ? (
          <Skeleton lines={2} />
        ) : (
          <p role="alert" className="text-xs text-danger">
            {t('detailsFailed')}
          </p>
        )}
        {swapped ? (
          <p role="alert" className="text-xs text-danger">
            {t('key.swapped')}
          </p>
        ) : null}
        {shown ? (
          <div className="flex flex-col gap-3 sm:flex-row">
            {swapped ? <Fingerprint title={t('key.before')} value={compared} /> : null}
            {warns && against ? (
              <Fingerprint
                title={t(`key.from.${against.from}`)}
                value={against}
                {...(line ? { place: line } : {})}
              />
            ) : null}
            <Fingerprint title={t(warns || swapped ? 'key.now' : 'key.shown')} value={shown} />
          </div>
        ) : null}
        {mode === 'revoked' ? (
          <p className="text-xs wrap-anywhere text-fg-secondary">
            {line ? t('key.revokedLine', { place: line }) : null} {t('key.revokedWay')}
          </p>
        ) : null}
        {mode === 'new' || mode === 'known' || warns ? (
          <>
            <p className="text-xs text-fg-muted">{t('key.compare')}</p>
            <p className="rounded-md bg-inset px-2 py-1.5 font-mono text-xs break-all text-fg-secondary">
              ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub
            </p>
          </>
        ) : null}
        {failed ? (
          <p role="alert" className="text-xs text-danger">
            {translateMessage(failed.messageRef)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

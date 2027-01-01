import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, toast } from '@/design-system/primitives';
import { useCommand, useQuery, type HostDetailView } from '@/services';
import { AUTONOMY_ACK_VERSION, ORPHAN_ACK_VERSION } from '@/services/limits';
import { translateMessage } from '@/shared/i18n/translate-message';
import { draftErrors, draftOf, shareMax, toCommand, type AutonomyDraft } from './autonomy-draft';
import { AutonomyFields } from './AutonomyFields';

export interface AutonomyDialogProps {
  host: HostDetailView;
  /** The host lost its key. Turning it on again makes a new one, so the risk is read again. */
  again?: boolean;
  onClose: () => void;
}
const RISKS = ['keys', 'runs', 'stop', 'lease', 'orphan', 'dump'] as const;

/** Turns "Run on its own" on, or changes it. The risk comes before everything else (L24b §5.33.1). */
export function AutonomyDialog({ host, again = false, onClose }: AutonomyDialogProps) {
  const { t } = useTranslation('hosts');
  const form = useId();
  const command = useCommand('hosts.setAutonomy');
  const [opened] = useState(() => ({ draft: draftOf(host), on: host.autonomy?.enabled === true }));
  const [draft, setDraft] = useState(opened.draft);
  const [asked, setAsked] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [orphanAgreed, setOrphanAgreed] = useState(false);
  const [checked, setChecked] = useState(false);
  const { name } = host;
  const on = host.autonomy?.enabled === true;
  // A newer statement counts as a new question, and only the Core knows which one was answered.
  const asks = !on || again || asked;
  const asksOrphan = draft.orphanNever && (asks || !opened.draft.orphanNever);
  const status = useQuery('hosts.autonomyStatus', { id: host.id as `hst_${string}` });
  const share = shareMax(host, status.data?.shareLeftPct);
  const errors = draftErrors(draft, share);
  const missing = (asks && !agreed) || (asksOrphan && !orphanAgreed);
  const change = (patch: Partial<AutonomyDraft>) => setDraft((now) => ({ ...now, ...patch }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (errors.length > 0 || missing) return;
    const done = await command.run({
      ...toCommand(draft, opened.on && !again ? opened.draft : undefined),
      id: host.id as `hst_${string}`,
      ...(asks ? { ackVersion: AUTONOMY_ACK_VERSION } : {}),
      ...(asksOrphan ? { orphanAckVersion: ORPHAN_ACK_VERSION } : {}),
    });
    if (!done) return;
    toast({ tone: 'success', title: t(on && !again ? 'autonomy.saved' : 'autonomy.on', { name }) });
    onClose();
  };
  const refused = command.error;
  const unread = refused?.code === 'host.autonomy_ack_required';
  if (unread && !asked) setAsked(true);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      busy={command.state === 'pending'}
      title={t(on && !again ? 'autonomy.editTitle' : 'autonomy.title', { name })}
      description={t(again ? 'autonomy.againText' : 'autonomy.text', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button type="submit" form={form} variant="primary" loading={command.state === 'pending'}>
            {t(on && !again ? 'autonomy.save' : 'autonomy.turnOn')}
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => void submit(event)}
      >
        {asks ? (
          <section className="flex flex-col gap-3 rounded-md bg-warning-soft p-3">
            <h3 className="text-sm font-medium text-fg">{t('autonomy.riskTitle')}</h3>
            <ul className="flex list-disc flex-col gap-1.5 pl-4 text-xs text-fg-secondary">
              {RISKS.map((risk) => (
                <li key={risk}>{t(`autonomy.risk.${risk}`, { name })}</li>
              ))}
            </ul>
            <Checkbox
              label={t('autonomy.agree')}
              checked={agreed}
              aria-invalid={checked && !agreed}
              onCheckedChange={(next) => setAgreed(next === true)}
            />
          </section>
        ) : null}
        <AutonomyFields
          host={host}
          draft={draft}
          errors={checked ? errors : []}
          share={share}
          onChange={change}
          orphanAsk={
            asksOrphan ? (
              <Checkbox
                label={t('autonomy.orphanAgree')}
                checked={orphanAgreed}
                aria-invalid={checked && !orphanAgreed}
                onCheckedChange={(next) => setOrphanAgreed(next === true)}
              />
            ) : null
          }
        />
        {checked && missing ? (
          <p role="alert" className="text-xs text-danger">
            {t('autonomy.agreeFirst')}
          </p>
        ) : refused ? (
          <p role="alert" className="text-xs text-danger">
            {translateMessage(refused.messageRef)}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

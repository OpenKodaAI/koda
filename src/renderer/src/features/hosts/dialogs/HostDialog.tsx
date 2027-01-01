import { useId, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton, toast } from '@/design-system/primitives';
import { useQuery, type HostDetailView, type HostView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useHostForm } from '../hooks/use-host-form';
import { ChangedElsewhere } from './ChangedElsewhere';
import { PlaceFields } from './PlaceFields';
import { SignInFields } from './SignInFields';
import { TestSteps } from './TestSteps';
import { WayFields } from './WayFields';
import { WorkFields } from './WorkFields';

export interface HostDialogProps {
  /** Without one the dialog adds a host. */
  host?: HostView;
  onClose: () => void;
}

export function HostDialog({ host, onClose }: HostDialogProps) {
  if (!host) return <Form host={undefined} onClose={onClose} />;
  return <Loaded host={host} onClose={onClose} />;
}

/** The list has no port and no variables, so the form waits for the whole host. */
function Loaded({ host, onClose }: { host: HostView; onClose: () => void }) {
  const { t } = useTranslation('hosts');
  const { data, status } = useQuery('hosts.get', { id: host.id as `hst_${string}` });
  if (data) return <Form host={data} onClose={onClose} />;
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t('form.editTitle', { name: host.name })}
      closeLabel={t('common:actions.close')}
    >
      {status === 'loading' ? (
        <Skeleton lines={6} />
      ) : (
        <p role="alert" className="text-sm text-danger">
          {t('detailsFailed')}
        </p>
      )}
    </Dialog>
  );
}

function Form({ host, onClose }: { host: HostDetailView | undefined; onClose: () => void }) {
  const { t } = useTranslation('hosts');
  const id = useId();
  const form = useHostForm(host);
  const { draft, change, errors } = form;
  const close = () => {
    form.discard();
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await form.save();
    if (!saved) return;
    toast({ tone: 'success', title: t(host ? 'form.saved' : 'form.added', { name: saved.name }) });
    onClose();
  };
  const testable = !host || !form.dirty;
  return (
    <Dialog
      open
      onOpenChange={close}
      size="lg"
      busy={form.saving}
      title={host ? t('form.editTitle', { name: host.name }) : t('form.addTitle')}
      description={host ? undefined : t('form.addText')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button
            variant="secondary"
            className="mr-auto"
            disabled={!testable}
            loading={form.testing}
            onClick={() => void form.runTest()}
          >
            {t('test.run')}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t('common:actions.cancel')}
          </Button>
          <Button type="submit" form={id} variant="primary" loading={form.saving}>
            {t(host ? 'form.save' : 'form.add')}
          </Button>
        </>
      }
    >
      <form
        id={id}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => void submit(event)}
      >
        <PlaceFields draft={draft} errors={errors} onChange={change} />
        <SignInFields
          draft={draft}
          errors={errors}
          stored={host?.secretStored === true && host.auth === draft.auth}
          onChange={change}
        />
        <WayFields draft={draft} host={host} onChange={change} />
        <WorkFields draft={draft} errors={errors} host={host} onChange={change} />
        {testable ? null : <p className="text-xs text-fg-muted">{t('test.saveFirst')}</p>}
        <ChangedElsewhere changes={form.elsewhere} moved={form.moved} />
        {errors.length > 0 ? (
          <p role="alert" className="text-xs text-danger">
            {t('invalid.any')}
          </p>
        ) : null}
        {form.error || form.secretFailed || form.unread ? (
          <p role="alert" className="text-xs text-danger">
            {form.unread
              ? t('detailsFailed')
              : form.error
                ? translateMessage(form.error.messageRef)
                : t('form.secretFailed')}
          </p>
        ) : null}
        {form.result ? <TestSteps result={form.result} /> : null}
      </form>
    </Dialog>
  );
}

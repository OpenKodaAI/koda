import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input } from '@/design-system/primitives';
import { runCommand, useQuery, type HostDetailView } from '@/services';
import { useHostName } from '../hooks/use-hosts';
import { giveFocusBack } from '../lib/questions';

type Prompt = NonNullable<HostDetailView['prompt']>;

/** Waits for a question of the server while this window connects, and asks it. */
export function SignInPrompt({ id }: { id: string }) {
  const { data } = useQuery('hosts.get', { id: id as `hst_${string}` });
  return data?.prompt ? (
    <PromptDialog key={data.prompt.formId} target={id} prompt={data.prompt} />
  ) : null;
}

/**
 * The words are those of the server, so the dialog says who asks: a jump host gets the answer that
 * is for it, and never the password of the host behind it. An answer goes straight to the Core and
 * is dropped here.
 */
function PromptDialog({ target, prompt }: { target: string; prompt: Prompt }) {
  const { t } = useTranslation('hosts');
  const nameOf = useHostName();
  const name = nameOf(prompt.hostId);
  const [values, setValues] = useState<Record<string, string>>({});
  const [state, setState] = useState<'open' | 'sending' | 'failed' | 'closed'>('open');
  const form = `sign-in-${prompt.formId}`;
  const requestId = prompt.formId as `sfm_${string}`;
  const cancel = () => {
    setState('closed');
    setValues({});
    void runCommand('secrets.cancelRequested', { requestId }).catch(() => undefined);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState('sending');
    try {
      await runCommand('secrets.submitRequested', {
        requestId,
        values: Object.fromEntries(prompt.fields.map(({ name }) => [name, values[name] ?? ''])),
      });
      setState('closed');
    } catch {
      setState('failed');
    }
    setValues({});
  };
  return (
    <Dialog
      open={state !== 'closed'}
      onOpenChange={(open) => (open ? undefined : cancel())}
      onCloseAutoFocus={giveFocusBack}
      busy={state === 'sending'}
      title={t('prompt.title', { name })}
      description={t('prompt.text')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={cancel}>
            {t('common:actions.cancel')}
          </Button>
          <Button type="submit" form={form} variant="primary" loading={state === 'sending'}>
            {t('prompt.send')}
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => void submit(event)}
      >
        {prompt.hostId === target ? null : (
          <p className="text-xs text-fg-secondary">
            {t('onTheWay', { name, target: nameOf(target) })}
          </p>
        )}
        {prompt.instructions ? (
          <p className="text-sm wrap-anywhere whitespace-pre-wrap text-fg-secondary">
            {prompt.instructions}
          </p>
        ) : null}
        {prompt.fields.map(({ name, label, echo }) => (
          <Field key={name} label={label || t('prompt.answer')}>
            <Input
              type={echo ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              value={values[name] ?? ''}
              onChange={(event) => setValues({ ...values, [name]: event.target.value })}
            />
          </Field>
        ))}
        {state === 'failed' ? (
          <p role="alert" className="text-xs text-danger">
            {t('prompt.failed')}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

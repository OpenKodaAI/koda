import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { AccountView, MessageRef } from '@/services/integrations';
import type { SecretFormId } from '@/services/secure-form';
import { translateMessage } from '@/shared/i18n/translate-message';
import { defaultMethod, startsAtOnce, usableMethods, type MethodChoice } from '../lib/methods';
import { initialPostgres, postgresOptions } from '../lib/postgres';
import { recognised } from '../lib/setup';
import { useCopied } from '../lib/use-copied';
import { ConnectionFields } from './ConnectionFields';
import { ConnectScopesStep } from './ConnectScopesStep';
import { GithubNotice } from './GithubNotice';
import type { MethodFormProps } from './MethodForm';
import { MethodOption } from './MethodOption';
import { PostgresFields } from './PostgresFields';

interface Props extends MethodFormProps {
  target?: AccountView;
  methods: readonly MethodChoice[];
  closed?: MessageRef;
}

interface Taken {
  field: string;
  secretFormId: SecretFormId;
}

/**
 * One way in and what it needs. Only ways that work are offered, the easiest first and chosen
 * (L16 §5.1). Nothing has to be pressed twice: a value that Koda recognises connects by itself.
 */
export function ConnectionForm(props: Props) {
  const { integration, mode, start, fail, pending, direct, methods, target, closed } = props;
  const { t } = useTranslation('integrations');
  const [usable] = useState(() => usableMethods(methods));
  const [method, setMethod] = useState(() => defaultMethod(usable, target));
  const [taken, setTaken] = useState<Taken>();
  const [draft, setDraft] = useState(() =>
    integration.id === 'postgres' ? initialPostgres(target?.postgres?.timeoutSeconds) : undefined,
  );
  const root = useRef<HTMLFormElement>(null);
  const ready = method && !pending && (!draft || postgresOptions(draft));

  const submit = (secretFormId = taken?.secretFormId) => {
    if (!method || !ready || !root.current) return;
    start(method, root.current, { database: draft, secretFormId });
    clearConsent();
    setTaken(undefined);
  };
  /** Sends the form as soon as nothing is missing. What is still open keeps its place. */
  const complete = (secretFormId?: SecretFormId, field?: string) => {
    const form = root.current;
    const open = [...(form?.elements ?? [])].some(
      (control) =>
        control instanceof HTMLInputElement && control.name !== field && !control.checkValidity(),
    );
    if (!open) submit(secretFormId);
  };
  const copied = useCopied(
    integration.id,
    method,
    (found) => {
      if ('secretFormId' in found) {
        setTaken(found);
        complete(found.secretFormId, found.field);
        return;
      }
      const control = root.current?.elements.namedItem(found.field);
      if (!(control instanceof HTMLInputElement)) return;
      control.value = found.value;
      complete(taken?.secretFormId, taken?.field);
    },
    fail,
  );

  useEffect(() => {
    if (!direct || !method || !startsAtOnce(integration, method, target)) return;
    // After the effects of the dialog, which owns the flow.
    queueMicrotask(() => root.current && start(method, root.current));
    // Once, for the press that opened the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function clearConsent() {
    if (draft?.confirmed) setDraft({ ...draft, confirmed: false });
  }
  function onInput(event: SyntheticEvent<HTMLFormElement>) {
    const { target: control, nativeEvent } = event;
    if (!(control instanceof HTMLInputElement)) return;
    if (control.type === 'password') clearConsent();
    const pasted = nativeEvent instanceof InputEvent && nativeEvent.inputType === 'insertFromPaste';
    if (!pasted || !recognised(method, control.name, control.value)) return;
    control.value = control.value.trim();
    complete(taken?.secretFormId, taken?.field);
  }

  return (
    <form
      ref={root}
      className="flex flex-col gap-6"
      autoComplete="off"
      onInput={onInput}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {integration.verification === 'failed' ? (
        <p role="alert" className="text-sm text-warning">
          {t('core.failed')}
        </p>
      ) : null}
      {integration.id === 'github' ? <GithubNotice /> : null}
      <ConnectScopesStep integration={integration} account={target} />
      {closed ? (
        <p role="status" className="text-sm text-fg-muted">
          {translateMessage(closed)}
        </p>
      ) : null}
      {method ? (
        <fieldset className="flex min-w-0 flex-col gap-2" disabled={pending}>
          {/* One way in needs no choice. */}
          <legend className={usable.length === 1 ? 'sr-only' : 'mb-2 text-sm text-fg-muted'}>
            {t('core.method')}
          </legend>
          {usable.length === 1
            ? null
            : usable.map((option, index) => (
                <MethodOption
                  key={index}
                  option={option}
                  index={index}
                  checked={method === option}
                  onSelect={() => {
                    setMethod(option);
                    setTaken(undefined);
                    clearConsent();
                  }}
                />
              ))}
          <ConnectionFields
            key={usable.indexOf(method)}
            integration={integration}
            method={method}
            previous={target}
            taken={taken?.field}
            onForget={() => setTaken(undefined)}
            onOpen={copied.watch}
            takes={copied.takes}
          />
          {draft ? <PostgresFields draft={draft} onChange={setDraft} /> : null}
          {method.reason ? (
            <p className="pt-2 text-sm text-fg-muted">{translateMessage(method.reason)}</p>
          ) : null}
        </fieldset>
      ) : null}
      {method ? (
        <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!ready}>
          {mode.kind === 'reconnect'
            ? t('attention.reconnect')
            : t('connect.continueWith', { name: integration.name })}
        </Button>
      ) : null}
    </form>
  );
}

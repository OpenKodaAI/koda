import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AcpAgent } from './installations';
import { Button, Dialog, Field, Input, Textarea } from '@/design-system/primitives';
import { runCommand, submitProviderKey, type InputOf } from '@/services';
import { AcpReview } from './AcpReview';
import { KNOWN_AGENTS } from './known-agents';
import { useRuntimeAction } from './use-runtime-action';

type Definition = InputOf<'runtimes.addAcpAgent'>;
type Environment = NonNullable<Definition['env']>;
async function saveAgent(input: Definition, fields: HTMLInputElement[]) {
  const env: Environment = [];
  let claimed = false;
  try {
    for (const field of fields) {
      const key = field.dataset.variable;
      if (!field.isConnected || !field.value || !key) return;
      const form = submitProviderKey(field.value);
      field.value = '';
      env.push({ key, secretFormId: await form });
    }
    if (fields.some((f) => !f.isConnected)) return;
    const agent = await runCommand('runtimes.addAcpAgent', { ...input, env });
    claimed = true;
    return agent;
  } finally {
    for (const field of fields) field.value = '';
    if (!claimed)
      for (const { secretFormId: requestId } of env) {
        await runCommand('secrets.cancelRequested', { requestId }).catch(() => undefined);
      }
  }
}

interface AddAcpAgentProps {
  onChanged: () => void;
  /** The person trusted it, and Koda has looked for it. */
  onTrusted?: (agent: AcpAgent) => void;
}
export function AddAcpAgent({ onChanged, onTrusted }: AddAcpAgentProps) {
  const { t } = useTranslation('providers');
  const ref = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<AcpAgent>();
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [registryId, setRegistryId] = useState('');
  const [names, setNames] = useState('');
  const keys = names.split(/[\s,]+/).filter(Boolean);
  const distinct = new Set(keys.map((k) => k.toUpperCase())).size === keys.length;
  const valid =
    distinct && keys.length <= 64 && keys.every((k) => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k));
  const { pending, failure, run } = useRuntimeAction();
  const save = () => {
    const form = ref.current;
    if (!form || !valid || !form.reportValidity()) return;
    const fields = Array.from(form.querySelectorAll<HTMLInputElement>('input[type=password]'));
    if (fields.length !== keys.length) return;
    const definition: Definition = {
      name: name.trim(),
      command: command.trim(),
      args: args === '' ? [] : args.split('\n'),
      ...(registryId.trim() ? { registryId: registryId.trim() } : {}),
    };
    void run(
      () => saveAgent(definition, fields),
      (saved) => {
        if (!saved) return;
        setAgent(saved);
        setOpen(false);
        onChanged();
      },
    );
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          setOpen(true);
          setName('');
          setCommand('');
          setArgs('');
          setNames('');
          setRegistryId('');
        }}
      >
        {t('runtime.addAcp')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
        title={t('runtime.addAcp')}
        description={t('runtime.acpHint')}
        closeLabel={t('common:actions.close')}
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!valid || !command.trim() || !name.trim()}
              loading={pending}
              onClick={save}
            >
              {t('runtime.review')}
            </Button>
          </>
        }
      >
        <form
          ref={ref}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="flex flex-col gap-3"
        >
          <div
            role="group"
            aria-label={t('runtime.known')}
            className="flex flex-wrap items-center gap-1.5 text-sm text-fg-muted"
          >
            <span className="mr-1">{t('runtime.known')}</span>
            {KNOWN_AGENTS.map((known) => (
              <Button
                key={known.name}
                size="sm"
                variant="secondary"
                aria-pressed={command === known.command}
                onClick={() => {
                  setName(known.name);
                  setCommand(known.command);
                  setArgs(known.args.join('\n'));
                }}
              >
                {known.name}
              </Button>
            ))}
          </div>
          <Field label={t('runtime.agentName')}>
            <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('runtime.command')} hint={t('runtime.commandHint')}>
            <Input
              required
              maxLength={4096}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              spellCheck={false}
            />
          </Field>
          <Field label={t('runtime.args')} hint={t('runtime.argsHint')}>
            <Textarea value={args} onChange={(e) => setArgs(e.target.value)} spellCheck={false} />
          </Field>
          <Field
            label={t('runtime.registryId')}
            hint={t('runtime.registryHint')}
            optional
            optionalLabel={t('common:optional')}
          >
            <Input
              maxLength={256}
              value={registryId}
              onChange={(e) => setRegistryId(e.target.value)}
            />
          </Field>
          <Field
            label={t('runtime.env')}
            hint={t('runtime.envHint')}
            error={!valid ? t('runtime.invalidEnv') : undefined}
          >
            <Input
              spellCheck={false}
              value={names}
              disabled={pending}
              onChange={(e) => setNames(e.target.value)}
            />
          </Field>
          {valid &&
            keys.map((key) => (
              <Field key={key} label={key}>
                <Input
                  data-variable={key}
                  type="password"
                  required
                  autoComplete="off"
                  disabled={pending}
                />
              </Field>
            ))}
          {failure && (
            <p role="alert" className="text-sm text-danger">
              {failure}
            </p>
          )}
        </form>
      </Dialog>
      {agent && (
        <AcpReview
          agent={agent}
          onClose={() => setAgent(undefined)}
          onChanged={() => {
            onChanged();
            onTrusted?.(agent);
          }}
        />
      )}
    </>
  );
}

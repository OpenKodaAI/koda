import { CirclePlay } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input, Textarea, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { projectInput, type Project } from '@/services/code';
import { CommandError } from '../shared/CommandError';

function workflowInputs(value: string): Record<string, string | number | boolean> | undefined {
  if (!value.trim()) return {};
  try {
    const input: unknown = JSON.parse(value);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const entries = Object.entries(input);
    if (
      !entries.every(
        ([key, val]) =>
          key.length > 0 &&
          key.length <= 256 &&
          (typeof val === 'string' || typeof val === 'boolean' || Number.isFinite(val)),
      )
    )
      return;
    return Object.fromEntries(entries);
  } catch {
    return;
  }
}
export function DispatchWorkflow({ repo }: { repo: Project }) {
  const { t } = useTranslation('code');
  const [open, setOpen] = useState(false);
  const [workflow, setWorkflow] = useState('');
  const [ref, setRef] = useState(repo.defaultBranch);
  const [raw, setRaw] = useState('');
  const send = useCommand('code.dispatchWorkflow');
  const valid = workflowInputs(raw);
  const busy = send.state === 'pending';
  async function dispatch() {
    if (!valid || busy || !ref.trim() || !workflow.trim()) return;
    const result = await send.run({
      ...projectInput(repo.id),
      workflow: workflow.trim(),
      ref: ref.trim(),
      inputs: valid,
    });
    if (!result) return;
    setRaw('');
    setOpen(false);
    toast({ title: t('pipelines.dispatched'), tone: 'success' });
  }
  return (
    <>
      <Button size="sm" icon={<CirclePlay strokeWidth={1.75} />} onClick={() => setOpen(true)}>
        {t('pipelines.dispatch')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        size="sm"
        title={t('pipelines.dispatch')}
        closeLabel={t('common:actions.close')}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void dispatch();
          }}
        >
          <Field label={t('pipelines.workflowId')}>
            <Input
              required
              value={workflow}
              maxLength={256}
              disabled={busy}
              onChange={(e) => setWorkflow(e.target.value)}
            />
          </Field>
          <Field label={t('trees.refName')}>
            <Input
              required
              value={ref}
              maxLength={256}
              disabled={busy}
              onChange={(e) => setRef(e.target.value)}
            />
          </Field>
          <Field label={t('pipelines.inputs')} hint={t('pipelines.inputsHint')}>
            <Textarea
              spellCheck={false}
              aria-invalid={!valid}
              disabled={busy}
              value={raw}
              maxLength={65536}
              onChange={(e) => setRaw(e.target.value)}
            />
          </Field>
          <CommandError error={send.error} />
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!valid || !workflow.trim() || !ref.trim()}
          >
            {t('pipelines.dispatch')}
          </Button>
        </form>
      </Dialog>
    </>
  );
}

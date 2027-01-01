import { useState } from 'react';
import { Button, Dialog, Field, Textarea } from '@/design-system/primitives';
import { useCommand } from '@/services/data/hooks';
import type { InputOf } from '@/services/procedures';
import { useBlocksT } from '../use-blocks-t';

/** `WORKER_LIMITS.continueTextMax`. */
const TEXT_MAX = 4_000;

interface Props {
  worker: InputOf<'workers.stop'>;
  name: string;
  onClose: () => void;
}

/** Continues a stopped worker in the same session, with a note when there is one (L19 §5.7). */
export function ContinueWorker({ worker, name, onClose }: Props) {
  const { t } = useBlocksT();
  const [text, setText] = useState('');
  const { run, state } = useCommand('workers.continue');
  const send = async () => {
    const note = text.trim();
    if (await run({ ...worker, ...(note ? { text: note } : {}) })) onClose();
  };
  return (
    <Dialog
      open
      busy={state === 'pending'}
      size="sm"
      onOpenChange={(open) => !open && onClose()}
      title={t('worker.continueTitle', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" loading={state === 'pending'} onClick={() => void send()}>
            {t('worker.continue')}
          </Button>
        </>
      }
    >
      <Field label={t('worker.note')} hint={t('worker.noteHint')}>
        <Textarea
          value={text}
          maxLength={TEXT_MAX}
          rows={3}
          onChange={(event) => setText(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}

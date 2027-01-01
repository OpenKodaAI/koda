import { Archive, Eraser, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, Input, Field, Button, toast } from '@/design-system/primitives';
import { runCommand, useQuery } from '@/services';

import { useDraft } from '../store/draft-context';
import { ArchiveAgentDialog } from './ArchiveAgentDialog';
import { DeleteAgentDialog } from './DeleteAgentDialog';
import { SectionFrame } from './SectionFrame';

function DangerRow({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: ReactNode;
}) {
  return (
    <div className="flex min-h-16 items-center gap-4 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-fg-muted">{description}</span>
      </div>
      {action}
    </div>
  );
}

export function DangerSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const [typed, setTyped] = useState('');
  const original = useDraft((s) => s.original);
  const counts = useQuery('memory.counts', { agentId: draft.coreId });
  const memoryCount = counts.data ? counts.data.all + counts.data.pending : null;
  const [dialog, setDialog] = useState<'reset' | 'archive' | 'delete' | null>(null);

  return (
    <SectionFrame section="danger">
      <div className="divide-y divide-danger-line rounded-lg border border-danger-line">
        <DangerRow
          title={t('danger.reset')}
          description={
            memoryCount === null
              ? t('danger.resetHintUnknown')
              : t('danger.resetHint', { count: memoryCount })
          }
          action={
            <Button
              variant="outline"
              icon={<Eraser strokeWidth={1.75} />}
              disabled={!memoryCount}
              onClick={() => {
                setTyped('');
                setDialog('reset');
              }}
            >
              {t('danger.resetAction')}
            </Button>
          }
        />
        <DangerRow
          title={t('danger.archive')}
          description={t('danger.archiveHint')}
          action={
            <Button
              variant="outline"
              icon={<Archive strokeWidth={1.75} />}
              onClick={() => setDialog('archive')}
            >
              {t('danger.archiveAction')}
            </Button>
          }
        />
        <DangerRow
          title={t('danger.delete')}
          description={t('danger.deleteHint')}
          action={
            <Button
              variant="danger"
              icon={<Trash2 strokeWidth={1.75} />}
              onClick={() => setDialog('delete')}
            >
              {t('danger.deleteAction')}
            </Button>
          }
        />
      </div>
      <Dialog
        open={dialog === 'reset'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('danger.resetConfirm', { name: draft.name })}
        description={
          memoryCount === null
            ? t('danger.resetConfirmHintUnknown')
            : t('danger.resetConfirmHint', { count: memoryCount })
        }
        closeLabel={t('common:actions.close')}
        footer={
          <Button
            variant="danger"
            disabled={typed !== original.name}
            onClick={() => {
              void runCommand('memory.clear', { agentId: draft.coreId, confirmName: typed })
                .then(() => {
                  setDialog(null);
                  setTyped('');
                  toast({ title: t('danger.resetDone') });
                })
                .catch(() => undefined);
            }}
          >
            {t('danger.resetAction')}
          </Button>
        }
      >
        <Field label={t('recall.confirm', { name: original.name })}>
          <Input value={typed} onChange={(event) => setTyped(event.target.value)} />
        </Field>
      </Dialog>
      <ArchiveAgentDialog
        open={dialog === 'archive'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
      <DeleteAgentDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
    </SectionFrame>
  );
}

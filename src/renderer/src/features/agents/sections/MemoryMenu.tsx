import { Combine, Ellipsis, Eraser } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '@/design-system/primitives';
import { runCommand, type AgentView, type OutputOf } from '@/services';

export interface MemoryMenuProps {
  agentId: AgentView['coreId'];
  name: string;
  /** The saved name, which the Core asks for before it forgets everything. */
  confirmName: string;
  counts: OutputOf<'memory.counts'> | undefined;
}

/** Tidying up what the agent remembers, and forgetting all of it. */
export function MemoryMenu({ agentId, name, confirmName, counts }: MemoryMenuProps) {
  const { t } = useTranslation('agents');
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const count = counts ? counts.all + counts.pending : null;
  const clear = () =>
    void runCommand('memory.clear', { agentId, confirmName: typed })
      .then(() => {
        setOpen(false);
        toast({ title: t('danger.resetDone') });
      })
      .catch(() => undefined);
  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton label={t('memory.more')}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem
          icon={<Combine strokeWidth={1.75} />}
          disabled={!count}
          onSelect={() =>
            void runCommand('memory.consolidateNow', { agentId }).catch(() => undefined)
          }
        >
          {t('recall.merge')}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          tone="danger"
          icon={<Eraser strokeWidth={1.75} />}
          disabled={!count}
          onSelect={() => {
            setTyped('');
            setOpen(true);
          }}
        >
          {t('danger.resetAction')}
        </MenuItem>
      </Menu>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t('danger.resetConfirm', { name })}
        description={
          count === null
            ? t('danger.resetConfirmHintUnknown')
            : t('danger.resetConfirmHint', { count })
        }
        closeLabel={t('common:actions.close')}
        footer={
          <Button variant="danger" disabled={typed !== confirmName} onClick={clear}>
            {t('danger.resetAction')}
          </Button>
        }
      >
        <Field label={t('recall.confirm', { name: confirmName })}>
          <Input value={typed} onChange={(event) => setTyped(event.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

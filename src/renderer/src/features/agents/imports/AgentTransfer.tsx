import { Ellipsis, FileInput, FolderInput } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ImportReview } from './types';
import { legacyEntityId, pickGrants, runCommand, useDataLayer } from '@/services';
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Menu,
  MenuItem,
  toast,
} from '@/design-system/primitives';
import { AgentImportReview } from './AgentImportReview';

export function ImportAgent() {
  const { t } = useTranslation('agents');
  const [review, set] = useState<ImportReview>();
  const [busy, pending] = useState(false);
  const navigate = useNavigate();
  const layer = useDataLayer();
  async function pick(kind: 'file' | 'directory') {
    pending(true);
    try {
      const [grant] = await pickGrants(layer, { kind });
      if (grant) set(await runCommand('agents.importStage', { grant }));
    } catch {
      toast({ tone: 'danger', title: t('library.unavailable') });
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton size="sm" label={t('common:actions.more')} disabled={busy}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem icon={<FileInput strokeWidth={1.75} />} onSelect={() => void pick('file')}>
          {t('transfer.agent')}
        </MenuItem>
        <MenuItem icon={<FolderInput strokeWidth={1.75} />} onSelect={() => void pick('directory')}>
          {t('transfer.folder')}
        </MenuItem>
      </Menu>
      {review && (
        <AgentImportReview
          review={review}
          onClose={() => set(undefined)}
          onImported={(agent) => {
            set(undefined);
            void navigate('/agents/' + legacyEntityId(agent.id));
          }}
        />
      )}
    </>
  );
}

export function ExportAgent({ id, close }: { id: string; close: () => void }) {
  const { t } = useTranslation('agents');
  const [memory, setMemory] = useState(false);
  const [knowledgeFiles, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const { path } = await runCommand('agents.export', {
        id,
        include: { memory, knowledgeFiles },
      });
      toast({ tone: 'success', title: t('transfer.exported', { path }) });
      close();
    } catch {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t('transfer.export')}
      closeLabel={t('common:actions.close')}
      footer={
        <Button disabled={busy} onClick={save}>
          {t('transfer.export')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p>{t('transfer.disclosure')}</p>
        <Checkbox
          label={t('transfer.memory')}
          checked={memory}
          onCheckedChange={(v) => setMemory(v === true)}
        />
        <Checkbox
          label={t('transfer.knowledge')}
          checked={knowledgeFiles}
          onCheckedChange={(v) => setFiles(v === true)}
        />
      </div>
    </Dialog>
  );
}

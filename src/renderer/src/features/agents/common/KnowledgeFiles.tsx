import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, FileDrop } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import type { KnowledgeItem } from '@/domain';
import { KnowledgeReading, type Reading } from './KnowledgeReading';
import { useIndexing } from './use-indexing';

interface Props {
  agentId?: string;
  wizardModelId?: string;
  add: (items: KnowledgeItem[]) => void;
  size: 'sm' | 'md';
}
function Selection({
  files,
  close,
  add,
  agentId,
  wizardModelId,
}: Omit<Props, 'size'> & { files: File[]; close: () => void }) {
  const { t } = useTranslation('agents');
  const upload = useIndexing(files, agentId, add);
  const busy = upload.progress !== undefined;
  const { saving } = upload;
  async function addFiles(options: Reading) {
    if (await upload.stage(options)) close();
  }
  function cancel() {
    if (saving) return;
    upload.cancel();
    close();
  }
  return (
    <Dialog
      open
      title={t('indexing.readFiles')}
      onOpenChange={(o) => {
        if (!o) cancel();
      }}
      closeLabel={t('common:actions.close')}
      hideClose={saving}
    >
      <div className="flex flex-col gap-3 text-sm">
        {!upload.invalid && (
          <>
            <ul className="max-h-32 overflow-y-auto text-xs text-fg-secondary">
              {files.map((f, i) => (
                <li className="break-all" key={i}>
                  <bdi>{f.name}</bdi> · {formatBytes(f.size)}
                </li>
              ))}
            </ul>
            <fieldset
              disabled={busy}
              hidden={busy}
              className={busy ? 'hidden' : 'flex min-w-0 flex-col gap-3'}
            >
              <KnowledgeReading
                files={files}
                agentId={agentId}
                wizardModelId={wizardModelId}
                busy={busy}
                submit={(options) => void addFiles(options)}
              />
            </fieldset>
          </>
        )}
        {upload.error && (
          <p role="alert" className="text-danger">
            {upload.error}
          </p>
        )}
        {busy && <p role="status">{t('indexing.upload', { percent: upload.progress })}</p>}
        {!saving && (
          <Button variant="secondary" onClick={cancel}>
            {t(busy ? 'indexing.cancel' : 'common:actions.cancel')}
          </Button>
        )}
      </div>
    </Dialog>
  );
}

export function KnowledgeFiles({ size, ...props }: Props) {
  const { t } = useTranslation('agents');
  const [selected, setSelected] = useState<File[]>([]);
  return (
    <>
      <FileDrop
        size={size}
        multiple
        title={t('knowledge.dropTitle')}
        hint={t('knowledge.dropHint')}
        disabled={selected.length > 0}
        onFiles={setSelected}
      />
      {selected.length > 0 && (
        <Selection {...props} files={selected} close={() => setSelected([])} />
      )}
    </>
  );
}

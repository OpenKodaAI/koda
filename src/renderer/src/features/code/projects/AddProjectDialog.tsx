import { FolderOpen, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Dialog, Field, Input, SegmentedControl } from '@/design-system/primitives';
import { HostFolderField, HostSelect, LOCAL_HOST, useRemoteHost } from '@/features/hosts';
import { legacyEntityId, pickGrants, useCommand, useDataLayer } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** What a person types for a folder of a host: from its root, or from the home folder. */
const FOLDER = /^(?:[/~]|[A-Za-z]:[\\/])/;

/**
 * A project of this computer comes from a folder dialog. On a host there is none, so the folder is
 * typed or looked for over the connection (L20 §4.1, R4856).
 */
export function AddProjectDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('code');
  const layer = useDataLayer();
  const navigate = useNavigate();
  const [kind, setKind] = useState<'open' | 'clone'>('open');
  const [hostId, setHost] = useState(LOCAL_HOST);
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [failed, setFailed] = useState(false);
  const add = useCommand('code.addProject');
  const cloneThere = useCommand('code.cloneOnHost');
  const host = useRemoteHost(hostId);
  const remote = hostId !== LOCAL_HOST;
  const busy = choosing || add.state === 'pending' || cloneThere.state === 'pending';
  const clone = kind === 'clone';
  const typed = folder.trim();
  const usable = clone && !typed ? true : FOLDER.test(typed);
  const error = (remote && clone ? cloneThere : add).error;

  async function onHost() {
    const id = hostId as `hst_${string}`;
    return clone
      ? cloneThere.run({ hostId: id, url: url.trim(), ...(typed ? { dir: typed } : {}) })
      : add.run({ hostId: id, path: typed });
  }
  async function here() {
    const [path] = await pickGrants(layer, { kind: 'directory' });
    if (!path) return;
    return add.run(clone ? { cloneUrl: url.trim(), into: path } : { path });
  }
  async function submit() {
    if (busy) return;
    setChoosing(true);
    setFailed(false);
    try {
      const repo = await (remote ? onHost() : here());
      if (!repo) return;
      onClose();
      void navigate('/code/' + legacyEntityId(repo.id));
    } catch {
      setFailed(true);
    } finally {
      setChoosing(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={t('projects.add')}
      size="sm"
      closeLabel={t('common:actions.close')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SegmentedControl
          value={kind}
          onValueChange={setKind}
          aria-label={t('projects.add')}
          options={[
            { value: 'open', label: t('projects.open') },
            { value: 'clone', label: t('projects.clone') },
          ]}
        />
        <HostSelect
          label={t('projects.place')}
          value={hostId}
          disabled={busy}
          onValueChange={(id) => {
            setHost(id);
            setFolder('');
          }}
        />
        {!clone && <p className="text-sm text-fg-muted">{t('projects.any')}</p>}
        {clone && (
          <Field label={t('projects.url')} hint={t('projects.noCredentials')}>
            <Input
              autoComplete="off"
              spellCheck={false}
              maxLength={8192}
              required
              value={url}
              disabled={busy}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
        )}
        {remote && (
          <HostFolderField
            key={hostId}
            label={t(clone ? 'projects.into' : 'projects.folder')}
            hint={t(clone ? 'projects.intoHint' : 'projects.folderHint')}
            error={typed && !usable ? t('projects.folderInvalid') : undefined}
            placeholder={clone ? '~/koda' : '~/projects/app'}
            value={folder}
            onValueChange={setFolder}
            host={host}
            required={!clone}
            disabled={busy}
          />
        )}
        {error && (
          <p className="text-sm text-danger" role="alert">
            {translateMessage(error.messageRef)}
          </p>
        )}
        {failed && <p role="alert">{t('load.failed')}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            icon={remote ? <Plus strokeWidth={1.75} /> : <FolderOpen strokeWidth={1.75} />}
            disabled={layer.target === 'pwa' || (clone && !url.trim()) || (remote && !usable)}
          >
            {t(remote ? 'projects.add' : clone ? 'projects.destination' : 'projects.choose')}
          </Button>
        </div>
        {layer.target === 'pwa' && <p className="text-xs text-fg-muted">{t('projects.desktop')}</p>}
      </form>
    </Dialog>
  );
}

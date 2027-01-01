import { Ellipsis, FilePlus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Dialog,
  Field,
  IconButton,
  InfoTip,
  Input,
  Menu,
  MenuItem,
  toast,
} from '@/design-system/primitives';
import { runCommand } from '@/services';

interface FileControlsProps {
  agentId: string;
  /** The folder is not watched, so the list changes only when someone asks. */
  manual: boolean;
}

/** What is rarely needed on the files of an agent: look at the folder again, add one file. */
export function FileControls({ agentId, manual }: FileControlsProps) {
  const { t } = useTranslation('agents');
  const [path, set] = useState('');
  const [open, show] = useState(false);
  async function track() {
    try {
      await runCommand('artifacts.track', { agentId, path });
      show(false);
      set('');
    } catch {
      toast({ tone: 'danger', title: t('library.unavailable') });
    }
  }
  const rescan = () =>
    void runCommand('artifacts.rescan', { agentId })
      .then((result) => toast({ title: t('files.scanned', result) }))
      .catch(() => undefined);
  return (
    <>
      {/* Without live updates the list is only as new as the last look at the folder. */}
      {manual ? (
        <span className="flex items-center gap-1.5 text-xs text-fg-muted">
          {t('files.manual')}
          <InfoTip>{t('files.off')}</InfoTip>
          <IconButton size="sm" label={t('files.rescan')} onClick={rescan}>
            <RefreshCw strokeWidth={1.75} />
          </IconButton>
        </span>
      ) : null}
      <Menu
        align="end"
        trigger={
          <IconButton size="sm" label={t('files.more')}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        {manual ? null : (
          <MenuItem icon={<RefreshCw strokeWidth={1.75} />} onSelect={rescan}>
            {t('files.rescan')}
          </MenuItem>
        )}
        <MenuItem icon={<FilePlus strokeWidth={1.75} />} onSelect={() => show(true)}>
          {t('files.track')}
        </MenuItem>
      </Menu>
      <Dialog
        open={open}
        onOpenChange={show}
        title={t('files.track')}
        closeLabel={t('common:actions.close')}
        footer={
          <Button disabled={!path.trim()} onClick={track}>
            {t('files.track')}
          </Button>
        }
      >
        <Field label={t('files.path')}>
          <Input value={path} onChange={(e) => set(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

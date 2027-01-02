import { Ellipsis } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { pickGrants, runCommand, useDataLayer } from '@/services';
import { family, needsReview, targetOf, usable, type Installation } from './installations';
import type { useRuntimeAction } from './use-runtime-action';

interface RuntimeToolsProps {
  entry: Installation;
  action: ReturnType<typeof useRuntimeAction>;
  away: boolean;
  onChanged: () => void;
  onTerminal?: (id: string) => void;
  onOpen: (dialog: 'disclose' | 'trust' | 'add' | 'revoke') => void;
  /** Whether it can be turned on here: outside Labs there is no switch. */
  offered: boolean;
  /** Whether full access can be revoked here. */
  revocable: boolean;
}

export function RuntimeTools({
  entry,
  action,
  away,
  onChanged,
  onTerminal,
  onOpen,
  offered,
  revocable,
}: RuntimeToolsProps) {
  const { t } = useTranslation('providers');
  const { run } = action;
  const pending = action.pending || away;
  const layer = useDataLayer();
  const { kind, acpAgent: review } = entry;
  const custom = family(kind) === 'acp';
  const host = targetOf(entry.hostId);
  const needsTrust = needsReview(entry);
  const name = review?.name ?? t('runtime.name.' + family(kind));
  const detect = () => run(() => runCommand('runtimes.detect', { kind, ...host }), onChanged);
  const pick = () =>
    run(async () => {
      const [path] = await pickGrants(layer, { kind: 'file' });
      if (path) await runCommand('runtimes.setPath', { kind, path });
    }, onChanged);
  const openInstaller = () =>
    run(
      () => runCommand('runtimes.openInstaller', { ...host, kind }),
      (result) => onTerminal?.(result.terminalId),
    );
  const installable = entry.installable && !needsTrust;
  const choosable = !custom && !host.hostId;
  return (
    <>
      {review && needsTrust && (
        <Button size="sm" variant="secondary" onClick={() => onOpen('trust')}>
          {t('runtime.review')}
        </Button>
      )}
      {installable && !entry.installed && (
        <Button
          size="sm"
          variant="secondary"
          disabled={!onTerminal || pending}
          onClick={() => void openInstaller()}
        >
          {t('runtime.install')}
        </Button>
      )}
      {offered && (
        <Button size="sm" variant="primary" disabled={pending} onClick={() => onOpen('disclose')}>
          {t('runtime.turnOn')}
        </Button>
      )}
      {usable(entry) && (
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => onOpen('add')}>
          {t('runtime.addLogin')}
        </Button>
      )}
      {(!needsTrust || choosable || revocable) && (
        <Menu
          align="end"
          trigger={
            <IconButton size="sm" label={t('runtime.more', { name })}>
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          {!needsTrust && (
            <MenuItem disabled={pending} onSelect={() => void detect()}>
              {t('runtime.detect')}
            </MenuItem>
          )}
          {installable && entry.installed && (
            <MenuItem disabled={!onTerminal || pending} onSelect={() => void openInstaller()}>
              {t('runtime.install')}
            </MenuItem>
          )}
          {choosable && (
            <MenuItem disabled={pending} onSelect={() => void pick()}>
              {t('runtime.choose')}
            </MenuItem>
          )}
          {revocable && (
            <>
              <MenuSeparator />
              <MenuItem tone="danger" disabled={action.pending} onSelect={() => onOpen('revoke')}>
                {t('runtime.revoke')}
              </MenuItem>
            </>
          )}
        </Menu>
      )}
    </>
  );
}

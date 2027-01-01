import { Ellipsis, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { ConfirmDialog, IconButton, Menu, MenuItem, toast } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { statusLine } from '../lib/status';
import { removeProvider } from '../lib/actions';
import { useProviders } from '../store';
import { ProviderGlyph } from './ProviderGlyph';

export interface ProviderHeaderProps {
  provider: Provider;
}

/** Logo tile, name, one status line and the `⋯` menu (Remove). */
export function ProviderHeader({ provider }: ProviderHeaderProps) {
  const { t } = useTranslation('providers');
  const select = useProviders((state) => state.select);
  const [confirming, setConfirming] = useState(false);
  const line = statusLine(provider);

  return (
    <div className="flex items-center gap-4">
      <ProviderGlyph provider={provider} size="xl" />
      <div className="flex min-w-0 flex-1 flex-col">
        <h2 className="truncate text-2xl font-semibold">{provider.name}</h2>
        <p
          className={cn(
            'truncate text-sm',
            line.tone === 'danger' ? 'text-danger' : 'text-fg-secondary',
          )}
        >
          {t(`line.${line.key}`, line.values)}
        </p>
      </div>
      <Menu
        align="end"
        trigger={
          <IconButton label={t('detail.more', { name: provider.name })}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem
          tone="danger"
          icon={<Trash2 strokeWidth={1.75} />}
          onSelect={() => setConfirming(true)}
        >
          {t('detail.remove')}
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('detail.removeTitle', { name: provider.name })}
        description={
          provider.credentials.some((c) => c.kind === 'cli')
            ? t('detail.removeDescription') + ' ' + t('runtime.removeAllLogins')
            : t('detail.removeDescription')
        }
        confirmLabel={t('common:actions.remove')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={() => {
          void removeProvider(provider).then((removed) => {
            if (!removed) return;
            select(null);
            toast({ title: t('toast.removed', { name: provider.name }) });
          });
        }}
      />
    </div>
  );
}

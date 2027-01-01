import { Blocks, ScanSearch } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Collapse } from '@/design-system/motion';
import { Button } from '@/design-system/primitives';
import { McpImportReview } from '@/features/integrations';
import { DownloadControl } from '@/features/settings';
import { useDataLayer } from '@/services';

/**
 * What a first start can also do, one line each: search by meaning on this computer and the MCP
 * servers of other apps. Nothing here starts by itself (L26 §5.9).
 */
export function Options() {
  const { t } = useTranslation('onboarding');
  const layer = useDataLayer();
  const [servers, setServers] = useState(false);
  return (
    <section aria-label={t('options.title')} className="flex w-full max-w-md flex-col">
      <Option icon={<ScanSearch strokeWidth={1.75} />} label={t('options.search')}>
        <DownloadControl kind="e5" />
      </Option>
      {layer.target !== 'pwa' ? (
        <>
          <Option icon={<Blocks strokeWidth={1.75} />} label={t('options.servers')}>
            {servers ? null : (
              <Button size="sm" onClick={() => setServers(true)}>
                {t('options.look')}
              </Button>
            )}
          </Option>
          <Collapse open={servers}>
            <div className="pb-2 pl-9">
              <McpImportReview auto />
            </div>
          </Collapse>
        </>
      ) : null}
    </section>
  );
}

interface OptionProps {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}

function Option({ icon, label, children }: OptionProps) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-base text-fg-secondary [&>svg]:size-4.5 [&>svg]:shrink-0 [&>svg]:text-fg-muted">
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {children}
    </div>
  );
}

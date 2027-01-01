import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { McpImportReview } from '@/features/integrations';
import { OnboardingLocalSearch } from '@/features/settings';
import { useDataLayer } from '@/services';
import { cn } from '@/shared/lib/cn';

/**
 * What a first start can also do, closed until asked for: search by meaning on this computer and
 * the MCP servers of other apps. Nothing here starts by itself (L26 §5.9).
 */
export function Extras() {
  const { t } = useTranslation('onboarding');
  const layer = useDataLayer();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex w-full flex-col gap-4">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="mx-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-strong"
      >
        <ChevronRight
          aria-hidden
          strokeWidth={1.75}
          className={cn('size-3.5 transition-transform duration-120', open && 'rotate-90')}
        />
        {t('extras')}
      </button>
      {open && (
        <div id={id} className="flex animate-fade-in flex-col gap-5 text-left">
          <OnboardingLocalSearch />
          {layer.target !== 'pwa' && <McpImportReview />}
        </div>
      )}
    </div>
  );
}

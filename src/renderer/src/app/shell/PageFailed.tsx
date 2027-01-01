import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { Button, EmptyState } from '@/design-system/primitives';

/**
 * What stands in the place of a page that threw while it rendered (L30 §6). The frame around it
 * goes on, so a person can leave for another page; the router forgets the failure when they do.
 */
export function PageFailed() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname, search, hash, state } = useLocation();
  /** The same address again: a new visit renders the page anew. */
  const again = () => void navigate({ pathname, search, hash }, { replace: true, state });
  return (
    <div role="alert" className="flex h-full items-center justify-center bg-canvas">
      <EmptyState
        title={t('pageFailed.title')}
        description={t('pageFailed.detail')}
        action={
          <div className="flex gap-2">
            <Button variant="primary" onClick={again}>
              {t('pageFailed.again')}
            </Button>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              {t('pageFailed.reload')}
            </Button>
          </div>
        }
      />
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { conceptIcons } from '@/design-system/icons';
import { Button, ComingSoon, Page, PageBody } from '@/design-system/primitives';
import { usePageTab } from '@/shared/layout';
import { freshWorkspace, useHomeData } from '../hooks/use-home-data';
import { HomeSkeleton } from './HomeSkeleton';
import { HomeSummary } from './HomeSummary';

/**
 * The start screen: tasks, cost, agents and git at a glance. No right panel — the summary owns
 * the width. `?preview=empty` shows a fresh workspace and `?preview=loading` the skeleton.
 */
export function HomePage() {
  const { t } = useTranslation('home');
  const Icon = conceptIcons.home;
  usePageTab({ title: t('title'), icon: <Icon strokeWidth={1.75} /> });
  const [params] = useSearchParams();
  const preview = params.get('preview');
  const home = useHomeData();

  const body = () => {
    if (home.status === 'unavailable') return <ComingSoon fill />;
    if (home.status === 'error')
      return (
        <div role="alert" className="flex items-center gap-3 text-sm text-fg-muted">
          {t('error')}
          <Button size="sm" onClick={home.retry}>
            {t('common:actions.retry')}
          </Button>
        </div>
      );
    if (home.status !== 'ready' || preview === 'loading') return <HomeSkeleton />;
    if (preview === 'empty') return <HomeSummary data={freshWorkspace(home.data)} stillAgents />;
    return <HomeSummary data={home.data} />;
  };

  return (
    <Page className="@container/home">
      <PageBody
        maxWidth="lg"
        className="px-8 py-6 max-md:px-5 max-md:pt-2 [@media(min-height:860px)]:py-10"
      >
        {body()}
      </PageBody>
    </Page>
  );
}

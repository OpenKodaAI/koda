import { Settings } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { Page, PageBody, PageHeader, SearchInput } from '@/design-system/primitives';
import { useDataLayer } from '@/services';
import { useHotkey } from '@/shared/hooks/use-hotkey';
import { usePageBar, usePageTab, useWayBack } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { hasFrameMaterial } from '@/shared/lib/platform';
import { SettingsSearchContext } from '../lib/search-context';
import {
  filterSettings,
  isSectionId,
  pageOf,
  rowsAbsentOn,
  settingsIndex,
  settingsSections,
  type SettingsPageEntry,
  type SettingsPageId,
  type SettingsSectionId,
} from '../lib/settings-index';
import { filterShortcuts } from '../lib/shortcuts';
import { useShortcuts } from '../lib/use-shortcuts';
import { useNarrow } from '@/shared/hooks/use-narrow';
import { SettingsIndex } from './SettingsIndex';
import { SettingsNav } from './SettingsNav';
import { SettingsSearchResults } from './SettingsSearchResults';
import { SettingsPageView } from './SettingsPageView';

/** Below this page width the list of pages is one line over the page. */
const NARROW_WIDTH = 720;

export function SettingsPage() {
  const { t } = useTranslation('settings');
  usePageTab({ title: t('title'), icon: <Settings strokeWidth={1.75} /> });
  const navigate = useNavigate();
  const params = useParams();
  const active: SettingsSectionId = isSectionId(params['section']) ? params['section'] : 'general';
  // The catalogues are the other half of two sections, so the way out steps over them too.
  const back = useWayBack(['/settings', '/providers', '/integrations'], '/');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(frameRef, NARROW_WIDTH);
  // A narrow window shows the list of pages or one page, and the arrow goes from one to the other.
  const phone = usePageBar() !== null;
  const listed = phone && !params['section'];
  const opened = phone && !listed;
  useHotkey('mod+f', () => searchRef.current?.focus());

  const { shortcuts } = useShortcuts();

  const absent = rowsAbsentOn(useDataLayer().target, hasFrameMaterial());
  const hits = useMemo(() => {
    if (!query.trim()) return null;
    const here = settingsIndex.filter((entry) => !absent.has(entry.id));
    const matches = filterSettings(here, query, (key) => t(key, { defaultValue: '' }));
    const sections = new Set<SettingsSectionId>();
    for (const entry of settingsIndex) if (matches.has(entry.id)) sections.add(entry.section);
    const label = (s: { id: string; label: string }) =>
      t(`shortcutLabels.${s.id}`, { defaultValue: s.label });
    if (filterShortcuts(shortcuts, query, label).length) sections.add('shortcuts');
    const pages = new Set<SettingsPageId>([...sections].map((section) => pageOf(section).id));
    return { matches, sections, pages };
  }, [query, t, shortcuts, absent]);

  const open = (page: SettingsPageEntry) => {
    setQuery('');
    void navigate(`/settings/${page.sections[0]}`);
  };

  return (
    <Page>
      <PageHeader
        title={opened ? t(`pages.${pageOf(active).id}`) : t('title')}
        back={{
          label: t('common:actions.back'),
          onClick: opened ? () => void navigate('/settings') : back,
        }}
        search={
          opened ? undefined : (
            <SearchInput
              ref={searchRef}
              value={query}
              onValueChange={setQuery}
              placeholder={t('search.placeholder')}
              aria-label={t('search.placeholder')}
              clearLabel={t('common:actions.clear')}
              kbd={['mod', 'F']}
              containerClassName="w-60 max-w-[45vw]"
            />
          )
        }
      />
      <div ref={frameRef} className={cn('flex min-h-0 flex-1', narrow && 'flex-col')}>
        {phone ? null : (
          <SettingsNav
            active={hits ? null : pageOf(active).id}
            found={hits?.pages ?? null}
            onSelect={open}
            compact={narrow}
          />
        )}
        {listed && !hits ? (
          <SettingsIndex onSelect={open} />
        ) : (
          // Another page starts at its top, wherever this one was scrolled to.
          <PageBody key={hits ? 'search' : pageOf(active).id} className="max-w-[720px] pb-16">
            <SettingsSearchContext value={{ query, matches: hits?.matches ?? null, absent }}>
              {hits ? (
                <SettingsSearchResults
                  query={query}
                  sections={settingsSections.filter((section) => hits.sections.has(section))}
                  onClear={() => setQuery('')}
                />
              ) : (
                <SettingsPageView section={active} titled={!phone} />
              )}
            </SettingsSearchContext>
          </PageBody>
        )}
      </div>
    </Page>
  );
}

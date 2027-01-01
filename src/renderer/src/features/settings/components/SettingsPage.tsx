import { Settings } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { Page, PageBody, PageHeader } from '@/design-system/primitives';
import { useHotkey } from '@/shared/hooks/use-hotkey';
import { usePageTab, useWayBack } from '@/shared/layout';
import { SettingsSearchContext } from '../lib/search-context';
import {
  filterSettings,
  isSectionId,
  settingsIndex,
  settingsSections,
  type SettingsSectionId,
} from '../lib/settings-index';
import { filterShortcuts } from '../lib/shortcuts';
import { useShortcuts } from '../lib/use-shortcuts';
import { useNarrow } from '../lib/use-narrow';
import { RestoreDefaults } from './RestoreDefaults';
import { SettingsNav } from './SettingsNav';
import { SettingsSearchResults } from './SettingsSearchResults';
import { SettingsSectionView } from './SettingsSectionView';

/** Below this page width the section nav shows icons only. */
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
  const [navOpen, setNavOpen] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(frameRef, NARROW_WIDTH);
  useHotkey('mod+f', () => {
    setNavOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  });

  const { shortcuts } = useShortcuts();

  const counts = useMemo(() => {
    if (!query.trim()) return null;
    const matches = filterSettings(settingsIndex, query, (key) => t(key, { defaultValue: '' }));
    const result: Partial<Record<SettingsSectionId, number>> = {};
    for (const entry of settingsIndex) {
      if (matches.has(entry.id)) result[entry.section] = (result[entry.section] ?? 0) + 1;
    }
    const hits = filterShortcuts(shortcuts, query, (s) =>
      t(`shortcutLabels.${s.id}`, { defaultValue: s.label }),
    );
    if (hits.length) result.shortcuts = hits.length;
    return { matches, perSection: result };
  }, [query, t, shortcuts]);

  const select = (section: SettingsSectionId) => {
    setQuery('');
    setNavOpen(false);
    void navigate(`/settings/${section}`);
  };

  return (
    <Page>
      <PageHeader
        title={t('title')}
        back={{ label: t('common:actions.back'), onClick: back }}
        actions={active === 'general' && !counts ? <RestoreDefaults /> : null}
      />
      <div ref={frameRef} className="flex min-h-0 flex-1">
        <SettingsNav
          active={active}
          onSelect={select}
          query={query}
          onQueryChange={setQuery}
          counts={counts?.perSection ?? null}
          searchRef={searchRef}
          compact={narrow && !navOpen && query === ''}
          onExpand={() => {
            setNavOpen(true);
            requestAnimationFrame(() => searchRef.current?.focus());
          }}
        />
        <PageBody className="max-w-[760px] pb-16">
          <SettingsSearchContext value={{ query, matches: counts?.matches ?? null }}>
            {counts ? (
              <SettingsSearchResults
                query={query}
                sections={settingsSections.filter((s) => (counts.perSection[s] ?? 0) > 0)}
                onClear={() => setQuery('')}
              />
            ) : (
              <SettingsSectionView section={active} />
            )}
          </SettingsSearchContext>
        </PageBody>
      </div>
    </Page>
  );
}

import { SkillImport } from './SkillImport';
import { Plus } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { conceptIcons } from '@/design-system/icons';
import { Mascot, MascotLoader } from '@/design-system/mascots';
import { Reveal } from '@/design-system/motion';
import {
  Button,
  EmptyState,
  Page,
  PageBody,
  PageHeader,
  SearchInput,
} from '@/design-system/primitives';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { librarySections, type LibraryFilter } from '../lib/skills';
import { useSkillsStore } from '../store/skills-store';
import { useAgentList } from '../store/use-agents';
import { SkillEditorDrawer } from './SkillEditorDrawer';
import { SkillFilter } from './SkillFilter';
import { SkillSectionView } from './SkillSectionView';
import { SkillsSidePanel } from './SkillsSidePanel';
import { useSkillLibrary } from './use-skill-library';
import { Retry } from '../common/Retry';

const SkillIcon = conceptIcons.skill;

const curious = { seed: 'skills-none', shape: 'drop', hue: 'iris', accessory: 'glasses' } as const;

/** `/agents/skills`: the workspace skill library and every agent's own skills. */
export function SkillsLibraryPage() {
  const { t } = useTranslation('agents');
  usePageTab({ title: t('skills.title'), icon: <SkillIcon strokeWidth={1.75} /> });
  const { ready, unavailable, skills, refetch } = useSkillLibrary();
  const agentList = useAgentList();
  const agents = agentList.data ?? [];
  const openNew = useSkillsStore((state) => state.openNew);
  const openSkill = useSkillsStore((state) => state.openSkill);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const selected = params.get('skill');
  useEffect(() => {
    if (selected) openSkill(selected);
  }, [selected, openSkill]);
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [query, setQuery] = useState('');

  const loaded = ready && agentList.status === 'ready';
  const sections = librarySections(
    skills,
    agents.map((agent) => agent.id),
    filter,
    query,
  );

  return (
    <Page>
      <PageHeader
        title={t('skills.title')}
        back={{ label: t('editor.backToAgents'), onClick: () => void navigate('/agents') }}
        search={
          loaded ? (
            <SearchInput
              value={query}
              onValueChange={setQuery}
              placeholder={t('skills.search')}
              aria-label={t('skills.search')}
              clearLabel={t('common:actions.clear')}
              size="sm"
              containerClassName="w-44"
            />
          ) : undefined
        }
        actions={
          loaded ? (
            <>
              <SkillImport agents={agents} />
              {sections.length > 0 ? (
                <Button
                  size="sm"
                  variant="primary"
                  compact
                  icon={<Plus strokeWidth={1.75} />}
                  onClick={() => openNew({ scope: 'global' })}
                >
                  {t('skills.new')}
                </Button>
              ) : null}
            </>
          ) : null
        }
        tabs={loaded ? <SkillFilter value={filter} onValueChange={setFilter} /> : undefined}
      />
      {loaded ? (
        <PageBody maxWidth="lg" className="@container px-6 pt-6 pb-16">
          {sections.length > 0 ? (
            <div className="flex flex-col gap-10">
              {sections.map((section, index) => (
                <Reveal key={`${filter}-${section.id}`} index={index}>
                  <SkillSectionView
                    section={section}
                    agents={agents}
                    onOpen={(skill) => openSkill(skill.id)}
                  />
                </Reveal>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<Mascot spec={curious} mood="thinking" size="xl" />}
              title={
                query.trim()
                  ? t('skills.noResults.title', { query: query.trim() })
                  : t('skills.emptyFilter.title')
              }
              description={
                query.trim()
                  ? t('skills.noResults.description')
                  : t('skills.emptyFilter.description')
              }
              action={
                <Button
                  variant="primary"
                  icon={<Plus strokeWidth={1.75} />}
                  onClick={() => openNew({ scope: 'global' })}
                >
                  {t('skills.new')}
                </Button>
              }
            />
          )}
        </PageBody>
      ) : unavailable ? (
        <Retry retry={refetch} />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <MascotLoader variant="page" label={t('skills.loading')} />
        </div>
      )}
      <SkillEditorDrawer agents={agents} />
      {loaded ? (
        <RightPanelContent kind="overview">
          <SkillsSidePanel skills={skills} />
        </RightPanelContent>
      ) : null}
    </Page>
  );
}

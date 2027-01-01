import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { conceptIcons } from '@/design-system/icons';
import { Mascot } from '@/design-system/mascots';
import { Button, SearchInput, Skeleton } from '@/design-system/primitives';
import { librarySkills, ownSkills } from '../lib/skills';
import { runCommand, useQuery } from '@/services';
import { Retry } from '../common/Retry';
import { useDraft } from '../store/draft-context';
import { useSkillsStore } from '../store/skills-store';
import { useAgentList } from '../store/use-agents';

import { SkillEditorDrawer } from '../skills/SkillEditorDrawer';
import { useSkillLibrary } from '../skills/use-skill-library';
import { AgentSkillRow } from './AgentSkillRow';
import { SectionFrame } from './SectionFrame';

/** Past this many skills the section gets a search field. */
const SEARCH_FROM = 8;

const LibraryIcon = conceptIcons.skill;

/** The agent's own skills, then the library with a switch per skill. */
export function SkillsSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const agentId = draft.coreId;
  const effective = useQuery('skills.effective', { agentId });
  const active = new Set(effective.data?.map((row) => row.skill.id));
  const { ready, skills, unavailable, refetch } = useSkillLibrary();
  const openNew = useSkillsStore((state) => state.openNew);
  const openSkill = useSkillsStore((state) => state.openSkill);
  const list = useAgentList();
  const [query, setQuery] = useState('');

  const agents = (list.data ?? []).map((agent) => (agent.id === draft.id ? draft : agent));
  const own = ownSkills(skills, draft.id);
  const library = librarySkills(skills);
  const q = query.trim().toLowerCase();
  const match = (text: string) => text.toLowerCase().includes(q);
  const visible = <T extends { title: string; description: string; name: string }>(items: T[]) =>
    q ? items.filter((s) => match(s.title) || match(s.description) || match(s.name)) : items;
  const enabledCount = library.filter((skill) => active.has(skill.id)).length;

  const newSkill = () => openNew({ scope: 'agent', agentId: draft.id });

  return (
    <SectionFrame
      section="skills"
      actions={
        <>
          <Button asChild size="sm" variant="ghost" icon={<LibraryIcon strokeWidth={1.75} />}>
            <Link to="/agents/skills">{t('skills.openLibrary')}</Link>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus strokeWidth={1.75} />}
            onClick={newSkill}
          >
            {t('skills.new')}
          </Button>
        </>
      }
    >
      {unavailable || effective.error || effective.status === 'unavailable' ? (
        <Retry
          retry={() => {
            void refetch();
            void effective.refetch();
          }}
        />
      ) : !ready || !effective.data ? (
        <Skeleton lines={6} />
      ) : (
        <>
          {own.length + library.length > SEARCH_FROM ? (
            <SearchInput
              size="sm"
              value={query}
              onValueChange={setQuery}
              placeholder={t('skills.searchAgent')}
              aria-label={t('skills.searchAgent')}
              clearLabel={t('common:actions.clear')}
              containerClassName="-mt-2"
            />
          ) : null}

          <section aria-labelledby="skills-own" className="flex flex-col gap-2">
            <h3 id="skills-own" className="text-sm font-medium">
              {t('skills.groups.own', { name: draft.name })}
            </h3>
            {own.length === 0 ? (
              <p className="flex items-center gap-3 rounded-lg border border-dashed border-line px-4 py-3 text-sm text-fg-muted">
                <Mascot spec={draft.mascot} mood="idle" size="md" />
                {t('skills.emptyHint')}
              </p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {visible(own).map((skill) => (
                  <AgentSkillRow key={skill.id} skill={skill} onOpen={() => openSkill(skill.id)} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="skills-library" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h3 id="skills-library" className="text-sm font-medium">
                {t('skills.groups.library')}
              </h3>
              <span className="text-xs text-fg-muted tabular">
                {t('skills.enabledCount', { count: enabledCount, total: library.length })}
              </span>
            </div>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {visible(library).map((skill) => (
                <AgentSkillRow
                  key={skill.id}
                  skill={skill}
                  onOpen={() => openSkill(skill.id)}
                  enabled={active.has(skill.id)}
                  switchLabel={t('skills.toggleLabel', { title: skill.title, name: draft.name })}
                  onEnabledChange={(on) =>
                    void runCommand('skills.setEnabled', {
                      agentId,
                      skillId: skill.id,
                      enabled: on,
                    }).catch(() => undefined)
                  }
                />
              ))}
            </ul>
          </section>
        </>
      )}
      <SkillEditorDrawer agents={agents} />
    </SectionFrame>
  );
}

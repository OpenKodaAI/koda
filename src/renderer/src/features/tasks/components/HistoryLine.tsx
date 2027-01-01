import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { useDates } from '@/shared/preferences';
import type { ParsedEvent } from '../lib/history';
import { eventState } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { useStates } from '../store/use-team-workflow';
import { StateGlyph } from './StateGlyph';

export interface HistoryLineProps {
  event: Exclude<ParsedEvent, { kind: 'comment' }>;
  /** A workflow rule or the other tracker did it: the line starts the sentence. */
  auto: boolean;
  agents: Map<string, Agent>;
}

/** One history code in words. Names and keys from outside are plain text. */
export function HistoryLine({ event, auto, agents }: HistoryLineProps): ReactNode {
  const { t, i18n } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = useStates();
  const dates = useDates();
  switch (event.kind) {
    case 'created':
      return event.source && event.source !== 'koda'
        ? t('activity.imported', { source: t(`source.${event.source}`, event.source) })
        : t('activity.created');
    case 'status': {
      const state = eventState(event.stateId, states);
      return (
        <>
          {auto ? t('activity.autoMovedTo') : t('activity.movedTo')}{' '}
          <span className="inline-flex items-center gap-1 align-[-2px] text-fg-secondary">
            {state ? <StateGlyph state={state} size={12} /> : null}
            {state ? nameOf(state) : t('activity.removedState')}
          </span>
        </>
      );
    }
    case 'assigned': {
      if (!event.agentId) return t('activity.unassigned');
      const name = agents.get(event.agentId)?.name ?? t('activity.formerAgent');
      return t('activity.assigned', { name });
    }
    case 'priority':
      return t('activity.priority', { priority: t(`priority.${event.priority}`) });
    case 'due': {
      const day = new Date(event.at ?? '');
      if (Number.isNaN(day.getTime())) return t('activity.dueCleared');
      return t('activity.due', { date: dates.date(day) });
    }
    case 'labels': {
      const list = (names: string[]) => new Intl.ListFormat(i18n.language).format(names);
      return [
        event.added.length ? t('activity.labelsAdded', { names: list(event.added) }) : null,
        event.removed.length ? t('activity.labelsRemoved', { names: list(event.removed) }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'run':
      return t(`activity.run.${event.state}`);
    case 'branch':
      return t('activity.branch', { name: event.name });
    case 'pull':
      return t('activity.pull', { number: event.number });
    case 'external':
      return t(`activity.external.${event.what}`, {
        field: event.field ? t(`sync.field.${event.field}`, event.field) : '',
      });
    case 'title':
      return t('activity.renamed');
    case 'resumed':
    case 'routing-failed':
    case 'unknown':
      return t(`activity.${event.kind}`);
  }
}

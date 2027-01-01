import { ChevronLeft, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, IconButton, Tooltip } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { legacyEntityId, runCommand } from '@/services';
import { InPageBar, usePageBar } from '@/shared/layout';
import { useAgentLive } from '@/shared/agents';
import { roleLabel } from '@/shared/lib/role-label';
import type { EditorSection } from '../lib/sections';
import { useDraft } from '../store/draft-context';
import { AgentMenu } from './AgentMenu';
import { AgentStatusLine } from './AgentStatusLine';
import { InlineName } from './InlineName';

export interface EditorHeaderProps {
  onSelectSection: (section: EditorSection) => void;
}

/** The agent itself: its character, its name, what it does now, and the way to talk to it. */
export function EditorHeader({ onSelectSection }: EditorHeaderProps) {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  const draft = useDraft((state) => state.draft);
  const original = useDraft((state) => state.original);
  const setField = useDraft((state) => state.set);
  // What the agent is doing now (by its saved id), with the draft's record as the fallback.
  const now = { ...draft, id: original.id, state: original.state };
  const live = useAgentLive(now);

  // The agent's DM by its real id: `conversations.create` of a DM opens the existing one (L06 §4.1).
  const openChat = async () => {
    const dm = await runCommand('conversations.create', {
      kind: 'dm',
      agentIds: [original.coreId],
    }).catch(() => undefined);
    if (dm) void navigate(`/chat/${legacyEntityId(dm.id)}`);
  };

  const bar = usePageBar();

  const look = (
    <button
      type="button"
      onClick={() => onSelectSection('identity')}
      aria-label={t('editor.editLook')}
      className="rounded-2xl transition-transform duration-(--duration-press) ease-press active:scale-95"
    >
      <Mascot
        spec={draft.mascot}
        mood={original.state === 'paused' ? 'sleeping' : live.mood}
        size={bar ? 88 : 64}
      />
    </button>
  );
  const name = <InlineName value={draft.name} onChange={(next) => setField('name', next)} />;
  const actions = (
    <>
      <Button
        size="sm"
        variant="primary"
        icon={<MessageSquare strokeWidth={1.75} />}
        onClick={() => void openChat()}
        aria-label={t('actions.chat')}
      >
        {t('actions.chat')}
      </Button>
      <AgentMenu />
    </>
  );

  if (bar)
    return (
      <>
        <InPageBar
          lead={
            <IconButton
              size="lg"
              label={t('editor.backToAgents')}
              onClick={() => void navigate('/agents')}
            >
              <ChevronLeft strokeWidth={1.75} className="size-5.5" />
            </IconButton>
          }
          title={name}
          actions={actions}
        />
        <div className="flex shrink-0 flex-col items-center gap-1 px-6 pt-2 pb-4">
          {look}
          <span className="max-w-full truncate text-base text-fg-muted">
            {roleLabel(draft.role)}
          </span>
          <AgentStatusLine agent={now} />
        </div>
      </>
    );

  return (
    <header className="flex shrink-0 items-center gap-4 px-6 pt-4 pb-5">
      <Tooltip content={t('editor.backToAgents')} side="bottom">
        <IconButton
          label={t('editor.backToAgents')}
          onClick={() => void navigate('/agents')}
          className="-mr-2 -ml-2"
        >
          <ChevronLeft strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
      {look}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2">
          {name}
          <span className="min-w-0 truncate text-base text-fg-muted">{roleLabel(draft.role)}</span>
        </div>
        <AgentStatusLine agent={now} />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </header>
  );
}

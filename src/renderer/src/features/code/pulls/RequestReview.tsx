import { UserRoundPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Popover, toast } from '@/design-system/primitives';
import { legacyEntityId, useCommand } from '@/services';
import { pullInput, type Project, type PullRequestView as PullRequest } from '@/services/code';
import { useAgents } from '../hooks/use-agents';
import { CommandError } from '../shared/CommandError';
import { HandoffAvatar } from '../shared/HandoffAvatar';

export interface RequestReviewProps {
  pr: PullRequest;
  repo: Project;
  /** The project has no review agent yet: open its settings. */
  onChoose: () => void;
}

/** Who should review: the project's agent in one click, or a person by login. */
export function RequestReview({ pr, repo, onChoose }: RequestReviewProps) {
  const { t } = useTranslation('code');
  const { byId } = useAgents();
  const ask = useCommand('code.requestReview');
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState('');
  const agentId = repo.reviewerAgentId;
  const agent = agentId ? byId.get(legacyEntityId(agentId)) : undefined;
  const busy = ask.state === 'pending';
  async function request(reviewer: { login: string } | { agentId: string }) {
    if (!(await ask.run({ ...pullInput(pr.repoId, pr.number), reviewer }))) return;
    setLogin('');
    setOpen(false);
    toast({ title: t('review.requested'), tone: 'success' });
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      label={t('review.request')}
      className="w-72"
      trigger={
        <Button size="sm" icon={<UserRoundPlus strokeWidth={1.75} />}>
          {t('review.request')}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <Button
          className="w-full justify-start"
          icon={<HandoffAvatar agent={agent} size={18} />}
          disabled={busy}
          onClick={() => {
            if (agentId) return void request({ agentId });
            setOpen(false);
            onChoose();
          }}
        >
          {agent
            ? t('review.ask', { name: agent.name })
            : agentId
              ? t('review.askDefault')
              : t('pipelines.choose')}
        </Button>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (login.trim() && !busy) void request({ login: login.trim() });
          }}
        >
          <Input
            value={login}
            maxLength={256}
            spellCheck={false}
            autoCapitalize="none"
            aria-label={t('review.login')}
            placeholder={t('review.login')}
            disabled={busy}
            onChange={(event) => setLogin(event.target.value)}
          />
          <Button type="submit" disabled={!login.trim() || busy}>
            {t('review.send')}
          </Button>
        </form>
        <CommandError error={ask.error} />
      </div>
    </Popover>
  );
}

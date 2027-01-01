import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input, Select } from '@/design-system/primitives';
import { legacyEntityId, useCommand } from '@/services';
import { projectInput, useProjects } from '@/services/code';
import { useRemoteHost } from '@/features/hosts';
import { CommandError } from '../shared/CommandError';
import { AgentChoice } from './AgentChoice';

type Origin = 'ref' | 'issue' | 'pull';
type Props = {
  repoId: string;
  defaultBranch: string;
  initial?: { kind: 'issue' | 'pull'; number: number };
  onClose: () => void;
};
export function NewWorktreeDialog({ repoId, defaultBranch, initial, onClose }: Props) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const create = useCommand('code.createWorktree');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Origin>(initial?.kind ?? 'ref');
  const [start, setStart] = useState(initial ? String(initial.number) : defaultBranch);
  const [agentId, setAgent] = useState<string | null>(null);
  // A worktree is always where its project is (L20 §3.2).
  const project = useProjects().data?.find(({ id }) => id === repoId);
  const machine = useRemoteHost(project?.hostId);
  const pending = create.state === 'pending';
  const valid =
    kind === 'ref'
      ? !!start.trim()
      : /^[1-9][0-9]*$/.test(start) && Number.isSafeInteger(Number(start));
  async function submit() {
    if (pending || !valid) return;
    const from =
      kind === 'issue'
        ? { issue: Number(start) }
        : kind === 'pull'
          ? { pull: Number(start) }
          : { ref: start.trim() };
    const result = await create.run({
      ...projectInput(repoId),
      from,
      ...(name ? { name } : {}),
      ...(agentId ? { agentId } : {}),
    });
    if (!result) return;
    onClose();
    void navigate(`/code/${repoId}/changes/${legacyEntityId(result.id)}`);
  }
  return (
    <Dialog
      open
      size="sm"
      title={t('trees.new')}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      closeLabel={t('common:actions.close')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('trees.name')} hint={t('trees.nameHint')}>
          <Input
            value={name}
            disabled={pending}
            maxLength={64}
            pattern="[a-z0-9][a-z0-9._\-]{0,63}"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('trees.start')}>
          <Select<Origin>
            value={kind}
            disabled={pending}
            options={[
              { value: 'ref', label: t('trees.ref') },
              { value: 'issue', label: t('trees.issue') },
              { value: 'pull', label: t('trees.pull') },
            ]}
            onValueChange={(value) => {
              setKind(value);
              setStart(value === 'ref' ? defaultBranch : '');
            }}
          />
        </Field>
        <Field label={t(kind === 'ref' ? 'trees.refName' : 'trees.number')}>
          <Input
            value={start}
            onChange={(e) => setStart(e.target.value)}
            maxLength={256}
            spellCheck={false}
            disabled={pending}
            required
          />
        </Field>
        <AgentChoice
          label={t('trees.agent')}
          value={agentId ?? undefined}
          disabled={pending}
          onChange={setAgent}
        />
        {machine ? (
          <p className="text-xs text-fg-muted">{t('trees.runsOn', { name: machine.name })}</p>
        ) : null}
        <CommandError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" type="button" onClick={onClose} disabled={pending}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" type="submit" loading={pending} disabled={!valid}>
            {t('trees.new')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

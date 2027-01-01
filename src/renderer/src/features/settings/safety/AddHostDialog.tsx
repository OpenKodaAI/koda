import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EgressHost } from './types';
import { Dialog, Field, Input, Select } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { AgentSelect } from '../components/AgentSelect';
import type { AgentRow } from '../lib/use-agent-rows';
import { CommandError } from './CommandError';
import { DialogActions } from './DialogActions';

export interface AddHostDialogProps {
  agents: readonly AgentRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type HostClass = EgressHost['class'];

/** Opens one host to commands; sending data there is a choice of its own. */
export function AddHostDialog({ agents, open, onOpenChange }: AddHostDialogProps) {
  const { t } = useTranslation('settings');
  const form = useId();
  const add = useCommand('guardrails.addEgressHost');
  const [host, setHost] = useState('');
  const [hostClass, setClass] = useState<HostClass>('fetch-only');
  const [agentId, setAgentId] = useState('');
  const submit = async () => {
    if (!host.trim() || add.state === 'pending') return;
    const saved = await add.run({
      host: host.trim(),
      class: hostClass,
      ...(agentId ? { scope: 'agent', scopeId: agentId } : { scope: 'global' }),
    });
    if (saved) onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('safety.hosts.addTitle')}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t('safety.hosts.add')}
          pending={add.state === 'pending'}
          disabled={!host.trim()}
          onCancel={() => onOpenChange(false)}
        />
      }
    >
      <form
        id={form}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t('safety.hosts.host')} hint={t('safety.hosts.hostHint')}>
          <Input
            value={host}
            placeholder="registry.example.com"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setHost(event.target.value)}
          />
        </Field>
        <Field label={t('safety.hosts.classLabel')} hint={t(`safety.hosts.classHint.${hostClass}`)}>
          <Select<HostClass>
            value={hostClass}
            onValueChange={setClass}
            options={(['fetch-only', 'write-capable'] as const).map((value) => ({
              value,
              label: t(`safety.hosts.class.${value}`),
            }))}
          />
        </Field>
        <Field label={t('safety.rule.agent')}>
          <AgentSelect
            agents={agents}
            value={agentId}
            onChange={setAgentId}
            all={t('safety.allAgents')}
          />
        </Field>
        <CommandError error={add.error} />
      </form>
    </Dialog>
  );
}

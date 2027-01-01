import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/design-system/primitives';
import {
  newCommandKey,
  runCommand,
  type CoreAutomation,
  type CoreRoutine,
  type OptimisticPatch,
} from '@/services';
import { offerLaunchAtLogin } from '../store/login-offer';
import { LIST_INPUT } from './use-automations';

type Id = CoreAutomation['id'];
interface Named {
  id: Id;
  name: string;
  /** Of a routine: its agent, whose list shows it too. */
  agentId?: string | null;
}

const patchRow = (
  { id, agentId }: Named,
  change: Partial<Pick<CoreAutomation, 'enabled' | 'pausedReason'>>,
): OptimisticPatch[] => [
  ...(agentId
    ? [
        {
          path: 'routines.list' as const,
          input: { agentId: agentId as `agt_${string}` },
          update: (previous: unknown) =>
            (previous as CoreRoutine[]).map((row) => (row.id === id ? { ...row, ...change } : row)),
        },
      ]
    : []),
  {
    path: 'automations.list',
    input: LIST_INPUT,
    update: (previous) => {
      const page = previous as { items: CoreAutomation[] };
      return {
        ...page,
        items: page.items.map((row) => (row.id === id ? { ...row, ...change } : row)),
      };
    },
  },
  {
    path: 'automations.get',
    input: { id },
    update: (previous) => ({ ...(previous as CoreAutomation), ...change }),
  },
];

/** `undefined` when the Core refused: the data layer has said why and taken the change back. */
const settle = <T>(command: Promise<T>): Promise<T | undefined> => command.catch(() => undefined);

/** What the row, the menu and the header can do to an automation (L18 §3.2). */
export function useAutomationCommands() {
  const { t } = useTranslation('automations');
  return useMemo(
    () => ({
      async setEnabled(target: Named, enabled: boolean) {
        const { id, name } = target;
        const row = await settle(
          runCommand(
            'automations.setEnabled',
            { id, enabled },
            {
              optimistic: () =>
                patchRow(target, enabled ? { enabled } : { enabled, pausedReason: 'user' }),
            },
          ),
        );
        if (!row) return false;
        void offerLaunchAtLogin(row);
        toast({
          id: `automation-toggle-${id}`,
          title: t(enabled ? 'toast.enabled' : 'toast.paused', { name }),
          duration: 2500,
        });
        return true;
      },
      async runNow({ id, name }: Named) {
        const started = await settle(runCommand('automations.runNow', { id }));
        if (started) toast({ title: t('toast.runStarted', { name }) });
        return started !== undefined;
      },
      async test({ id, name }: Named) {
        const started = await settle(runCommand('automations.test', { id }));
        if (started) toast({ title: t('toast.testStarted', { name }) });
      },
      cancelRun: (runId: CoreAutomation['runs'][number]['id']) =>
        settle(runCommand('automations.cancelRun', { runId })),
      duplicate: ({ id, name }: Named) =>
        settle(
          runCommand('automations.duplicate', {
            id,
            name: t('toast.copyName', { name }).slice(0, 80),
            idempotencyKey: newCommandKey(),
          }),
        ),
      async remove({ id, name }: Named) {
        const gone = await settle(
          id.startsWith('rtn_')
            ? runCommand('routines.delete', { id: id as `rtn_${string}` })
            : runCommand('automations.delete', { id: id as `aut_${string}` }),
        );
        if (gone) toast({ title: t('toast.deleted', { name }) });
        return gone !== undefined;
      },
    }),
    [t],
  );
}

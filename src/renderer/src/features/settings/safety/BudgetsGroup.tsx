import { Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import type { Budget } from './types';
import { Button, IconButton, Link, Menu, MenuItem, Switch } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { formatCost, formatTokens } from '@/shared/lib/format';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useAgentRows } from '../lib/use-agent-rows';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { BudgetDialog } from './BudgetDialog';
import { GroupNotice } from './GroupNotice';

const icon = { strokeWidth: 1.75 } as const;
const MICRO = 1_000_000;

/** Limits of a run and of an agent's day, for every agent and for one (L09 §5.13). */
export function BudgetsGroup() {
  const { t, i18n } = useTranslation('settings');
  const query = useQuery('guardrails.budgets', {});
  const agents = useAgentRows() ?? [];
  const set = useCommand('guardrails.setBudget');
  const drop = useCommand('guardrails.removeBudget');
  const [editor, setEditor] = useState<{ budget?: Budget; open: boolean; turn: number }>({
    open: false,
    turn: 0,
  });
  const addButton = useDialogTrigger(editor.open && !editor.budget);
  const edit = (budget?: Budget) =>
    setEditor(({ turn }) => ({ ...(budget ? { budget } : {}), open: true, turn: turn + 1 }));

  const rows = query.data ?? [];
  const defaults = rows.filter((row) => row.agentId === null && row.scope !== 'workspace-month');
  const own = rows.filter((row) => row.agentId !== null);
  const locale = i18n.language;
  const cost = (micro: number) => formatCost(micro / MICRO, locale);
  const nameOf = (row: Budget) =>
    agents.find(({ id }) => id === row.agentId)?.view.name ?? t('safety.unknownAgent');
  const title = (row: Budget) =>
    row.agentId === null
      ? t(row.scope === 'run' ? 'rows.runBudget.label' : 'rows.agentDayBudget.label')
      : `${nameOf(row)} · ${t(`safety.budgets.scope.${row.scope}`)}`;
  const facts = (row: Budget) =>
    [
      t('safety.budgets.upTo', { amount: cost(row.limitMicroUsd) }),
      row.limitTokens === null
        ? ''
        : t('safety.budgets.upToTokens', { tokens: formatTokens(row.limitTokens, locale) }),
      t(`safety.budgets.basis.${row.basis}`),
      row.spentMicroUsd === null
        ? ''
        : t('safety.budgets.spent', { amount: cost(row.spentMicroUsd) }),
    ]
      .filter(Boolean)
      .join(' · ');
  const toggle = (row: Budget) => (
    <Switch
      checked={row.enabled}
      aria-label={t('safety.budgets.enable', { name: title(row) })}
      onCheckedChange={(enabled) =>
        void set.run({
          scope: row.scope,
          ...(row.agentId ? { agentId: row.agentId } : {}),
          limitMicroUsd: row.limitMicroUsd,
          enabled,
        })
      }
    />
  );

  return (
    <>
      <SettingGroup
        id="safetyBudgets"
        description={t('safety.budgets.intro')}
        action={
          // In the line and not behind the mark: nothing in a tooltip can be reached.
          <Link asChild className="text-sm text-fg-muted hover:text-fg">
            <RouterLink to="/reports">{t('safety.budgets.monthly')}</RouterLink>
          </Link>
        }
      >
        <GroupNotice query={query}>
          {(['run', 'agent-day'] as const).map((scope) => {
            const row = defaults.find((item) => item.scope === scope);
            return row ? (
              <SettingRow
                key={scope}
                id={scope === 'run' ? 'runBudget' : 'agentDayBudget'}
                below={<p className="text-xs text-fg-secondary">{facts(row)}</p>}
              >
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('safety.budgets.edit', { name: title(row) })}
                  onClick={() => edit(row)}
                >
                  {t('actions.change')}
                </Button>
                {toggle(row)}
              </SettingRow>
            ) : null;
          })}
          <SettingRow
            id="agentBudgets"
            below={
              own.length ? (
                <ul aria-label={t('rows.agentBudgets.label')} className="flex flex-col gap-2">
                  {own.map((row) => (
                    <li key={row.id} className="flex items-center gap-3" data-budget={row.id}>
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="text-sm text-fg">{title(row)}</span>
                        <span className="text-xs text-fg-muted">{facts(row)}</span>
                      </div>
                      {toggle(row)}
                      <Menu
                        align="end"
                        trigger={
                          <IconButton
                            size="sm"
                            label={t('safety.budgets.menu', { name: title(row) })}
                          >
                            <Ellipsis {...icon} />
                          </IconButton>
                        }
                      >
                        <MenuItem icon={<Pencil {...icon} />} onSelect={() => edit(row)}>
                          {t('safety.edit')}
                        </MenuItem>
                        <MenuItem
                          tone="danger"
                          icon={<Trash2 {...icon} />}
                          onSelect={() => void drop.run({ budgetId: row.id })}
                        >
                          {t('safety.budgets.remove')}
                        </MenuItem>
                      </Menu>
                    </li>
                  ))}
                </ul>
              ) : null
            }
          >
            <Button
              ref={addButton}
              size="sm"
              variant="secondary"
              icon={<Plus {...icon} />}
              disabled={agents.length === 0 || defaults.length === 0}
              aria-label={t('safety.budgets.addNamed')}
              onClick={() => edit()}
            >
              {t('safety.budgets.add')}
            </Button>
          </SettingRow>
        </GroupNotice>
      </SettingGroup>
      <BudgetDialog
        key={editor.turn}
        defaults={defaults}
        taken={own}
        {...(editor.budget ? { budget: editor.budget } : {})}
        title={editor.budget ? title(editor.budget) : t('safety.budgets.addTitle')}
        agents={agents}
        open={editor.open}
        onOpenChange={(open) => setEditor((now) => ({ ...now, open }))}
      />
    </>
  );
}

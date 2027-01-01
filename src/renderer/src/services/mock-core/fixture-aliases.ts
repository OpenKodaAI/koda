import { integrations } from '../../mocks/integrations';
import { agents as legacyAgents } from '../../mocks/agents';
import { automations as legacyAutomations } from '../../mocks/automations';
import { providers as legacyProviders } from '../../mocks/providers';
import { tasks as legacyTasks } from '../../mocks/tasks';
import { conversations as legacyConversations, repos as legacyRepos } from '../../mocks/workspace';
import { fixtureId } from './kernel';

/** The mock serves the fixture slugs under deterministic contract IDs. */
let table: Map<string, string> | undefined;
/** Fixture model slug → mock Core model id (`claude-opus-5-5` → `prv_…:claude-opus-5-5`). */
let models: Map<string, string> | undefined;

function aliases(): Map<string, string> {
  if (table) return table;
  table = new Map();
  for (const row of integrations) {
    for (const account of row.accounts) table.set(fixtureId('acc', account.id), account.id);
  }
  for (const agent of legacyAgents) table.set(fixtureId('agt', agent.id), agent.id);
  for (const row of legacyConversations) table.set(fixtureId('cnv', row.id), row.id);
  for (const repo of legacyRepos) {
    table.set(fixtureId('rep', repo.id), repo.id);
    for (const tree of repo.worktrees) table.set(fixtureId('wtr', tree.id), tree.id);
  }
  for (const row of legacyAutomations) table.set(fixtureId('aut', row.id), row.id);
  for (const row of legacyTasks) table.set(fixtureId('tsk', row.id), row.id);
  for (const row of legacyProviders) table.set(fixtureId('prv', row.id), row.id);
  models = new Map();
  for (const row of legacyProviders) {
    for (const model of row.models) {
      const core = `${fixtureId('prv', row.id)}:${model.slug}`;
      table.set(core, model.id);
      models.set(model.id, core);
    }
  }
  return table;
}

export function fixtureSlug(id: string): string {
  return aliases().get(id) ?? id;
}

export type FixturePrefix = 'agt' | 'aut' | 'cnv' | 'prv' | 'rep' | 'tsk' | 'wtr';

export function fixtureEntityId(prefix: FixturePrefix, id: string): string {
  const core = fixtureId(prefix, id);
  return aliases().has(core) ? core : id;
}

export function fixtureModelId(id: string): string {
  aliases();
  return models?.get(id) ?? id;
}

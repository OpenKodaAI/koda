import type { OutputOf } from '@/services';
import { pageOfSetting } from './setting-rows';

export type ImportReport = NonNullable<OutputOf<'storage.lastImportReport'>>;
type Item = ImportReport['disabled'][number];

export interface ReportGroup {
  /** Where the person turns these on again. Nothing for what is gone for good. */
  to?: string;
  /** The message of the Core that says what happened to them. */
  labelKey: string;
  /** The kind of the rows, when the message does not say it. */
  table?: string;
  items: Item[];
}

/** The page of each kind. A kind that is not here has no switch to turn on again. */
const PAGES: Record<string, string> = {
  automations: '/automations',
  hosts: '/settings/hosts',
  task_source_links: '/settings/tasks',
  integration_accounts: '/integrations',
  integration_grants: '/integrations',
  integration_postgres: '/integrations',
  mcp_servers: '/integrations',
  tool_definitions: '/integrations',
  agents: '/agents',
  settings: '/settings/general',
  skills: '/agents/skills',
  model_defaults: '/settings/providers',
  provider_credential: '/settings/providers',
  provider_credentials: '/settings/providers',
  runtime_full_access_acks: '/settings/labs',
  runtime_authorizations: '/settings/labs',
  trusted_folder: '/settings/safety',
  trusted_folders: '/settings/safety',
  guardrail_rules: '/settings/safety',
  guardrail_state: '/settings/safety',
  egress_hosts: '/settings/safety',
  budgets: '/settings/safety',
  unsandboxed_targets: '/settings/safety',
};

export const COVERED_RESET = 'storage.import.covered_reset';

/** Rows with the same message and place together, in the order the Core found them. */
export function groupsOf(report: ImportReport): ReportGroup[] {
  const groups = new Map<string, ReportGroup>();
  for (const item of report.disabled) {
    // One message stands for every permission that went back to its default: say which kind.
    const table = item.labelKey === COVERED_RESET ? item.kind : undefined;
    // Settings have a page each, so those of one page are together.
    const to = (item.kind === 'settings' && pageOfSetting(item.id)) || PAGES[item.kind];
    const key = `${item.labelKey}\n${table ?? ''}\n${to ?? ''}`;
    const group = groups.get(key) ?? {
      labelKey: item.labelKey,
      ...(to ? { to } : {}),
      ...(table ? { table } : {}),
      items: [],
    };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}

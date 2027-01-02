import type { ReferenceKind } from './mentions';

/** A connection, a task or a source that `@` names in the chat (L19 §5.1.2). */
export interface ChatReference {
  /** `integration:gmail`: unlike the id of an agent and of every other reference. */
  id: string;
  /** What stands in the text after the `@`. */
  name: string;
  /**
   * What the person sees in its place. The title of a source can come from anywhere, so the message
   * holds its identifier and never the title (R385).
   */
  label?: string;
  reference: ReferenceKind;
  /** The logo of an integration. */
  brand?: string;
  /** What it is, beside its name in the menu: an account, the title of a task. */
  detail?: string;
  /** Where the person sees it. */
  href: string;
  /** The menu of `@` offers it. Written out, any of them counts. */
  offered: boolean;
  /** The agent of the chat cannot use it until the person allows it. */
  blocked?: boolean;
}

export interface ReferenceSources {
  integrations?: readonly {
    id: string;
    name: string;
    brand: string;
    kind: string;
    status: string;
    agentIds: readonly string[];
    accounts: readonly { name: string }[];
  }[];
  servers?: readonly { id: string; name: string; enabled?: boolean; origin?: string }[];
  tasks?: readonly { id: string; key: string; title: string }[];
  knowledge?: readonly { id: string; name: string; status: string }[];
}

/** As the Core compares names (L02 §2 `name_key`). */
const nameKey = (name: string) =>
  name.trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * What `@` can name in a chat with `agentId`, in the order in which the Core looks: an integration,
 * an MCP server, a source of the agent's knowledge, a task. Of two with one name, the first is it.
 */
export function chatReferences(
  { integrations = [], servers = [], tasks = [], knowledge = [] }: ReferenceSources,
  agentId: string | undefined,
  integrationHref: (id: string) => string,
): ChatReference[] {
  const all: ChatReference[] = [
    ...integrations
      // A link that other services call has nothing that an agent could use.
      .filter(({ kind }) => kind !== 'link')
      .map(({ id, name, brand, status, agentIds, accounts }) => ({
        ...{ id: `integration:${id}`, name, brand, reference: 'integration' as const },
        ...(accounts.length ? { detail: accounts.map((one) => one.name).join(', ') } : {}),
        ...{ href: integrationHref(id), offered: status !== 'available' },
        ...(agentId !== undefined && !agentIds.includes(agentId) ? { blocked: true } : {}),
      })),
    ...servers
      // The server behind an integration goes by the name of the integration.
      .filter(({ origin }) => origin !== 'integration')
      .map(({ id, name, enabled }) => ({
        ...{ id: `server:${id}`, name, reference: 'server' as const },
        ...{ href: '/integrations', offered: enabled !== false },
      })),
    ...knowledge.map(({ id, name, status }) => ({
      ...{ id: `knowledge:${id}`, name: id, label: name, reference: 'knowledge' as const },
      href: `/agents/${agentId}?section=knowledge`,
      offered: status === 'indexed',
    })),
    ...tasks.map(({ id, key, title }) => ({
      ...{ id: `task:${id}`, name: key, detail: title, reference: 'task' as const },
      ...{ href: `/tasks/${id}`, offered: true },
    })),
  ];
  const taken = new Set<string>();
  return all.filter(({ name }) => {
    const key = nameKey(name);
    if (key === '' || taken.has(key)) return false;
    taken.add(key);
    return true;
  });
}

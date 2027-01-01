import type { KodaClient } from '@koda/contracts/rpc';

/** One representative call of the queries behind the list screens (L27 §5.2). */
export function listQueries(client: KodaClient, conversationId: string) {
  return {
    'agents.list': () => client.agents.list({}),
    'conversations.list': () => client.conversations.list({}),
    'conversations.get': () => client.conversations.get({ id: conversationId }),
    'messages.list': () => client.messages.list({ conversationId }),
    'inbox.list': () => client.inbox.list({ filter: 'all' }),
    'inbox.counts': () => client.inbox.counts({}),
    'tasks.list': () => client.tasks.list({}),
    'tasks.counts': () => client.tasks.counts({}),
    'automations.list': () => client.automations.list({}),
    'providers.list': () => client.providers.list({}),
    'approvals.list': () => client.approvals.list({}),
    'integrations.list': () => client.integrations.list({}),
    'skills.list': () => client.skills.list({}),
    'runs.listActive': () => client.runs.listActive({}),
    'settings.all': () => client.settings.all({}),
    'search.query': () => client.search.query({ q: 'harbour' }),
    'reports.usage': () => client.reports.usage({ range: '90d' }),
  } as const;
}

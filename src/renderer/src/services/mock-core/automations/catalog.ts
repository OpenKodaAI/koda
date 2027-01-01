import type { EventCatalogSource } from '@koda/contracts/entities/event-sources';
import type { EventScopeKind } from '@koda/contracts/entities/automation-trigger';
import type { MockContext } from '../handlers/types';

/** `automations.eventCatalog` with the sources, events and needs of L18 §5.7.1, as the Core lists them. */

type Rows = [name: string, fields: string[], scope: EventScopeKind | null][];

export const KODA_SOURCE = 'koda';

interface Source {
  source: string;
  paths: { poll: boolean; webhook: boolean };
  events: Rows;
  /** Its API takes a credential of its own (L16 §5.13). */
  ownCredential?: boolean;
  /** Koda can create the webhook at the vendor, and who chooses its secret (or the account has it). */
  webhook?: { koda: boolean; secret: 'koda' | 'vendor' | 'account' };
  anyEvent?: boolean;
  changesFromSecondObservation?: boolean;
}

const pull = ['author', 'status', 'label', 'branch', 'base'];
const issue = ['author', 'status', 'label'];
const pipeline = ['status', 'branch', 'workflow'];
const linear = ['status', 'assignee', 'label', 'author', 'priority', 'team'];
const sentry = ['status', 'level', 'project'];
const slack = ['author', 'channel', 'reply'];
const stripe = ['status', 'customer', 'currency', 'amount', 'live'];
const BOTH = { poll: true, webhook: true };
const POLL = { poll: true, webhook: false };
const NONE = { poll: false, webhook: false };

const SOURCES: Source[] = [
  {
    source: KODA_SOURCE,
    paths: NONE,
    events: [
      ['task.created', ['status', 'agent'], null],
      ['task.status_changed', ['status', 'from', 'agent'], null],
      ['task.assigned', ['status', 'agent'], null],
      ['run.failed', ['agent'], null],
      ['automation.run_failed', ['automation', 'code'], null],
      ['integration.account_expired', ['integration', 'account'], null],
    ],
  },
  {
    source: 'github',
    paths: BOTH,
    webhook: { koda: true, secret: 'koda' },
    events: [
      ['issues.opened', issue, 'repository'],
      ['issues.closed', issue, 'repository'],
      ['pull_request.opened', pull, 'repository'],
      ['pull_request.merged', pull, 'repository'],
      ['pull_request.review_requested', [...pull, 'reviewer'], 'repository'],
      ['workflow_run.failed', pipeline, 'repository'],
      ['release.published', ['tag', 'prerelease'], 'repository'],
    ],
  },
  {
    source: 'gitlab',
    paths: BOTH,
    webhook: { koda: true, secret: 'koda' },
    events: [
      ['issue.opened', issue, 'project'],
      ['merge_request.opened', pull, 'project'],
      ['merge_request.merged', pull, 'project'],
      ['pipeline.failed', pipeline, 'project'],
    ],
  },
  {
    source: 'bitbucket',
    paths: BOTH,
    webhook: { koda: true, secret: 'koda' },
    events: [
      ['pullrequest:created', pull, 'repository'],
      ['pullrequest:fulfilled', pull, 'repository'],
    ],
  },
  {
    source: 'linear',
    paths: POLL,
    ownCredential: true,
    events: [
      ['issue.created', linear, 'team'],
      ['issue.status_changed', linear, 'team'],
      ['issue.assigned', linear, 'team'],
      ['comment.created', ['author'], 'team'],
    ],
  },
  { source: 'jira', paths: POLL, ownCredential: true, events: [] },
  {
    source: 'slack',
    paths: BOTH,
    webhook: { koda: false, secret: 'vendor' },
    events: [
      ['app_mention', slack, 'channel'],
      ['message.channels', slack, 'channel'],
    ],
  },
  {
    source: 'sentry',
    paths: POLL,
    ownCredential: true,
    changesFromSecondObservation: true,
    events: [
      ['issue.created', sentry, 'organization'],
      ['issue.regressed', sentry, 'organization'],
      ['issue.resolved', sentry, 'organization'],
    ],
  },
  {
    source: 'gmail',
    paths: POLL,
    events: [['message.received', ['from', 'to', 'subject', 'label'], 'label']],
  },
  {
    source: 'stripe',
    paths: BOTH,
    ownCredential: true,
    anyEvent: true,
    webhook: { koda: true, secret: 'vendor' },
    events: [
      ['invoice.payment_failed', stripe, null],
      ['customer.subscription.deleted', stripe, null],
    ],
  },
  // The app secret that signs came with the account (R4305).
  {
    source: 'whatsapp',
    paths: NONE,
    webhook: { koda: false, secret: 'account' },
    events: [],
  },
  ...['notion', 'asana', 'clickup', 'pagerduty', 'intercom', 'hubspot', 'airtable', 'vercel'].map(
    (source): Source => ({ source, paths: NONE, ownCredential: true, events: [] }),
  ),
  ...[
    'google-calendar',
    'google-drive',
    'youtube',
    'trello',
    'dropbox',
    'zoom',
    'shopify',
    'discord',
    'postgres',
  ].map((source): Source => ({ source, paths: NONE, events: [] })),
];

export const sourceOf = (source: string) => SOURCES.find((row) => row.source === source);

/** The filter names of an event, or null when the source has no such event. */
export function fieldsOf(source: string, event: string): string[] | null {
  const known = sourceOf(source);
  const row = known?.events.find(([name]) => name === event);
  return row?.[1] ?? (known?.anyEvent ? [] : null);
}

export function accountsOf(state: MockContext['state'], source: string) {
  return state.connections.catalogue.get(source)?.view.accounts ?? [];
}

export function catalogOf(state: MockContext['state']): EventCatalogSource[] {
  return SOURCES.map(({ source, paths, events, ownCredential, changesFromSecondObservation }) => {
    const accounts = accountsOf(state, source);
    const needs =
      source === KODA_SOURCE
        ? undefined
        : accounts.length === 0
          ? ('account' as const)
          : ownCredential && !accounts.some((account) => account.apiCredentialSet)
            ? ('api-credential' as const)
            : undefined;
    return {
      source,
      accountIds: accounts.map((account) => account.id),
      paths,
      ...(needs ? { needs } : {}),
      ...(changesFromSecondObservation ? { changesFromSecondObservation: true } : {}),
      events: events.map(([name, fields, scope]) => ({ name, fields, scope })),
    };
  });
}

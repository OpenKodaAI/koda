import type { SourceDefinition } from '../../work/intake';
import { gmailSource } from './gmail';
import { jiraSource } from './jira';
import { linearSource } from './linear';
import type { AccountEventDeps } from './ports';
import { sentrySource } from './sentry';
import { slackSource } from './slack';
import { stripeSource } from './stripe';

/** `core/integrations/events`: the account sources of L18 §5.7.1. */
export { fetchGoogleKeys } from './google-keys';
export { createdIdPath } from './created';
export type { AccountEventDeps } from './ports';
export { eventApiProbe } from './probe';
export { trackerHttp } from './trackers';

/**
 * The sources of §5.7.1 that nothing reads yet. The picker lists them for a connected account and
 * offers no event, so nobody can save a trigger that would never start.
 */
const LISTED = [
  'notion',
  'asana',
  'clickup',
  'pagerduty',
  'intercom',
  'hubspot',
  'airtable',
  'google-calendar',
  'google-drive',
  'youtube',
  'trello',
  'dropbox',
  'zoom',
  'shopify',
  'vercel',
  'discord',
  'postgres',
] as const;
/** The API of these takes a credential of its own (L16 §5.13), so events are read with nothing else. */
export const API_SOURCES: ReadonlySet<string> = new Set([
  'linear',
  'jira',
  'sentry',
  'stripe',
  'notion',
  'asana',
  'clickup',
  'pagerduty',
  'intercom',
  'hubspot',
  'airtable',
  'vercel',
]);

/**
 * No event can start an automation yet. Its webhook feeds the chat bridge, which takes the whole
 * delivery, and the app secret that signs it came with the account (R4305).
 */
const WHATSAPP: SourceDefinition = {
  source: 'whatsapp',
  events: [],
  paths: { poll: false, webhook: true },
  webhook: { scheme: 'whatsapp', recorded: true, secret: 'account', koda: false },
};

export function accountSources(deps: AccountEventDeps): SourceDefinition[] {
  return [
    linearSource(deps),
    jiraSource(deps),
    slackSource(deps),
    sentrySource(deps),
    gmailSource(deps),
    stripeSource(deps),
    WHATSAPP,
    ...LISTED.map((source): SourceDefinition => ({
      source,
      events: [],
      paths: { poll: false, webhook: false },
      ...(API_SOURCES.has(source)
        ? {
            needs: (accountId: string) =>
              deps.credentials.hasApi(accountId) ? undefined : ('api-credential' as const),
          }
        : {}),
    })),
  ];
}

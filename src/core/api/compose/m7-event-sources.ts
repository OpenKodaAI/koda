import type { ForgeTarget } from '../../forge';
import { accountSources, type AccountEventDeps } from '../../integrations';
import type { EventDefinition, EventSource, SourceDefinition } from '../../work/intake';
import type { Kernel } from './types';

/** The table of L18 §5.7.1: the forge sources here, the account sources from the integrations. */

const REPO = 'repo:';
const pull = ['author', 'status', 'label', 'branch', 'base'];
const issue = ['author', 'status', 'label'];
const pipeline = ['status', 'branch', 'workflow'];

type Provider = ForgeTarget['provider'];
type Rows = [name: string, fields: string[], created?: boolean][];

const EVENTS: Record<Provider, Rows> = {
  github: [
    ['issues.opened', issue, true],
    ['issues.closed', issue],
    ['pull_request.opened', pull, true],
    ['pull_request.merged', pull],
    ['pull_request.review_requested', [...pull, 'reviewer']],
    ['workflow_run.failed', pipeline],
    ['release.published', ['tag', 'prerelease'], true],
  ],
  gitlab: [
    ['issue.opened', issue, true],
    ['merge_request.opened', pull, true],
    ['merge_request.merged', pull],
    ['pipeline.failed', pipeline],
  ],
  bitbucket: [
    ['pullrequest:created', pull, true],
    ['pullrequest:fulfilled', pull],
  ],
};

export interface ForgeEvents {
  source: EventSource;
  /** The repositories of an account that are open here. */
  repositories(provider: Provider, accountId: string): readonly string[];
}

export function forgeSources({ source, repositories }: ForgeEvents): SourceDefinition[] {
  return (['github', 'gitlab', 'bitbucket'] as const).map((provider): SourceDefinition => {
    const scope = provider === 'gitlab' ? 'project' : 'repository';
    return {
      source: provider,
      events: EVENTS[provider].map(([name, fields, created]): EventDefinition => ({
        name,
        fields,
        scope,
        ...(created ? { created } : {}),
      })),
      paths: { poll: true, webhook: true },
      adapter: source,
      // Without ids: each open repository of the account has its own poll and webhook.
      resources: (accountId, _event, wanted) =>
        (wanted?.ids.length ? wanted.ids : repositories(provider, accountId)).map(
          (id) => REPO + id,
        ),
      changed: ({ field, to }) =>
        provider === 'github' && field === 'status' && to === 'closed' ? 'issues.closed' : null,
      webhook: { scheme: provider, recorded: true, secret: 'koda', koda: true },
    };
  });
}

export function repositoriesOf(
  { db, config }: Pick<Kernel, 'db' | 'config'>,
  resolve: (repoId: string) => ForgeTarget | null,
): ForgeEvents['repositories'] {
  // An install names what it follows. What is open on a host has nothing to do with it (R5133).
  if (config.hostNamespace !== undefined) return () => [];
  const known = db.conn.prepare("select id from repos where trust = 'trusted'").pluck();
  return (provider, accountId) =>
    (known.all() as string[]).filter((id) => {
      const target = resolve(id);
      return target?.provider === provider && target.accountId === accountId;
    });
}

export const eventSources = (
  forge: ForgeEvents,
  accounts: AccountEventDeps,
): SourceDefinition[] => [...forgeSources(forge), ...accountSources(accounts)];

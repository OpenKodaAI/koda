import type { TaskPriority } from '@koda/contracts/entities/tasks';
import type { TaskSourceLink, TaskSyncField } from '@koda/contracts/entities/task-sync';

/** What a tracker looks like to the sync (L17 §5.10). Every vendor's shape ends in these. */

export type LinkedSource = TaskSourceLink['source'];
export type Transport = TaskSourceLink['transport'];
/** The fields of an issue that have one value. */
export type IssueField = Exclude<TaskSyncField, 'comment'>;

export interface UpstreamUser {
  id: string;
  name: string;
}

export interface UpstreamState {
  id: string;
  name: string;
  /** Linear's state type, or the key of Jira's status category. */
  type: string;
  /** Jira: the name of the resolution, which tells done from given up. */
  resolution?: string | undefined;
}

export interface UpstreamComment {
  id: string;
  author: string;
  text: string;
  at: number;
  /** The outbox row that made it, for a tracker that keeps this with the comment. */
  marker?: string | undefined;
}

/** The three parts of a `ref`. */
export const refParts = (ref: string): { siteId: string; id: string } => {
  const [, siteId = '', id = ''] = ref.split(':');
  return { siteId, id };
};

/** Whether a `ref` only has the key: what an MCP server tells about an issue of Linear. */
export const isKeyRef = (ref: string): boolean => /^[A-Za-z]\w*-\d+$/.test(refParts(ref).id);

/** One whole issue, read at once. */
export interface UpstreamIssue {
  id: string;
  /** `linear:<organization>:<issue>` or `jira:<site>:<issue>`. */
  ref: string;
  key: string;
  url: string;
  /** The team or project it is in now. */
  scopeId: string;
  title: string;
  /** Markdown. */
  description: string;
  state: UpstreamState;
  priority: TaskPriority;
  labels: readonly string[];
  /** `YYYY-MM-DD`. */
  due: string | null;
  assignee: UpstreamUser | null;
  createdAt: number;
  updatedAt: number;
  /** When a field last changed, for the fields whose change the tracker still knows. */
  times: Readonly<Partial<Record<IssueField, number>>>;
  /** Deleted or archived there. */
  gone: boolean;
  /** The newest ones, oldest first. */
  comments: readonly UpstreamComment[];
}

export interface FoundIssue {
  id: string;
  ref: string;
  key: string;
  title: string;
  url: string;
  state: string;
}

export interface UpstreamScope {
  id: string;
  name: string;
  states: readonly UpstreamState[];
  users: readonly UpstreamUser[];
}

/** A team or project that a link can be made of. */
export interface UpstreamScopeName {
  id: string;
  /** What its issue keys start with, when the answer says it. */
  key: string | null;
  name: string;
}

/** Who the credential belongs to. */
export interface UpstreamSelf extends UpstreamUser {
  /** The first part of every `ref` of this account. */
  siteId: string;
}

/** The requests of a directory. Credentials and origins stay outside of this module. */
export interface TrackerHttp {
  /** One GraphQL request. Null when Linear says that what it names does not exist. */
  linear(
    accountId: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<unknown>;
  /** One request below the site of the credential. Null for 404. */
  jira(accountId: string, request: JiraRequest, signal: AbortSignal): Promise<unknown>;
  /** The host of that site. */
  jiraSite(accountId: string): string;
}

export interface JiraRequest {
  method?: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Readonly<Record<string, string>>;
  json?: unknown;
  /** The site it is meant for. Another credential can name another one since. */
  site?: string | undefined;
}

/** One field as the tracker takes it. */
export type UpstreamValue =
  | { field: 'title' | 'description' | 'assignee'; value: string }
  | { field: 'state'; value: string }
  | { field: 'priority'; value: TaskPriority }
  | { field: 'due'; value: string | null }
  | { field: 'labels'; add: readonly string[]; remove: readonly string[] };

/**
 * One tracker over one transport. Methods throw a `KodaError`: `tasks.external_unparseable` for an
 * answer of another shape, `integrations.scope_missing` for a refusal, `net.*` when it is worth
 * another try. A missing issue is null, not an error.
 */
export interface SourceDirectory {
  self(accountId: string, signal: AbortSignal): Promise<UpstreamSelf>;
  /** The site of the credential as it is now, when it can name another one tomorrow. */
  site?(accountId: string): string;
  /** The first `limit` that the account can see. */
  scopes(
    accountId: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<readonly UpstreamScopeName[]>;
  scope(accountId: string, scopeId: string, signal: AbortSignal): Promise<UpstreamScope | null>;
  /** By id or key. */
  read(accountId: string, idOrKey: string, signal: AbortSignal): Promise<UpstreamIssue | null>;
  find(
    accountId: string,
    query: { text: string; scopeId?: string | undefined; limit: number },
    signal: AbortSignal,
  ): Promise<readonly FoundIssue[]>;
  /** Throws `tasks.invalid_filter`. */
  checkFilter(
    accountId: string,
    scopeId: string,
    filter: string,
    signal: AbortSignal,
  ): Promise<void>;
  /** Whether a new issue is one that the link imports by itself. */
  matches(
    accountId: string,
    issue: UpstreamIssue,
    filter: string,
    signal: AbortSignal,
  ): Promise<boolean>;
  /** Only the API can write (§5.10.1). */
  write?: SourceWrites;
}

export interface SourceWrites {
  /** Answers `tasks.no_transition` when the workflow there has no way to the state. */
  change(
    accountId: string,
    issue: { id: string; ref: string; scopeId: string },
    change: UpstreamValue,
    signal: AbortSignal,
  ): Promise<'tasks.no_transition' | null>;
  /** Answers the id of the comment. `marker` is how `findComment` knows it again. */
  comment(
    accountId: string,
    input: { issueId: string; ref: string; text: string; marker: string },
    signal: AbortSignal,
  ): Promise<string>;
  findComment(
    accountId: string,
    input: { issueId: string; ref: string; marker: string; since: number },
    signal: AbortSignal,
  ): Promise<string | null>;
  /** The labels that exist there. Koda never makes one. */
  labels(accountId: string, scopeId: string, signal: AbortSignal): Promise<readonly string[]>;
}

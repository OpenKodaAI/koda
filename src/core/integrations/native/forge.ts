import type * as gitbeaker from '@gitbeaker/rest';
import { post, type Client } from './request';
import { unavailable } from './auth';

/** The packages of the two forges come with the first call, not with the start (R5501). */
export async function github(c: Client) {
  const { Octokit } = await import('octokit');
  const baseUrl = c.origin === 'https://api.github.com' ? c.origin : c.origin + '/api/v3';
  const sdk = new Octokit({
    baseUrl,
    retry: { enabled: false },
    throttle: { enabled: false },
    request: { fetch: unavailable },
  });
  return async (route: string, args: Record<string, unknown> = {}) => {
    const request = sdk.request.endpoint(route, args);
    return c.json(request.url, {
      method: request.method,
      headers: {
        Accept: 'application/vnd.github+json',
        ...(request.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
    });
  };
}
type GitlabConfig = ConstructorParameters<typeof gitbeaker.Users>[0];
type Requester = NonNullable<GitlabConfig['requesterFn']>;
type Options = Parameters<ReturnType<Requester>['get']>[1];

function snake(key: string) {
  return key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
}
function gitlab(c: Client): GitlabConfig {
  return {
    host: c.origin,
    queryTimeout: 0,
    requesterFn: ({ url }) => {
      function method(verb: string) {
        return async <T>(endpoint: string, options?: Options) => {
          const target = new URL(url.replace(/\/$/, '') + '/' + endpoint);
          for (const [name, value] of Object.entries(options?.searchParams ?? {})) {
            if (value !== undefined) target.searchParams.set(snake(name), String(value));
          }
          const body = Object.fromEntries(
            Object.entries(options?.body ?? {}).map(([k, v]) => [snake(k), v]),
          );
          const response = await c.json(target.href, verb === 'GET' ? {} : post(body, verb));
          // Gitbeaker expects a generic response. Each handler parses its body as unknown.
          return { status: response.status, body: response.data as T, headers: {} };
        };
      }
      return {
        get: method('GET'),
        post: method('POST'),
        put: method('PUT'),
        patch: unavailable,
        delete: unavailable,
      };
    },
  };
}
type Resource =
  | 'Projects'
  | 'Branches'
  | 'Issues'
  | 'IssueNotes'
  | 'MergeRequestApprovals'
  | 'MergeRequests'
  | 'Pipelines'
  | 'RepositoryFiles'
  | 'Users'
  | 'PersonalAccessTokens';
export async function gitlabApi<K extends Resource>(c: Client, name: K) {
  const { [name]: Api } = await import('@gitbeaker/rest');
  return new (Api as new (config: GitlabConfig) => InstanceType<(typeof gitbeaker)[K]>)(gitlab(c));
}
export async function gitlabUser(c: Client) {
  return (await gitlabApi(c, 'Users')).showCurrentUser();
}
export async function gitlabToken(c: Client) {
  return (await gitlabApi(c, 'PersonalAccessTokens')).show();
}

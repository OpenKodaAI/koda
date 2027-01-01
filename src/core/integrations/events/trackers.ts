import { KodaError } from '../../kernel';
import type { TrackerHttp } from '../../work/sources';
import { malformed } from './http';
import { jiraRequest, jiraSite, storedJira } from './jira-api';
import { LINEAR, linearRequest } from './linear-api';
import type { AccountEventDeps } from './ports';

/** The requests of the task sync (L17 §5.10), with the credentials and sockets of the events. */
export function trackerHttp(deps: AccountEventDeps): TrackerHttp {
  return {
    async linear(accountId, query, variables, signal) {
      const secret = deps.credentials.api('linear', accountId, LINEAR);
      const { data, refused } = await linearRequest(deps, secret, { query, variables }, signal);
      switch (refused) {
        case undefined:
          return data;
        case 'missing':
          return null;
        case 'forbidden':
          throw new KodaError('integrations.scope_missing');
        case 'invalid':
          throw new KodaError('rpc.invalid_input', { detail: 'the tracker refused it' });
        case 'other':
          throw malformed();
      }
    },
    async jira(accountId, { site, ...call }, signal) {
      const credential = storedJira(deps, accountId);
      // The same number is another issue on another site.
      if (site !== undefined && site !== jiraSite(deps, accountId))
        throw new KodaError('integrations.api_credential_invalid');
      return (await jiraRequest(deps, credential, call, signal)).data;
    },
    jiraSite: (accountId) => jiraSite(deps, accountId),
  };
}

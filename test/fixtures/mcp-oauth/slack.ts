import { reply } from './index';
import { vi } from 'vitest';
import { caller, f } from './harness';
import { fixture, form, run, who } from '../../../src/core/integrations/accounts/fixture';
const id = 'slack';
export const access = 'synthetic-user-access';

async function clientForm() {
  const api = f.deps.secrets.api;
  const {
    value: { requestId },
  } = await api.createForm(
    {
      purposeKey: 'integrations.client',
      target: { kind: 'integration-connect', id },
      fields: [
        {
          name: 'clientSecret',
          kind: 'secret',
          required: true,
          label: 'OAuth',
          secretKind: 'generic',
        },
      ],
    },
    caller.principal,
  );
  await api.submitForm(
    { requestId, values: { clientSecret: 'synthetic-confidential' } },
    caller.principal,
  );
  return requestId;
}

export async function connect(method: 'token' | 'byo-oauth') {
  const { accounts, stage, deps, notify } = fixture();
  deps.auth = f.auth;
  f.browser.mockImplementationOnce(async (raw) => {
    await reply(new URL(raw), { iss: 'https://mcp.slack.com' });
  });
  stage.mockResolvedValueOnce({ tools: [], identity: who, commit: vi.fn(), close: async () => {} });
  const send = f.deps.net.send.bind(f.deps.net);
  vi.spyOn(f.deps.net, 'send').mockImplementation(async (req, policy) => {
    if (req.url === 'https://slack.com/api/oauth.v2.user.access' && req.method === 'POST')
      return Response.json({ access_token: access, token_type: 'Bearer' });
    return send(req, policy);
  });
  const result = await run(accounts, {
    id,
    method,
    mode: { kind: 'new' },
    input:
      method === 'token'
        ? { secretFormId: await form(access, id) }
        : { clientId: 'test-app', secretFormId: await clientForm() },
  });
  if (result?.state === 'failed') throw new Error(result.error.code);
  if (result?.state !== 'completed') throw new Error('missing account');
  return { accounts, accountId: result.accountId, notify };
}

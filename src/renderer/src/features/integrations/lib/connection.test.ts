import type { ConnectMethod } from '@/services/integrations';
import { KodaError } from '@/services/integrations';
import { beforeEach, expect, it, vi } from 'vitest';
import { runCommand } from '@/services/data/hooks';
import { initialPostgres, type PostgresDraft } from './postgres';
import { openConnection, saveEventKey, httpsLink } from './connection';

vi.mock('@/services/data/hooks', () => ({ runCommand: vi.fn() }));
const execute = vi.mocked(runCommand);
const method: ConnectMethod = {
  type: 'token',
  available: true,
  fields: [{ name: 'token', secret: true, required: true, label: { key: 'token' } }],
};
const form = (name: string) => {
  const element = document.createElement('form');
  const field = document.createElement('input');
  field.name = name;
  field.type = 'password';
  field.value = 'ephemeral-canary';
  element.append(field);
  return element;
};
beforeEach(() => {
  execute.mockReset();
  execute.mockResolvedValue({ requestId: 'sfm_stub' } as Awaited<ReturnType<typeof runCommand>>);
});

it('L16 AC 23: sends only a bound form id to startConnect and clears the password immediately', async () => {
  const element = form('token');
  const pending = openConnection('linear', { kind: 'new' }, method, element);
  expect(element.querySelector('input')?.value).toBe('');
  await pending;
  expect(execute).toHaveBeenNthCalledWith(
    1,
    'secrets.createForm',
    expect.objectContaining({
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id: 'linear' },
    }),
  );
  expect(execute).toHaveBeenNthCalledWith(2, 'secrets.submitRequested', {
    requestId: 'sfm_stub',
    values: { token: 'ephemeral-canary' },
  });
  expect(execute).toHaveBeenNthCalledWith(3, 'integrations.startConnect', {
    id: 'linear',
    mode: { kind: 'new' },
    method: 'token',
    input: { secretFormId: 'sfm_stub' },
  });
});

it('L16 AC 29: binds the event credential to one account', async () => {
  await saveEventKey('linear', 'acc_one', form('token'));
  expect(execute).toHaveBeenCalledWith(
    'secrets.createForm',
    expect.objectContaining({
      purposeKey: 'integrations.apiCredential',
      target: { kind: 'integration-connect', id: 'acc_one' },
    }),
  );
  expect(execute).toHaveBeenLastCalledWith('integrations.setApiCredential', {
    id: 'linear',
    accountId: 'acc_one',
    secretFormId: 'sfm_stub',
  });
});

it('L16 AC 23: cancels failed BYO submissions without starting a connection', async () => {
  execute
    .mockResolvedValueOnce({ requestId: 'sfm_stub' } as Awaited<ReturnType<typeof runCommand>>)
    .mockRejectedValueOnce(new KodaError('rpc.invalid_input'));
  const byo: ConnectMethod = {
    type: 'byo-oauth',
    available: true,
    fields: [{ name: 'clientSecret', secret: true, required: false, label: { key: 'secret' } }],
  };
  await expect(
    openConnection('slack', { kind: 'new' }, byo, form('clientSecret')),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  expect(execute).toHaveBeenCalledWith(
    'secrets.createForm',
    expect.objectContaining({ purposeKey: 'integrations.client' }),
  );
  expect(execute).toHaveBeenLastCalledWith('secrets.cancelRequested', { requestId: 'sfm_stub' });
  expect(execute).toHaveBeenCalledTimes(3);
});

it('L16 AC 36: allows only HTTPS destinations with no embedded credentials', () => {
  for (const uri of [
    'javascript:alert(1)',
    'file:///tmp/file',
    'https://user@example.org',
    'http://other.test',
    'invalid',
  ])
    expect(httpsLink(uri)).toBeUndefined();
  expect(httpsLink('https://example.org/path')?.host).toBe('example.org');
});

it('L16 AC 23: never forwards credentials from a public site URL', async () => {
  const element = form('baseUrl');
  const control = element.querySelector('input');
  if (!control) throw new KodaError('rpc.invalid_input');
  control.type = 'url';
  control.value = 'https://user@example.org/';
  await expect(
    openConnection('github', { kind: 'new' }, { type: 'device', available: true }, element),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  expect(execute).not.toHaveBeenCalled();
});

it('L16 AC 23: a secret cannot be demoted into a public option by its name', async () => {
  await openConnection(
    'linear',
    { kind: 'new' },
    {
      ...method,
      fields: [{ name: 'account', label: { key: 'test' }, required: true, secret: true }],
    },
    form('account'),
  );
  expect(execute).toHaveBeenLastCalledWith('integrations.startConnect', {
    id: 'linear',
    mode: { kind: 'new' },
    method: 'token',
    input: { secretFormId: 'sfm_stub' },
  });
});

it('L16 AC 38: closing while creating a Secure Form cancels the request before disclosure', async () => {
  const controller = new AbortController();
  const pending = openConnection(
    'linear',
    { kind: 'new' },
    method,
    form('token'),
    controller.signal,
  );
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenLastCalledWith('secrets.cancelRequested', { requestId: 'sfm_stub' });
});

it('L16 AC 23: unknown public inputs fail closed without a command', async () => {
  const unsupported = {
    ...method,
    fields: [{ name: 'unknown', label: { key: 'unsupported' }, secret: false, required: true }],
  };
  await expect(
    openConnection('linear', { kind: 'new' }, unsupported, form('unknown')),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  expect(execute).not.toHaveBeenCalled();
});

const postgres: ConnectMethod = {
  type: 'connection-string',
  available: true,
  fields: [
    {
      name: 'connectionString',
      label: { key: 'integrations.field' },
      secret: true,
      required: true,
    },
  ],
};

it('L16 AC 23, 28: Postgres refuses an untrusted credential descriptor even with verified TLS', async () => {
  for (const option of [
    { ...postgres, fields: [] },
    { ...postgres, fields: postgres.fields?.map((field) => ({ ...field, secret: false })) },
    { ...postgres, fields: postgres.fields?.map((field) => ({ ...field, required: false })) },
    method,
  ]) {
    await expect(
      openConnection(
        'postgres',
        { kind: 'new' },
        option,
        form('connectionString'),
        undefined,
        initialPostgres(),
      ),
    ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  }
  expect(execute).not.toHaveBeenCalled();
});

it('L16 AC 28: invalid transport choices fail before creating a Secure Form', async () => {
  const unverified: PostgresDraft = {
    ...initialPostgres(),
    tls: 'require',
    host: 'db.test',
    port: '5433',
  };
  for (const draft of [
    undefined,
    initialPostgres(301),
    unverified,
    { ...unverified, confirmed: true, host: 'postgresql://db.test' },
    { ...unverified, confirmed: true, port: '65536' },
  ]) {
    await expect(
      openConnection(
        'postgres',
        { kind: 'new' },
        postgres,
        form('connectionString'),
        undefined,
        draft,
      ),
    ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  }
  expect(execute).not.toHaveBeenCalled();
});

it('L16 AC 23: Redis keeps its Secure Form and never receives Postgres options', async () => {
  await openConnection('redis', { kind: 'new' }, postgres, form('connectionString'));
  expect(execute).toHaveBeenLastCalledWith('integrations.startConnect', {
    id: 'redis',
    mode: { kind: 'new' },
    method: 'connection-string',
    input: { secretFormId: 'sfm_stub' },
  });
});

const jiraForm = (site: string) => {
  const element = form('token');
  for (const [name, value] of Object.entries({ site, email: ' ana@acme.test ' })) {
    const field = document.createElement('input');
    field.name = name;
    field.value = value;
    element.append(field);
  }
  return element;
};

it.each(['acme', 'Acme.atlassian.net', 'https://acme.atlassian.net/jira/software'])(
  'R4281: the site "%s", the e-mail and the token of Jira make one secret',
  async (site) => {
    const element = jiraForm(site);
    await saveEventKey('jira', 'acc_one', element);
    expect(execute).toHaveBeenCalledWith('secrets.submitRequested', {
      requestId: 'sfm_stub',
      values: {
        token:
          '{"site":"https://acme.atlassian.net","email":"ana@acme.test","token":"ephemeral-canary"}',
      },
    });
    expect(element.querySelector('input')?.value).toBe('');
  },
);

it.each(['https://evil.test', 'acme.atlassian.net.evil.test', 'a b', ''])(
  'R4281: "%s" is no site of Jira, and nothing leaves the page',
  async (site) => {
    await expect(saveEventKey('jira', 'acc_one', jiraForm(site))).rejects.toMatchObject({
      code: 'rpc.invalid_input',
    });
    expect(execute).not.toHaveBeenCalled();
  },
);

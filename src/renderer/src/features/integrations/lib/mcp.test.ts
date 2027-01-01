import { draftFromConfig, emptyDraft, isDraftComplete, toDraft } from './mcp';
describe('MCP draft helpers', () => {
  it('requires a valid name and a command or URL', () => {
    const draft = { ...emptyDraft(), name: 'acme-db' };
    expect(isDraftComplete(draft)).toBe(false);
    expect(isDraftComplete({ ...draft, command: 'npx' })).toBe(true);
    expect(isDraftComplete({ ...draft, name: 'Acme DB', command: 'npx' })).toBe(false);
    expect(isDraftComplete({ ...draft, transport: 'http', url: 'mcp.acme.dev' })).toBe(false);
    expect(isDraftComplete({ ...draft, transport: 'http', url: 'https://mcp.acme.dev' })).toBe(
      true,
    );
  });
  it('L15 AC 1, 41: builds explicit package launches and preserves argv boundaries', () => {
    const draft = {
      ...emptyDraft(),
      kind: 'npm' as const,
      command: 'pkg',
      version: '1.0.1',
      args: [{ id: 1, text: 'a b', secret: false }],
    };
    expect(toDraft(draft, {})).toMatchObject({
      launch: { kind: 'npm', name: 'pkg', version: '1.0.1' },
      args: ['a b'],
    });
    expect(toDraft({ ...draft, kind: 'oci', digest: 'sha256:test' }, {}).launch).toMatchObject({
      digest: 'sha256:test',
    });
  });
  it('L15 AC 37: editing retains masked positions and never sends placeholders', () => {
    const draft = draftFromConfig({
      name: 'db',
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: 'db' },
      args: ['x', '•••'],
      secretArgs: [1],
      secretUrl: false,
      headers: [],
      env: [{ key: 'LOGIN', set: true }],
    });
    expect(toDraft(draft, {})).toMatchObject({
      args: ['x', { secret: true }],
      env: [{ key: 'LOGIN' }],
    });
    expect(JSON.stringify(toDraft(draft, {}))).not.toContain('•••');
  });
});

it('L15 AC 37: dropped private slots are empty and only stored slots can be replaced', () => {
  const config = {
    name: 'atlas',
    scope: { kind: 'workspace' as const },
    transport: 'stdio' as const,
    args: ['•••', '•••'],
    secretArgs: [0, 1],
    missingArgs: [1],
    env: [],
    headers: [],
    secretUrl: false,
  };
  const draft = draftFromConfig(config);
  const remote = {
    ...config,
    transport: 'http' as const,
    args: [],
    secretArgs: [],
    missingArgs: [],
    secretUrl: true,
    missingUrl: true,
  };
  expect(draft.args.map((a) => a.set)).toEqual([true, false]);
  expect(draftFromConfig(remote).urlSet).toBe(false);
});

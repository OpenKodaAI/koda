import { describe, expect, it } from 'vitest';
import { mockTransport } from '../../contract/transport';
import { TOOL_CLASSES, ToolNameSchema } from '../../../src/contracts/entities/tool';
import { loadFakeScript } from '../../fake-model';
import { RUN_FIXTURES } from '../runs';
import { FIXTURE_TOOLS } from '.';
import { catalogue } from '../../../src/renderer/src/services/mock-core/catalogue';
import { desktopFixture } from '../../../src/core/api/compose/m4-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../fake-provider-http';
import { nativeDefinitions } from './catalogue';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L30 AC 2 keeps every browser tool schema in sync with the paged Core catalogue', async ({
  onTestFinished,
}) => {
  const { client } = await desktop();
  const rows = await nativeDefinitions(client);
  const mock = await mockTransport();
  onTestFinished(() => mock.close());
  expect(await nativeDefinitions(mock.client)).toEqual(rows);
  const details = [];
  for (const { name } of rows) details.push(await client.tools.get({ name }));
  expect(catalogue).toEqual(details);
});

describe('shared M3 fixtures', () => {
  it('every run fixture is a JSON script test.fakeModel.load accepts', () => {
    for (const [name, script] of Object.entries(RUN_FIXTURES))
      expect(() => loadFakeScript(JSON.stringify(script)), name).not.toThrow();
  });

  it('fixture tools have valid names, known classes and cover the send and crash cases', () => {
    const names = new Set<string>();
    for (const tool of FIXTURE_TOOLS) {
      expect(ToolNameSchema.safeParse(tool.name).success, tool.name).toBe(true);
      for (const cls of tool.classes) expect(TOOL_CLASSES).toContain(cls);
      names.add(tool.name);
    }
    expect(names.size).toBe(FIXTURE_TOOLS.length);
    expect(names).toContain('fixture_send');
    expect(FIXTURE_TOOLS.find((t) => t.name === 'fixture_crash')?.behaviour.kind).toBe('exit');
  });
});

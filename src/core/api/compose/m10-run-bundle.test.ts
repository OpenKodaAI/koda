import { describe, expect, it } from 'vitest';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a host is given to work with, and that it decides with it (L24b §5.15, L09 §5.20). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const USD = 1_000_000;
const PLACE = 'The mirror is on the second floor.';

describe.skipIf(process.platform === 'win32')('the bundle of a run on a host', TIME, () => {
  it('R4885, R4887, R4901: the host has the rules, limits, classes and texts of the desktop', async () => {
    const h = await pair();
    const { client } = h.t;
    const { agentId } = h;
    const matcher = { kind: 'host' as const, host: 'api.example.com' };
    const rule = { agentId, effect: 'allow' as const, matcher };
    await client.guardrails.createRule({ rule });
    await client.guardrails.addEgressHost({
      host: 'docs.example.com',
      class: 'fetch-only',
      scope: 'agent',
      scopeId: agentId,
    });
    await client.tools.setOverride({ name: 'read_file', classes: ['read', 'network'] });
    await client.guardrails.setBudget({
      ...{ scope: 'run', agentId, limitMicroUsd: 2 * USD, basis: 'billable' },
    });
    await client.memory.create({
      ...{ scope: 'agent', agentId, kind: 'fact', title: 'Mirror', content: PLACE },
      pinned: true,
    });
    await client.skills.create({
      form: {
        ...{ name: 'tidy', title: 'Tidy', description: 'How to tidy a room', scope: 'global' },
        ...{ instructions: 'Begin at the door.', tools: [], files: [] },
      },
    });
    await h.load([said('Done')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Tidy up');
    const text = h.host.prepare('select bundle_json from link_runs').pluck();
    const bundle = JSON.parse(text.get() as string) as RunBundleV1;
    expect(bundle.guardrails.rules).toMatchObject([rule]);
    expect(bundle.guardrails.egress).toContainEqual(
      expect.objectContaining({ host: 'docs.example.com', class: 'fetch-only' }),
    );
    expect(bundle.tools.classes).toEqual([{ tool: 'read_file', classes: ['network'] }]);
    expect(bundle.tools.names).toContain('ask_user');
    expect(bundle.tools.names).not.toContain('request_secret');
    expect(bundle.budget).toMatchObject({ runCapMicroUsd: 2 * USD, basis: 'billable' });
    expect(bundle.memory).toMatchObject([{ content: PLACE }]);
    expect(bundle.skills.map(({ name }) => name)).toContain('tidy');
    expect(JSON.stringify((await h.calls()).at(-1))).toContain(
      'The mirror is on the second floor.',
    );
    // No key is in it, only what it is asked for by.
    expect(bundle.credentialRefs).toMatchObject([{ kind: 'provider' }]);
  });
});

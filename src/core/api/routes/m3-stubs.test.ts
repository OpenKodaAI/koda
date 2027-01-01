import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { meta, type KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient } from '../client';
import { openTestCore } from '../testing';

/**
 * The M3 freeze (m3-work-breakdown §2.2): every new procedure (`since: 0.4`) is routed. Until its
 * package lands it answers `rpc.not_found` and is not advertised in `capabilities`. The test reads
 * what the composed Core advertises, so a package that serves a procedure needs no edit here.
 */

const M3_NEW = Object.entries(meta)
  .filter(([, m]) => m.since === '0.4')
  .map(([path]) => path);

const CNV = 'cnv_01J0000000000000000000000A';
const RUN = 'run_01J0000000000000000000000A';
const SES = 'ses_01J0000000000000000000000A';
const APR = 'apr_01J0000000000000000000000A';
const SHJ = 'shj_01J0000000000000000000000A';
const AGT = 'agt_01J0000000000000000000000A';

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

async function failure(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

async function advertised(): Promise<Set<string>> {
  const { hello } = await client.system.boot({});
  return new Set(hello.capabilities.map((c) => c.slice(0, c.lastIndexOf('@'))));
}

type Probe = [path: string, call: () => Promise<unknown>];

describe('M3 stubs', () => {
  it('the freeze added 75 procedures; the closing pass six more (media and links)', () => {
    expect(M3_NEW).toHaveLength(81);
  });

  it('answers rpc.not_found for every probed procedure the Core does not advertise', async () => {
    const served = await advertised();
    const probes: Probe[] = [
      ['messages.list', () => client.messages.list({ conversationId: CNV })],
      [
        'sessions.send',
        () => client.sessions.send({ conversationId: CNV, text: 'hi', delivery: 'queue' }),
      ],
      ['runs.stop', () => client.runs.stop({ runId: RUN })],
      ['queue.continue', () => client.queue.continue({ conversationId: CNV })],
      [
        'conversations.fork',
        () => client.conversations.fork({ fromMessageId: 'msg_01J0000000000000000000000A' }),
      ],
      ['tools.list', () => client.tools.list({})],
      [
        'toolCalls.output',
        () => client.toolCalls.output({ stepId: 'stp_01J0000000000000000000000A' }),
      ],
      ['shellJobs.list', () => client.shellJobs.list({ sessionId: SES })],
      ['guardrails.state', () => client.guardrails.state({})],
      ['guardrails.engageKillSwitch', () => client.guardrails.engageKillSwitch({})],
      [
        'approvals.answer',
        () => client.approvals.answer({ approvalId: APR, answer: 'allow-once' }),
      ],
      ['usage.today', () => client.usage.today({})],
      ['status.snapshot', () => client.status.snapshot({})],
      ['needsYou.count', () => client.needsYou.count({})],
      ['system.v1.listRuns', () => client.system.v1.listRuns({})],
      ['test.crash', () => client.test.crash({ process: 'driver' })],
      [
        'sessions.events',
        async () => (await client.sessions.events({ conversationId: CNV })).next(),
      ],
      ['shellJobs.output', async () => (await client.shellJobs.output({ jobId: SHJ })).next()],
      ['agents.live', async () => (await client.agents.live({})).next()],
      [
        'status.watch',
        async () =>
          (await client.status.watch({ clientId: AGT, visible: true, focused: true })).next(),
      ],
    ];
    for (const [path, call] of probes) {
      expect(M3_NEW).toContain(path);
      if (served.has(path)) continue;
      expect((await failure(call)).code, path).toBe('rpc.not_found');
    }
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { summaryInstructions } from '../../context';
import { MODEL_A, MODEL_B, PRV_A } from '../runs/testing';
import { fixture } from './testing';

let h: ReturnType<typeof fixture>;
beforeEach(() => {
  h = fixture(migratedTestDb());
  h.state.kind = 'native';
  const { runId } = h.send(h.conversationId, 'The final message');
  h.core.transitions.apply(runId, 'final', 'system');
  h.state.kind = 'codex';
  h.deps.role.resolveRole = () => ({
    modelId: MODEL_A,
    runtime: 'codex',
    cli: { credentialId: h.credentialId, installation: 'codex', revision: h.state.revision },
  });
});
afterEach(async () => {
  await h.close();
});

const change = () =>
  h.service.switchModel(
    { id: h.conversationId, modelId: MODEL_B, providerConnectionId: PRV_A },
    'local-desktop',
  );

it.each([
  'runtime.protocol_error',
  'runtime.one_shot_unsupported',
  'runtime.start_timeout',
] as const)('L05 §5.13: a failed CLI summary (%s) uses only the last message', async (code) => {
  h.deps.oneShot = async () => {
    throw new KodaError(code);
  };
  expect((await change()).value.handoff).toBe(true);
  expect([...h.objects.values()]).toEqual(['The final message']);
});
function original() {
  return h.db.conn
    .prepare('select active_session_id,model_id from conversations where id=?')
    .get(h.conversationId);
}

it.each([false, true])(
  'L05 §5.13, L06 AC 73: the 60 s deadline aborts a stalled CLI summary (changed revision: %s)',
  async (changed) => {
    const before = original();
    const aborted = vi.fn();
    const started = vi.fn();
    h.deps.oneShot = ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted();
            reject(signal.reason);
          },
          { once: true },
        );
        started();
      });
    const job = change();
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    if (changed) h.state.revision += '-next';
    h.clock.advance(60_000);
    if (changed) {
      await expect(job).rejects.toMatchObject({ code: 'handoff.failed' });
      expect(original()).toEqual(before);
      expect(h.objects.size).toBe(0);
    } else {
      expect((await job).value.handoff).toBe(true);
      expect([...h.objects.values()]).toEqual(['The final message']);
    }
    expect(aborted).toHaveBeenCalledOnce();
  },
);
it('R3920: a role revoked during blob storage cannot bind the handoff', async () => {
  const before = original();
  h.deps.oneShot = async () => {
    throw new KodaError('runtime.protocol_error');
  };
  const put = h.deps.blobs.put;
  h.deps.blobs.put = (...args) => {
    h.deps.role.resolveRole = () => null;
    return put(...args);
  };
  await expect(change()).rejects.toMatchObject({ code: 'handoff.failed' });
  expect(original()).toEqual(before);
  expect(h.db.conn.prepare('select count(*) from blobs').pluck().get()).toBe(0);
  expect(h.objects.size).toBe(0);
});
it('L06 AC 73: a different account revision invalidates a summary even on the same model', async () => {
  h.deps.oneShot = async () => {
    h.state.revision += '-next';
    return {
      text: summaryInstructions().split('\n').slice(1).join('\n') + '\nSummary',
      usage: null,
    };
  };
  await expect(change()).rejects.toMatchObject({ code: 'handoff.failed' });
  expect(h.objects.size).toBe(0);
});

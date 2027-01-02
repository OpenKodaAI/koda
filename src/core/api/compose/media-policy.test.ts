import { expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { mediaPolicy, type MediaPolicyDeps } from './media-policy';
import { directory, model, PROFILE, PRV, LOCAL_PRV } from './testing-directory';

const agentId = 'agt_01JF0000000000000000000001';
const embedding = { dimensions: 384, recallFloor: 0.35, vectorOnlyFloor: 0.5 };
function fixture(t: MigratedTestDb) {
  const chat = model({ profile: { ...PROFILE, input: ['audio', 'text', 'image'] } });
  const audio = model({
    id: PRV + ':transcribe',
    slug: 'transcribe',
    profile: { ...PROFILE, kind: 'transcription' },
  });
  const vector = model({
    id: PRV + ':vector:1',
    slug: 'vector:1',
    profile: { ...PROFILE, kind: 'embedding', embedding },
  });
  const speech = model({
    id: PRV + ':speech',
    slug: 'speech',
    profile: { ...PROFILE, kind: 'speech' },
  });
  const all = [chat, audio, vector, speech];
  const overLimit = vi.fn(() => false);
  const transcribe = vi.fn(async () => 'audio');
  const speak = vi.fn(async () => new Uint8Array(1));
  const embed = vi.fn(async () => [[1]]);
  const oneShot = vi.fn(async () => ({ text: 'page', usage: null, latencyMs: 0 }));
  const isEngaged = vi.fn(() => false);
  const isConnected = vi.fn(() => true);
  const listeners = new Set<(value: boolean) => void>();
  const start = Date.UTC(2026, 5, 14);
  const now = vi.fn(() => start);
  const d: MediaPolicyDeps = {
    db: t.db,
    clock: { now },
    directory: {
      ...directory(),
      isConnected,
      models: () => all,
      model: (id) => all.find((m) => m.id === id),
    },
    activeModel: () => chat.id,
    policy: { isReachable: (a, b) => a === b },
    cost: {
      isLocal: () => false,
      maxNextCallCost: (_id, input, output) => ({ micro: input + output }),
    },
    rules: { priceRuleAt: () => null },
    budgets: { overLimit, admitPaid: () => Promise.resolve({ kind: 'ok', settle: () => {} }) },
    kill: {
      isEngaged,
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    net: { oneShot, media: { embed, transcribe, speak } },
    estimateTokens: (text) => text.length,
  };
  return {
    d,
    all,
    chat,
    vector,
    audio,
    speech,
    transcribe,
    oneShot,
    overLimit,
    isEngaged,
    isConnected,
    speak,
    embed,
    now,
    start,
    listeners,
    ...mediaPolicy(d),
  };
}
it('distinguishes the default key type from local and absent connections', ({ onTestFinished }) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  expect(h.usesVault(PRV)).toBe(true);
  expect(h.usesVault(LOCAL_PRV)).toBe(false);
  expect(h.usesVault('missing')).toBe(false);
});

it('L14 §5.5: takes a model that its vendor ends soon only when there is no other', ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  h.chat.enabled = false;
  const next = model({ id: PRV + ':next', slug: 'next', profile: { ...h.audio.profile } });
  h.audio.profile = { ...h.audio.profile, deprecated: true };
  expect(h.voice.paths(agentId).transcription).toBe(h.audio.id);
  h.all.push(next);
  expect(h.voice.paths(agentId).transcription).toBe(next.id);
  expect(h.voice.transcribers()).toEqual([h.audio.id, next.id]);
});
it('L14 AC 8: keeps the verified destination across a route change and a budget hold', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const signal = new AbortController().signal;
  const clip = {
    agentId,
    modelId: h.chat.id,
    mime: 'audio/webm',
    audio: new Uint8Array(1),
    signal,
  };
  expect(h.voice.paths(agentId)).toEqual({ transcription: h.chat.id, speech: h.speech.id });
  h.chat.enabled = false;
  expect(h.voice.paths(agentId).transcription).toBe(h.audio.id);
  await expect(h.knowledge.transcribeSegment(clip)).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
  h.chat.enabled = true;
  h.overLimit.mockReturnValue(true);
  await expect(h.knowledge.transcribeSegment(clip)).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  expect(h.transcribe).not.toHaveBeenCalled();
  h.overLimit.mockReturnValue(false);
  await expect(h.knowledge.transcribeSegment(clip)).resolves.toBe('audio');
  expect(h.transcribe).toHaveBeenCalledWith(
    expect.objectContaining({ modelId: h.chat.id, attribution: { agentId } }),
  );
  h.isConnected.mockReturnValue(false);
  expect(h.voice.paths(agentId)).toEqual({});
});
it('checks the kill switch and interrupts an in-flight request without leaking listeners', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const request = {
    agentId,
    modelId: h.speech.id,
    text: 'read',
    principal: 'local-desktop',
    purpose: 'speech',
    format: 'wav',
  } as const;
  h.isEngaged.mockReturnValue(true);
  await expect(h.voice.speak(request)).rejects.toMatchObject({ code: 'guardrail.killed' });
  expect(h.speak).not.toHaveBeenCalled();
  h.isEngaged.mockReturnValue(false);
  const speak = vi.fn<typeof h.d.net.media.speak>(
    ({ signal }) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('cut')), { once: true }),
      ),
  );
  h.d.net.media.speak = speak;
  const pending = h.voice.speak(request);
  await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
  expect(h.listeners.size).toBe(1);
  for (const listener of h.listeners) listener(true);
  await expect(pending).rejects.toThrow('cut');
  expect(h.listeners.size).toBe(0);
});
it('rechecks vision, keeps unknown costs null and attributes the one-shot to its owner', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const estimate = { modelId: h.chat.id, agentId, amount: 5, purpose: 'ocr' } as const;
  expect(h.knowledge.estimateCost(estimate)).toBeNull();
  await expect(h.knowledge.permit(estimate)).resolves.toBe(true);
  const file = {
    modelId: h.chat.id,
    agentId,
    mime: 'image/png',
    image: new Uint8Array(5),
    signal: new AbortController().signal,
  };
  await expect(h.knowledge.recognise(file)).resolves.toBe('page');
  expect(h.oneShot).toHaveBeenCalledWith(
    expect.objectContaining({
      modelId: h.chat.id,
      purpose: 'ocr',
      attribution: { agentId },
      file: { bytes: file.image, mime: file.mime },
    }),
  );
  h.chat.available = false;
  await expect(h.knowledge.recognise(file)).rejects.toMatchObject({
    code: 'knowledge.ocr_model_invalid',
  });
  expect(h.oneShot).toHaveBeenCalledOnce();
});
it('resolves embedding slugs with colons and preserves the first use date until a vector rule changes', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const profile = h.embeddings.profile(PRV, h.vector.slug);
  if (!profile) throw new Error('missing vector');
  expect(h.embeddings.profile(LOCAL_PRV, h.vector.id)).toBeUndefined();
  t.db.conn
    .prepare(
      `INSERT INTO embedding_spaces
   (id,kind,provider_id,model,model_revision,dimensions,recall_floor,vector_only_floor,state,created_at)
   VALUES ('space','provider',?,?,?,384,0.35,0.5,'active',?)`,
    )
    .run(PRV, h.vector.slug, profile.revision, h.start);
  h.now.mockReturnValue(Date.UTC(2026, 5, 16));
  expect(mediaPolicy(h.d).embeddings.profile(PRV, h.vector.id)).toEqual(profile);
  const input = {
    model: h.vector.slug,
    providerId: PRV,
    revision: profile.revision,
    texts: ['one'],
    mode: 'query' as const,
    signal: new AbortController().signal,
  };
  await h.embeddings.embed(input);
  expect(h.embed).toHaveBeenCalledOnce();
  expect(h.overLimit).toHaveBeenCalledWith({ modelId: h.vector.id, projectedMicro: 3 });
  h.overLimit.mockReturnValueOnce(false).mockReturnValueOnce(true);
  expect(await h.embeddings.permit(PRV, h.vector.slug, 3)).toBe(true);
  await expect(h.embeddings.embed({ ...input, mode: 'passage' })).rejects.toMatchObject({
    code: 'knowledge.budget_paused',
  });
  expect(h.embed).toHaveBeenCalledOnce();
  h.vector.profile = { ...h.vector.profile, embedding: { ...embedding, queryPrefix: 'query: ' } };
  await expect(h.embeddings.embed(input)).rejects.toMatchObject({ code: 'embedding.unavailable' });
  expect(h.embed).toHaveBeenCalledOnce();
});

it('L13 AC 20: only an exceeded limit returns a resumable embedding denial', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const allowed = () => h.embeddings.permit(PRV, h.vector.slug, 3);
  h.overLimit.mockReturnValueOnce(true);
  await expect(allowed()).resolves.toBe(false);
  h.isEngaged.mockReturnValueOnce(true);
  await expect(allowed()).rejects.toMatchObject({ code: 'guardrail.killed' });
  h.isConnected.mockReturnValue(false);
  await expect(allowed()).rejects.toMatchObject({ code: 'embedding.unavailable' });
  expect(h.embed).not.toHaveBeenCalled();
});

it('L09 §5.13: media waits for the calls before it, and the kill switch ends the wait (R5755)', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const h = fixture(t);
  const settle = vi.fn();
  type Answer = Awaited<ReturnType<MediaPolicyDeps['budgets']['admitPaid']>>;
  const answers: ((answer: Answer) => void)[] = [];
  h.d.budgets.admitPaid = (_call, signal) =>
    new Promise((resolve) => {
      signal?.addEventListener('abort', () => resolve({ kind: 'cut' }));
      answers.push(resolve);
    });
  const { signal } = new AbortController();
  const clip = {
    ...{ agentId, modelId: h.chat.id, mime: 'audio/webm', audio: new Uint8Array(1), signal },
  };
  const first = h.knowledge.transcribeSegment(clip);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  expect(h.transcribe).not.toHaveBeenCalled();
  answers[0]?.({ kind: 'ok', settle });
  await expect(first).resolves.toBe('audio');
  expect(h.transcribe).toHaveBeenCalledWith(expect.objectContaining({ settle }));
  expect(settle).toHaveBeenCalled();

  const second = h.knowledge.transcribeSegment(clip);
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  for (const listener of h.listeners) listener(true);
  await expect(second).rejects.toBeDefined();
  expect(h.transcribe).toHaveBeenCalledOnce();
  expect(h.listeners.size).toBe(0);

  // What allowed it can be over when its turn comes.
  const third = h.knowledge.transcribeSegment(clip);
  await vi.waitFor(() => expect(answers).toHaveLength(3));
  h.isConnected.mockReturnValue(false);
  settle.mockClear();
  answers[2]?.({ kind: 'ok', settle });
  await expect(third).rejects.toBeDefined();
  expect(h.transcribe).toHaveBeenCalledOnce();
  expect(settle).toHaveBeenCalled();
});

import { idSchema } from '@koda/contracts/schemas/ids';
import { createDomainBus } from '../kernel';
import { createUsageLedger } from '../usage';
import type { VoicePaths, VoiceProvider, SpeechRequest, TranscriptionRequest } from './voice-ports';
import { pcm } from './media-fixtures';
import type { testUpload } from './test-upload';

type Fixture = ReturnType<typeof testUpload>;
export const accessible = {
  conversation: () => true,
  agent: () => true,
  template: () => true,
  skill: () => true,
};

export function addMessage(
  u: Fixture,
  session: { conversationId: string; sessionId: string },
  text = 'Read aloud',
) {
  const id = u.deps.ids.next('msg');
  u.deps.db.conn
    .prepare(
      `insert into messages(id,conversation_id,session_id,ord,author_kind,status,blocks,text,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,1,'user','complete',?,?,1,1,0,0)`,
    )
    .run(
      id,
      session.conversationId,
      session.sessionId,
      JSON.stringify([{ type: 'text', markdown: text }]),
      text,
    );
  return id;
}

export function fakeVoice(u: Fixture, logger: Parameters<typeof createUsageLedger>[0]['logger']) {
  const { clock, ids } = u.deps;
  const paths: VoicePaths = {};
  const first = ids.next('prv');
  const second = ids.next('prv');
  const local = first + ':chat';
  const speech = second + ':speech';
  const remote = second + ':transcribe';
  const nearby = first + ':transcribe';
  const calls: (SpeechRequest | TranscriptionRequest)[] = [];
  const ledger = createUsageLedger({
    ...u.deps,
    logger,
    priceRules: { priceRuleAt: () => null },
    domainBus: createDomainBus(),
    timezone: () => 'UTC',
  });
  function charge(call: SpeechRequest | TranscriptionRequest) {
    calls.push(call);
    const providerId = call.modelId === nearby ? first : second;
    ledger.record({
      startedAt: clock.now(),
      at: clock.now(),
      idempotencyKey: ids.ulid(),
      purpose: call.purpose,
      runtime: 'native',
      source: 'api',
      providerId,
      credentialId: null,
      providerBrand: 'openai',
      providerLabel: 'Fixture',
      modelId: call.modelId,
      modelSlug: call.modelId.split(':')[1]!,
      modelLabel: 'Fixture',
      calls: 1,
      status: 'ok',
      usage: { inputTokens: 10, outputTokens: 3 },
      ...(call.agentId ? { attribution: { agentId: idSchema('agt').parse(call.agentId) } } : {}),
    });
  }
  const provider: VoiceProvider = {
    paths: () => paths,
    isReachable: (from, to) => from.split(':')[0] === to.split(':')[0],
    async transcribe(call) {
      charge(call);
      return 'Transcribed words';
    },
    async speak(call) {
      charge(call);
      return pcm(2);
    },
  };
  return { paths, local, speech, remote, nearby, calls, provider, close: () => ledger.close() };
}

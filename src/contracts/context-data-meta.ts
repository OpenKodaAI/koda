import type { KnowledgeItem } from './entities/knowledge';
import {
  defineAccessFor,
  defineTopics,
  USER_WAIT_TIMEOUT_MS,
  type ProcedureMeta,
} from './procedure-meta';
import { isId } from './ids';
import { entityTopic, scopedTopic } from './topics';

const conversation = defineTopics<{ conversationId?: string }>(({ conversationId: id }) =>
  isId('cnv', id) ? [entityTopic('conversation', id)] : ['conversations'],
);
const agent = defineTopics<{ id?: string }>(({ id }) =>
  isId('agt', id) ? [entityTopic('agent', id)] : ['agents'],
);
const collection = (prefix: 'knowledge' | 'artifacts') =>
  defineTopics<{ agentId?: string }>(({ agentId }) =>
    isId('agt', agentId) ? [scopedTopic(prefix, agentId)] : [prefix],
  );
const memories = defineTopics<{ agentId?: string; scope?: string }>(({ agentId, scope }) => {
  if (scope === 'workspace') return [scopedTopic('memory', 'workspace')];
  if (!isId('agt', agentId)) return ['memory'];
  const mine = scopedTopic('memory', 'agent:' + agentId);
  return scope === 'agent' ? [mine] : [mine, scopedTopic('memory', 'workspace')];
});

const read = {
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  since: '0.5',
  sensitive: false,
} as const;
function skillRead(...topics: string[]) {
  type Selector = { approvalId?: string };
  return {
    ...read,
    accessFor: defineAccessFor<Selector>(({ approvalId }) =>
      approvalId ? 'local-only' : 'remote-allowed',
    ),
    topics: defineTopics<Selector>(({ approvalId }) =>
      approvalId ? [...topics, 'guardrails'] : topics,
    ),
  };
}
const localQuery = { kind: 'query', access: 'local-only', since: '0.5', sensitive: false } as const;
const manage = {
  kind: 'command',
  access: 'remote-allowed',
  scope: 'manage',
  since: '0.5',
  sensitive: false,
} as const;
type Reading = Pick<KnowledgeItem, 'readImages' | 'ocrModelId' | 'transcribeMedia'>;

export function mediaReadingPatch(current: Reading, next: Reading) {
  const images = next.readImages !== current.readImages || next.ocrModelId !== current.ocrModelId;
  const audio = next.transcribeMedia !== current.transcribeMedia;
  if (!images && !audio) return;
  return {
    ...(images
      ? { readImages: next.readImages, ...(next.ocrModelId ? { ocrModelId: next.ocrModelId } : {}) }
      : {}),
    ...(audio ? { transcribeMedia: next.transcribeMedia } : {}),
  };
}

interface MediaReading {
  reread?: true | undefined;
  readImages?: string | undefined;
  ocrModelId?: string | undefined;
  transcribeMedia?: boolean | undefined;
}
export function requestedPaidReaders(v: MediaReading) {
  return {
    vision: v.reread === true || v.readImages === 'model' || v.ocrModelId !== undefined,
    voice: v.reread === true || v.transcribeMedia === true,
  };
}
export function requiresLocalReading(v: MediaReading) {
  const requested = requestedPaidReaders(v);
  return requested.vision || requested.voice;
}
const mediaReading = {
  ...manage,
  accessFor: defineAccessFor<MediaReading>((v) =>
    requiresLocalReading(v) ? 'local-only' : 'remote-allowed',
  ),
} as const;
const chat = { ...manage, scope: 'chat' } as const;
const approved = { ...manage, access: 'remote-with-approval' } as const;
const local = { kind: 'command', access: 'local-only', since: '0.5', sensitive: false } as const;
const privateCall = { sensitive: true } as const;

/** L07 and L10–14. Shared with renderer procedure discovery, so keep this dependency tree Zod-free. */
export const contextDataMeta = {
  'memory.list': { ...read, topics: memories },
  'memory.get': { ...read, topics: () => ['memory'] },
  'memory.counts': { ...read, topics: memories },
  'memory.embeddingStatus': { ...read, topics: () => ['memory'] },
  'memory.create': manage,
  'memory.update': manage,
  'memory.delete': { ...manage, allowedAtCriticalDisk: true },
  'memory.clear': { ...local, allowedAtCriticalDisk: true },
  'memory.restoreRevision': manage,
  'memory.consolidateNow': { ...manage, timeoutMs: 120_000 },
  'memory.setEmbeddingModel': { ...local, timeoutMs: 120_000 },
  'memory.acceptModelDownload': { ...local, timeoutMs: 120_000 },
  'memory.resumeEmbedding': { ...local, timeoutMs: 120_000 },
  'memory.reviewImported': local,
  'skills.list': { ...read, topics: () => ['skills'] },
  'skills.get': skillRead('skills', 'tools', 'agents'),
  'skills.file': { ...skillRead('skills'), ...privateCall },
  'skills.effective': { ...read, topics: () => ['skills', 'tools', 'agents'] },
  'skills.usage': { ...read, topics: () => ['skills'] },
  'skills.create': manage,
  'skills.update': manage,
  'skills.restoreVersion': manage,
  'skills.move': manage,
  'skills.copy': manage,
  'skills.duplicate': manage,
  'skills.delete': { ...manage, allowedAtCriticalDisk: true },
  'skills.restore': manage,
  'skills.setEnabled': manage,
  'skills.trustScripts': local,
  'skills.export': { ...local, timeoutMs: USER_WAIT_TIMEOUT_MS },
  'skills.importStage': { ...local, ...privateCall, timeoutMs: 120_000 },
  'skills.importCommit': local,
  'skills.resolveExternalEdit': local,
  'knowledge.list': { ...read, topics: collection('knowledge') },
  'knowledge.get': { ...read, topics: () => ['knowledge'] },
  'knowledge.docs': { ...read, topics: () => ['knowledge'] },
  'knowledge.sourceBrowse': { ...localQuery, topics: () => ['knowledge', 'providers', 'tools'] },
  'knowledge.sources': { ...read, topics: () => ['knowledge', 'providers', 'tools'] },
  'knowledge.chunk': { ...read, topics: () => ['knowledge'] },
  'knowledge.addFiles': mediaReading,
  'knowledge.addLink': manage,
  'knowledge.addFolder': { ...local, ...privateCall },
  'knowledge.addRepo': {
    ...approved,
    ...privateCall,
    accessFor: defineAccessFor<{ source: { url: string } | { grant: string } }>(({ source }) =>
      'url' in source ? 'remote-with-approval' : 'local-only',
    ),
  },
  'knowledge.connect': approved,
  'knowledge.updateSelection': approved,
  'knowledge.retry': manage,
  'knowledge.syncNow': manage,
  'knowledge.remove': { ...manage, allowedAtCriticalDisk: true },
  'knowledge.setUntrusted': {
    ...manage,
    accessFor: defineAccessFor<{ untrusted: boolean }>(({ untrusted }) =>
      untrusted ? 'remote-allowed' : 'local-only',
    ),
  },
  'knowledge.resume': local,
  'knowledge.setMediaReading': mediaReading,
  'knowledge.acceptOcrDownload': { ...local, timeoutMs: 120_000 },
  'knowledge.setHostCopy': local,
  'uploads.fromPaths': { ...local, ...privateCall, timeoutMs: 120_000 },
  'uploads.begin': chat,
  'uploads.append': { ...chat, ...privateCall, maxInputBytes: 1_400_000 },
  'uploads.commit': { ...chat, timeoutMs: 120_000 },
  'uploads.cancel': { ...chat, allowedAtCriticalDisk: true },
  'blobs.url': read,
  'blobs.read': { ...read, ...privateCall },
  'voice.capabilities': { ...read, topics: () => ['agents', 'providers', 'settings', 'voice'] },
  // Ten minutes of speech on a slow computer take their time.
  'voice.transcribe': { ...chat, timeoutMs: USER_WAIT_TIMEOUT_MS },
  'voice.speak': { ...chat, timeoutMs: 120_000 },
  'voice.setup': { ...read, since: '0.12', topics: () => ['providers', 'settings', 'voice'] },
  'voice.downloadModel': { ...local, since: '0.12' },
  'voice.removeModel': { ...local, since: '0.12', allowedAtCriticalDisk: true },
  // Main says when the guide of L26 §5.14 sees a change. Nobody says it for one made without it.
  'voice.microphone': { ...localQuery, since: '0.12', topics: () => ['voice'] },
  'voice.allowMicrophone': { ...local, since: '0.12', timeoutMs: USER_WAIT_TIMEOUT_MS },
  'artifacts.list': { ...read, topics: collection('artifacts') },
  'artifacts.ofConversation': { ...read, since: '0.12', topics: () => ['artifacts'] },
  'artifacts.get': { ...read, topics: () => ['artifacts'] },
  'artifacts.content': { ...read, ...privateCall, topics: () => ['artifacts'] },
  'artifacts.frameUrl': {
    ...localQuery,
    ...privateCall,
    topics: defineTopics<{ version?: number }>(({ version }) =>
      version === undefined ? ['artifacts'] : [],
    ),
  },
  'artifacts.open': { ...local, timeoutMs: USER_WAIT_TIMEOUT_MS },
  'artifacts.reveal': local,
  'artifacts.download': { ...manage, timeoutMs: USER_WAIT_TIMEOUT_MS, scope: 'read' },
  'artifacts.rename': manage,
  'artifacts.delete': { ...manage, allowedAtCriticalDisk: true },
  'artifacts.restore': manage,
  'artifacts.restoreVersion': manage,
  'artifacts.track': manage,
  'artifacts.rescan': { ...manage, timeoutMs: 120_000 },
  'context.usage': { ...read, topics: conversation },
  'context.compactions': { ...read, topics: conversation },
  'context.summary': { ...read, topics: conversation },
  'context.inspect': { ...localQuery, topics: conversation },
  'context.compact': chat,
  'agents.storage': { ...read, topics: agent, timeoutMs: 120_000 },
  'agents.export': { ...local, timeoutMs: USER_WAIT_TIMEOUT_MS },
  'agents.importStage': { ...local, ...privateCall, timeoutMs: 120_000 },
  'agents.importCommit': { ...local, timeoutMs: 120_000 },
  'agents.importDiscard': { ...local, allowedAtCriticalDisk: true },
  'frames.register': { ...local, ...privateCall },
  'agents.importReviews': { ...localQuery, ...privateCall, topics: () => ['agents'] },
  'profile.setAvatar': local,
  'app.pickGrants': { ...local, ...privateCall, timeoutMs: USER_WAIT_TIMEOUT_MS },
} as const satisfies Record<string, ProcedureMeta>;

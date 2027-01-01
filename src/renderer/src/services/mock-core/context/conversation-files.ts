import type { Artifact } from '@koda/contracts/entities/artifacts';
import { conversationFiles } from '../../../mocks/shared-files';
import { fixtureId } from '../kernel';
import type { MockState } from '../state';
import { classify, output, store, type ArtifactRow } from './artifact-library';

/** Files that the agents of the demo made in a conversation, with their real bytes. */
export function seedConversationFiles(state: MockState): void {
  for (const file of conversationFiles) {
    const { agentId, conversationId, name, summary, text, hash, mime } = file;
    const type = classify(name);
    if (!type) continue;
    const bytes = new TextEncoder().encode(text);
    const agent = state.agent(fixtureId('agt', agentId));
    const path = `${agent.storage.outputDir}/${name}`;
    output(state, agent.id).set(path, bytes);
    const at = new Date(state.kernel.startedAt - file.minutesAgo * 60_000).toISOString();
    const row: ArtifactRow = {
      item: {
        ...type,
        id: fixtureId('art', name) as Artifact['id'],
        title: name,
        agentId: agent.id,
        summary,
        createdAt: at,
        updatedAt: at,
        sizeBytes: bytes.length,
        origin: { kind: 'conversation', id: fixtureId('cnv', conversationId), label: '' },
        path,
        currentVersion: 0,
        state: 'present',
      },
      versions: [],
    };
    store(state, row, 'agent', hash, bytes, mime);
    row.item.updatedAt = at;
    state.artifacts.set(row.item.id, row);
  }
}

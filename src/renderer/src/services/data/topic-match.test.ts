import { describe, expect, it } from 'vitest';
import { parseTopic } from '@koda/contracts/topics';
import { rendererMeta, PROCEDURE_PATHS } from '../procedures';
import { itemMatches, parseEntryTopics, type FeedItem } from './topic-match';

const item = (topic: string, entityId: string | null): FeedItem => ({
  seq: 1,
  topic,
  entityId,
  op: 'upsert',
});

const matches = (entryTopic: string, feed: FeedItem): boolean => {
  const [parsed] = parseEntryTopics([entryTopic]);
  if (!parsed) throw new Error(`unparsed ${entryTopic}`);
  return itemMatches(parsed, feed);
};

describe('topic matching (L30 §5.6, L01 §5.8)', () => {
  it('L30 AC 25: a scoped memory item reaches its scope and the collection only', () => {
    const feed = item('memory', 'agent:agt_1');
    expect(matches('memory:agent:agt_1', feed)).toBe(true);
    expect(matches('memory', feed)).toBe(true);
    expect(matches('memory:agent:agt_2', feed)).toBe(false);
    expect(matches('memory:workspace', feed)).toBe(false);
  });

  it('L30 AC 25: a terminals item reaches its terminal entity topic', () => {
    expect(matches('terminal:trm_1', item('terminals', 'trm_1'))).toBe(true);
    expect(matches('terminal:trm_2', item('terminals', 'trm_1'))).toBe(false);
  });

  it('agents items reach agents.list and the matching agents.get only', () => {
    const feed = item('agents', 'agt_1');
    expect(matches('agents', feed)).toBe(true);
    expect(matches('agent:agt_1', feed)).toBe(true);
    expect(matches('agent:agt_2', feed)).toBe(false);
  });

  it('L30 AC 25: every renderer query topic parses with @koda/contracts/topics', () => {
    const sample = {
      id: 'agt_01J0000000000000000000000A',
      conversationId: 'cnv_1',
      agentId: 'agt_1',
    };
    for (const path of PROCEDURE_PATHS) {
      const topics = rendererMeta(path).topics?.(sample) ?? [];
      for (const topic of topics) expect(parseTopic(topic), `${path}: ${topic}`).toBeDefined();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { KodaError } from './errors';
import {
  M1_TOPIC_COLLECTIONS,
  M2_TOPIC_COLLECTIONS,
  TOPIC_COLLECTIONS,
  entityTopic,
  isValidTopic,
  parseTopic,
  scopedTopic,
  toStoredTopic,
  topicMatches,
} from './topics';

/** Every topic name of L00 §4.6, with sample ids for the parameterised ones. */
const L00_TOPICS = [
  'agents',
  'agent:agt_01JF0000000000000000000000',
  'conversations',
  'conversation:cnv_01JF0000000000000000000000',
  'tasks',
  'task:tsk_01JF0000000000000000000000',
  'workflow',
  'taskSources',
  'automations',
  'automation:aut_01JF0000000000000000000000',
  'inbox',
  'providers',
  'integrations',
  'integration:github',
  'mcp',
  'skills',
  'templates',
  'tools',
  'guardrails',
  'memory:agent:agt_01JF0000000000000000000000',
  'memory:workspace',
  'knowledge:agt_01JF0000000000000000000000',
  'artifacts:agt_01JF0000000000000000000000',
  'repos',
  'repo:rep_01JF0000000000000000000000',
  'worktrees',
  'worktree:wtr_01JF0000000000000000000000',
  'git-profiles',
  'pulls',
  'issues',
  'pipelines',
  'terminals',
  'terminal:trm_01JF0000000000000000000000',
  'jobs:ses_01JF0000000000000000000000',
  'hosts',
  'host:hst_local',
  'devices',
  'remote',
  'computer',
  'settings',
  'profile',
  'usage',
  'status',
  'app',
  'vault',
];

describe('topics (L01 §5.8)', () => {
  it('parses every topic of L00 §4.6 (L01 §10.23)', () => {
    for (const topic of L00_TOPICS) expect(isValidTopic(topic), topic).toBe(true);
  });

  it('knows the M1 collections and every collection once', () => {
    expect(new Set(TOPIC_COLLECTIONS).size).toBe(TOPIC_COLLECTIONS.length);
    for (const c of M1_TOPIC_COLLECTIONS) expect(TOPIC_COLLECTIONS).toContain(c);
    for (const c of M2_TOPIC_COLLECTIONS) expect(TOPIC_COLLECTIONS).toContain(c);
    expect(isValidTopic('agent:agt_1')).toBe(true);
    expect(isValidTopic('conversation:cnv_1')).toBe(true);
  });

  it('classifies the three forms', () => {
    expect(parseTopic('agents')).toEqual({ form: 'collection', collection: 'agents' });
    expect(parseTopic('agent:agt_1')).toEqual({
      form: 'entity',
      collection: 'agents',
      entityId: 'agt_1',
    });
    expect(parseTopic('memory:agent:agt_1')).toEqual({
      form: 'scoped',
      collection: 'memory',
      scope: 'agent:agt_1',
    });
  });

  it.each([
    '',
    'Agents',
    'agent',
    'agent:',
    'agent: x',
    'agent:a:b',
    'unknown:x',
    'memory:agent:',
    'memory:agent:cnv_1',
    'memory:team',
    'knowledge:cnv_1',
    'jobs:agt_1',
    'settings:theme',
    'feed',
  ])('refuses %j', (topic) => {
    expect(parseTopic(topic)).toBeUndefined();
  });

  it('stores memory:agent:agt_1 as (memory, agent:agt_1) and delivers it to memory and memory:agent:agt_1 only', () => {
    const row = toStoredTopic('memory:agent:agt_1');
    expect(row).toEqual({ topic: 'memory', entityId: 'agent:agt_1' });
    expect(topicMatches('memory:agent:agt_1', row)).toBe(true);
    expect(topicMatches('memory', row)).toBe(true);
    expect(topicMatches('memory:workspace', row)).toBe(false);
    expect(topicMatches('memory:agent:agt_2', row)).toBe(false);
    expect(topicMatches('knowledge:agt_1', row)).toBe(false);
  });

  it('stores entity topics under their collection and matches by id', () => {
    const row = toStoredTopic('agent:agt_1');
    expect(row).toEqual({ topic: 'agents', entityId: 'agt_1' });
    expect(topicMatches('agents', row)).toBe(true);
    expect(topicMatches('agent:agt_1', row)).toBe(true);
    expect(topicMatches('agent:agt_2', row)).toBe(false);
    expect(topicMatches('conversations', row)).toBe(false);
    expect(toStoredTopic('agents', 'agt_9')).toEqual({ topic: 'agents', entityId: 'agt_9' });
    expect(toStoredTopic('settings')).toEqual({ topic: 'settings', entityId: null });
    expect(topicMatches('settings', { topic: 'settings', entityId: 'theme' })).toBe(true);
    expect(topicMatches('not a topic', { topic: 'settings', entityId: null })).toBe(false);
  });

  it('builds topics and refuses bad parts with a KodaError', () => {
    expect(entityTopic('conversation', 'cnv_1')).toBe('conversation:cnv_1');
    expect(scopedTopic('memory', 'workspace')).toBe('memory:workspace');
    expect(scopedTopic('jobs', 'ses_1')).toBe('jobs:ses_1');
    expect(() => entityTopic('agent', 'a:b')).toThrow(KodaError);
    expect(() => scopedTopic('knowledge', 'workspace')).toThrow(KodaError);
    expect(() => toStoredTopic('nope:1')).toThrow(KodaError);
  });
});

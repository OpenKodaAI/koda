import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@/domain';
import { buildIndex, type SearchData } from './build-index';

const t = ((key: string, options?: { name?: string }) =>
  options?.name ? `${key}:${options.name}` : key) as unknown as TFunction;

const agent = (id: string, name: string) =>
  ({ id, name, role: 'builder', activity: null }) as unknown as Agent;

const data = (agents: Agent[]): SearchData => ({
  agents,
  conversations: [],
  tasks: [],
  automations: [],
  repos: [],
  pullRequests: [],
  providers: [],
  needsYou: [],
});

describe('buildIndex', () => {
  it('builds one "Configure" command per listed agent, linking to its real id', () => {
    const ids = ['agt_01JM0CK0000000000000000001', 'agt_01JM0CK0000000000000000002'];
    const items = buildIndex(data([agent(ids[0] ?? '', 'Ada'), agent(ids[1] ?? '', 'Bea')]), [], t);
    const configure = items.filter((item) => item.id.startsWith('command:agents.configure.'));
    expect(configure.map((item) => [item.title, item.href])).toEqual([
      ['commands.configureAgent:Ada', `/agents/${ids[0]}`],
      ['commands.configureAgent:Bea', `/agents/${ids[1]}`],
    ]);
  });

  it('offers no agent commands when there are no agents (no fixture ids)', () => {
    const items = buildIndex(data([]), [], t);
    expect(items.some((item) => item.id.startsWith('command:agents.configure.'))).toBe(false);
  });
});

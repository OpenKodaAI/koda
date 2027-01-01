import type { KodaClient } from '@koda/contracts/rpc';

export async function portableLibrary(client: KodaClient, agentId: string) {
  async function disable(name: string) {
    const form = {
      name,
      scope: 'global' as const,
      title: 'Research guide',
      description: 'Review the source.',
      instructions: 'Check source dates.',
      tools: [],
      files: [],
    };
    const { value: skill } = await client.skills.create({ form });
    await client.skills.setEnabled({ agentId, skillId: skill.id, enabled: false });
    return skill;
  }
  return { local: await disable('local-research'), external: await disable('remote-research') };
}

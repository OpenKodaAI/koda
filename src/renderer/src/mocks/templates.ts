import type { AgentTemplate } from '@/domain';
import { ago, DAY, HOUR } from './time';

/**
 * Templates this workspace's user saved from their own agents: a reviewer set up like Juno and a
 * release-notes writer set up like Sage. Newest first.
 */
export const savedTemplates: AgentTemplate[] = [
  {
    id: 'tpl-pr-review',
    name: 'PR reviewer',
    role: 'Reviewer',
    description:
      'Reviews pull requests in acme/web, blocks on missing tests and explains risky diffs.',
    mascot: { seed: 'tpl-pr-review', shape: 'cloud', hue: 'iris', accessory: 'monocle' },
    skills: ['code-review-checklist', 'security-review', 'explain-diff'],
    savedAt: ago(3 * DAY + 2 * HOUR),
    providerId: 'openai',
    modelId: 'gpt-6-astra',
    effort: 'high',
    instructions:
      '# Role\nYou review pull requests. Look for correctness bugs first, then clarity. Approve only when CI is green.\n\n# How you work\n- Request changes when a bug fix has no regression test.\n- Suggest the fix inline instead of only describing the problem.\n- Ask before approving anything that touches payments.',
    tools: [
      { integrationId: 'github', access: 'write', requiresApproval: true },
      { integrationId: 'slack', access: 'read', requiresApproval: false },
    ],
  },
  {
    id: 'tpl-release-notes',
    name: 'Release notes',
    role: 'Docs',
    description: 'Turns merged pull requests into release notes and keeps the changelog current.',
    mascot: { seed: 'tpl-release-notes', shape: 'capsule', hue: 'lagoon', accessory: 'scarf' },
    skills: ['release-notes', 'docs-lint'],
    savedAt: ago(12 * DAY),
    providerId: 'ollama',
    modelId: 'qwen3-coder:32b',
    effort: 'low',
    instructions:
      '# Role\nYou write release notes for a reader who is new to the project.\n\n# How you work\n- Group changes by what users notice, not by pull request.\n- Link every item to its pull request.\n- Leave a draft for review; never publish on your own.',
    tools: [{ integrationId: 'github', access: 'read', requiresApproval: true }],
  },
];

import { expect, it } from 'vitest';
import { riskClasses } from './requests';

it('R5848: the tools of Claude Code for its own session have no risk class', () => {
  for (const tool of ['TodoWrite', 'TaskUpdate', 'ToolSearch', 'Agent', 'Task'])
    expect(riskClasses('claude-cli', tool, {})).toEqual([]);
});

it('L05 AC 24: a tool that Koda does not know has every class that asks', () => {
  for (const tool of ['Skill', 'Monitor', 'Workflow', 'mcp__other__send', 'constructor'])
    expect(riskClasses('claude-cli', tool, {})).toEqual(['execute', 'write', 'network']);
  for (const kind of ['codex', 'copilot', 'acp'] as const)
    expect(riskClasses(kind, 'Agent', {})).toEqual(['execute', 'write', 'network']);
});

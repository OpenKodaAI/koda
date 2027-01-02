/**
 * Agents whose vendor documents ACP, with the command of its own pages. Koda has no record of them,
 * so they are added like any other command (`docs/research/runtimes/vendor-clis.md`). Looked up on
 * 2 January 2027.
 */
export const KNOWN_AGENTS = [
  { name: 'Cursor', command: 'cursor-agent', args: ['acp'] },
  { name: 'JetBrains Junie', command: 'junie', args: ['--acp=true'] },
  { name: 'Augment Code', command: 'auggie', args: ['--acp'] },
  { name: 'Devin', command: 'devin', args: ['acp'] },
  { name: 'Goose', command: 'goose', args: ['acp'] },
  { name: 'Factory Droid', command: 'droid', args: ['exec', '--output-format', 'acp'] },
] as const;

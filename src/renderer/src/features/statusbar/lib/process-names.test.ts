import { expect, it } from 'vitest';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { processNameKey } from './process-names';

/** Electron's `ProcessMetric.type`, the owners of L06 §2.6 and the Core itself. */
const KNOWN = [
  ...['Browser', 'Tab', 'Utility', 'Zygote', 'Sandbox helper', 'GPU', 'Pepper Plugin'],
  ...['Pepper Plugin Broker', 'Unknown'],
  ...['runtime', 'mcp', 'browser', 'tool', 'terminal', 'git', 'embedder', 'lsp', 'core'],
];

it('R4677: every name that the Core gives has its text in both languages', () => {
  for (const name of KNOWN) {
    const key = processNameKey(name);
    expect(key, name).toBeDefined();
    if (!key) continue;
    expect(en.memory.names[key], name).toBeTruthy();
    expect(pt.memory.names[key], name).toBeTruthy();
  }
});

it('leaves the name of an executable alone', () => {
  for (const name of ['node', 'vite', 'toString', 'constructor', ''])
    expect(processNameKey(name)).toBeUndefined();
});

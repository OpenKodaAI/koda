import { describe, expect, it } from 'vitest';
import { PERMISSION_MODES } from '@koda/contracts/entities/common';
import { o200kCount } from '../tokens/tokenizer';
import { fill, renderKodaPrompt, type KodaPromptInput } from './koda-prompt';
import { PROMPT_BASE_MAX_TOKENS, PROMPT_FULL_MAX_TOKENS } from './version';

const base: KodaPromptInput = {
  agent: 'Ada',
  role: 'Writer',
  user: 'Sam',
  mode: 'ask',
  agentLocale: 'en',
  memoryOrSkills: false,
  knowledge: false,
  outputDir: null,
  coding: false,
  channel: false,
  unattended: false,
};

const full: KodaPromptInput = {
  ...base,
  memoryOrSkills: true,
  knowledge: true,
  outputDir: '/Users/sam/Koda/agents/ada/external/cnv_01JM0CK0000000000000000000/',
  coding: true,
  channel: true,
  unattended: true,
};

describe('Koda system prompt (L07 §5.2)', () => {
  it('L07 AC 4: the base prompt stays ≤ 2,500 tokens and ≤ 4,000 with every conditional section', () => {
    for (const mode of PERMISSION_MODES) {
      expect(o200kCount(renderKodaPrompt({ ...base, mode }))).toBeLessThanOrEqual(
        PROMPT_BASE_MAX_TOKENS,
      );
      expect(o200kCount(renderKodaPrompt({ ...full, mode }))).toBeLessThanOrEqual(
        PROMPT_FULL_MAX_TOKENS,
      );
    }
  });

  it('L07 AC 31: only tool_search is named for tool discovery; no mcp_tool_search exists', () => {
    const text = renderKodaPrompt(full);
    expect(text).toContain('`tool_search`');
    expect(text).not.toContain('mcp_tool_search');
  });

  it('states the untrusted-content rule and never contains a timestamp', () => {
    const text = renderKodaPrompt(base);
    expect(text).toContain('untrusted_content');
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(
      text.startsWith('You are Ada (Writer), a teammate in Koda, a local workspace of Sam.'),
    ).toBe(true);
  });

  it('adds the conditional sections only when they apply', () => {
    const plain = renderKodaPrompt(base);
    for (const heading of [
      '## Memory and skills',
      '## Knowledge',
      '## Files',
      '## Coding',
      '## Channel',
      '## Unattended',
    ]) {
      expect(plain).not.toContain(heading);
      expect(renderKodaPrompt(full)).toContain(heading);
    }
  });

  it('is deterministic and fills placeholders once (a value is never re-expanded)', () => {
    expect(renderKodaPrompt(full)).toBe(renderKodaPrompt({ ...full }));
    expect(fill('{a} and {b}', { a: '{b}', b: 'x' })).toBe('{b} and x');
    expect(fill('{missing}', {})).toBe('{missing}');
  });
});

import { render } from '@testing-library/react';
import * as icons from 'simple-icons';
import { BrandIcon, ModelIcon, ProviderIcon, brandColor, brandLabel, modelFamily } from '.';
import { bitbucket, copilot, github, gitlab, hex } from './art/shell';
import { fromPath } from './art/parse';
import catalogue from '../../../../../resources/catalogue/integrations.json';

describe('modelFamily', () => {
  it.each([
    ['claude-opus-5-5', 'claude'],
    ['gpt-6-mini', 'gpt'],
    ['grok-4.7-fast', 'grok'],
    ['gemini-3.5-flash', 'gemini'],
    ['meta-llama/llama-4-maverick', 'llama'],
    ['llama4:8b', 'llama'],
    ['qwen3-coder:32b', 'qwen'],
    ['deepseek/deepseek-v4', 'deepseek'],
    ['codestral-3', 'mistral'],
    ['my-finetune', undefined],
  ])('%s → %s', (id, family) => {
    expect(modelFamily(id)).toBe(family);
  });
});

describe('brandColor', () => {
  it('returns the package hex for chromatic brands', () => {
    expect(brandColor('gitlab')).toMatch(/^#[0-9A-F]{6}$/i);
    expect(brandColor('claude')).toBe(brandColor('anthropic'));
  });
  it('returns undefined for monochrome or unknown brands', () => {
    expect(brandColor('github')).toBeUndefined();
    expect(brandColor('openai')).toBeUndefined();
    expect(brandColor('acme')).toBeUndefined();
  });
});

describe('icons', () => {
  it('labels logos and falls back to a monogram', () => {
    const { getByRole } = render(
      <>
        <ProviderIcon brand="anthropic" />
        <ModelIcon model="gemini-3.5-pro" />
        <BrandIcon brand="slack" />
        <BrandIcon brand="internal-api" />
      </>,
    );
    expect(getByRole('img', { name: 'Anthropic' })).toBeInTheDocument();
    expect(getByRole('img', { name: 'Gemini' })).toBeInTheDocument();
    expect(getByRole('img', { name: 'Slack' }).querySelector('path')).not.toBeNull();
    expect(getByRole('img', { name: 'Internal Api' }).querySelector('text')?.textContent).toBe('I');
  });
  it('gives each coloured instance its own gradient ids', () => {
    const { container } = render(
      <>
        <ModelIcon model="gemini-3.5-pro" color />
        <ModelIcon model="gemini-3.5-pro" color />
      </>,
    );
    const ids = [...container.querySelectorAll('linearGradient')].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => id.startsWith('lobe-icons-'))).toBe(false);
  });
  it('draws the original multicolour logo by default and the single-colour mark on request', () => {
    const { getByRole, rerender } = render(<BrandIcon brand="onedrive" />);
    const original = getByRole('img', { name: 'OneDrive' });
    expect(original.querySelector('text')).toBeNull();
    expect(original.innerHTML).toMatch(/fill="#/);
    rerender(<BrandIcon brand="onedrive" color={false} />);
    const mono = getByRole('img', { name: 'OneDrive' });
    expect(mono.getAttribute('fill')).toBe('currentColor');
    expect(mono.querySelectorAll('path')).toHaveLength(1);
  });
  it('draws the symbol of Microsoft in its four colours', () => {
    const { getByRole, rerender } = render(<BrandIcon brand="microsoft" />);
    const fills = [...getByRole('img', { name: 'Microsoft' }).querySelectorAll('path')].map(
      (square) => square.getAttribute('fill'),
    );
    expect(fills).toEqual(['#F25022', '#7FBA00', '#00A4EF', '#FFB900']);
    rerender(<BrandIcon brand="microsoft" color={false} />);
    expect(getByRole('img', { name: 'Microsoft' }).getAttribute('fill')).toBe('currentColor');
  });
  it.each(catalogue.entries.map(({ id, brand }) => [id, brand]))(
    'has the logo of every service that the catalogue lists: %s',
    (_, brand) => {
      const { container } = render(<BrandIcon brand={brand} />);
      expect(container.querySelector('svg')).not.toBeNull();
      expect(container.querySelector('text')).toBeNull();
    },
  );
  it('keeps ids of two instances of the same logo apart', () => {
    const { container } = render(
      <>
        <BrandIcon brand="sharepoint" />
        <BrandIcon brand="sharepoint" />
      </>,
    );
    const ids = [...container.querySelectorAll('[id]')].map((node) => node.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('names MCP servers', () => {
    expect(brandLabel('mcp-playwright')).toBe('MCP playwright');
  });
});

describe('the copies that the shell draws', () => {
  it('are those of the icon package', () => {
    const { siAnthropic, siClaude, siDeepseek, siGoogle, siGooglegemini, siMeta } = icons;
    const colours = {
      anthropic: siAnthropic,
      claude: siClaude,
      deepseek: siDeepseek,
      gemini: siGooglegemini,
      google: siGoogle,
      meta: siMeta,
      mistral: icons.siMistralai,
      ollama: icons.siOllama,
      openrouter: icons.siOpenrouter,
      qwen: icons.siQwen,
      kimi: icons.siKimi,
      minimax: icons.siMinimax,
    };
    expect(hex).toEqual(
      Object.fromEntries(Object.entries(colours).map(([key, icon]) => [key, `#${icon.hex}`])),
    );
    const logos = [
      [copilot, icons.siGithubcopilot],
      [github, icons.siGithub],
      [gitlab, icons.siGitlab],
      [bitbucket, icons.siBitbucket],
    ] as const;
    for (const [copy, icon] of logos)
      expect(copy).toEqual({ hex: `#${icon.hex}`, art: fromPath(icon.path) });
  });
});

import type { ProviderBrand } from '@/domain';
import {
  BrandIcon,
  ModelIcon,
  Monogram,
  ProviderIcon,
  brandLabel,
  type IntegrationBrand,
  type ModelFamily,
} from '@/design-system/brands';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';
import { LogoMatrix, type LogoRow } from './brands/LogoMatrix';

const providers: ProviderBrand[] = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'ollama',
  'mistral',
  'deepseek',
  'copilot',
  'kimi',
  'minimax',
  'qwen',
  'opencode',
  'custom',
];

/** One sample model id per family. */
const models: [ModelFamily, string][] = [
  ['claude', 'claude-opus-5-5'],
  ['gpt', 'gpt-6-astra'],
  ['grok', 'grok-4.7'],
  ['gemini', 'gemini-3.5-pro'],
  ['gemma', 'gemma-4-27b'],
  ['llama', 'meta-llama/llama-4-maverick'],
  ['qwen', 'qwen3-coder:32b'],
  ['deepseek', 'deepseek-v4'],
  ['mistral', 'codestral-3'],
];

const integrations: (IntegrationBrand | 'mcp-playwright')[] = [
  'github',
  'gitlab',
  'linear',
  'jira',
  'slack',
  'discord',
  'gmail',
  'google-calendar',
  'google-drive',
  'microsoft',
  'magnific',
  'higgsfield',
  'vidiq',
  'blender',
  'notion',
  'figma',
  'sentry',
  'vercel',
  'postgres',
  'stripe',
  'telegram',
  'mcp',
  'mcp-playwright',
  'webhook',
];

const groups: { title: string; description: string; rows: LogoRow[] }[] = [
  {
    title: 'ProviderIcon',
    description:
      'Real provider logos (@lobehub/icons-static-svg). Monochrome currentColor by default; `color` uses the vendor artwork. `custom` is an interface icon.',
    rows: providers.map((brand) => ({
      key: brand,
      name: brandLabel(brand),
      render: (size, color) => <ProviderIcon brand={brand} size={size} color={color} />,
    })),
  },
  {
    title: 'ModelIcon',
    description:
      'Model family logos resolved from a model id or slug; unknown families fall back to the provider.',
    rows: models.map(([family, id]) => ({
      key: family,
      name: `${brandLabel(family)} · ${id}`,
      render: (size, color) => <ModelIcon model={id} size={size} color={color} />,
    })),
  },
  {
    title: 'BrandIcon',
    description:
      'Integration logos: the original multicolour mark by default, the single-colour mark with `color={false}`. `mcp-*` server ids use the MCP logo.',
    rows: integrations.map((brand) => ({
      key: brand,
      name: brandLabel(brand),
      render: (size, color) => <BrandIcon brand={brand} size={size} color={color} />,
    })),
  },
];

function Brands() {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <div key={group.title} className="flex flex-col gap-2">
          <div>
            <h3 className="text-sm font-medium">{group.title}</h3>
            <p className="text-xs text-fg-muted">{group.description}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <LogoMatrix theme="dark" rows={group.rows} />
            <LogoMatrix theme="light" rows={group.rows} />
          </div>
        </div>
      ))}
      <Specimen
        title="In context"
        description="Logos keep their vendor colours; marks with no colour of their own (GitHub) inherit the text colour. Both sit on the text baseline grid."
      >
        <span className="flex items-center gap-2 text-sm text-fg-muted">
          <BrandIcon brand="github" size={14} label={null} /> acme/web
        </span>
        <span className="flex items-center gap-2 text-sm">
          <ModelIcon model="claude-sonnet-5-5" size={14} label={null} color /> Claude Sonnet 5.5
        </span>
        <span className="flex items-center gap-2 text-sm text-success">
          <BrandIcon brand="linear" label={null} /> Connected
        </span>
        <span className="flex items-center gap-2 text-sm">
          <Monogram text="Internal API" /> Unknown service
        </span>
      </Specimen>
      <Specimen title="Catalog tiles" description="Large tiles may use the brand colour.">
        {(['github', 'linear', 'figma', 'stripe', 'notion', 'slack'] as const).map((brand) => (
          <div key={brand} className="flex w-20 flex-col items-center gap-2">
            <div className="flex size-12 items-center justify-center rounded-xl bg-raised text-fg">
              <BrandIcon brand={brand} size={24} color label={null} />
            </div>
            <span className="text-2xs text-fg-muted">{brandLabel(brand)}</span>
          </div>
        ))}
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'brands',
  title: 'Brands',
  order: 65,
  Component: Brands,
};

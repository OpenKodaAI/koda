import { Bot, Server, type LucideIcon } from 'lucide-react';
import type { GitProvider, ProviderBrand } from '@/domain';
import { lobe } from './art/lobe';
import type { LogoArt } from './art/parse';
import { bitbucket, bitbucketColor, copilot, github, gitlab, gitlabColor, hex } from './art/shell';
import type { ModelFamily } from './labels';

/**
 * How a brand is drawn. `logo`: the vendor's real mark from a bundled icon package. `interface`:
 * the key is a concept rather than a company (a webhook, a custom endpoint), so a lucide icon.
 * Brands found in neither package have no entry and render a `Monogram`.
 */
export type BrandMark =
  | {
      kind: 'logo';
      mono: LogoArt;
      /** Multicolour artwork, when the package ships one. */
      color?: LogoArt;
      /** The vendor's primary colour, as published by the package. */
      hex?: string;
    }
  | { kind: 'interface'; Icon: LucideIcon };

export const logo = (mono: LogoArt, color?: LogoArt, colorHex?: string): BrandMark => ({
  kind: 'logo',
  mono,
  color,
  hex: colorHex,
});

export const providerMarks: Record<ProviderBrand, BrandMark> = {
  anthropic: logo(lobe.anthropic, undefined, hex.anthropic),
  openai: logo(lobe.openai),
  google: logo(lobe.google, lobe.googleColor, hex.google),
  xai: logo(lobe.xai),
  openrouter: logo(lobe.openrouter, undefined, hex.openrouter),
  ollama: logo(lobe.ollama, undefined, hex.ollama),
  mistral: logo(lobe.mistral, lobe.mistralColor, hex.mistral),
  deepseek: logo(lobe.deepseek, lobe.deepseekColor, hex.deepseek),
  copilot: logo(copilot.art, undefined, copilot.hex),
  kimi: logo(lobe.kimi, lobe.kimiColor, hex.kimi),
  minimax: logo(lobe.minimax, lobe.minimaxColor, hex.minimax),
  qwen: logo(lobe.qwen, lobe.qwenColor, hex.qwen),
  opencode: logo(lobe.opencode),
  custom: { kind: 'interface', Icon: Server },
  acp: { kind: 'interface', Icon: Bot },
};

export const modelMarks: Record<ModelFamily, BrandMark> = {
  claude: logo(lobe.claude, lobe.claudeColor, hex.claude),
  gpt: logo(lobe.openai),
  grok: logo(lobe.grok),
  gemini: logo(lobe.gemini, lobe.geminiColor, hex.gemini),
  gemma: logo(lobe.gemma, lobe.gemmaColor),
  llama: logo(lobe.meta, lobe.metaColor, hex.meta),
  qwen: logo(lobe.qwen, lobe.qwenColor, hex.qwen),
  deepseek: logo(lobe.deepseek, lobe.deepseekColor, hex.deepseek),
  mistral: logo(lobe.mistral, lobe.mistralColor, hex.mistral),
};

/** The services that hold repositories. The sidebar shows them. */
export const gitMarks: Record<Exclude<GitProvider, 'local'>, BrandMark> = {
  github: logo(github.art, undefined, github.hex),
  gitlab: logo(gitlab.art, gitlabColor, gitlab.hex),
  bitbucket: logo(bitbucket.art, bitbucketColor, bitbucket.hex),
};

/**
 * Chart colour per provider when its own mark is monochrome but the company publishes a colour
 * for its flagship product (Anthropic → Claude).
 */
export const providerChartHex: Partial<Record<ProviderBrand, string>> = {
  anthropic: hex.claude,
};

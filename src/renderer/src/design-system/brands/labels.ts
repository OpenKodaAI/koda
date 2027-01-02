import type { ProviderBrand } from '@/domain';

export type IntegrationBrand =
  | 'github'
  | 'gitlab'
  | 'linear'
  | 'jira'
  | 'slack'
  | 'discord'
  | 'gmail'
  | 'google-calendar'
  | 'google-drive'
  | 'notion'
  | 'figma'
  | 'sentry'
  | 'vercel'
  | 'postgres'
  | 'stripe'
  | 'telegram'
  | 'supabase'
  | 'cloudflare'
  | 'datadog'
  | 'hugging-face'
  | 'asana'
  | 'trello'
  | 'dropbox'
  | 'bitbucket'
  | 'confluence'
  | 'airtable'
  | 'docker'
  | 'mongodb'
  | 'redis'
  | 'todoist'
  | 'clickup'
  | 'pagerduty'
  | 'intercom'
  | 'zoom'
  | 'google-sheets'
  | 'google-docs'
  | 'google-slides'
  | 'whatsapp'
  | 'youtube'
  | 'magnific'
  | 'higgsfield'
  | 'vidiq'
  | 'blender'
  | 'hubspot'
  | 'zapier'
  | 'shopify'
  | 'obsidian'
  | 'microsoft'
  | 'excel'
  | 'word'
  | 'powerpoint'
  | 'onedrive'
  | 'sharepoint'
  | 'mcp'
  | 'webhook';

/** Model families that have their own logo (a product mark, not the provider's). */
export type ModelFamily =
  'claude' | 'gpt' | 'grok' | 'gemini' | 'gemma' | 'llama' | 'qwen' | 'deepseek' | 'mistral';

const names: Record<ProviderBrand | IntegrationBrand | ModelFamily, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  xai: 'xAI',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  mistral: 'Mistral',
  deepseek: 'DeepSeek',
  copilot: 'GitHub Copilot',
  kimi: 'Kimi',
  minimax: 'MiniMax',
  opencode: 'OpenCode',
  custom: 'Custom',
  acp: 'ACP agent',
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  jira: 'Jira',
  slack: 'Slack',
  discord: 'Discord',
  gmail: 'Gmail',
  'google-calendar': 'Google Calendar',
  'google-drive': 'Google Drive',
  notion: 'Notion',
  figma: 'Figma',
  sentry: 'Sentry',
  vercel: 'Vercel',
  postgres: 'Postgres',
  stripe: 'Stripe',
  telegram: 'Telegram',
  supabase: 'Supabase',
  cloudflare: 'Cloudflare',
  datadog: 'Datadog',
  'hugging-face': 'Hugging Face',
  asana: 'Asana',
  trello: 'Trello',
  dropbox: 'Dropbox',
  bitbucket: 'Bitbucket',
  confluence: 'Confluence',
  airtable: 'Airtable',
  docker: 'Docker',
  mongodb: 'MongoDB',
  redis: 'Redis',
  todoist: 'Todoist',
  clickup: 'ClickUp',
  pagerduty: 'PagerDuty',
  intercom: 'Intercom',
  zoom: 'Zoom',
  'google-sheets': 'Google Sheets',
  'google-docs': 'Google Docs',
  'google-slides': 'Google Slides',
  whatsapp: 'WhatsApp',
  youtube: 'YouTube',
  magnific: 'Magnific',
  higgsfield: 'Higgsfield',
  vidiq: 'vidIQ',
  blender: 'Blender',
  hubspot: 'HubSpot',
  zapier: 'Zapier',
  shopify: 'Shopify',
  obsidian: 'Obsidian',
  microsoft: 'Microsoft',
  excel: 'Excel',
  word: 'Word',
  powerpoint: 'PowerPoint',
  onedrive: 'OneDrive',
  sharepoint: 'SharePoint',
  mcp: 'MCP',
  webhook: 'Webhook',
  claude: 'Claude',
  gpt: 'GPT',
  grok: 'Grok',
  gemini: 'Gemini',
  gemma: 'Gemma',
  llama: 'Llama',
  qwen: 'Qwen',
};

/** Human name of a provider, model family or integration brand, for accessible labels. */
export function brandLabel(brand: string): string {
  if (brand in names) return names[brand as keyof typeof names];
  if (brand.startsWith('mcp-')) return `MCP ${brand.slice(4)}`;
  return brand
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
}

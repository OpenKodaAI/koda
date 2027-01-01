import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { emptyForm, type CreationForm } from '../lib/creation';
import { fileItem, linkItem } from '../lib/knowledge';
import { CreatePreview } from './CreatePreview';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const form = (changes: Partial<CreationForm> = {}): CreationForm => ({
  ...emptyForm({ seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' }),
  name: 'Iris',
  role: 'Reviewer',
  ...changes,
});

const preview = () => screen.getByRole('complementary', { name: 'Live preview' });

/**
 * The model's name comes from the mock Core (`useModelViews`), which answers after its boot; under
 * load that can take longer than Testing Library's 1 s default, so the wait is explicit.
 */
const LOADED = { timeout: 15_000 };

describe('CreatePreview', () => {
  it('shows the name, role and the model line with its mark', { timeout: 60_000 }, async () => {
    const { container } = render(<CreatePreview form={form()} />);
    expect(within(preview()).getByRole('heading', { name: 'Iris' })).toBeInTheDocument();
    expect(within(preview()).getByText('Reviewer')).toBeInTheDocument();
    expect(await within(preview()).findByText('Claude Sonnet 5.5', {}, LOADED)).toBeInTheDocument();
    const line = container.querySelector('[data-model="claude-sonnet-5-5"]');
    expect(line?.querySelector('svg')).not.toBeNull();
  });

  it('follows a model change', { timeout: 60_000 }, async () => {
    const { rerender, container } = render(<CreatePreview form={form()} />);
    rerender(<CreatePreview form={form({ modelId: 'claude-opus-5-5' })} />);
    expect(container.querySelector('[data-model="claude-opus-5-5"] svg')).not.toBeNull();
    expect(await within(preview()).findByText(/Claude Opus/, {}, LOADED)).toBeInTheDocument();
  });

  it('lists only the connected tools as brand icons', () => {
    const tools = form().tools.map((tool) =>
      tool.integrationId === 'slack' ? { ...tool, access: 'write' as const } : tool,
    );
    render(<CreatePreview form={form({ tools })} />);
    const list = within(preview());
    expect(list.getByRole('img', { name: 'GitHub' })).toBeInTheDocument();
    expect(list.getByRole('img', { name: 'Slack' })).toBeInTheDocument();
    expect(list.queryByRole('img', { name: 'Linear' })).toBeNull();
  });

  it('says so when no tool is connected', () => {
    const tools = form().tools.map((tool) => ({ ...tool, access: 'off' as const }));
    render(<CreatePreview form={form({ tools })} />);
    expect(within(preview()).getByText('None yet')).toBeInTheDocument();
    expect(within(preview()).queryByRole('img', { name: 'GitHub' })).toBeNull();
  });

  it('counts knowledge and shows each connected source', () => {
    const now = '2026-12-10T00:00:00Z';
    render(
      <CreatePreview
        form={form({
          knowledge: [
            linkItem('https://acme.dev', now),
            fileItem({ name: 'a.pdf', size: 1 }, now),
            {
              ...linkItem('https://www.notion.so', now),
              name: 'Specs',
              kind: 'folder',
              source: { brand: 'notion', sync: 'daily', itemCount: 4 },
            },
          ],
        })}
      />,
    );
    const knowledge = within(preview()).getByText('Knowledge').closest('div');
    expect(knowledge).toHaveTextContent('3');
    expect(within(knowledge!).getByRole('img', { name: 'Notion' })).toBeInTheDocument();
  });

  it('shows the effort as a pill next to the model', () => {
    render(<CreatePreview form={form({ effort: 'max' })} />);
    expect(within(preview()).getByText('Max')).toHaveAttribute('data-effort', 'max');
  });
});

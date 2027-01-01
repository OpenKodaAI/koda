import { fireEvent, render, screen } from '@testing-library/react';
import type { ContextUsage } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ContextUsagePanel } from './ContextUsagePanel';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

const usage: ContextUsage = {
  limitTokens: 400_000,
  autoCompactAt: 'auto',
  bufferTokens: 33_000,
  categories: [
    { id: 'messages', tokens: 116_600 },
    {
      id: 'integrations',
      tokens: 57_300,
      count: 3,
      items: [
        { name: 'GitHub', tokens: 30_000, brand: 'github' },
        { name: 'Linear', tokens: 20_000, brand: 'linear' },
      ],
    },
    { id: 'system', tokens: 7_600 },
  ],
  deferred: [{ id: 'integrations', tokens: 935_100, count: 1_115 }],
};

const renderPanel = (value: ContextUsage, props = {}) =>
  render(
    <TooltipProvider>
      <ContextUsagePanel usage={value} {...props} />
    </TooltipProvider>,
  );

describe('ContextUsagePanel', () => {
  it('shows the share used, a labelled bar and the breakdown', () => {
    renderPanel(usage);
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByText('181.5K / 400K')).toBeInTheDocument();
    const bar = screen.getByRole('img');
    expect(bar.getAttribute('aria-label')).toMatch(/Messages 29\.2%.*Free space/);
    expect(screen.getByText('Auto-compact reserve')).toBeInTheDocument();
    expect(screen.getByText('Integration tools · 1115')).toBeInTheDocument();
  });

  it('expands a category to its heaviest parts', () => {
    renderPanel(usage);
    const row = screen.getByRole('button', { name: /Integration tools/ });
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument();
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('1 more · 7.3K')).toBeInTheDocument();
  });

  it('warns near the limit and offers compaction', () => {
    const onCompact = vi.fn();
    renderPanel(
      { ...usage, autoCompactAt: 'off', categories: [{ id: 'messages', tokens: 385_000 }] },
      { onCompact },
    );
    expect(screen.getByText('96%')).toHaveClass('text-danger');
    expect(screen.getByText(/auto-compact is off/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
    expect(onCompact).toHaveBeenCalled();
  });

  it('is read-only without callbacks', () => {
    renderPanel(usage);
    expect(screen.queryByRole('button', { name: 'Compact now' })).not.toBeInTheDocument();
  });
});

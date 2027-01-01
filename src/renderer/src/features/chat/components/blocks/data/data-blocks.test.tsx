import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import type { LinkPreview } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { LinksBlock } from '../links/LinksBlock';
import { mosaicLayout } from '../media/ImagesBlock';
import { ListBlock } from './ListBlock';
import { deltaTone, StatsBlock } from './StatsBlock';

initI18n({}, 'en');

function wrap(node: ReactNode) {
  return render(
    <MemoryRouter>
      <TooltipProvider>{node}</TooltipProvider>
    </MemoryRouter>,
  );
}

const links: LinkPreview[] = Array.from({ length: 5 }, (_, index) => ({
  url: `https://example.com/${index}`,
  site: 'Example',
  title: `Link ${index + 1}`,
}));

describe('deltaTone', () => {
  it('treats up as good and down as bad by default', () => {
    expect(deltaTone({ value: '+3%', direction: 'up' })).toBe('success');
    expect(deltaTone({ value: '-3%', direction: 'down' })).toBe('danger');
    expect(deltaTone({ value: '0', direction: 'flat' })).toBe('neutral');
  });

  it('follows `good` when a drop is good news', () => {
    expect(deltaTone({ value: '-0.3 pt', direction: 'down', good: true })).toBe('success');
    expect(deltaTone({ value: '+5', direction: 'up', good: false })).toBe('danger');
  });
});

describe('mosaicLayout', () => {
  it('features the first item only for three', () => {
    expect(mosaicLayout(1).grid).toBe('grid-cols-1');
    expect(mosaicLayout(2).grid).toBe('grid-cols-2');
    expect(mosaicLayout(3)).toEqual({ grid: 'grid-cols-3 grid-rows-2', feature: true });
    expect(mosaicLayout(7).feature).toBe(false);
  });
});

describe('StatsBlock', () => {
  it('names the direction of each delta for screen readers', () => {
    wrap(
      <StatsBlock
        block={{
          type: 'stats',
          items: [{ label: 'Trials', value: '1,284', delta: { value: '+12%', direction: 'up' } }],
        }}
      />,
    );
    expect(screen.getByText('1,284')).toBeInTheDocument();
    expect(screen.getByText('+12%')).toBeInTheDocument();
  });
});

describe('ListBlock', () => {
  const block = {
    type: 'list' as const,
    title: 'Follow-ups',
    items: Array.from({ length: 7 }, (_, index) => ({
      id: `item-${index}`,
      title: `Item ${index + 1}`,
      checked: index === 0,
    })),
  };

  it('folds long lists and shows the rest on demand', () => {
    wrap(<ListBlock block={block} />);
    expect(screen.queryByText('Item 7')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show 2 more/ }));
    expect(screen.getByText('Item 7')).toBeInTheDocument();
  });

  it('counts checked rows and takes no ticks that nobody would keep', () => {
    wrap(<ListBlock block={block} />);
    expect(screen.getByText('1 of 7 done')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Done' })).toHaveLength(1);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('offers an action only when it leads somewhere', () => {
    const items = [
      { id: 'a', title: 'A', action: { label: 'Read', href: '/agents' } },
      { id: 'b', title: 'B', action: { label: 'Run' } },
    ];
    wrap(<ListBlock block={{ type: 'list', items }} />);
    expect(screen.getByRole('link', { name: 'Read · A' })).toBeInTheDocument();
    expect(screen.queryByText('Run')).toBeNull();
  });
});

describe('LinksBlock', () => {
  it('shows three links, then the rest', () => {
    wrap(<LinksBlock block={{ type: 'links', links }} />);
    expect(screen.getAllByRole('link')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: /Show 2 more links/ }));
    expect(screen.getAllByRole('link')).toHaveLength(5);
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { entry } from '../lib/test-entry';
import { PreviewAction } from './PreviewAction';

it('L25 AC 38: offers review for a dropped external request without replaying the event', () => {
  initI18n({ inbox: { en, 'pt-BR': pt } }, 'en');
  const onOpen = vi.fn();
  const review = { id: 'review' as const, labelKey: 'inbox.action.review' };
  const open = { id: 'open' as const, labelKey: 'inbox.action.open' };
  render(
    <MemoryRouter>
      <PreviewAction
        onOpen={onOpen}
        item={entry({
          kind: 'failed',
          variant: 'external-runtime',
          href: '/agents/nova?dialog=audience',
          actions: [review, open],
        })}
      />
    </MemoryRouter>,
  );
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(onOpen).toHaveBeenCalledOnce();
});

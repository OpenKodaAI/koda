import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import chatEn from '../../../i18n/en.json';
import chatPtBR from '../../../i18n/pt-BR.json';
import { Markdown } from './Markdown';
import { MentionsContext, type MentionsValue } from './mentions-context';

initI18n({ chat: { en: chatEn, 'pt-BR': chatPtBR } }, 'en');

const id = '01JF0000000000000000000000';
const chat = 'koda://chat/cnv_' + id;

describe('L03 §5.8 and §5.10: links in agent markdown', () => {
  it.each(['', '?message=msg_' + id, '?session=ses_' + id])(
    'opens only the internal chat route %s',
    (suffix) => {
      render(<Markdown>{`[Saved chat](${chat}${suffix})`}</Markdown>);
      const link = screen.getByRole('link', { name: 'Saved chat' });
      expect(link).toHaveAttribute('href', '#/chat/cnv_' + id + suffix);
      expect(link).not.toHaveAttribute('target');
    },
  );

  it('shows inert labels for unregistered and malformed deep links and script URLs', () => {
    render(
      <Markdown>{`[A](koda://run/command) [B](${chat}?message=ses_${id}) [C](javascript:alert)`}</Markdown>,
    );
    expect(screen.getByText('A B C')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each(['#install', '#/settings', '/tasks', 'docs/a.md'])(
    'never changes the screen of the app for a link to %s',
    (href) => {
      const { container } = render(<Markdown>{`[Install](${href})`}</Markdown>);
      expect(container).toHaveTextContent('Install');
      expect(container.querySelector('a, button')).toBeNull();
    },
  );

  it.each(['**https://shown.test**', 'www.shown.test'])(
    'reveals the actual address before opening %s',
    async (label) => {
      const target = 'https://actual.test/path?q=value';
      render(<Markdown>{`[${label}](${target})`}</Markdown>);
      expect(screen.queryByRole('link')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /shown\.test/ }));
      const dialog = within(screen.getByRole('dialog', { name: 'Check the destination' }));
      expect(dialog.getByText(target)).toBeVisible();
      const confirmed = dialog.getByRole('link', { name: 'Open link' });
      expect(confirmed).toHaveAttribute('href', target);
      expect(confirmed).toHaveAttribute('target', '_blank');
      expect(confirmed).toHaveAttribute('rel', 'noreferrer');
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
    },
  );

  it('keeps plain labels and normalized matching hosts as direct links', () => {
    render(
      <Markdown>
        {'[https://EXAMPLE.org](https://example.org/path) [Details](https://example.org/docs)'}
      </Markdown>,
    );
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.org/path',
      'https://example.org/docs',
    ]);
  });
});

it('L27 B6: reads a text once, however often what is around it is drawn again', () => {
  const link = vi.fn((markdown: string) => markdown);
  const mentions: MentionsValue = { link, render: () => null };
  const page = (around: string, text: string) => (
    <MentionsContext value={mentions}>
      {around}
      <Markdown>{text}</Markdown>
    </MentionsContext>
  );
  const { rerender } = render(page('one', 'Hello'));
  rerender(page('two', 'Hello'));
  expect(link).toHaveBeenCalledTimes(1);
  rerender(page('two', 'Hello **you**'));
  expect(screen.getByText('you')).toBeVisible();
});

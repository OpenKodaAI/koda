import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Markdown as AgentMarkdown } from '@/features/agents/common/Markdown';
import { Markdown as CodeMarkdown } from '@/features/code/shared/Markdown';
import chatEn from '@/features/chat/i18n/en.json';
import chatPtBR from '@/features/chat/i18n/pt-BR.json';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { TaskDescription } from './TaskDescription';

initI18n({ tasks: { en, 'pt-BR': ptBR }, chat: { en: chatEn, 'pt-BR': chatPtBR } }, 'en');

const places = [
  ['a task', (text: string) => <TaskDescription agents={[]} markdown={text} />],
  ['a skill or a file of an agent', (text: string) => <AgentMarkdown>{text}</AgentMarkdown>],
  ['an issue or a review', (text: string) => <CodeMarkdown>{text}</CodeMarkdown>],
] as const;

describe.each(places)('L03 §5.10: links in the text of %s', (_name, view) => {
  it('opens a web page and a mail outside of the window', () => {
    render(view('See [the spec](https://example.com/spec) or [ask](mailto:help@example.com)'));
    for (const link of screen.getAllByRole('link'))
      expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/spec',
      'mailto:help@example.com',
    ]);
  });

  it.each([
    '/CONTRIBUTING.md',
    'docs/setup.md',
    '#install',
    '//example.com/x',
    'koda://chat/cnv_01JF0000000000000000000000',
    'https://user@example.com/',
    'file:///etc/hosts',
  ])('keeps the text of a link to %s and drops its address', (href) => {
    const { container } = render(view(`Read [the guide](${href}) first`));
    expect(container).toHaveTextContent('Read the guide first');
    expect(container.querySelector('a, button')).toBeNull();
  });

  it('shows the real address before it opens a link that names another host', () => {
    render(view('[https://shown.test](https://actual.test/x)'));
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'https://shown.test' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('https://actual.test/x')).toBeVisible();
  });

  it('loads no remote image and shows its text', () => {
    const { container } = render(view('![a chart](https://img.example.com/a.png)'));
    expect(container.querySelector('img')).toBeNull();
    expect(container).toHaveTextContent('a chart');
  });
});

it('still draws a mention of an agent', () => {
  const agent = { id: 'nova', name: 'Nova' } as never;
  render(
    <MemoryRouter>
      <TaskDescription agents={[agent]} markdown="Ask @Nova about it" />
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: '@Nova' })).toBeInTheDocument();
});

import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import type { TaskKindCounts } from '../lib/summary';
import { TaskBalance } from './TaskBalance';

initI18n({ home: { en, 'pt-BR': ptBR } }, 'en');

const counts = (more: Partial<TaskKindCounts>): TaskKindCounts => ({
  backlog: 0,
  planned: 0,
  'needs-you': 0,
  'in-progress': 0,
  'in-review': 0,
  done: 0,
  cancelled: 0,
  ...more,
});

test('the bar has a part and a key for each kind that has tasks (R5784)', () => {
  render(<TaskBalance counts={counts({ 'needs-you': 2, 'in-progress': 3, done: 9 })} />);
  const keys = screen.getAllByRole('listitem');
  expect(keys).toHaveLength(2);
  expect(keys[0]).toHaveTextContent('2 need you');
  expect(keys[1]).toHaveTextContent('3 in progress');
});

test('nothing in motion draws no bar', () => {
  const { container } = render(<TaskBalance counts={counts({ done: 4 })} />);
  expect(container).toBeEmptyDOMElement();
});
